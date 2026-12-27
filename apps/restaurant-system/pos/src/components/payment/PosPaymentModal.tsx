import { cashierSettings } from '../../cashierSpeed';
import { PosLoyaltyRewards } from '../customers/PosLoyaltyRewards';
import React, { useState, useMemo, useEffect, useRef } from 'react';
import { usePosStore, isManagerOrAboveRole } from '../../store/posStore';
import { CustomerAccount, PaymentMethod, PaymentSplit } from '@jamanvaar/types';
import { AuditRepository, CustomerCreditRepository, CustomerRepository, OrderRepository, ShiftRepository, db, hasKitchenWorkPending } from '@jamanvaar/database';
import { formatINR, generateUUID } from '@jamanvaar/utils';
import { sound, useDialogFocus, useConfirm } from '@jamanvaar/ui';
import { useStaffLanguage } from '@jamanvaar/ui';
import { PosSplitByGuestModal, type GuestSplitPlan } from './PosSplitByGuestModal';
import { X, Banknote, QrCode, CreditCard, Wallet, Building2, AlertCircle, Trash2, Check, Split, Tag, Search, Users } from 'lucide-react';

type PaymentChannel = 'CASH' | 'UPI' | 'CARD' | 'WALLET' | 'HOUSE_ACCOUNT';

interface ChannelConfig {
  id: PaymentChannel;
  label: string;
  sublabel: string;
  icon: React.ElementType;
  keyNumber: string;
}

const CHANNELS: ChannelConfig[] = [
  {
    id: 'CASH',
    label: 'Cash',
    sublabel: 'Cash at Counter',
    icon: Banknote,
    keyNumber: '1'
  },
  {
    id: 'UPI',
    label: 'UPI / QR',
    sublabel: 'UPI / Bharat QR',
    icon: QrCode,
    keyNumber: '2'
  },
  {
    id: 'CARD',
    label: 'Card',
    sublabel: 'Credit / Debit Card',
    icon: CreditCard,
    keyNumber: '3'
  },
  {
    id: 'WALLET',
    label: 'Digital Wallet',
    sublabel: 'Paytm / PhonePe / Other',
    icon: Wallet,
    keyNumber: '4'
  },
  {
    id: 'HOUSE_ACCOUNT',
    label: 'House Account',
    sublabel: 'Customer Credit / Ledger',
    icon: Building2,
    keyNumber: '5'
  }
];

export const PosPaymentModal: React.FC = () => {
  const { t: tr } = useStaffLanguage();
  const {t:staffText} = useStaffLanguage();
  const enabledChannels = CHANNELS.filter(ch => cashierSettings().paymentMethods.includes(ch.id));
  const {
    isPaymentOpen,
    setIsPaymentOpen,
    cart,
    selectedTable,
    runningOrderId,
    cartOrderBaseline,
    checkConcurrentEdit,
    loadOrderForSettlement,
    selectedCustomer,
    setSelectedCustomer,
    isDiscountModalOpen,
    setIsDiscountModalOpen,
    removeDiscount,
    currentUser,
    requestManagerOverride,
    setActiveTab
  } = usePosStore();
  const { notify, confirmDialog: concurrencyDialog } = useConfirm();

  const runningPaymentOrder = runningOrderId ? OrderRepository.getOrderById(runningOrderId) : null;
  const collectedPaise = runningPaymentOrder?.paymentAllocationSummary?.collectedPaise ?? 0;
  const totalPayable = runningPaymentOrder?.paymentAllocationSummary ? runningPaymentOrder.paymentAllocationSummary.outstandingPaise / 100 : Number(cart?.totalPayable) || 0;
  const itemsCount = cart?.items?.length || 0;
  // Paying does not finish the food: say so before the money is taken.
  const kitchenStillWorking = !!runningPaymentOrder && hasKitchenWorkPending(runningPaymentOrder, db.kots);

  // Is Split Mode active?
  const [isSplitMode, setIsSplitMode] = useState(false);

  // Split by guest or seat: the shares chosen in the guest split screen, while they are in force.
  const [isGuestSplitOpen, setIsGuestSplitOpen] = useState(false);
  const [guestPlan, setGuestPlan] = useState<GuestSplitPlan | null>(null);

  // Active channel selected for direct keypad/focus
  const [activeChannel, setActiveChannel] = useState<PaymentChannel>('CASH');

  // For Split Mode: Primary & Secondary Channels
  const [splitPrimaryChannel, setSplitPrimaryChannel] = useState<PaymentChannel>('CASH');
  const [splitSecondaryChannel, setSplitSecondaryChannel] = useState<PaymentChannel>('UPI');

  // Allocation per channel
  const [allocations, setAllocations] = useState<Record<PaymentChannel, number>>({
    CASH: totalPayable,
    UPI: 0,
    CARD: 0,
    WALLET: 0,
    HOUSE_ACCOUNT: 0
  });

  // Cash-specific tendering (Customer note given)
  const [cashReceivedInput, setCashReceivedInput] = useState<string>(
    totalPayable > 0 ? totalPayable.toString() : ''
  );

  // Manual payment verification flags
  const [upiConfirmed, setUpiConfirmed] = useState(false);
  const [manualReference,setManualReference] = useState('');
  useEffect(() => {if (isPaymentOpen) setManualReference('');},[isPaymentOpen]);
  const [cardConfirmed, setCardConfirmed] = useState(false);

  const [errorMessage, setErrorMessage] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  // Ref guard: a rapid double-click/double-Enter can fire handleSettle a
  // second time before React commits the isProcessing state update, which
  // would otherwise settle the same bill twice.
  const settlingRef = useRef(false);
  // House Account: the customer is picked (or added) right here.
  const [customerQuery, setCustomerQuery] = useState('');
  const [newCustomerName, setNewCustomerName] = useState('');
  const closePayment = () => { if (!settlingRef.current) setIsPaymentOpen(false); };
  const { cardRef } = useDialogFocus<HTMLDivElement>(isPaymentOpen, closePayment);

  // The modal component stays mounted while closed (it just renders null), so
  // its state survives between bills. Without this, `isProcessing` stayed true
  // after the first settlement (button stuck on "Processing Settlement...") and
  // UPI/Card "verified" flags carried over to the next bill.
  useEffect(() => {
    if (isPaymentOpen) {
      settlingRef.current = false;
      setIsProcessing(false);
      setUpiConfirmed(false);
      setCardConfirmed(false);
      setErrorMessage('');
      setIsSplitMode(false);
      setGuestPlan(null);
      setIsGuestSplitOpen(false);
      setActiveChannel(enabledChannels[0]?.id ?? 'CASH');
      setCustomerQuery('');
      setNewCustomerName('');
    }
  }, [isPaymentOpen]);

  // A confirmation belongs to one specific amount - changing what is due on
  // UPI or Card means the cashier must confirm again.
  useEffect(() => {
    setUpiConfirmed(false);
  }, [allocations.UPI]);
  useEffect(() => {
    setCardConfirmed(false);
  }, [allocations.CARD]);

  // Initialize or synchronize on modal open & payable change
  useEffect(() => {
    if (isPaymentOpen) {
      const payable = totalPayable;
      if (!isSplitMode) {
        setAllocations({
          CASH: 0,
          UPI: 0,
          CARD: 0,
          WALLET: 0,
          HOUSE_ACCOUNT: 0,
          [activeChannel]: payable
        });
        if (activeChannel === 'CASH') {
          setCashReceivedInput(payable > 0 ? payable.toString() : '');
        }
      }
    }
  }, [isPaymentOpen, totalPayable, isSplitMode, activeChannel]);

  // Derived Calculations
  const totalAllocated = useMemo(() => {
    return Object.values(allocations).reduce((sum, val) => sum + (Number(val) || 0), 0);
  }, [allocations]);

  const remainingDue = Number((totalPayable - totalAllocated).toFixed(2));
  const isFullyAllocated = totalAllocated === totalPayable && totalPayable >= 0 && itemsCount > 0;
  const isOverAllocated = totalAllocated > totalPayable;
  const isUnderAllocated = totalAllocated < totalPayable;

  // "Mark UPI Paid"/"Mark Card Paid" used to be purely decorative — a
  // cashier could hit Confirm & Settle without ever tapping them. Now any
  // channel actually allocated money must be confirmed before settlement.
  const upiPortion = Number(allocations.UPI) || 0;
  const cardPortion = Number(allocations.CARD) || 0;
  // POS audit Phase 2 #2: the reference field was labelled "(optional)" and, left blank,
  // silently recorded a system-generated txnRef as if it were the bank/terminal's own
  // reference -- proving nothing actually happened at the terminal. Required now, same as the
  // Mark Paid checkbox above it, whenever UPI or card actually has money allocated.
  const hasManualReference = manualReference.trim().length > 0;
  const isReadyToSettle =
    isFullyAllocated &&
    (upiPortion === 0 || upiConfirmed) &&
    (cardPortion === 0 || cardConfirmed) &&
    ((upiPortion === 0 && cardPortion === 0) || hasManualReference);

  // Cash change calculation
  const cashPortion = Number(allocations.CASH) || 0;
  const parsedCashReceived = parseFloat(cashReceivedInput);
  const cashReceived = !isNaN(parsedCashReceived) ? parsedCashReceived : cashPortion;
  const changeDue = Math.max(0, Number((cashReceived - cashPortion).toFixed(2)));

  // Single Pay: Select payment method and assign 100% of the bill
  const handleSelectSingleMethod = (channel: PaymentChannel) => {
    if (!enabledChannels.some(ch => ch.id === channel)) return;
    setGuestPlan(null);
    setIsSplitMode(false);
    setActiveChannel(channel);
    setAllocations({
      CASH: channel === 'CASH' ? totalPayable : 0,
      UPI: channel === 'UPI' ? totalPayable : 0,
      CARD: channel === 'CARD' ? totalPayable : 0,
      WALLET: channel === 'WALLET' ? totalPayable : 0,
      HOUSE_ACCOUNT: channel === 'HOUSE_ACCOUNT' ? totalPayable : 0
    });
    if (channel === 'CASH') {
      setCashReceivedInput(totalPayable.toString());
    }
    setErrorMessage('');
  };

  // Switch to Split Payment Card
  const handleSelectSplitModeCard = () => {
    if (enabledChannels.length < 2) return;
    setGuestPlan(null);
    setIsSplitMode(true);
    // Start with two enabled tender channels
    const half = Math.floor(totalPayable / 2);
    const rem = Number((totalPayable - half).toFixed(2));
    setAllocations({
      CASH: 0, UPI: 0, CARD: 0, WALLET: 0, HOUSE_ACCOUNT: 0,
      [enabledChannels[0].id]: half, [enabledChannels[1].id]: rem
    });
    setSplitPrimaryChannel(enabledChannels[0].id);
    setSplitSecondaryChannel(enabledChannels[1].id);
    setCashReceivedInput(half.toString());
    setActiveChannel(enabledChannels[0]?.id ?? 'CASH');
    setErrorMessage('');
  };

  // Auto-Remaining Split Logic: When cashier enters an amount for Primary Method in Split Mode
  const handlePrimarySplitAmountChange = (val: string | number) => {
    const primaryAmt = Math.max(0, Math.min(totalPayable, Number(val) || 0));
    const secondaryAmt = Number((totalPayable - primaryAmt).toFixed(2));

    setAllocations({
      CASH: 0,
      UPI: 0,
      CARD: 0,
      WALLET: 0,
      HOUSE_ACCOUNT: 0,
      [splitPrimaryChannel]: primaryAmt,
      [splitSecondaryChannel]: secondaryAmt
    });

    if (splitPrimaryChannel === 'CASH') {
      setCashReceivedInput(primaryAmt.toString());
    }
  };

  // When cashier enters an amount for Secondary Method in Split Mode
  const handleSecondarySplitAmountChange = (val: string | number) => {
    const secondaryAmt = Math.max(0, Math.min(totalPayable, Number(val) || 0));
    const primaryAmt = Number((totalPayable - secondaryAmt).toFixed(2));

    setAllocations({
      CASH: 0,
      UPI: 0,
      CARD: 0,
      WALLET: 0,
      HOUSE_ACCOUNT: 0,
      [splitPrimaryChannel]: primaryAmt,
      [splitSecondaryChannel]: secondaryAmt
    });

    if (splitPrimaryChannel === 'CASH') {
      setCashReceivedInput(primaryAmt.toString());
    }
  };

  // Direct editing of any channel amount (with auto-routing remainder if lower than total)
  const handleDirectChannelAmountChange = (channel: PaymentChannel, val: string | number) => {
    const num = Math.max(0, parseFloat(val.toString()) || 0);

    // If entering an amount smaller than total on a single channel, automatically switch to split with
    // an enabled secondary channel. F20: this used to hardcode UPI (or Cash) as the secondary regardless
    // of whether the branch actually has it enabled — a cash-only branch would silently invent a UPI
    // allocation that later failed settlement validation with no clear reason shown at the point of entry.
    const secondary = enabledChannels.find((ch) => ch.id !== channel)?.id;
    if (num < totalPayable && !isSplitMode && secondary) {
      setIsSplitMode(true);
      setSplitPrimaryChannel(channel);
      setSplitSecondaryChannel(secondary);
      const remainder = Number((totalPayable - num).toFixed(2));

      setAllocations({
        CASH: 0,
        UPI: 0,
        CARD: 0,
        WALLET: 0,
        HOUSE_ACCOUNT: 0,
        [channel]: num,
        [secondary]: remainder
      });

      if (channel === 'CASH') {
        setCashReceivedInput(num.toString());
      }
      return;
    }

    // Otherwise standard update
    setAllocations((prev) => {
      const next = { ...prev, [channel]: num };
      if (channel === 'CASH' && num <= cashReceived) {
        // keep cash received
      } else if (channel === 'CASH') {
        setCashReceivedInput(num.toString());
      }
      return next;
    });
  };

  // Quick 50/50 Split Shortcut
  const handleSplit5050 = () => {
    setGuestPlan(null);
    const half = Math.floor(totalPayable / 2);
    const rem = Number((totalPayable - half).toFixed(2));
    setAllocations({
      CASH: 0,
      UPI: 0,
      CARD: 0,
      WALLET: 0,
      HOUSE_ACCOUNT: 0,
      [splitPrimaryChannel]: half,
      [splitSecondaryChannel]: rem
    });
    if (splitPrimaryChannel === 'CASH') {
      setCashReceivedInput(half.toString());
    }
  };

  const guestSplitLines = (cart?.items ?? []).map((ci) => ({ id: ci.cartItemId, name: ci.item.name, quantity: ci.quantity, amount: Number(ci.itemTotal) || 0, seat: ci.seat }));
  const guestSplitBill = {
    discountAmount: Number(cart?.discountAmount) || 0,
    taxAmount: Number(cart?.taxAmount) || 0,
    serviceChargeAmount: Number(cart?.serviceChargeAmount) || 0,
    tipAmount: Number(cart?.tipAmount) || 0,
    totalAmount: totalPayable
  };

  // The guests' shares become the bill's tenders: each way of paying gets the sum of the guests who chose it.
  const applyGuestPlan = (plan: GuestSplitPlan) => {
    setGuestPlan(plan);
    setIsSplitMode(true);
    setAllocations({ CASH: plan.amounts.CASH, UPI: plan.amounts.UPI, CARD: plan.amounts.CARD, WALLET: 0, HOUSE_ACCOUNT: 0 });
    setCashReceivedInput(plan.amounts.CASH > 0 ? String(plan.amounts.CASH) : '');
    setErrorMessage('');
    setIsGuestSplitOpen(false);
    AuditRepository.log({
      action: 'BILL_SPLIT_BY_GUEST',
      category: 'ORDER',
      details: `Bill of ${formatINR(totalPayable)} split between ${plan.guests.length} guests: ${plan.guests.map((g) => `${g.label} ${formatINR(g.total)} (${g.method})`).join(', ')}`,
      username: currentUser?.fullName || 'Cashier'
    });
  };

  // Keyboard Shortcuts Listener
  useEffect(() => {
    if (!isPaymentOpen || isDiscountModalOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const isInput = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA';

      if (e.key === 'Escape') {
        e.preventDefault();
        setIsPaymentOpen(false);
      } else if (e.key === 'Enter' && !isInput && isReadyToSettle) {
        e.preventDefault();
        handleSettle();
      } else if (!isInput) {
        if (e.key === '1') handleSelectSingleMethod('CASH');
        if (e.key === '2') handleSelectSingleMethod('UPI');
        if (e.key === '3') handleSelectSingleMethod('CARD');
        if (e.key === '4') handleSelectSingleMethod('WALLET');
        if (e.key === '5') handleSelectSingleMethod('HOUSE_ACCOUNT');
        if (e.key.toLowerCase() === 's') handleSelectSplitModeCard();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isPaymentOpen, isReadyToSettle, isDiscountModalOpen]);

  // Settle and Confirm Payment
  const handleSettle = async () => {
    if (settlingRef.current) return;
    setErrorMessage('');

    // Simultaneous-edit protection: a second device may have changed this exact bill since it was
    // opened here (another cashier, Captain adding items, a QR guest's own edit). Catching that
    // right before money is collected is the whole point of this check.
    const conflict = checkConcurrentEdit();
    if (!conflict.ok) {
      await notify({ title: tr('Bill changed elsewhere'), message: conflict.reason, confirmLabel: tr('Refresh now') });
      if (cartOrderBaseline) {
        const result = loadOrderForSettlement(cartOrderBaseline.orderId);
        if (!result.ok) await notify({ title: tr('Could not refresh'), message: result.reason });
      }
      return;
    }

    if (totalAllocated !== totalPayable) {
      if (isUnderAllocated) {
        setErrorMessage(`₹${remainingDue} still remaining to be allocated.`);
      } else {
        setErrorMessage(`Allocation exceeds bill total by ₹${Number((totalAllocated - totalPayable).toFixed(2))}.`);
      }
      return;
    }

    if (cashPortion > 0 && cashReceived < cashPortion) {
      setErrorMessage(`Cash received (₹${cashReceived}) is less than cash due (₹${cashPortion}).`);
      return;
    }

    // POS audit Phase 2 #1: this used to be a dismissible banner only -- nothing actually
    // stopped the settlement, so cash was recorded with no shift open (₹6,074 in testing).
    // Enforced here, at the real submission path, not only in the UI hint above.
    if (cashPortion > 0 && !ShiftRepository.getActiveShift()) {
      setErrorMessage('Open a cash shift before collecting cash — go to Shift & Cash.');
      return;
    }

    // POS audit Phase 2 #2: enforced here too, not only via the settle button's disabled
    // state -- a blank reference used to silently settle with a fabricated txnRef standing
    // in for it, proving nothing actually happened at the bank or card terminal.
    if ((upiPortion > 0 || cardPortion > 0) && !hasManualReference) {
      setErrorMessage('Enter the UPI transaction ID or card approval reference before settling.');
      return;
    }

    // Determine final payment method type
    const activeEntries = (Object.entries(allocations) as [PaymentChannel, number][]).filter(
      ([, amt]) => amt > 0
    );

    // B2-062: House Account defers real payment to a customer's own credit/ledger — settling it
    // with no customer attached recorded a real ₹0-cost "sale" with nothing anywhere to ever
    // reconcile it against (no customer, no ledger entry to be short), a clean way for a
    // cashier to pocket cash while the till and every report show the bill as settled. Requiring
    // a real, already-attached customer at minimum makes the sale traceable to a named party,
    // and a manager PIN (the same gate a high discount or a void needs) stops a cashier from
    // using it unsupervised — same treatment as HIGH_DISCOUNT in PosDiscountModal.tsx.
    if (activeEntries.some(([channel]) => !enabledChannels.some(ch => ch.id === channel))) { setErrorMessage('A selected payment method is disabled. Choose an enabled method.'); return; }
    const usesHouseAccount = activeEntries.some(([channel]) => channel === 'HOUSE_ACCOUNT');
    if (usesHouseAccount && !selectedCustomer) {
      setErrorMessage('House Account requires a customer — choose one from the list first.');
      return;
    }
    if (usesHouseAccount && selectedCustomer) {
      // C-04: respect the customer's credit limit (none set = no limit, exactly as before).
      const onAccount = activeEntries.filter(([channel]) => channel === 'HOUSE_ACCOUNT').reduce((sum, [, amt]) => sum + Number(amt), 0);
      const check = CustomerCreditRepository.canCharge(selectedCustomer.phone, onAccount);
      if (!check.ok) { setErrorMessage(check.reason ?? 'House Account is not available for this customer.'); return; }
    }

    let finalMethod: PaymentMethod = 'CASH';
    if (activeEntries.length > 1) {
      finalMethod = 'SPLIT';
    } else if (activeEntries.length === 1) {
      const single = activeEntries[0][0];
      finalMethod =
        single === 'CASH' ? 'CASH'
        : single === 'UPI' ? 'UPI_QR'
        : single === 'CARD' ? 'CARD'
        // B2-062: this used to fall through to 'WALLET' for HOUSE_ACCOUNT too (there was no
        // dedicated branch), recording a deferred-payment sale identically to a real digital
        // wallet payment — indistinguishable in every report. PaymentMethod already has 'CREDIT'
        // defined for exactly this and nothing was using it.
        : single === 'HOUSE_ACCOUNT' ? 'CREDIT'
        : 'WALLET';
    }

    const isManagerRole = isManagerOrAboveRole(currentUser);
    if (usesHouseAccount && !isManagerRole) {
      requestManagerOverride(
        'HOUSE_ACCOUNT_SETTLE',
        'House Account Settlement Approval',
        `Cashier ${currentUser?.fullName || 'this cashier'} is settling ₹${totalPayable} to ${selectedCustomer?.name || 'the attached customer'}'s House Account.`,
        () => performSettle(activeEntries, finalMethod)
      );
      return;
    }

    performSettle(activeEntries, finalMethod);
  };

  const performSettle = async (activeEntries: [PaymentChannel, number][], finalMethod: PaymentMethod) => {
    settlingRef.current = true;
    setIsProcessing(true);

    try {
      // A real random reference, not a clock-derived value — this is the
      // persisted transaction reference used for reconciliation, not just
      // display text, so it needs genuine uniqueness guarantees.
      const txnRef = `TXN-${generateUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`;
      const channelToSplit: Record<PaymentChannel, PaymentSplit['method']> = {
        CASH: 'CASH',
        UPI: 'UPI',
        CARD: 'CARD',
        WALLET: 'WALLET',
        HOUSE_ACCOUNT: 'HOUSE_ACCOUNT'
      };
      const splits: PaymentSplit[] = activeEntries.map(([channel, amt]) => ({
        method: channelToSplit[channel],
        amount: Number(amt)
      }));
      const actor = usePosStore.getState().currentUser?.fullName ?? 'Cashier';
      const res = await usePosStore.getState().completePaymentDurably(
        finalMethod,
        cashPortion > 0 ? cashReceived : undefined,
        txnRef,
        splits,
        // POS audit Phase 2 #2: reference is required (hasManualReference is checked above,
        // both for the settle button's disabled state and in handleSettle itself) -- never
        // falls back to the system-generated txnRef standing in for a real bank/terminal one.
        upiPortion > 0 || cardPortion > 0 ? { kind: 'CASHIER_CONFIRMED', actor, at: new Date().toISOString(), reference: manualReference.trim() } : undefined
      );

      if (!res) {
        sound.play('error');
        settlingRef.current = false;
        setIsProcessing(false);
        setErrorMessage('Failed to finalize settlement. Please try again.');
      } else {
        sound.play('payment');
      }
    } catch (err: any) {
      sound.play('error');
      settlingRef.current = false;
      setIsProcessing(false);
      setErrorMessage(err?.outcome === 'RECOVERY_REQUIRED'
        ? 'Saving could not be confirmed. Do not collect payment again. Keep this cart and payment choice, then retry to recover the original bill.'
        : err?.message || 'An error occurred during payment settlement.');
    }
  };

  if (!isPaymentOpen) return null;

  // An order that was already sent to the kitchen is saved: name it, instead of calling it new (BUG-154).
  const savedOrderId = runningOrderId || selectedTable?.currentOrderId || null;
  const savedOrder = savedOrderId ? OrderRepository.getOrderById(savedOrderId) : undefined;

  const houseAccountOpen = !isSplitMode && activeChannel === 'HOUSE_ACCOUNT';
  const query = customerQuery.trim().toLowerCase();
  const matchingCustomers = houseAccountOpen
    ? db.customerAccounts.filter((c) => !query || c.phone.includes(query) || (c.name || '').toLowerCase().includes(query)).slice(0, 50)
    : [];
  const credit = houseAccountOpen && selectedCustomer ? CustomerCreditRepository.getBalance(selectedCustomer.phone) : null;
  const chooseCustomer = (customer: CustomerAccount | null) => { setSelectedCustomer(customer); setCustomerQuery(''); setNewCustomerName(''); setErrorMessage(''); };
  // Same record the cart's "Attach Customer" creates: the typed mobile number plus a name.
  const canAddCustomer = /^\+?[\d\s-]{10,}$/.test(customerQuery.trim()) && !!newCustomerName.trim();
  const addCustomer = () => { if (canAddCustomer) chooseCustomer(CustomerRepository.getOrCreate(customerQuery.trim(), newCustomerName.trim())); };

  const channelLabel = (id: PaymentChannel) => tr(CHANNELS.find((c) => c.id === id)?.label ?? '');
  const methodRow = (active: boolean) =>
    `group relative w-full min-h-12 shrink-0 flex items-center gap-3 px-3 py-2 rounded-lg text-left text-sm font-semibold cursor-pointer transition-colors ${
      active ? 'bg-jaman-navy text-white' : 'text-slate-700 hover:bg-white hover:text-jaman-navy'
    }`;
  const amountInput = 'w-full h-14 rounded-lg border border-jaman-border bg-white pl-9 pr-3 text-2xl font-bold tabular-nums text-jaman-navy focus:border-jaman-saffron focus:outline-none';
  const smallInput = 'h-10 w-32 rounded-lg border border-jaman-border bg-white px-3 text-right text-sm font-bold tabular-nums text-jaman-navy focus:border-jaman-saffron focus:outline-none';
  const chip = (on: boolean) => `h-10 px-3.5 rounded-lg border text-sm font-semibold tabular-nums transition-colors ${on ? 'border-jaman-navy bg-jaman-navy text-white' : 'border-jaman-border bg-white text-slate-700 hover:border-slate-400'}`;
  const confirmBtn = (done: boolean) => `h-11 px-4 rounded-lg text-sm font-semibold flex items-center gap-2 transition-colors ${done ? 'border border-emerald-600 bg-emerald-50 text-emerald-800' : 'bg-jaman-navy text-white hover:bg-slate-800'}`;
  const heading = 'text-sm font-bold text-jaman-navy';

  const confirmationRow = (kind: 'UPI' | 'CARD', amount: number) => {
    const isUpi = kind === 'UPI';
    const done = isUpi ? upiConfirmed : cardConfirmed;
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-jaman-border p-3">
        <div className="flex items-center gap-3">
          {isUpi ? <QrCode className="w-5 h-5 text-slate-500" aria-hidden="true" /> : <CreditCard className="w-5 h-5 text-slate-500" aria-hidden="true" />}
          <div>
            <p className="text-sm font-semibold text-jaman-navy">{isUpi ? tr('UPI / Bharat QR Payment') : tr('EDC Swipe Terminal')}</p>
            <p className="text-xs text-slate-500 tabular-nums">{tr('Amount:')} {formatINR(amount)}</p>
          </div>
        </div>
        <button type="button" onClick={() => (isUpi ? setUpiConfirmed(true) : setCardConfirmed(true))} className={confirmBtn(done)}>
          {done && <Check className="w-4 h-4" aria-hidden="true" />}
          {isUpi ? staffText(done ? 'Cashier-confirmed UPI' : 'Confirm UPI received') : done ? tr('Card Approved') : tr('Mark Card Paid')}
        </button>
      </div>
    );
  };

  const splitAmount = (channel: PaymentChannel, onChange: (value: string) => void) => (
    <div className="relative">
      <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-lg text-slate-500">₹</span>
      <input type="number" value={allocations[channel] || ''} onChange={(e) => onChange(e.target.value)} aria-label={`${channel} amount`} placeholder="0.00" className={amountInput} />
    </div>
  );

  return (
    <>
    <PosSplitByGuestModal isOpen={isGuestSplitOpen} onClose={() => setIsGuestSplitOpen(false)} lines={guestSplitLines} bill={guestSplitBill} onApply={applyGuestPlan} />
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-2 sm:p-4 select-none font-sans">
      <div ref={cardRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={tr('Payment and settlement')} data-jv-dialog className="bg-white rounded-xl w-full max-w-5xl h-[min(660px,96dvh)] flex flex-col shadow-2xl overflow-hidden text-jaman-navy focus:outline-none">

        <header className="shrink-0 h-16 px-5 flex items-center justify-between gap-4 bg-jaman-navy text-white">
          <div className="min-w-0">
            <h2 className="text-base font-bold leading-tight">{staffText('Payment')}</h2>
            <p className="text-xs text-slate-300 truncate">
              {savedOrder ? `${tr('Order')} ${savedOrder.orderNumber} · ${tr('Token')} #${savedOrder.tokenNumber}` : tr('New Order — Not Yet Saved')}
              {' · '}{selectedTable ? `${tr('Table')} ${selectedTable.tableNumber}` : tr('Counter Takeaway')}
              {' · '}{itemsCount} {tr('items')}
              {selectedCustomer ? ` · ${selectedCustomer.name || selectedCustomer.phone}` : ''}
            </p>
          </div>
          <button type="button" onClick={closePayment} className="ml-auto w-10 h-10 shrink-0 rounded-lg flex items-center justify-center text-slate-300 hover:bg-white/10 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70" title={tr('Close (Esc)')} aria-label={tr('Close (Esc)')}>
            <X className="w-5 h-5" />
          </button>
        </header>

        {errorMessage && (
          <div role="alert" className="shrink-0 px-5 py-2 flex items-center justify-between gap-3 bg-rose-50 border-b border-rose-200 text-sm text-rose-800">
            <span className="flex items-center gap-2"><AlertCircle className="w-4 h-4 shrink-0" />{errorMessage}</span>
            <button type="button" onClick={() => setErrorMessage('')} className="font-semibold underline">{tr('Dismiss')}</button>
          </div>
        )}
        {kitchenStillWorking && (
          <div role="status" className="shrink-0 px-5 py-2 bg-amber-50 border-b border-amber-200 text-sm text-amber-900">
            {tr('The kitchen is still preparing this order.')}{runningPaymentOrder?.tableNumber ? ` Table ${runningPaymentOrder.tableNumber} stays held after payment until the food is served and the table is marked ready.` : ' Payment does not mark the food as served.'}
          </div>
        )}
        {/* POS audit Phase 2 #1: cash cannot be recorded without an open shift. */}
        {cashPortion > 0 && !ShiftRepository.getActiveShift() && (
          <div className="shrink-0 px-5 py-2 flex flex-wrap items-center justify-between gap-2 bg-amber-50 border-b border-amber-200 text-sm text-amber-900">
            <p>{tr('Open a shift before collecting cash. Your current order will stay saved in the cart.')}</p>
            <button type="button" className="min-h-9 font-bold underline" onClick={() => { setIsPaymentOpen(false); setActiveTab('SHIFTS'); }}>{tr('Open Shift & Cash')}</button>
          </div>
        )}

        <fieldset disabled={isProcessing} aria-busy={isProcessing} className="min-w-0 min-h-0 flex-1 border-0 m-0 p-0 overflow-y-auto md:overflow-hidden">
          <div className="md:h-full grid grid-cols-1 md:grid-cols-[200px_minmax(0,1fr)_300px] md:grid-rows-[minmax(0,1fr)]">

            {/* 1. How the guest pays */}
            <nav aria-label={tr('Select Payment Method:')} className="flex flex-col gap-1 p-2 bg-jaman-cream border-b md:border-b-0 md:border-r border-jaman-border md:overflow-y-auto">
              {enabledChannels.map((ch) => {
                const Icon = ch.icon;
                const active = !isSplitMode && activeChannel === ch.id;
                return (
                  <button type="button" key={ch.id} aria-pressed={active} onClick={() => handleSelectSingleMethod(ch.id)} className={methodRow(active)}>
                    <Icon className={`w-[18px] h-[18px] shrink-0 ${active ? 'text-white' : 'text-slate-500'}`} aria-hidden="true" />
                    {staffText(ch.label)}
                  </button>
                );
              })}
              <button type="button" aria-pressed={isSplitMode && !guestPlan} onClick={handleSelectSplitModeCard} className={methodRow(isSplitMode && !guestPlan)}>
                <Split className={`w-[18px] h-[18px] shrink-0 ${isSplitMode && !guestPlan ? 'text-white' : 'text-slate-500'}`} aria-hidden="true" />
                {tr('Split Payment')}
              </button>
              <button type="button" onClick={() => setIsGuestSplitOpen(true)} disabled={guestSplitLines.filter((l) => l.amount > 0).length === 0} className={`${methodRow(!!guestPlan)} disabled:opacity-40 disabled:cursor-not-allowed`}>
                <Users className={`w-[18px] h-[18px] shrink-0 ${guestPlan ? 'text-white' : 'text-slate-500'}`} aria-hidden="true" />
                <span className="leading-tight">{guestPlan ? `Split between ${guestPlan.guests.length} guests: change` : tr('Split the bill by guest or seat')}</span>
              </button>
            </nav>

            {/* 2. What that method needs */}
            <section className="min-w-0 p-5 space-y-4 md:overflow-y-auto">
              {isSplitMode ? (
                <>
                  <div className="flex items-center justify-between">
                    <h3 className={heading}>{tr('Split Bill Payment')}</h3>
                    <button type="button" onClick={handleSplit5050} className={chip(false)}>{tr('50/50 Split')}</button>
                  </div>

                  {guestPlan ? (
                    <ul className="divide-y divide-jaman-border border border-jaman-border rounded-lg" aria-label={tr('Guest shares')}>
                      {guestPlan.guests.map((g) => (
                        <li key={g.label} className="flex items-center justify-between px-3 py-2.5 text-sm">
                          <span className="font-semibold">{g.label} <span className="font-normal text-slate-500">{tr('pays by')} {g.method === 'CASH' ? 'cash' : g.method === 'UPI' ? 'UPI' : 'card'}</span></span>
                          <span className="font-bold tabular-nums">₹{g.total.toFixed(2)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div className="grid sm:grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <p className="h-9 flex items-center text-sm font-semibold">{channelLabel(splitPrimaryChannel)}</p>
                        {splitAmount(splitPrimaryChannel, handlePrimarySplitAmountChange)}
                      </div>
                      <div className="space-y-2">
                        <select
                          value={splitSecondaryChannel}
                          aria-label={tr('2. Method:')}
                          onChange={(e) => {
                            const newSec = e.target.value as PaymentChannel;
                            setSplitSecondaryChannel(newSec);
                            const secAmt = allocations[splitSecondaryChannel];
                            setAllocations((prev) => ({ ...prev, [splitSecondaryChannel]: 0, [newSec]: secAmt }));
                          }}
                          className="h-9 w-full rounded-lg border border-jaman-border bg-white px-2 text-sm font-semibold focus:outline-none focus:border-jaman-saffron"
                        >
                          {enabledChannels.filter((ch) => ch.id !== splitPrimaryChannel).map((ch) => <option key={ch.id} value={ch.id}>{tr(ch.label)}</option>)}
                        </select>
                        {splitAmount(splitSecondaryChannel, handleSecondarySplitAmountChange)}
                      </div>
                    </div>
                  )}

                  {allocations.CASH > 0 && (
                    <label className="flex items-center justify-between gap-3 text-sm">
                      <span>{tr('Cash Note Given by Guest:')}</span>
                      <input type="number" value={cashReceivedInput} onChange={(e) => setCashReceivedInput(e.target.value)} aria-label={tr('Cash received')} className={smallInput} />
                    </label>
                  )}
                  {upiPortion > 0 && confirmationRow('UPI', upiPortion)}
                  {cardPortion > 0 && confirmationRow('CARD', cardPortion)}
                </>
              ) : (
                <>
                  <div>
                    <h3 className={`${heading} mb-2`}>{tr('Amount for')} {channelLabel(activeChannel)}</h3>
                    <div className="relative">
                      <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-lg text-slate-500">₹</span>
                      <input type="number" step="any" value={allocations[activeChannel] || ''} onChange={(e) => handleDirectChannelAmountChange(activeChannel, e.target.value)} aria-label={`${activeChannel} amount`} placeholder="0.00" className={amountInput} />
                    </div>
                  </div>

                  {activeChannel === 'CASH' && (
                    <>
                      <div className="flex flex-wrap gap-2">
                        <button type="button" onClick={() => setCashReceivedInput(cashPortion.toString())} className={chip(cashReceived === cashPortion)}>{tr('Exact Note (')}{formatINR(cashPortion)})</button>
                        {cashierSettings().quickAmounts.filter((val) => val >= cashPortion).slice(0, 5).map((val) => (
                          <button key={val} type="button" onClick={() => setCashReceivedInput(val.toString())} className={chip(cashReceived === val)}>₹{val}</button>
                        ))}
                      </div>
                      <label className="flex items-center justify-between gap-3 text-sm">
                        <span>{tr('Cash Tendered / Note Handed Over:')}</span>
                        <input type="number" value={cashReceivedInput} onChange={(e) => setCashReceivedInput(e.target.value)} className={smallInput} />
                      </label>
                    </>
                  )}
                  {activeChannel === 'UPI' && confirmationRow('UPI', allocations.UPI)}
                  {activeChannel === 'CARD' && confirmationRow('CARD', allocations.CARD)}

                  {houseAccountOpen && (
                    <div className="space-y-3">
                      {selectedCustomer ? (
                        <>
                          <div className="rounded-lg border border-jaman-border p-3 flex flex-wrap items-center justify-between gap-3">
                            <div>
                              <p className="text-sm font-bold">{selectedCustomer.name || selectedCustomer.phone}</p>
                              <p className="text-xs text-slate-500 tabular-nums">{selectedCustomer.phone} · {selectedCustomer.loyaltyPoints} {tr('points')}</p>
                            </div>
                            <div className="text-right text-xs text-slate-500">
                              <p>{tr('Already owes')} <span className="text-sm font-bold text-jaman-navy tabular-nums">{formatINR(credit?.outstanding ?? 0)}</span></p>
                              <p>{tr('Credit limit')} <span className="tabular-nums">{credit?.creditLimit === undefined || credit?.creditLimit === null ? tr('No limit') : formatINR(credit.creditLimit)}</span></p>
                            </div>
                            <button type="button" onClick={() => chooseCustomer(null)} className={chip(false)}>{tr('Change customer')}</button>
                          </div>
                          <button type="button" disabled={collectedPaise > 0} onClick={() => setIsDiscountModalOpen(true)} className="w-full h-11 rounded-lg border border-jaman-border text-sm font-semibold flex items-center justify-center gap-2 hover:border-jaman-saffron disabled:opacity-40">
                            <Tag className="w-4 h-4 text-jaman-saffronText" aria-hidden="true" />
                            {cart.discountAmount > 0 ? `${tr('Edit discount')} · -${formatINR(cart.discountAmount)}` : tr('+ Add Order Discount / Coupon')}
                          </button>
                          <PosLoyaltyRewards />
                        </>
                      ) : (
                        <>
                          <div className="relative">
                            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" aria-hidden="true" />
                            <input autoFocus value={customerQuery} onChange={(e) => setCustomerQuery(e.target.value)} aria-label={tr('Search name or mobile number')} placeholder={tr('Search name or mobile number')} className="w-full h-11 rounded-lg border border-jaman-border pl-9 pr-3 text-sm focus:border-jaman-saffron focus:outline-none" />
                          </div>
                          {matchingCustomers.length > 0 ? (
                            <ul className="max-h-64 overflow-y-auto divide-y divide-jaman-border border border-jaman-border rounded-lg">
                              {matchingCustomers.map((c) => (
                                <li key={c.phone}>
                                  <button type="button" onClick={() => chooseCustomer(c)} className="w-full min-h-12 px-3 py-2 flex items-center justify-between gap-3 text-left hover:bg-jaman-cream">
                                    <span className="min-w-0"><span className="block text-sm font-semibold truncate">{c.name || c.phone}</span><span className="block text-xs text-slate-500 tabular-nums">{c.phone}</span></span>
                                    <span className="text-xs text-slate-500 shrink-0 tabular-nums">{c.loyaltyPoints} {tr('points')}</span>
                                  </button>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="text-sm text-slate-500">{tr('No customer found. Type the mobile number to add one.')}</p>
                          )}
                          {/^\+?[\d\s-]{10,}$/.test(customerQuery.trim()) && !matchingCustomers.length && (
                            <div className="flex gap-2">
                              <input value={newCustomerName} onChange={(e) => setNewCustomerName(e.target.value)} aria-label={tr('Customer name')} placeholder={tr('Customer name')} className="min-w-0 flex-1 h-11 rounded-lg border border-jaman-border px-3 text-sm focus:border-jaman-saffron focus:outline-none" />
                              <button type="button" disabled={!canAddCustomer} onClick={addCustomer} className="h-11 px-4 rounded-lg bg-jaman-navy text-white text-sm font-semibold disabled:opacity-40">{tr('Add customer')}</button>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </>
              )}

              {(upiPortion > 0 || cardPortion > 0) && (
                <label className="block text-sm font-semibold">
                  {tr('Bank / terminal reference *')}
                  <input aria-label={tr('Bank or terminal payment reference')} required value={manualReference} maxLength={128} onChange={e => setManualReference(e.target.value)} className="mt-1 block w-full h-11 rounded-lg border border-jaman-border px-3 font-normal focus:border-jaman-saffron focus:outline-none" placeholder={tr('UPI transaction ID or card approval reference (required)')} />
                  <span className="mt-1 block text-xs font-normal text-slate-500">{tr('Confirm receipt on the merchant bank or card terminal. This records your acknowledgement; it is not gateway verification.')}</span>
                </label>
              )}
            </section>

            {/* 3. The bill, and the one button that finishes it */}
            <aside className="min-h-0 flex flex-col border-t md:border-t-0 md:border-l border-jaman-border bg-[#FCFBF8]">
              <div className="flex-1 min-h-0 md:overflow-y-auto p-5 space-y-4">
                <ul className="max-h-32 overflow-y-auto space-y-1 pb-3 border-b border-dashed border-jaman-border text-sm" aria-label={tr('Items on this bill')}>
                  {cart.items.map((line) => (
                    <li key={line.cartItemId} className="flex justify-between gap-3">
                      <span className="min-w-0 truncate"><span className="font-semibold tabular-nums">{line.quantity} ×</span> {line.item.name}{line.selectedModifiers.length ? <span className="text-slate-500"> · {line.selectedModifiers.map((m) => m.optionName).join(', ')}</span> : null}</span>
                      <span className="shrink-0 tabular-nums">{formatINR(line.itemTotal)}</span>
                    </li>
                  ))}
                </ul>
                <dl className="space-y-2 text-sm">
                  <div className="flex justify-between"><dt className="text-slate-600">{tr('Gross Subtotal:')}</dt><dd className="tabular-nums">{formatINR(cart.subtotal)}</dd></div>
                  {cart.discountAmount > 0 ? (
                    <div className="flex justify-between gap-2 text-emerald-700">
                      <dt className="min-w-0 truncate">{tr('Discount')} {cart.discountReason ? `(${cart.discountReason})` : ''}</dt>
                      <dd className="shrink-0 flex items-center gap-2 tabular-nums">
                        -{formatINR(cart.discountAmount)}
                        <button type="button" disabled={collectedPaise > 0} onClick={() => setIsDiscountModalOpen(true)} className="text-xs font-semibold underline" title={tr('Edit discount')}>{tr('Edit')}</button>
                        <button type="button" onClick={() => removeDiscount()} className="text-slate-500 hover:text-rose-600" title={tr('Remove discount')} aria-label={tr('Remove discount')}><X className="w-3.5 h-3.5" /></button>
                      </dd>
                    </div>
                  ) : (
                    <button type="button" disabled={collectedPaise > 0} onClick={() => setIsDiscountModalOpen(true)} className="text-sm font-semibold text-jaman-saffronText hover:underline disabled:opacity-40">{tr('+ Apply Discount')}</button>
                  )}
                  <div className="flex justify-between"><dt className="text-slate-600">{tr('GST (CGST + SGST):')}</dt><dd className="tabular-nums">{formatINR(cart.taxAmount)}</dd></div>
                  {collectedPaise > 0 && <div className="flex justify-between text-emerald-700"><dt>{tr('Already collected:')}</dt><dd className="tabular-nums">{formatINR(collectedPaise / 100)}</dd></div>}
                  <div className="flex justify-between items-baseline pt-3 border-t border-jaman-border">
                    <dt className="font-bold">{collectedPaise ? tr('Remaining balance:') : tr('Total Payable:')}</dt>
                    <dd className="text-3xl font-bold tabular-nums">{formatINR(totalPayable)}</dd>
                  </div>
                </dl>

                {!houseAccountOpen && <PosLoyaltyRewards />}

                {isSplitMode && (
                  <ul className="space-y-1 pt-3 border-t border-jaman-border text-sm">
                    {(Object.entries(allocations) as [PaymentChannel, number][]).filter(([, amt]) => amt > 0).map(([channel, amt]) => (
                      <li key={channel} className="flex items-center justify-between gap-2">
                        <span className="text-slate-600">{channelLabel(channel)}</span>
                        <span className="flex items-center gap-2 tabular-nums font-semibold">
                          {formatINR(amt)}
                          <button type="button" onClick={() => setAllocations((prev) => ({ ...prev, [channel]: 0 }))} className="text-slate-500 hover:text-rose-600" title={tr('Remove')} aria-label={tr('Remove')}><Trash2 className="w-3.5 h-3.5" /></button>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                {!isFullyAllocated && (
                  <p className={`text-sm font-semibold ${isOverAllocated ? 'text-rose-700' : 'text-amber-700'}`}>
                    {isOverAllocated ? `${tr('EXCEEDS BILL BY')} ${formatINR(totalAllocated - totalPayable)}` : `${tr('REMAINING:')} ${formatINR(remainingDue)}`}
                  </p>
                )}
                {cashPortion > 0 && changeDue > 0 && (
                  <div className="flex items-baseline justify-between rounded-lg bg-emerald-50 px-3 py-2.5 text-emerald-900">
                    <span className="text-sm font-semibold">{tr('CHANGE TO RETURN:')}</span>
                    <span className="text-xl font-bold tabular-nums">{formatINR(changeDue)}</span>
                  </div>
                )}
              </div>

              <div className="shrink-0 p-4 border-t border-jaman-border sticky bottom-0 bg-[#FCFBF8]">
                <button
                  type="button"
                  onClick={handleSettle}
                  aria-label={tr('Confirm and settle payment')}
                  disabled={!isReadyToSettle || isProcessing}
                  className="w-full h-14 rounded-lg text-base font-bold bg-jaman-saffron hover:bg-[#C95A12] text-white transition-colors disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed"
                >
                  {isProcessing ? tr('Processing Settlement...') : `${staffText('Confirm & Settle')} ${formatINR(totalPayable)}`}
                </button>
                {isFullyAllocated && !isReadyToSettle && (
                  <p className="mt-2 text-xs text-center text-slate-500">
                    {(() => {
                      const needsConfirm = (upiPortion > 0 && !upiConfirmed) || (cardPortion > 0 && !cardConfirmed);
                      const confirmLabel = `${upiPortion > 0 && !upiConfirmed ? 'UPI' : ''}${
                        upiPortion > 0 && !upiConfirmed && cardPortion > 0 && !cardConfirmed ? ' & ' : ''
                      }${cardPortion > 0 && !cardConfirmed ? 'Card' : ''}`;
                      // POS audit Phase 2 #2: say every requirement still missing, not only the Mark Paid tick.
                      if (needsConfirm && !hasManualReference) return `Confirm ${confirmLabel} payment and enter its reference before settling.`;
                      if (needsConfirm) return `Confirm ${confirmLabel} payment before settling.`;
                      return 'Enter the UPI/card reference before settling.';
                    })()}
                  </p>
                )}
              </div>
            </aside>
          </div>
        </fieldset>
      </div>
    </div>
    {concurrencyDialog}
    </>
  );
};
