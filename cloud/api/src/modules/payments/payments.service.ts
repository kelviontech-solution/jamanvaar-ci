import {assertBranchAccepting} from '../operations/operations-policy';
import { RealtimeBus } from "../../common/realtime/realtime-bus";
import { lockSettlement } from './settlement-lock.util';
import { syncConfirmedPaymentLedger, lockCanonicalPaymentOrder } from './order-payment-ledger';
import { kitchenMatchesPaidBasket } from './kitchen-admission.util';
import { createHash, randomUUID } from 'crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { OrderSyncService } from '../order-sync/order-sync.service';
import { WhatsAppOutboundWebhookService } from '../whatsapp-outbound/whatsapp-outbound-webhook.service';
import { businessDateIn, newPublicOrderId } from '../qr/qr.support';
import { RazorpayGatewayService } from './razorpay-gateway.service';
import { MenuSyncService } from './menu-sync.service';
import { priceCart, PriceValidationError, MenuSnapshotItemLookup } from './pricing.util';
import { CreatePaymentOrderDto } from './dto/create-payment-order.dto';
import { CreateRefundDto } from './dto/create-refund.dto';
import { getDefaultCommissionBps, splitCommission, QR_COMMISSION_BPS } from './commission.util';
import { buildDayStatement } from './payment-statement.util';

/**
 * What WhatsAppChannelService.checkout() (see whatsapp-channel.service.ts, Phase 4 of
 * docs/integrations/JAMANVAAR_WHATSAPP_CONNECTOR_IMPLEMENTATION_PLAN.md) has already priced
 * (via the same priceCart() QrMenuService feeds channels/menu/quote from) and hands to
 * createChannelOrder to turn into a real Razorpay payment session. No POS/KDS-visible order
 * is created here — only once the Razorpay webhook reports SUCCESS (see the `source ===
 * 'WHATSAPP'` branch in processRazorpayWebhook below) does the order become visible to the
 * restaurant, which is the whole point: a WhatsApp customer's order must never reach the
 * kitchen before they've actually paid for it.
 */
export interface ChannelOrderInput {
  externalOrderId: string;
  source: string; // 'WHATSAPP'
  branchId: string;
  orderType: string; // 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY'
  tableLabel: string | null;
  customerName: string;
  customerPhone: string;
  items: unknown[];
  subtotal: number;
  taxAmount: number;
  totalAmount: number;
}

/** The restaurant's online payments are not switched on yet (its Razorpay vendor is still being verified, or it is suspended). Clients show this as pending, not as broken. */
export const PAYMENTS_NOT_ACTIVE = 'PAYMENTS_NOT_ACTIVE';
const NON_TERMINAL_STATUSES = ['CREATED', 'PENDING', 'AUTHORIZED'];
const PAID_STATUSES = ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED', 'REFUND_PENDING'];
const RAZORPAY_EVENT_STATUS: Record<string, 'SUCCESS' | 'FAILED'> = {
  'payment.captured': 'SUCCESS',
  'qr_code.credited': 'SUCCESS',
  'payment.failed': 'FAILED',
  'payment_link.paid': 'SUCCESS',
  'payment_link.expired': 'FAILED',
  'payment_link.cancelled': 'FAILED'
};
/** A UPI QR stops working after this long; the kiosk shows the same countdown. */
export const QR_MIN_REMAINING_MS = 30_000;
const STATUS_WEBHOOK_GRACE_MS = 15_000;
const QR_TTL_SECONDS = 180;
/** A paid order with no token/KOT after this long is surfaced as needing attention. */
export const ATTENTION_GRACE_MS = 3 * 60 * 1000;

@Injectable()
export class PaymentsService {
  /**
   * Structured lifecycle logging for one payment's journey: each line is tagged `event=<name>` plus whatever
   * id/status is known at that point (paymentId doubles as the correlation id — the same value a kiosk, Super
   * Admin, and Razorpay's own dashboard all already use to refer to this payment). Never logs card data, tokens,
   * passwords, or raw webhook payloads — only ids, amounts, statuses, and (for failures) Razorpay's own
   * human-readable error description.
   */
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly razorpay: RazorpayGatewayService,
    private readonly menuSync: MenuSyncService,
    private readonly audit: AuditService,
    private readonly orderSync: OrderSyncService,
    private readonly realtime: RealtimeBus,
    private readonly whatsappOutbound: WhatsAppOutboundWebhookService
  ) {}

  async createOrGetPaymentOrder(restaurantId: string, kioskId: string, dto: CreatePaymentOrderDto) {
    const kiosk = await this.prisma.runAsTenant(restaurantId, tx => tx.device.findFirst({ where: { id: kioskId, restaurantId }, select: { id: true, branchId: true } }));
    if (!kiosk) throw new NotFoundException('Kiosk not found');
    const connection = await this.prisma.runAsTenant(restaurantId, (tx) => tx.restaurantPaymentConnection.findUnique({ where: { restaurantId } }));

    const existingOrder = await this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.order.findUnique({
        where: { restaurantId_externalOrderId: { restaurantId, externalOrderId: dto.externalOrderId } },
        include: { paymentTransactions: { orderBy: { createdAt: 'desc' } } }
      })
    );

    if (existingOrder) {
      if (existingOrder.source !== 'KIOSK') throw new ConflictException('This order belongs to another payment channel');
      if (existingOrder.kioskId !== kioskId) throw new ForbiddenException('This payment belongs to another kiosk');
      const latest = existingOrder.paymentTransactions[0];
      if (existingOrder.status === 'PAID' || (latest && NON_TERMINAL_STATUSES.includes(latest.status))) {
        return this.toOrderResponse(existingOrder, latest);
      }
      // Every prior attempt is terminal-failed: open a fresh attempt at the same, already-validated total.
      const payment = await this.createRazorpayAttempt(existingOrder.id, restaurantId, existingOrder.totalAmount, existingOrder.currency, connection);
      this.prewarmUpiQr(restaurantId, payment.id);
      return this.toOrderResponse(existingOrder, payment);
    }

    if (!connection || connection.status !== 'ACTIVE') {
      throw new ForbiddenException({ message: 'Online payments are not active for this restaurant yet', code: PAYMENTS_NOT_ACTIVE });
    }

    const menuItems = await this.menuSync.loadItemsByExternalIds(restaurantId, dto.lines.map((l) => l.externalItemId), kioskId);
    const lookup = new Map<string, MenuSnapshotItemLookup>(
      menuItems.map((item) => [
        item.externalItemId,
        {
          externalItemId: item.externalItemId,
          name: item.name,
          basePrice: item.basePrice,
          taxRate: item.taxRate,
          taxInclusive: item.taxInclusive,
          taxGroupId: item.taxGroupId,
          isAvailable: item.isAvailable,
          modifierGroups: (item.modifierGroups as unknown as MenuSnapshotItemLookup['modifierGroups']) ?? []
        }
      ])
    );

    let priced;
    try {
      priced = priceCart(dto.lines, lookup);
    } catch (err) {
      if (err instanceof PriceValidationError) throw new BadRequestException(err.message);
      throw err;
    }

    const order = await this.prisma.runAsTenant(restaurantId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'kiosk-payment-order:' + restaurantId + ':' + dto.externalOrderId}))`;
      const prior = await tx.order.findUnique({ where: { restaurantId_externalOrderId: { restaurantId, externalOrderId: dto.externalOrderId } } });
      if (prior) {
        if (prior.kioskId !== kioskId || prior.source !== 'KIOSK') throw new ForbiddenException('This payment reference belongs to another device or channel');
        return prior;
      }
      if(kiosk.branchId){await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'entity:' + restaurantId}))`;await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'qr-limit:' + restaurantId}))`;await assertBranchAccepting(tx,restaurantId,kiosk.branchId,'KIOSK');}
      return tx.order.create({
        data: {
          restaurantId,
          kioskId,
          branchId: kiosk.branchId,
          externalOrderId: dto.externalOrderId,
          items: priced.lines as unknown as Prisma.InputJsonValue,
          subtotal: priced.subtotal,
          taxAmount: priced.taxAmount,
          discountAmount: 0,
          totalAmount: priced.totalAmount,
          status: 'PENDING_PAYMENT'
        }
      });
    });

    const payment = await this.createRazorpayAttempt(order.id, restaurantId, order.totalAmount, order.currency, connection);
    this.prewarmUpiQr(restaurantId, payment.id);
    return this.toOrderResponse(order, payment);
  }

  /**
   * Fires the real QR creation (createUpiQr's own locking makes this safe to race against the kiosk's own
   * /qr request) the moment an order is created, instead of waiting for the guest to reach the payment-method
   * screen. Razorpay's own API call is the slow part of createUpiQr (roughly a second, measured) — overlapping
   * it with the screen transitions the kiosk UI already takes between "order created" and "show QR" means the
   * guest's own /qr request usually finds the QR already cached and returns near-instantly. Deliberately
   * fire-and-forget: a failure here is not reported to the kiosk, which will create the QR for real (and see
   * any real error) when it actually asks.
   */
  private prewarmUpiQr(restaurantId: string, paymentId: string): void {
    void this.createUpiQr(restaurantId, paymentId).catch(() => {
      // Swallowed on purpose — see this method's own doc comment.
    });
  }

  /**
   * The WhatsApp connector's equivalent of createOrGetPaymentOrder above — same idempotency-by-
   * externalOrderId, same "restaurant must have an ACTIVE Razorpay connection" gate, same
   * createRazorpayAttempt for the actual Razorpay order + commission split. The only real
   * difference: the caller (WhatsAppChannelService.checkout) has already priced the cart itself
   * (from QrMenuService's lookup, not MenuSyncService's — see that method's own comment), so this
   * takes the priced lines directly instead of pricing dto.lines here.
   */
  async createChannelOrder(restaurantId: string, input: ChannelOrderInput) {
    const connection = await this.prisma.runAsTenant(restaurantId, (tx) => tx.restaurantPaymentConnection.findUnique({ where: { restaurantId } }));

    const existingOrder = await this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.order.findUnique({
        where: { restaurantId_externalOrderId: { restaurantId, externalOrderId: input.externalOrderId } },
        include: { paymentTransactions: { orderBy: { createdAt: 'desc' } } }
      })
    );

    if (existingOrder) {
      const latest = existingOrder.paymentTransactions[0];
      if (existingOrder.status === 'PAID' || (latest && NON_TERMINAL_STATUSES.includes(latest.status))) {
        return this.toChannelOrderResponse(existingOrder, latest);
      }
      const payment = await this.createRazorpayLinkAttempt(existingOrder.id, restaurantId, existingOrder.totalAmount, existingOrder.currency, input.customerName, input.customerPhone, connection);
      return this.toChannelOrderResponse(existingOrder, payment);
    }

    if (!connection || connection.status !== 'ACTIVE') {
      throw new ForbiddenException({ message: 'Online payments are not active for this restaurant yet', code: PAYMENTS_NOT_ACTIVE });
    }

    const order = await this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.order.create({
        data: {
          restaurantId,
          kioskId: null,
          externalOrderId: input.externalOrderId,
          source: input.source,
          branchId: input.branchId,
          orderType: input.orderType,
          tableLabel: input.tableLabel,
          customerName: input.customerName,
          customerPhone: input.customerPhone,
          items: input.items as unknown as Prisma.InputJsonValue,
          subtotal: input.subtotal,
          taxAmount: input.taxAmount,
          discountAmount: 0,
          totalAmount: input.totalAmount,
          status: 'PENDING_PAYMENT'
        }
      })
    );

    const payment = await this.createRazorpayLinkAttempt(order.id, restaurantId, order.totalAmount, order.currency, input.customerName, input.customerPhone, connection);
    return this.toChannelOrderResponse(order, payment);
  }

  private toChannelOrderResponse(
    order: { id: string; subtotal: number; taxAmount: number; totalAmount: number; currency: string; items: Prisma.JsonValue },
    payment: { id: string; status: string; providerResponse: Prisma.JsonValue }
  ) {
    const linkUrl = payment.providerResponse && typeof payment.providerResponse === 'object' && !Array.isArray(payment.providerResponse)
      ? (payment.providerResponse as Record<string, unknown>).linkUrl
      : undefined;
    return {
      orderId: order.id,
      paymentId: payment.id,
      paymentLink: typeof linkUrl === 'string' ? linkUrl : null,
      amount: order.totalAmount,
      currency: order.currency,
      status: payment.status
    };
  }

  /** The Jamanvaar fee applies to kiosk QR collection only; every payment keeps its original full amount. */
  private async commissionSplitFor(amount: number, connection: { commissionOverrideBps: number | null } | null, source: 'KIOSK' | 'WHATSAPP') {
    const commissionBps = source === 'KIOSK' ? connection?.commissionOverrideBps ?? (await getDefaultCommissionBps(this.prisma)) : 0;
    const { platformAmount, restaurantAmount } = splitCommission(amount, commissionBps);
    return { commissionBps, platformAmount, restaurantAmount };
  }

  private async createRazorpayAttempt(orderId: string, restaurantId: string, amount: number, currency: string, connection: { commissionOverrideBps: number | null } | null) {
    const { commissionBps, platformAmount, restaurantAmount } = await this.commissionSplitFor(amount, connection, 'KIOSK');

    const payment = await this.prisma.runAsTenant(restaurantId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'kiosk-payment-attempt:' + orderId}))`;
      const prior = await tx.paymentTransaction.findFirst({ where: { orderId, restaurantId }, orderBy: { createdAt: 'desc' } });
      if (prior && [...PAID_STATUSES, ...NON_TERMINAL_STATUSES].includes(prior.status)) return prior;
      return tx.paymentTransaction.create({
        data: { orderId, restaurantId, provider: 'RAZORPAY', providerOrderId: randomUUID(), amount, currency, status: 'PENDING', commissionBps, platformAmount, restaurantAmount }
      });
    });
    // No separate Razorpay "order" API call happens for the kiosk/QR path — the UPI QR created in createUpiQr
    // below is itself the provider-side artifact, so that event doubles as razorpay_order_created for this path.
    this.logger.log(`event=payment_attempt_created paymentId=${payment.id} orderId=${orderId} restaurantId=${restaurantId} amount=${amount}`);
    return payment;
  }

  /**
   * The WhatsApp connector's payment link (https://razorpay.com/docs/api/payments/payment-links/create/). The link id
   * is our own reference, stored as providerOrderId, so webhook events can find this payment.
   */
  private async createRazorpayLinkAttempt(
    orderId: string,
    restaurantId: string,
    amount: number,
    currency: string,
    customerName: string,
    customerPhone: string,
    connection: { commissionOverrideBps: number | null } | null
  ) {
    const { commissionBps, platformAmount, restaurantAmount } = await this.commissionSplitFor(amount, connection, 'WHATSAPP');
    const reference = `wapay_${randomUUID()}`;

    const payment = await this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.paymentTransaction.create({
        data: { orderId, restaurantId, provider: 'RAZORPAY', providerOrderId: reference, amount, currency, status: 'CREATED', commissionBps, platformAmount, restaurantAmount }
      })
    );
    this.logger.log(`event=payment_attempt_created paymentId=${payment.id} orderId=${orderId} restaurantId=${restaurantId} amount=${amount}`);

    // A stuck order is never worth chasing forever: 30 minutes, not the 24h default of a generic payment link.
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
    const link = await this.razorpay.createPaymentLink({
      referenceId: reference,
      amountPaise: amount,
      description: 'Order via WhatsApp',
      customerName,
      customerPhone,
      expireByUnix: Math.floor(expiresAt.getTime() / 1000)
    });
    this.logger.log(`event=razorpay_order_created paymentId=${payment.id} provider=RAZORPAY_LINK linkId=${link.linkId}`);

    return this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.paymentTransaction.update({
        where: { id: payment.id },
        data: { status: 'PENDING', providerResponse: { linkId: link.linkId, linkUrl: link.shortUrl, linkStatus: link.status } as unknown as Prisma.InputJsonValue }
      })
    );
  }

  private toOrderResponse(
    order: { id: string; subtotal: number; taxAmount: number; totalAmount: number; currency: string; items: Prisma.JsonValue },
    payment: { id: string; status: string }
  ) {
    return { orderId: order.id, paymentId: payment.id, amount: order.totalAmount, currency: order.currency, status: payment.status,
      quote: { subtotal: order.subtotal, taxAmount: order.taxAmount, totalAmount: order.totalAmount, lines: order.items } };
  }

  async qrOnlineAvailable(restaurantId: string): Promise<boolean> {
    return (await this.qrOnlineReadiness(restaurantId)).available;
  }

  /** Owner diagnostics contain configuration names and status, never credentials or bank details. */
  async qrOnlineReadiness(restaurantId: string) {
    const missing = ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'].filter(key => !this.config.get<string>(key)?.trim());
    if (missing.length) return { available: false, code: 'GATEWAY_NOT_CONFIGURED', message: `Ask your platform administrator to configure ${missing.join(', ')} on the payment server.` };
    const connection = await this.prisma.runAsTenant(restaurantId, tx => tx.restaurantPaymentConnection.findFirst({ where: { restaurantId }, select: { status: true } }));
    if (connection?.status !== 'ACTIVE') return { available: false, code: 'COLLECTION_NOT_ACTIVE', message: 'Ask Super Admin to activate payment collection for this restaurant. Razorpay Route is not required for Jamanvaar collection with manual payouts.' };
    return { available: true, code: 'READY', provider: 'RAZORPAY', mode: this.razorpay.mode(), checkout: this.config.get<string>('QR_PAYMENT_CHECKOUT_MODE') === 'HOSTED' ? 'HOSTED' : 'STANDARD', message: 'Payment collection is active and server credentials are configured. Available methods are determined by your merchant account in Razorpay checkout.' };
  }

  async assertDevicePaymentScope(device: { id: string; type: string; restaurantId: string; branchId: string | null }, paymentId: string) {
    const payment = await this.prisma.runAsTenant(device.restaurantId, tx => tx.paymentTransaction.findFirst({ where: { id: paymentId, restaurantId: device.restaurantId }, select: { order: { select: { branchId: true, kioskId: true, kiosk: { select: { branchId: true } } } } } }));
    if (!payment) throw new NotFoundException('Payment not found');
    const branch = payment.order.branchId ?? payment.order.kiosk?.branchId;
    if ((device.branchId && branch !== device.branchId) || (device.type === 'KIOSK' && payment.order.kioskId !== device.id)) throw new NotFoundException('Payment not found');
  }

  /** Hosted mobile checkout through the same gateway and payment tables as Kiosk. */
  async createQrPayment(restaurantId: string, publicOrderId: string) {
    if (!await this.qrOnlineAvailable(restaurantId)) throw new ForbiddenException({ code: PAYMENTS_NOT_ACTIVE, message: 'Online payments are not active for this restaurant.' });
    const attempt = await this.prisma.runAsTenant(restaurantId, async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'qr-payment:' + restaurantId + ':' + publicOrderId}))`;
      const synced = await tx.syncedOrder.findFirst({ where: { publicOrderId, restaurantId, source: 'QR', paymentMethod: 'ONLINE' } });
      if (!synced || synced.status === 'CANCELLED') throw new NotFoundException('Online order not found');
      const switchAt = Number((synced.meta as Record<string, unknown> | null)?.qrCounterSwitchAt ?? 0);
      if (Date.now() - switchAt < 60_000) throw new ConflictException('Switching this order to counter payment. Please check its status.');
      let order = await tx.order.findUnique({ where: { restaurantId_externalOrderId: { restaurantId, externalOrderId: synced.externalOrderId } }, include: { paymentTransactions: { orderBy: { createdAt: 'desc' } } } });
      if (order && order.source !== 'QR') throw new ConflictException('Payment channel mismatch');
      const prior = order?.paymentTransactions[0];
      const previous = prior?.providerResponse as { linkId?: string; linkCreateRejected?: boolean; checkoutOrderId?: string } | null;
      if (prior && !previous?.linkId && !previous?.checkoutOrderId && !PAID_STATUSES.includes(prior.status)) {
        // A timed-out create may already exist at Razorpay. Reuse its unique reference;
        // never issue a new payment attempt while the old result is unknown.
        if (prior.status === 'CREATED' && Date.now() - prior.updatedAt.getTime() < 30_000) return { payment: prior, created: false, synced, recover: false };
        const payment = await tx.paymentTransaction.update({ where: { id: prior.id }, data: { status: 'CREATED', failureReason: null } });
        return { payment, created: true, synced, recover: !previous?.linkCreateRejected };
      }
      if (prior && (previous?.checkoutOrderId || PAID_STATUSES.includes(prior.status) || NON_TERMINAL_STATUSES.includes(prior.status) || (previous?.linkId && !/^Payment link (expired|cancelled)$/.test(prior.failureReason ?? '')))) return { payment: prior, created: false, synced };
      if (synced.status !== 'DRAFT') throw new ConflictException('This order is already confirmed');
      if (!order) {
        const meta = (synced.meta ?? {}) as Record<string, unknown>;
        const restaurant = await tx.restaurant.findUniqueOrThrow({ where: { id: restaurantId }, select: { currency: true } });
        const saved = await tx.order.create({ data: { restaurantId, externalOrderId: synced.externalOrderId, source: 'QR', branchId: synced.branchId, orderType: synced.orderType, tableLabel: synced.tableLabel,
          customerName: typeof meta.customerName === 'string' ? meta.customerName : null, customerPhone: typeof meta.customerPhone === 'string' ? meta.customerPhone : null,
          items: (synced.items ?? []) as Prisma.InputJsonValue, subtotal: synced.subtotal, taxAmount: synced.taxAmount, totalAmount: synced.totalAmount, currency: restaurant.currency, status: 'PENDING_PAYMENT' } });
        order = { ...saved, paymentTransactions: [] };
      }
      const split = splitCommission(order.totalAmount, QR_COMMISSION_BPS);
      const payment = await tx.paymentTransaction.create({ data: { restaurantId, orderId: order.id, provider: 'RAZORPAY', providerOrderId: `qrp_${randomUUID()}`, amount: order.totalAmount, currency: order.currency, status: 'CREATED', commissionBps: QR_COMMISSION_BPS, ...split } });
      return { payment, created: true, synced };
    });
    if (!attempt.created) return this.qrPaymentView(attempt.payment);
    try {
      const previous = attempt.payment.providerResponse as { checkoutMode?: string } | null;
      if (previous?.checkoutMode === 'STANDARD' || (!previous?.checkoutMode && !('recover' in attempt && attempt.recover) && this.config.get<string>('QR_PAYMENT_CHECKOUT_MODE') !== 'HOSTED')) {
        // Record mode before the upstream request so a lost response follows the same recovery path.
        await this.prisma.runAsTenant(restaurantId, tx => tx.paymentTransaction.update({ where: { id: attempt.payment.id }, data: { providerResponse: { checkoutMode: 'STANDARD' } } }));
        const providerOrder = 'recover' in attempt && attempt.recover
          ? await this.razorpay.findCheckoutOrder(attempt.payment.providerOrderId, attempt.payment.createdAt)
          : await this.razorpay.createCheckoutOrder({ reference: attempt.payment.providerOrderId, amount: attempt.payment.amount, currency: attempt.payment.currency });
        if (providerOrder.amount !== attempt.payment.amount || providerOrder.currency !== attempt.payment.currency || providerOrder.receipt !== attempt.payment.providerOrderId) throw new ConflictException('The gateway order does not match this bill');
        const saved = await this.prisma.runAsTenant(restaurantId, async tx => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'payment-settle:' + attempt.payment.id}))`;
          const current = await tx.paymentTransaction.findUniqueOrThrow({ where: { id: attempt.payment.id } });
          return tx.paymentTransaction.update({ where: { id: current.id }, data: { status: PAID_STATUSES.includes(current.status) ? current.status : 'PENDING', providerResponse: { ...(current.providerResponse as object ?? {}), checkoutMode: 'STANDARD', checkoutOrderId: providerOrder.id, amount: current.amount, currency: current.currency } } });
        });
        return this.qrPaymentView(saved);
      }
      const meta = (attempt.synced.meta ?? {}) as Record<string, unknown>;
      await this.prisma.runAsTenant(restaurantId, tx => tx.paymentTransaction.update({ where: { id: attempt.payment.id }, data: { providerResponse: { ...(attempt.payment.providerResponse as object ?? {}), checkoutMode: 'HOSTED' } } }));
      const code = attempt.synced.qrCodeId ? await this.prisma.runAsTenant(restaurantId, tx => tx.qrCode.findUnique({ where: { id: attempt.synced.qrCodeId! }, select: { publicToken: true } })) : null;
      const base = this.config.get<string>('QR_ORDER_BASE_URL');
      if (!base || !code) throw new ServiceUnavailableException('The public ordering return URL is not configured');
      const callback = new URL(`/q/${encodeURIComponent(code.publicToken)}`, base); callback.searchParams.set('order', publicOrderId);
      if (this.config.get<string>('NODE_ENV') === 'production' && callback.protocol !== 'https:') throw new ServiceUnavailableException('The ordering return URL must use HTTPS');
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
      const recovered = 'recover' in attempt && attempt.recover ? await this.razorpay.findPaymentLink(attempt.payment.providerOrderId) : null;
      if (recovered && (recovered.amount !== attempt.payment.amount || recovered.currency !== attempt.payment.currency)) throw new ConflictException('The previous payment does not match this order');
      const link = recovered ? { linkId: recovered.id, shortUrl: recovered.short_url } : await this.razorpay.createPaymentLink({ referenceId: attempt.payment.providerOrderId, amountPaise: attempt.payment.amount, currency: attempt.payment.currency,
        description: `Restaurant order ${String(meta.orderNumber ?? publicOrderId)}`, customerName: String(meta.customerName ?? ''), customerPhone: String(meta.customerPhone ?? ''),
        expireByUnix: Math.floor(expiresAt.getTime() / 1000), callbackUrl: callback.toString() });
      const payment = await this.prisma.runAsTenant(restaurantId, async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'payment-settle:' + attempt.payment.id}))`;
        const current = await tx.paymentTransaction.findUniqueOrThrow({ where: { id: attempt.payment.id } });
        const closed = recovered && ['expired', 'cancelled'].includes(recovered.status);
        return tx.paymentTransaction.update({ where: { id: current.id }, data: {
          status: PAID_STATUSES.includes(current.status) ? current.status : closed ? 'FAILED' : 'PENDING',
          ...(closed ? { failureReason: `Payment link ${recovered.status}` } : {}),
          providerResponse: { ...(current.providerResponse as Record<string, any> ?? {}), linkId: link.linkId, linkUrl: link.shortUrl, expiresAt: recovered?.expire_by ? new Date(recovered.expire_by * 1000).toISOString() : expiresAt.toISOString() }
        } });
      });
      return this.qrPaymentView(payment);
    } catch (error) {
      const rejected = error instanceof ServiceUnavailableException && (error.getResponse() as { code?: string }).code === 'PAYMENT_LINK_REJECTED';
      await this.prisma.runAsTenant(restaurantId, tx => tx.paymentTransaction.updateMany({ where: { id: attempt.payment.id, status: 'CREATED' }, data: { status: 'FAILED', failureReason: 'Secure checkout could not be opened', ...(rejected ? { providerResponse: { checkoutMode: 'HOSTED', linkCreateRejected: true } } : {}) } }));
      this.logger.warn(`event=qr_payment_creation_failed paymentId=${attempt.payment.id} reason=${error instanceof Error ? error.constructor.name : 'UnknownError'}`);
      throw error;
    }
  }

  private qrPaymentView(payment: { status: string; providerResponse: Prisma.JsonValue; failureReason?: string | null }) {
    const response = payment.providerResponse as { checkoutMode?: string; linkUrl?: string; expiresAt?: string; checkoutOrderId?: string; amount?: number; currency?: string } | null;
    const expired = /^Payment link (expired|cancelled)$/.test(payment.failureReason ?? '');
    return { status: payment.status, checkoutMode: response?.checkoutMode, url: !expired && !PAID_STATUSES.includes(payment.status) ? response?.linkUrl ?? null : null, expiresAt: response?.expiresAt ?? null,
      ...(response?.checkoutOrderId && !PAID_STATUSES.includes(payment.status) ? { checkout: { key: this.razorpay.publicKey(), orderId: response.checkoutOrderId, amount: response.amount!, currency: response.currency! } } : {}) };
  }

  async verifyQrCheckout(restaurantId: string, externalOrderId: string, body: { paymentId: string; signature: string }) {
    const payment = await this.prisma.runAsTenant(restaurantId, tx => tx.paymentTransaction.findFirst({ where: { restaurantId, order: { externalOrderId, source: 'QR' } }, orderBy: { createdAt: 'desc' }, include: { order: true } }));
    const orderId = (payment?.providerResponse as { checkoutOrderId?: string } | null)?.checkoutOrderId;
    if (!payment || !orderId || !this.razorpay.verifyCheckoutSignature(orderId, body.paymentId, body.signature)) throw new BadRequestException('Payment could not be verified. Check its status; do not pay again.');
    const captured = (await this.razorpay.fetchCheckoutPayments(orderId)).find(p => p.id === body.paymentId && p.order_id === orderId && p.amount === payment.amount && p.currency === payment.currency && p.status === 'captured');
    if (captured) await this.settleRazorpayPayment(payment, 'SUCCESS', captured.id, captured, null, false);
    return this.qrPaymentStatus(restaurantId, externalOrderId);
  }

  async qrPaymentStatus(restaurantId: string, externalOrderId: string) {
    const payment = await this.prisma.runAsTenant(restaurantId, tx => tx.paymentTransaction.findFirst({ where: { restaurantId, order: { externalOrderId, source: 'QR' } }, orderBy: { createdAt: 'desc' } }));
    if (!payment) return { status: 'PENDING', checkoutMode: undefined as string | undefined, url: null, expiresAt: null };
    await this.getPaymentStatus(restaurantId, payment.id);
    const current = await this.prisma.runAsTenant(restaurantId, tx => tx.paymentTransaction.findFirstOrThrow({ where: { id: payment.id, restaurantId } }));
    if (current.status === 'SUCCESS') await this.orderSync.confirmPaidQrOrder(restaurantId, externalOrderId, current.id);
    return this.qrPaymentView(current);
  }

  /** Close the provider attempt before admitting the SAME order for counter collection. */
  async switchQrToCounter(restaurantId: string, publicOrderId: string) {
    const switchToken = randomUUID();
    const attempt = await this.prisma.runAsTenant(restaurantId, async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'qr-payment:' + restaurantId + ':' + publicOrderId}))`;
      const synced = await tx.syncedOrder.findFirstOrThrow({ where: { publicOrderId, restaurantId, source: 'QR' } });
      if (synced.paymentMethod === 'CASH_AT_COUNTER' || synced.paymentStatus === 'SUCCESS') return null;
      if (synced.status !== 'DRAFT' || synced.paymentMethod !== 'ONLINE') throw new ConflictException('This order cannot switch payment method');
      const meta = (synced.meta ?? {}) as Record<string, any>;
      if (Date.now() - Number(meta.qrCounterSwitchAt ?? 0) < 60_000) throw new ConflictException('The payment method is already being changed. Check order status.');
      const payment = await tx.paymentTransaction.findFirst({ where: { restaurantId, order: { externalOrderId: synced.externalOrderId, source: 'QR' } }, orderBy: { createdAt: 'desc' } });
      if (payment?.status === 'CREATED' && Date.now() - payment.updatedAt.getTime() < 30_000) throw new ConflictException('Online checkout is still opening. Check payment status before switching.');
      await tx.syncedOrder.update({ where: { id: synced.id }, data: { meta: { ...meta, qrCounterSwitchAt: Date.now(), qrCounterSwitchToken: switchToken } as Prisma.InputJsonValue } });
      return { synced, payment };
    });
    if (!attempt) return;
    try {
      const pay = attempt.payment;
      if ((pay?.providerResponse as { checkoutMode?: string } | null)?.checkoutMode === 'STANDARD') throw new ConflictException('This secure checkout is already open. Retry the same online payment or ask staff to reconcile it before collecting cash.');
      if (pay) {
        if (PAID_STATUSES.includes(pay.status)) {
          await this.qrPaymentStatus(restaurantId, attempt.synced.externalOrderId);
          return;
        }
        const response = (pay.providerResponse ?? {}) as { linkId?: string; linkCreateRejected?: boolean };
        const link = response.linkId ? await this.razorpay.fetchPaymentLink(response.linkId) : response.linkCreateRejected ? null : await this.razorpay.findPaymentLink(pay.providerOrderId);
        if (link) {
          if (link.reference_id !== pay.providerOrderId || link.amount !== pay.amount || link.currency !== pay.currency) throw new ConflictException('Online payment does not match this order');
          if (link.status === 'paid') {
            await this.qrPaymentStatus(restaurantId, attempt.synced.externalOrderId);
            throw new ConflictException('Online payment was received. Check payment status; do not pay again.');
          }
          if (!['cancelled', 'expired'].includes(link.status)) {
            const closed = await this.razorpay.cancelPaymentLink(link.id);
            if (closed.id !== link.id || closed.status !== 'cancelled' || closed.amount_paid !== 0) throw new ConflictException('Online payment is still being checked. Do not pay twice.');
          }
        }
      }
      await this.orderSync.admitCounterQrOrder(restaurantId, attempt.synced.externalOrderId, pay?.id ?? null, switchToken);
    } finally {
      await this.prisma.runAsTenant(restaurantId, async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'qr-payment:' + restaurantId + ':' + publicOrderId}))`;
        const row = await tx.syncedOrder.findUniqueOrThrow({ where: { id: attempt.synced.id } });
        const meta = (row.meta ?? {}) as Record<string, any>;
        if (meta.qrCounterSwitchToken !== switchToken) return;
        delete meta.qrCounterSwitchAt; delete meta.qrCounterSwitchToken;
        await tx.syncedOrder.update({ where: { id: row.id }, data: { meta: meta as Prisma.InputJsonValue } });
      });
    }
  }

  async tenantSummary(restaurantId: string, filters: { from?: Date; to?: Date; branchId?: string | null }) {
    return this.prisma.runAsTenant(restaurantId, async (tx) => {
      const where: Prisma.PaymentTransactionWhereInput = { restaurantId, ...(filters.branchId ? { order: { OR: [{branchId:filters.branchId},{branchId:null,kiosk:{branchId:filters.branchId}}] } } : {}), ...(filters.from || filters.to ? { createdAt: { ...(filters.from ? { gte: filters.from } : {}), ...(filters.to ? { lte: filters.to } : {}) } } : {}) };
      const [successAgg, failedCount, refunded] = await Promise.all([
        tx.paymentTransaction.aggregate({ where: { ...where, status: { in: ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'] } }, _sum: { amount: true }, _count: true }),
        tx.paymentTransaction.count({ where: { ...where, status: 'FAILED' } }),
        tx.refund.aggregate({ where: { status: 'SUCCESS', payment: where }, _sum: { amount: true } })
      ]);
      return {
        grossVolume: successAgg._sum.amount ?? 0,
        successfulCount: successAgg._count,
        failedCount,
        refundedAmount: refunded._sum.amount ?? 0
      };
    });
  }

  /**
   * A UPI QR for one pending payment, rendered by Razorpay and shown on the kiosk. The QR is only created for a
   * payment that is still open and only while the restaurant's payment connection is ACTIVE, so a suspended
   * restaurant stops taking new payments immediately.
   */
  async createUpiQr(restaurantId: string, paymentId: string) {
    const payment = await this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.paymentTransaction.findFirst({ where: { id: paymentId, restaurantId } })
    );
    if (!payment) throw new NotFoundException('Payment not found');
    if (!NON_TERMINAL_STATUSES.includes(payment.status)) {
      throw new BadRequestException(`Cannot create a QR for a payment in status ${payment.status}`);
    }
    const connection = await this.prisma.runAsTenant(restaurantId, (tx) => tx.restaurantPaymentConnection.findUnique({ where: { restaurantId } }));
    if (!connection || connection.status !== 'ACTIVE') {
      throw new ForbiddenException({ message: 'Online payments are not active for this restaurant', code: PAYMENTS_NOT_ACTIVE });
    }

    const cached = (payment.providerResponse ?? null) as { qr?: { id: string; imageUrl: string; expiresAt: string } } | null;
    if (cached?.qr && Date.parse(cached.qr.expiresAt) - Date.now() > QR_MIN_REMAINING_MS) {
      this.logger.log(`event=qr_generated paymentId=${paymentId} cached=true`);
      return { qrPayload: cached.qr.imageUrl, contentType: 'image/url', expiresAt: cached.qr.expiresAt, method: 'UPI_QR' as const };
    }

    // The Razorpay call runs outside any database transaction: holding a row lock across a network round-trip
    // is what made the QR slow under load. The row lock below only covers the store, so the first QR written wins.
    const expiresAt = new Date(Date.now() + QR_TTL_SECONDS * 1000);
    const startedAt = Date.now();
    const qr = await this.razorpay.createUpiQr({
      paymentRef: payment.providerOrderId,
      amountPaise: payment.amount,
      closeByUnix: Math.floor(expiresAt.getTime() / 1000),
      description: `Order ${payment.orderId.slice(0, 8)}`
    });
    const razorpayCallMs = Date.now() - startedAt;
    if (!qr.imageUrl) throw new ServiceUnavailableException('Razorpay did not return a QR image for this payment');
    const created = { id: qr.qrId, imageUrl: qr.imageUrl, expiresAt: expiresAt.toISOString() };

    const winner = await this.prisma.runAsTenant(restaurantId, async (tx) => {
      const [locked] = await tx.$queryRaw<{ providerResponse: Prisma.JsonValue | null }[]>`
        SELECT "providerResponse" FROM "PaymentTransaction" WHERE id = ${paymentId} AND "restaurantId" = ${restaurantId} FOR UPDATE
      `;
      const existing = (locked?.providerResponse ?? null) as { qr?: { id: string; imageUrl: string; expiresAt: string } } | null;
      if (existing?.qr && Date.parse(existing.qr.expiresAt) - Date.now() > QR_MIN_REMAINING_MS) return { qr: existing.qr, cached: true };
      await tx.paymentTransaction.update({ where: { id: paymentId }, data: { providerResponse: { qr: created } as unknown as Prisma.InputJsonValue } });
      return { qr: created, cached: false };
    });
    this.logger.log(`event=qr_generated paymentId=${paymentId} cached=${winner.cached} qrId=${qr.qrId} razorpayCallMs=${razorpayCallMs}`);
    return { qrPayload: winner.qr.imageUrl, contentType: 'image/url', expiresAt: winner.qr.expiresAt, method: 'UPI_QR' as const };
  }

  /**
   * Called once the token and KOT exist for a paid order (by the kiosk itself, or by staff clearing a
   * stuck one). Idempotent: the first stamp wins. A SUCCESS payment that is never stamped is what the
   * "needs attention" lists are built from.
   */
  /**
   * The kitchen ticket claim for one paid kiosk order. Exactly one caller ever gets claimed: true, decided by an
   * atomic conditional update, so two kiosks (or a retry) cannot both print the ticket for the same payment.
   */
  async claimKitchenTicket(restaurantId: string, paymentId: string, device: { id: string; type: string }) {
    const payment = await this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.paymentTransaction.findFirst({ where: { id: paymentId, restaurantId }, select: { id: true, status: true, kotClaimedAt: true } })
    );
    if (!payment) throw new NotFoundException('Payment not found');
    if (!PAID_STATUSES.includes(payment.status)) {
      throw new BadRequestException(`Cannot claim a kitchen ticket for a payment in status ${payment.status}`);
    }
    const claimedAt = new Date();
    const changed = await this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.paymentTransaction.updateMany({ where: { id: paymentId, restaurantId, kotClaimedAt: null }, data: { kotClaimedAt: claimedAt } })
    );
    if (changed.count === 1) {
      await this.prisma.runAsTenant(restaurantId, (tx) =>
        this.audit.log({ actorType: 'TENANT', actorId: device.id, restaurantId, action: 'KITCHEN_TICKET_CLAIMED', category: 'PAYMENTS', details: { paymentId, deviceType: device.type } }, tx)
      );
      this.logger.log(`event=kot_created paymentId=${paymentId} restaurantId=${restaurantId} deviceType=${device.type}`);
      return { claimed: true, claimedAt };
    }
    const existing = await this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.paymentTransaction.findUniqueOrThrow({ where: { id: paymentId }, select: { kotClaimedAt: true } })
    );
    return { claimed: false, claimedAt: existing.kotClaimedAt };
  }

  async markFulfilled(restaurantId: string, paymentId: string, device: { id: string; type: string }) {
    const payment = await this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.paymentTransaction.findFirst({ where: { id: paymentId, restaurantId } })
    );
    if (!payment) throw new NotFoundException('Payment not found');
    if (!PAID_STATUSES.includes(payment.status)) {
      throw new BadRequestException(`Cannot mark a payment in status ${payment.status} as fulfilled`);
    }
    const stamp = new Date();
    await this.prisma.runAsTenant(restaurantId, async (tx) => {
      // A locally printed ticket is not cloud fulfilment. The authoritative order must be durably admitted to kitchen sync.
      const paidOrder = await tx.order.findUniqueOrThrow({ where: { id: payment.orderId } });
      if (paidOrder.source === 'KIOSK') {
        const synced = await tx.syncedOrder.findUnique({ where: { restaurantId_externalOrderId: { restaurantId, externalOrderId: paidOrder.externalOrderId } } });
        if (!synced || synced.status === 'DRAFT' || synced.paymentStatus !== 'SUCCESS' || synced.totalAmount !== payment.amount || !Array.isArray(synced.items) || synced.items.length === 0) {
          throw new ConflictException('Kitchen delivery is still pending. Sync the accepted paid order before confirming fulfilment.');
        }
        if (!kitchenMatchesPaidBasket(paidOrder.items as unknown as Parameters<typeof kitchenMatchesPaidBasket>[0], synced.items as unknown as Parameters<typeof kitchenMatchesPaidBasket>[1])) {
          throw new ConflictException('Kitchen delivery does not match the paid order items.');
        }
      }
      const changed = await tx.paymentTransaction.updateMany({ where: { id: paymentId, fulfilledAt: null }, data: { fulfilledAt: stamp, fulfilledByDeviceId: device.id } });
      if (changed.count > 0 && device.type !== 'KIOSK') {
        await this.audit.log(
          { actorType: 'TENANT', actorId: device.id, restaurantId, action: 'PAYMENT_MARKED_FULFILLED', category: 'PAYMENTS', details: { paymentId, deviceType: device.type } },
          tx
        );
      }
    });
    const after = await this.prisma.runAsTenant(restaurantId, (tx) => tx.paymentTransaction.findUniqueOrThrow({ where: { id: paymentId } }));
    return { fulfilledAt: after.fulfilledAt };
  }

  /** The latest online payments for a restaurant, with the two things staff act on: paid-but-unserved and refundable balance. */
  async tenantRecent(restaurantId: string, limit = 30, branchId?: string | null, externalOrderId?: string) {
    const rows = await this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.paymentTransaction.findMany({
        where: { restaurantId, order: { ...(externalOrderId ? { externalOrderId } : {}), ...(branchId ? { OR: [{branchId},{branchId:null,kiosk:{branchId}}] } : {}) } },
        orderBy: { createdAt: 'desc' },
        take: Math.min(100, Math.max(1, limit)),
        include: { order: { select: { externalOrderId: true } }, refunds: { select: { amount: true, status: true } } }
      })
    );
    const now = Date.now();
    return {
      rows: rows.map((p) => {
        const refundedAmount = p.refunds.filter((r) => r.status === 'SUCCESS').reduce((s, r) => s + r.amount, 0);
        const committed = p.refunds.filter((r) => r.status === 'SUCCESS' || r.status === 'PENDING').reduce((s, r) => s + r.amount, 0);
        const paidAt = p.paidAt ?? p.createdAt;
        return {
          id: p.id,
          externalOrderId: p.order.externalOrderId,
          amount: p.amount,
          status: p.status,
          method: p.method,
          paidAt: p.paidAt,
          createdAt: p.createdAt,
          fulfilledAt: p.fulfilledAt,
          refundedAmount,
          refundableAmount: p.status === 'SUCCESS' || p.status === 'PARTIALLY_REFUNDED' ? Math.max(0, p.amount - committed) : 0,
          needsAttention: p.status === 'SUCCESS' && !p.fulfilledAt && now - paidAt.getTime() > ATTENTION_GRACE_MS
        };
      })
    };
  }

  async tenantStatement(restaurantId: string, date: string | undefined, branchId?: string | null) {
    return this.prisma.runAsTenant(restaurantId, (tx) => buildDayStatement(tx, restaurantId, date, branchId));
  }

  private readonly statusRequests = new Map<string, Promise<{ paymentId: string; orderId: string; status: string; amount: number; currency: string; orderStatus: string }>>();
  getPaymentStatus(restaurantId: string, paymentId: string) {
    const key = `${restaurantId}:${paymentId}`;
    const running = this.statusRequests.get(key);
    if (running) return running;
    const request = this.readPaymentStatus(restaurantId, paymentId).finally(() => this.statusRequests.delete(key));
    this.statusRequests.set(key, request);
    return request;
  }

  /** Replays only kitchen admission for an already confirmed transaction; never starts another payment. */
  async recoverConfirmedDelivery(restaurantId:string,paymentId:string,actorId:string){
    const payment=await this.prisma.runAsTenant(restaurantId,tx=>tx.paymentTransaction.findFirst({where:{id:paymentId,restaurantId,status:'SUCCESS'},include:{order:true}}));
    if(!payment)throw new ConflictException('Check the original payment status before retrying kitchen delivery.');
    if(payment.order.source==='KIOSK')throw new ConflictException('Reconnect the original kiosk and synchronize its accepted order. Do not create a second order or collect again.');
    if(!['QR','WHATSAPP'].includes(payment.order.source))throw new ConflictException('This order must be recovered from its original ordering device.');
    const problem=await this.ingestWhatsAppOrderIfNeeded(payment);
    if(problem)throw new ConflictException(problem);
    await this.prisma.runAsTenant(restaurantId,tx=>this.audit.log({actorType:'TENANT',actorId,restaurantId,action:'CONFIRMED_PAYMENT_DELIVERY_RETRIED',category:'PAYMENTS',details:{paymentId,externalOrderId:payment.order.externalOrderId}},tx));
    return {status:'DELIVERY_RETRIED',paymentId,reference:payment.order.externalOrderId};
  }

  private async readPaymentStatus(restaurantId: string, paymentId: string) {
    let payment = await this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.paymentTransaction.findFirst({ where: { id: paymentId, restaurantId }, include: { order: true } })
    );
    if (!payment) throw new NotFoundException('Payment not found');
    const current = payment;
    const qrId = (current.providerResponse as { qr?: { id?: string } } | null)?.qr?.id;
    // Give Razorpay's webhook a short head start: a confirmed payment then reaches the kiosk with no extra lookup.
    const webhookGraceOver = Date.now() - current.createdAt.getTime() > STATUS_WEBHOOK_GRACE_MS;
    const linkId = (current.providerResponse as { linkId?: string } | null)?.linkId;
    const checkoutOrderId = (current.providerResponse as { checkoutOrderId?: string } | null)?.checkoutOrderId;
    if (current.order?.source === 'QR' && checkoutOrderId && webhookGraceOver && !PAID_STATUSES.includes(current.status)) {
      const captured = (await this.razorpay.fetchCheckoutPayments(checkoutOrderId)).find(p => p.order_id === checkoutOrderId && p.amount === current.amount && p.currency === current.currency && p.status === 'captured');
      if (captured) {
        await this.settleRazorpayPayment(current, 'SUCCESS', captured.id, captured, null, false);
        payment = await this.prisma.runAsTenant(restaurantId, tx => tx.paymentTransaction.findFirstOrThrow({ where: { id: paymentId, restaurantId }, include: { order: true } }));
      }
    }
    if (current.order?.source === 'QR' && linkId && webhookGraceOver && !PAID_STATUSES.includes(current.status)) {
      const link = await this.razorpay.fetchPaymentLink(linkId);
      const captured = link.payments?.find(p => p.status === 'captured' && p.amount === current.amount);
      if (link.id === linkId && link.reference_id === current.providerOrderId && link.currency === current.currency && link.amount === current.amount && link.amount_paid === current.amount && link.status === 'paid' && captured) {
        await this.settleRazorpayPayment(current, 'SUCCESS', captured.payment_id, link, null, false);
        payment = await this.prisma.runAsTenant(restaurantId, tx => tx.paymentTransaction.findFirstOrThrow({ where: { id: paymentId, restaurantId }, include: { order: true } }));
      } else if (['cancelled', 'expired'].includes(link.status)) {
        payment = await this.prisma.runAsTenant(restaurantId, async tx => {
          await tx.paymentTransaction.updateMany({ where: { id: paymentId, status: { notIn: ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUND_PENDING', 'REFUNDED'] } }, data: { status: 'FAILED', failureReason: `Payment link ${link.status}` } });
          return tx.paymentTransaction.findFirstOrThrow({ where: { id: paymentId, restaurantId }, include: { order: true } });
        });
      }
    }
    if (current.provider === 'RAZORPAY' && qrId && webhookGraceOver && NON_TERMINAL_STATUSES.includes(current.status)) {
      const paid = (await this.razorpay.listQrPayments(qrId)).find((p) => p.status === 'captured' && p.amount === current.amount && p.currency === current.currency);
      if (paid) {
        this.logger.log(`event=reconciliation_settled paymentId=${paymentId} source=poll razorpayPaymentId=${paid.id}`);
        await this.settleRazorpayPayment(current, 'SUCCESS', paid.id, paid, null, false);
        payment = await this.prisma.runAsTenant(restaurantId, (tx) =>
          tx.paymentTransaction.findFirst({ where: { id: paymentId, restaurantId }, include: { order: true } })
        );
        if (!payment) throw new NotFoundException('Payment not found');
      }
    }
    this.logger.log(`event=payment_status_checked paymentId=${payment.id} status=${payment.status}`);
    return { paymentId: payment.id, orderId: payment.orderId, status: payment.status, amount: payment.amount, currency: payment.currency, orderStatus: payment.order.status };
  }

  async createRefund(restaurantId: string, paymentId: string, dto: CreateRefundDto, device: { id: string; type: string; actorId?: string }, actorType: 'TENANT' | 'PLATFORM' = 'TENANT') {
    const digest = dto.idempotencyKey ? createHash('sha256').update(JSON.stringify([restaurantId, paymentId, device.id, dto.idempotencyKey])).digest('hex') : null;
    const refundId = digest ? `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}` : randomUUID();
    // security-audit LOW-02: the status check, the remaining-balance
    // aggregate, and the refund insert used to be three separate
    // runAsTenant calls — three separate transactions — so two concurrent
    // refund requests could both read the same "remaining" balance before
    // either had inserted its row, and both pass the check. This is now one
    // transaction that takes a row lock on the PaymentTransaction first
    // (`FOR UPDATE`), so a second concurrent request blocks until the first
    // commits and then sees its refund in the aggregate.
    const { refund, providerOrderId, provider, providerPaymentId, replay } = await this.prisma.runAsTenant(restaurantId, async (tx) => {
      await lockSettlement(tx, restaurantId);
      const previous = await tx.refund.findFirst({ where: { id: refundId, restaurantId, paymentId } });
      if (previous) {
        if (previous.amount !== dto.amountPaise || previous.reason !== dto.reason) throw new ConflictException('Refund idempotency key was already used for a different request');
        return { refund: previous, providerOrderId: '', provider: '', providerPaymentId: null, replay: true };
      }
      const locked = await tx.$queryRaw<{ id: string; status: string; amount: number; providerOrderId: string; provider: string; providerPaymentId: string | null }[]>`
        SELECT id, status, amount, "providerOrderId", provider::text AS provider, "providerPaymentId" FROM "PaymentTransaction" WHERE id = ${paymentId} AND "restaurantId" = ${restaurantId} FOR UPDATE
      `;
      const payment = locked[0];
      if (!payment) throw new NotFoundException('Payment not found');

      if (payment.status !== 'SUCCESS' && payment.status !== 'PARTIALLY_REFUNDED') {
        throw new BadRequestException(`Cannot refund a payment in status ${payment.status}`);
      }

      // PENDING counts against the remaining balance too, not just SUCCESS — a
      // second refund request issued before the first's webhook lands must not
      // be approved against the same remaining balance.
      const committed = await tx.refund.aggregate({
        where: { paymentId: payment.id, status: { in: ['SUCCESS', 'PENDING'] } },
        _sum: { amount: true }
      });
      const alreadyCommitted = committed._sum.amount ?? 0;
      const remaining = payment.amount - alreadyCommitted;
      if (dto.amountPaise > remaining) {
        throw new BadRequestException(`Refund amount ${dto.amountPaise} exceeds remaining refundable amount ${remaining}`);
      }

      const created = await tx.refund.create({
        data: {
          id: refundId,
          paymentId: payment.id,
          restaurantId,
          amount: dto.amountPaise,
          reason: dto.reason,
          requestedBy: dto.requestedBy,
          status: 'PENDING'
        }
      });

      const paymentWithBatch = await tx.paymentTransaction.findUniqueOrThrow({ where: { id: paymentId }, select: { payoutId: true } });
      if (paymentWithBatch.payoutId) {
        const held = await tx.restaurantPayout.updateMany({ where: { id: paymentWithBatch.payoutId, status: { not: 'PAID' } },
          data: { status: 'ON_HOLD', holdReason: 'Refund requested after batching; reconciliation required' } });
        if (held.count) await this.audit.log({ actorType, actorId: device.id, restaurantId,
          action: 'PAYOUT_ON_HOLD', category: 'PAYMENTS', details: { payoutId: paymentWithBatch.payoutId, refundId: created.id, reason: 'REFUND_AFTER_BATCHING' } }, tx);
      }

      await this.audit.log(
        {
          actorType,
          actorId: device.id,
          restaurantId,
          action: 'REFUND_REQUESTED',
          category: 'PAYMENTS',
          details: { paymentId: payment.id, refundId: created.id, amountPaise: dto.amountPaise, requestedBy: dto.requestedBy, verifiedActorId: device.actorId, deviceType: device.type, reason: dto.reason }
        },
        tx
      );

      return { refund: created, providerOrderId: payment.providerOrderId, provider: payment.provider, providerPaymentId: payment.providerPaymentId, replay: false };
    });

    if (replay) return { refundId: refund.id, providerRefundId: refund.providerRefundId ?? '', status: refund.status === 'SUCCESS' ? 'processed' : refund.status.toLowerCase(), amount: refund.amount };

    const changedOrder = await this.prisma.runAsTenant(restaurantId, async (tx) => {
      await lockCanonicalPaymentOrder(tx, restaurantId, paymentId);
      await tx.refund.update({ where: { id: refund.id }, data: { status: 'SUCCESS', method: dto.method, processedAt: new Date() } });
      const done = await tx.refund.aggregate({ where: { paymentId, status: 'SUCCESS' }, _sum: { amount: true } });
      const refundedSoFar = done._sum.amount ?? 0;
      const payment = await tx.paymentTransaction.findUniqueOrThrow({ where: { id: paymentId } });
      await tx.paymentTransaction.update({ where: { id: paymentId }, data: { status: refundedSoFar >= payment.amount ? 'REFUNDED' : 'PARTIALLY_REFUNDED' } });
      return syncConfirmedPaymentLedger(tx, restaurantId, paymentId);
    });
    if (changedOrder) this.realtime.publish({ restaurantId, branchId: changedOrder.branchId, kind: "orders", seq: changedOrder.seq ?? undefined });
    return { refundId: refund.id, providerRefundId: '', status: 'processed', amount: dto.amountPaise };
  }

  async processRazorpayWebhook(rawBody: Buffer, signature: string | undefined, eventId?: string): Promise<void> {
    const signatureValid = Boolean(signature && this.razorpay.verifyWebhookSignature(rawBody, signature));
    const parsed = this.safeParseJson(rawBody);
    if (!signatureValid || parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const errorMessage = signatureValid ? 'Malformed webhook payload JSON' : 'Invalid or missing webhook signature';
      await this.prisma.runAsPlatform((tx) =>
        tx.webhookEvent.create({
          data: {
            provider: 'RAZORPAY',
            providerEventKey: `REJECTED:${randomUUID()}`,
            eventType: 'UNKNOWN',
            rawPayload: this.safeParseJson(rawBody) ?? { unparsable: true },
            signatureValid,
            processingStatus: 'FAILED',
            errorMessage
          }
        })
      );
      this.logger.warn(`event=webhook_received signatureValid=${signatureValid} rejected=true reason=${errorMessage}`);
      return;
    }

    const payload = parsed as Record<string, any>;
    const eventType: string = payload.event;
    this.logger.log(`event=webhook_received eventType=${eventType} eventId=${eventId ?? 'none'}`);
    if (eventType === 'refund.processed' || eventType === 'refund.failed') {
      await this.handleRazorpayRefundEvent(payload, eventType, eventId);
      return;
    }

    const paymentEntity = payload.payload?.payment?.entity;
    const linkEntity = payload.payload?.payment_link?.entity;
    const qrEntity = payload.payload?.qr_code?.entity;
    const paymentRef: string | undefined = linkEntity?.reference_id ?? paymentEntity?.notes?.payment_ref ?? qrEntity?.notes?.payment_ref;
    const razorpayPaymentId: string | undefined = paymentEntity?.id;
    // Razorpay's X-Razorpay-Event-Id is unique per event and repeats on every retry, so it is the deduplication key.
    const providerEventKey = eventId ? `event:${eventId}` : `${eventType}:${razorpayPaymentId ?? linkEntity?.id ?? qrEntity?.id ?? randomUUID()}`;

    const existing = await this.prisma.runAsPlatform((tx) =>
      tx.webhookEvent.findUnique({ where: { provider_providerEventKey: { provider: 'RAZORPAY', providerEventKey } } })
    );
    if (existing && existing.processingStatus !== 'FAILED') {
      await this.prisma.runAsPlatform((tx) =>
        tx.webhookEvent.update({ where: { id: existing.id }, data: { retryCount: { increment: 1 }, processingStatus: 'IGNORED_DUPLICATE' } })
      );
      return;
    }
    let webhookEvent;
    if (existing) {
      webhookEvent = await this.prisma.runAsPlatform((tx) =>
        tx.webhookEvent.update({
          where: { id: existing.id },
          data: { rawPayload: payload, signatureValid: true, processingStatus: 'VERIFIED', errorMessage: null, retryCount: { increment: 1 } }
        })
      );
    } else {
      try {
        webhookEvent = await this.prisma.runAsPlatform((tx) =>
          tx.webhookEvent.create({ data: { provider: 'RAZORPAY', providerEventKey, eventType, rawPayload: payload, signatureValid: true, processingStatus: 'VERIFIED' } })
        );
      } catch (err) {
        // Razorpay can and does deliver the same event in parallel, not just as a later retry — a
        // concurrent request already won the create (P2002 on provider_providerEventKey) between
        // this request's own findUnique above and this create. Treat it exactly like the `existing`
        // branch above rather than surfacing a 500 that would just earn an unnecessary extra retry.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          await this.prisma.runAsPlatform((tx) =>
            tx.webhookEvent.updateMany({ where: { provider: 'RAZORPAY', providerEventKey }, data: { retryCount: { increment: 1 }, processingStatus: 'IGNORED_DUPLICATE' } })
          );
          return;
        }
        throw err;
      }
    }

    const newStatus = RAZORPAY_EVENT_STATUS[eventType];
    if (!newStatus) {
      await this.markWebhookProcessed(webhookEvent.id, eventType);
      return;
    }
    const standardOrderId = typeof paymentEntity?.order_id === 'string' && /^order_[A-Za-z0-9]+$/.test(paymentEntity.order_id) ? paymentEntity.order_id : undefined;
    if (!paymentRef && !standardOrderId) {
      await this.markWebhookFailed(webhookEvent.id, 'Missing payment reference in webhook', eventType);
      return;
    }

    const payment = await this.prisma.runAsPlatform((tx) =>
      paymentRef
        ? tx.paymentTransaction.findUnique({ where: { provider_providerOrderId: { provider: 'RAZORPAY', providerOrderId: paymentRef } }, include: { order: true } })
        : tx.paymentTransaction.findFirst({ where: { provider: 'RAZORPAY', providerResponse: { path: ['checkoutOrderId'], equals: standardOrderId! }, order: { source: 'QR' } }, include: { order: true } })
    );
    if (!payment) {
      await this.markWebhookFailed(webhookEvent.id, 'No matching payment transaction found', eventType);
      return;
    }
    await this.prisma.runAsPlatform((tx) => tx.webhookEvent.update({ where: { id: webhookEvent.id }, data: { restaurantId: payment.restaurantId } }));

    const checkoutOrderId = (payment.providerResponse as { checkoutOrderId?: string } | null)?.checkoutOrderId;
    if (checkoutOrderId && paymentEntity?.order_id !== checkoutOrderId) {
      await this.markWebhookFailed(webhookEvent.id, 'Checkout order mismatch', eventType);
      return;
    }
    if (newStatus === 'SUCCESS') {
      // qr_code.credited carries its own amount/currency on the qr_code entity — unlike
      // payment.captured/payment_link.paid, it isn't guaranteed to arrive with a sibling
      // payment.entity, so this chain must not depend on one to validate a QR payment correctly.
      const amount = paymentEntity?.amount ?? linkEntity?.amount ?? qrEntity?.amount;
      const currency = paymentEntity?.currency ?? linkEntity?.currency ?? qrEntity?.currency;
      if (amount !== payment.amount || currency !== payment.currency) {
        await this.markWebhookFailed(webhookEvent.id, `Amount/currency mismatch: expected ${payment.amount} ${payment.currency}, got ${amount} ${currency}`, eventType);
        return;
      }
    }

    if (['SUCCESS', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(payment.status)) {
      if (payment.status === 'SUCCESS') {
        const err = await this.ingestWhatsAppOrderIfNeeded(payment);
        if (err) {
          await this.markWebhookFailed(webhookEvent.id, err, eventType);
          return;
        }
      }
      await this.markWebhookProcessed(webhookEvent.id, eventType);
      return;
    }

    const err = await this.settleRazorpayPayment(
      payment,
      newStatus,
      razorpayPaymentId,
      payload,
      paymentEntity?.error_description ?? (newStatus === 'FAILED' ? linkEntity?.status ?? null : null),
      true
    );
    if (err) {
      await this.markWebhookFailed(webhookEvent.id, err, eventType);
      return;
    }
    await this.markWebhookProcessed(webhookEvent.id, eventType);
  }

  /** A refund that Razorpay confirms or rejects: updates the Refund row and the payment's refunded state. */
  private async handleRazorpayRefundEvent(payload: Record<string, any>, eventType: string, eventId?: string): Promise<void> {
    const refundEntity = payload.payload?.refund?.entity;
    const providerRefundId: string | undefined = refundEntity?.id;
    const providerEventKey = eventId ? `event:${eventId}` : `${eventType}:${providerRefundId ?? randomUUID()}`;
    const existing = await this.prisma.runAsPlatform((tx) =>
      tx.webhookEvent.findUnique({ where: { provider_providerEventKey: { provider: 'RAZORPAY', providerEventKey } } })
    );
    if (existing && existing.processingStatus !== 'FAILED') {
      await this.prisma.runAsPlatform((tx) =>
        tx.webhookEvent.update({ where: { id: existing.id }, data: { retryCount: { increment: 1 }, processingStatus: 'IGNORED_DUPLICATE' } })
      );
      return;
    }
    const webhookEvent = existing
      ? await this.prisma.runAsPlatform((tx) =>
          tx.webhookEvent.update({ where: { id: existing.id }, data: { rawPayload: payload, signatureValid: true, processingStatus: 'VERIFIED', errorMessage: null } })
        )
      : await this.prisma.runAsPlatform((tx) =>
          tx.webhookEvent.create({ data: { provider: 'RAZORPAY', providerEventKey, eventType, rawPayload: payload, signatureValid: true, processingStatus: 'VERIFIED' } })
        );

    const refund = providerRefundId
      ? await this.prisma.runAsPlatform((tx) => tx.refund.findFirst({ where: { providerRefundId }, include: { payment: true } }))
      : null;
    if (!refund) {
      await this.markWebhookFailed(webhookEvent.id, `No Refund found for ${providerRefundId ?? 'missing id'}`, eventType);
      return;
    }
    await this.prisma.runAsPlatform((tx) => tx.webhookEvent.update({ where: { id: webhookEvent.id }, data: { restaurantId: refund.restaurantId } }));
    if (refundEntity?.amount !== refund.amount) {
      await this.markWebhookFailed(webhookEvent.id, `Refund amount mismatch: expected ${refund.amount}, got ${refundEntity?.amount}`, eventType);
      return;
    }

    const refundStatus = eventType === 'refund.processed' ? 'SUCCESS' : 'FAILED';
    const changedOrder = await this.prisma.runAsTenant(refund.restaurantId, async (tx) => {
      await lockCanonicalPaymentOrder(tx, refund.restaurantId, refund.paymentId);
      await tx.refund.update({ where: { id: refund.id }, data: { status: refundStatus } });
      const done = await tx.refund.aggregate({ where: { paymentId: refund.paymentId, status: 'SUCCESS' }, _sum: { amount: true } });
      const pending = await tx.refund.count({ where: { paymentId: refund.paymentId, status: 'PENDING' } });
      const refundedSoFar = done._sum.amount ?? 0;
      const nextStatus = pending > 0 ? 'REFUND_PENDING' : refundedSoFar >= refund.payment.amount ? 'REFUNDED' : refundedSoFar > 0 ? 'PARTIALLY_REFUNDED' : 'SUCCESS';
      await tx.paymentTransaction.update({ where: { id: refund.paymentId }, data: { status: nextStatus } });
      await tx.order.update({ where: { id: refund.payment.orderId }, data: { status: nextStatus === 'REFUNDED' ? 'REFUNDED' : 'PAID' } });
      return syncConfirmedPaymentLedger(tx, refund.restaurantId, refund.paymentId);
    });
    if (changedOrder) this.realtime.publish({ restaurantId: refund.restaurantId, branchId: changedOrder.branchId, kind: "orders", seq: changedOrder.seq ?? undefined });
    await this.markWebhookProcessed(webhookEvent.id, eventType);
  }

  /** Records a Razorpay outcome on the payment and its order. Returns an error message when the WhatsApp order could not be created. */
  private async settleRazorpayPayment(
    payment: {
      id: string;
      restaurantId: string;
      orderId: string;
      amount: number;
      currency: string;
      providerOrderId: string;
      order: { externalOrderId: string; source: string; branchId: string | null; orderType: string | null; tableLabel: string | null; customerName: string | null; customerPhone: string | null; items: Prisma.JsonValue; subtotal: number; taxAmount: number; totalAmount: number } | null;
    },
    newStatus: 'SUCCESS' | 'FAILED',
    razorpayPaymentId: string | undefined,
    providerResponse: unknown,
    failureReason: string | null,
    fromWebhook: boolean
  ): Promise<string | null> {
    const settled = await this.prisma.runAsTenant(payment.restaurantId, async (tx) => {
      await lockCanonicalPaymentOrder(tx, payment.restaurantId, payment.id);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'payment-settle:' + payment.id}))`;
      const fresh = await tx.paymentTransaction.findUniqueOrThrow({ where: { id: payment.id } });
      if (PAID_STATUSES.includes(fresh.status)) return newStatus === 'SUCCESS';
      await tx.paymentTransaction.update({
        where: { id: payment.id },
        data: {
          status: newStatus,
          providerPaymentId: razorpayPaymentId,
          // `fresh` (fetched just above, same transaction, no write in between) already has this
          // row's current providerResponse -- re-fetching it here was a dead duplicate query.
          providerResponse: payment.order?.source === 'QR'
            ? { ...(fresh.providerResponse as Record<string, unknown> ?? {}), settlement: providerResponse } as Prisma.InputJsonValue
            : providerResponse as Prisma.InputJsonValue,
          failureReason: newStatus === 'SUCCESS' ? null : failureReason,
          paidAt: newStatus === 'SUCCESS' ? new Date() : null
        }
      });
      await tx.order.update({ where: { id: payment.orderId }, data: { status: newStatus === 'SUCCESS' ? 'PAID' : 'PAYMENT_FAILED' } });
      if (newStatus === 'SUCCESS') await syncConfirmedPaymentLedger(tx, payment.restaurantId, payment.id);
      await tx.restaurantPaymentConnection.updateMany({
        where: { restaurantId: payment.restaurantId },
        data: {
          ...(fromWebhook ? { lastWebhookAt: new Date() } : {}),
          ...(newStatus === 'SUCCESS' ? { lastPaymentAt: new Date() } : {})
        }
      });
      return true;
    });

    if (!settled) return null;

    const source = fromWebhook ? 'webhook' : 'reconciliation';
    if (newStatus === 'SUCCESS') {
      this.logger.log(`event=payment_verified paymentId=${payment.id} source=${source} razorpayPaymentId=${razorpayPaymentId ?? 'unknown'}`);
      this.logger.log(`event=order_marked_paid orderId=${payment.orderId} paymentId=${payment.id}`);
    } else {
      this.logger.warn(`event=payment_failed paymentId=${payment.id} source=${source} reason=${failureReason ?? 'unknown'}`);
    }

    if (newStatus !== 'SUCCESS') return null;
    return this.ingestWhatsAppOrderIfNeeded(payment);
  }

  /**
   * Makes a paid WhatsApp order appear on POS/KDS — and only a paid one: this is the single
   * place that call happens, reached only from a payment already confirmed SUCCESS by Razorpay
   * (fresh, or on a retried delivery — see the two call sites above). A restaurant-side order
   * created at checkout time instead would mean the kitchen sees an order before anyone has
   * actually paid for it, which is the one thing the user building this connector explicitly
   * required never happen. Returns an error message string on failure (never throws), so a
   * WebhookEvent can record the reason `markWebhookFailed` needs.
   */
  private async ingestWhatsAppOrderIfNeeded(payment: {
    id: string;
    restaurantId: string;
    orderId: string;
    order: {
      externalOrderId: string;
      source: string;
      branchId: string | null;
      orderType: string | null;
      tableLabel: string | null;
      customerName: string | null;
      customerPhone: string | null;
      items: Prisma.JsonValue;
      subtotal: number;
      taxAmount: number;
      totalAmount: number;
    } | null;
  }): Promise<string | null> {
    const order = payment.order;
    if (!order) return null;
    if (order.source === 'QR') {
      try { await this.orderSync.confirmPaidQrOrder(payment.restaurantId, order.externalOrderId, payment.id); return null; }
      catch (error) { return error instanceof Error ? error.message : 'QR kitchen admission failed'; }
    }
    if (order.source !== 'WHATSAPP') return null;

    try {
      const [restaurant, connection] = await Promise.all([
        this.prisma.runAsPlatform((tx) => tx.restaurant.findUnique({ where: { id: payment.restaurantId }, select: { timezone: true } })),
        this.prisma.runAsTenant(payment.restaurantId, (tx) => tx.whatsAppChannelConnection.findUnique({ where: { restaurantId: payment.restaurantId }, select: { autoAccept: true } }))
      ]);
      const timezone = restaurant?.timezone ?? 'Asia/Kolkata';
      const businessDate = businessDateIn(timezone);

      const result = await this.orderSync.ingestServerOrder({
        restaurantId: payment.restaurantId,
        branchId: order.branchId,
        externalOrderId: order.externalOrderId,
        source: 'WHATSAPP',
        publicOrderId: newPublicOrderId(),
        orderType: order.orderType ?? 'TAKEAWAY',
        status: connection?.autoAccept ? 'PREPARING' : 'NEW',
        tableId: null,
        tableLabel: order.tableLabel,
        items: order.items as unknown[],
        subtotal: order.subtotal,
        taxAmount: order.taxAmount,
        discountAmount: 0,
        totalAmount: order.totalAmount,
        notes: null,
        // The whole reason this method only ever runs from a confirmed-SUCCESS payment.
        paymentStatus: 'SUCCESS',
        paymentMethod: 'RAZORPAY',
        meta: {
          sourceType: 'WHATSAPP',
          customerName: order.customerName,
          customerPhone: order.customerPhone,
          paymentTransactionId: payment.id,
          cgstPaise: Math.round(order.taxAmount / 2),
          sgstPaise: order.taxAmount - Math.round(order.taxAmount / 2)
        },
        beforeCreate: order.branchId
          ? async (tx) => {
              const rows = await tx.$queryRaw<Array<{ next: number }>>`
                INSERT INTO "NumberSequence" ("restaurantId", "scope", "kind", "businessDate", "next")
                VALUES (${payment.restaurantId}, ${order.branchId}, 'WHATSAPP', ${businessDate}, 2)
                ON CONFLICT ("restaurantId", "scope", "kind", "businessDate") DO UPDATE SET "next" = "NumberSequence"."next" + 1
                RETURNING "next"`;
              const number = `WA-${Number(rows[0].next) - 1}`;
              return { tokenNumber: number, orderNumber: number };
            }
          : undefined
      });

      // Only on a genuinely fresh ingestion, matching ingestServerOrder's own "only publish
      // after commit if not a duplicate" rule — a redelivered webhook whose ingestion had
      // already succeeded once must not send product/whatsapp a second order.confirmed for
      // the same order. paymentId is the correlator: it's the same id checkout()'s response
      // already gave product/whatsapp (JamanvaarFulfillmentSink stores it on
      // Engagement.gateway_metadata.jamanvaar_payment_id), so no new kiosk-side field is
      // needed to let product/whatsapp find its own record for this order.
      if (!result.duplicate) {
        // Isolated from the catch below on purpose: KDS ingestion (the part that matters
        // for the "order reaches the kitchen only after payment" guarantee) already
        // committed successfully by this point. enqueue() itself already durably records
        // the delivery and retries on its own — a failure here is a bug worth logging, not
        // a reason to make markWebhookFailed retry a webhook whose real job is done.
        try {
          await this.whatsappOutbound.enqueue(payment.restaurantId, 'order.confirmed', {
            paymentId: payment.id,
            orderId: payment.orderId,
            publicOrderId: result.order.publicOrderId,
            status: result.order.status
          });
        } catch {
          // enqueue() only ever throws from the initial row-insert (its own delivery
          // attempt already swallows and records failures) — nothing more to do here.
        }
      }
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : 'Unknown error ingesting WhatsApp order into POS/KDS';
    }
  }

  private async markWebhookProcessed(id: string, eventType?: string): Promise<void> {
    await this.prisma.runAsPlatform((tx) => tx.webhookEvent.update({ where: { id }, data: { processingStatus: 'PROCESSED', processedAt: new Date() } }));
    this.logger.log(`event=webhook_processed webhookEventId=${id} eventType=${eventType ?? 'unknown'}`);
  }

  private async markWebhookFailed(id: string, errorMessage: string, eventType?: string): Promise<void> {
    await this.prisma.runAsPlatform((tx) => tx.webhookEvent.update({ where: { id }, data: { processingStatus: 'FAILED', errorMessage, processedAt: new Date() } }));
    this.logger.warn(`event=webhook_failed webhookEventId=${id} eventType=${eventType ?? 'unknown'} reason=${errorMessage}`);
  }

  /** Returns the parsed JSON value, or `null` if `rawBody` isn't valid JSON — callers that
   *  need a fallback payload for storage (rather than a failure signal) should use `?? { unparsable: true }`. */
  private safeParseJson(rawBody: Buffer): Prisma.InputJsonValue | null {
    try {
      return JSON.parse(rawBody.toString('utf8'));
    } catch {
      return null;
    }
  }
}
