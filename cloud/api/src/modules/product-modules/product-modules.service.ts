import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AppCode, PlanStatus, Prisma, PlatformUser } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { ApplicationEntitlementsService } from '../application-entitlements/application-entitlements.service';
import { CreateProductModuleDto, UpdateProductModuleDto } from './dto/product-module.dto';

/**
 * The brochure-facing pricing catalog (see schema.prisma's ProductModule comment): independently
 * priced products ("POS + Admin", "Captain App", "Self-ordering Kiosk", ...) a restaurant is sold.
 * Deliberately additive -- this never writes to Plan, Subscription or ApplicationEntitlement.
 * A module's "features" are Feature rows whose appCode is one of its own appCodes, so there is
 * never a second features list to keep in sync by hand with the real entitlement catalog.
 */
@Injectable()
export class ProductModulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly entitlements: ApplicationEntitlementsService
  ) {}

  private async withFeatures<T extends { appCodes: AppCode[] }>(mod: T) {
    return this.prisma.runAsPlatform(async (tx) => {
      const features = await tx.feature.findMany({
        where: { appCode: { in: mod.appCodes }, isActive: true },
        select: { id: true, code: true, name: true, description: true, appCode: true },
        orderBy: { name: 'asc' }
      });
      return { ...mod, features };
    });
  }

  list() {
    return this.prisma
      .runAsPlatform((tx) => tx.productModule.findMany({ orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] }))
      .then((modules) => Promise.all(modules.map((m) => this.withFeatures(m))));
  }

  async getById(id: string) {
    const mod = await this.prisma.runAsPlatform((tx) => tx.productModule.findUnique({ where: { id } }));
    if (!mod) throw new NotFoundException('Product module not found');
    return this.withFeatures(mod);
  }

  async create(dto: CreateProductModuleDto, actor: PlatformUser) {
    const mod = await this.prisma.runAsPlatform(async (tx) => {
      const existing = await tx.productModule.findUnique({ where: { code: dto.code } });
      if (existing) throw new ConflictException(`A module with code "${dto.code}" already exists`);
      return tx.productModule.create({ data: dto as Prisma.ProductModuleCreateInput });
    });
    await this.audit.log({
      actorType: 'PLATFORM',
      actorId: actor.id,
      action: 'PRODUCT_MODULE_CREATED',
      category: 'PLAN',
      details: { moduleId: mod.id, code: mod.code, name: mod.name, priceMonthly: mod.priceMonthly }
    });
    return this.withFeatures(mod);
  }

  async update(id: string, dto: UpdateProductModuleDto, actor: PlatformUser) {
    const mod = await this.prisma.runAsPlatform(async (tx) => {
      const existing = await tx.productModule.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('Product module not found');
      if (dto.code && dto.code !== existing.code) {
        const clash = await tx.productModule.findUnique({ where: { code: dto.code } });
        if (clash) throw new ConflictException(`A module with code "${dto.code}" already exists`);
      }
      return tx.productModule.update({ where: { id }, data: dto as Prisma.ProductModuleUpdateInput });
    });
    await this.audit.log({
      actorType: 'PLATFORM',
      actorId: actor.id,
      action: 'PRODUCT_MODULE_UPDATED',
      category: 'PLAN',
      details: { moduleId: mod.id, name: mod.name }
    });
    return this.withFeatures(mod);
  }

  async setStatus(id: string, status: PlanStatus, actor: PlatformUser) {
    const { mod, previousStatus } = await this.prisma.runAsPlatform(async (tx) => {
      const existing = await tx.productModule.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('Product module not found');
      if (existing.status === status) throw new ConflictException(`Module is already ${status}`);
      const updated = await tx.productModule.update({ where: { id }, data: { status } });
      return { mod: updated, previousStatus: existing.status };
    });
    await this.audit.log({
      actorType: 'PLATFORM',
      actorId: actor.id,
      action: `PRODUCT_MODULE_${status}`,
      category: 'PLAN',
      details: { moduleId: mod.id, previousStatus }
    });
    return this.withFeatures(mod);
  }

  /**
   * What this restaurant would be billed at today's catalog prices, module by module, from the
   * AppCodes it actually has enabled right now (ApplicationEntitlementsService, unchanged) --
   * read-only; it has no effect on, and is not read by, real billing (InvoicesService still bills
   * off Subscription/Plan). A module counts as "on" when it shares at least one enabled AppCode
   * with the restaurant (KIOSK_ADMIN tags along with KIOSK, etc.), so a module made of several
   * AppCodes only needs one of them enabled to show as included.
   */
  async pricingForRestaurant(restaurantId: string) {
    return this.prisma.runAsPlatform(async (tx) => {
      const enabledApps = new Set(await this.entitlements.listEnabledAppCodesForTenant(tx, restaurantId));
      const modules = await tx.productModule.findMany({ where: { status: 'ACTIVE' }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] });
      const included = modules.filter((m) => m.appCodes.some((code) => enabledApps.has(code)));
      const totalMonthly = included.reduce((sum, m) => sum + m.priceMonthly, 0);
      return { modules: included, totalMonthly, enabledAppCodes: [...enabledApps] };
    });
  }
}
