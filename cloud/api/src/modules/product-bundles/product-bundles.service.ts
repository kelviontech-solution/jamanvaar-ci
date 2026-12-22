import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PlanStatus, Prisma, PlatformUser, ProductModule } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { CreateProductBundleDto, UpdateProductBundleDto } from './dto/product-bundle.dto';

/**
 * Named combination pricing ("POS + QR Ordering", "JAMANVAAR 360", ...): a curated set of
 * ProductModule codes sold together at one fixed price, cheaper than buying them separately.
 * Pure pricing/marketing on top of the existing ProductModule catalog -- it never writes to
 * Plan, Subscription or ApplicationEntitlement; assigning the member modules to a restaurant
 * still goes through the existing mechanism one module at a time. See schema.prisma's
 * ProductBundle comment.
 */
@Injectable()
export class ProductBundlesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService
  ) {}

  /** Resolves a bundle's moduleCodes to live ProductModule rows and computes its pricing + features. */
  private async enrich<T extends { moduleCodes: string[]; priceMonthly: number }>(bundle: T, allModules: ProductModule[]) {
    const byCode = new Map(allModules.map((m) => [m.code, m]));
    const modules = bundle.moduleCodes.map((code) => byCode.get(code)).filter((m): m is ProductModule => !!m);
    const separateTotal = modules.reduce((sum, m) => sum + m.priceMonthly, 0);
    const savings = Math.max(0, separateTotal - bundle.priceMonthly);
    const appCodes = [...new Set(modules.flatMap((m) => m.appCodes))];
    const features = appCodes.length
      ? await this.prisma.runAsPlatform((tx) =>
          tx.feature.findMany({
            where: { appCode: { in: appCodes }, isActive: true },
            select: { id: true, code: true, name: true, description: true, appCode: true },
            orderBy: { name: 'asc' }
          })
        )
      : [];
    return { ...bundle, modules, separateTotal, savings, features };
  }

  private async validateModuleCodes(tx: Prisma.TransactionClient, moduleCodes: string[]) {
    const found = await tx.productModule.findMany({ where: { code: { in: moduleCodes } } });
    const foundCodes = new Set(found.map((m) => m.code));
    const missing = moduleCodes.filter((code) => !foundCodes.has(code));
    if (missing.length) throw new BadRequestException(`Unknown module code(s): ${missing.join(', ')}`);
    return found;
  }

  async list() {
    const [bundles, allModules] = await this.prisma.runAsPlatform((tx) =>
      Promise.all([
        tx.productBundle.findMany({ orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] }),
        tx.productModule.findMany()
      ])
    );
    return Promise.all(bundles.map((b) => this.enrich(b, allModules)));
  }

  async getById(id: string) {
    const [bundle, allModules] = await this.prisma.runAsPlatform((tx) =>
      Promise.all([tx.productBundle.findUnique({ where: { id } }), tx.productModule.findMany()])
    );
    if (!bundle) throw new NotFoundException('Combo plan not found');
    return this.enrich(bundle, allModules);
  }

  async create(dto: CreateProductBundleDto, actor: PlatformUser) {
    const bundle = await this.prisma.runAsPlatform(async (tx) => {
      const existing = await tx.productBundle.findFirst({ where: { name: dto.name } });
      if (existing) throw new ConflictException(`A combo plan named "${dto.name}" already exists`);
      await this.validateModuleCodes(tx, dto.moduleCodes);
      return tx.productBundle.create({ data: dto as Prisma.ProductBundleCreateInput });
    });
    await this.audit.log({
      actorType: 'PLATFORM',
      actorId: actor.id,
      action: 'PRODUCT_BUNDLE_CREATED',
      category: 'PLAN',
      details: { bundleId: bundle.id, name: bundle.name, priceMonthly: bundle.priceMonthly, moduleCodes: bundle.moduleCodes }
    });
    return this.getById(bundle.id);
  }

  async update(id: string, dto: UpdateProductBundleDto, actor: PlatformUser) {
    const bundle = await this.prisma.runAsPlatform(async (tx) => {
      const existing = await tx.productBundle.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('Combo plan not found');
      if (dto.name && dto.name !== existing.name) {
        const clash = await tx.productBundle.findFirst({ where: { name: dto.name } });
        if (clash) throw new ConflictException(`A combo plan named "${dto.name}" already exists`);
      }
      if (dto.moduleCodes) await this.validateModuleCodes(tx, dto.moduleCodes);
      return tx.productBundle.update({ where: { id }, data: dto as Prisma.ProductBundleUpdateInput });
    });
    await this.audit.log({
      actorType: 'PLATFORM',
      actorId: actor.id,
      action: 'PRODUCT_BUNDLE_UPDATED',
      category: 'PLAN',
      details: { bundleId: bundle.id, name: bundle.name }
    });
    return this.getById(bundle.id);
  }

  async setStatus(id: string, status: PlanStatus, actor: PlatformUser) {
    const { bundle, previousStatus } = await this.prisma.runAsPlatform(async (tx) => {
      const existing = await tx.productBundle.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('Combo plan not found');
      if (existing.status === status) throw new ConflictException(`Combo plan is already ${status}`);
      const updated = await tx.productBundle.update({ where: { id }, data: { status } });
      return { bundle: updated, previousStatus: existing.status };
    });
    await this.audit.log({
      actorType: 'PLATFORM',
      actorId: actor.id,
      action: `PRODUCT_BUNDLE_${status}`,
      category: 'PLAN',
      details: { bundleId: bundle.id, previousStatus }
    });
    return this.getById(bundle.id);
  }
}
