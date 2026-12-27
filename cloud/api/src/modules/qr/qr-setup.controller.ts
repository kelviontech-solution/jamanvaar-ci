import { Controller, Get, NotFoundException, Param, ParseUUIDPipe, UseGuards } from '@nestjs/common';
import { PlatformAuthGuard } from '../../common/guards/platform-auth.guard';
import { PrismaService } from '../../prisma/prisma.service';
import { QrOperationsService } from './qr-operations.service';
import { QrRestaurantPageService } from './qr-restaurant-page.service';

@Controller('api/v1/qr-ordering/restaurants')
@UseGuards(PlatformAuthGuard)
export class QrSetupController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly operations: QrOperationsService,
    private readonly pages: QrRestaurantPageService,
  ) {}

  @Get(':restaurantId/branches/:branchId/setup')
  async setup(@Param('restaurantId', ParseUUIDPipe) restaurantId: string, @Param('branchId', ParseUUIDPipe) branchId: string) {
    const restaurant = await this.prisma.runAsPlatform(tx => tx.restaurant.findFirst({
      where: { id: restaurantId, deletedAt: null, branches: { some: { id: branchId, status: 'ACTIVE' } } },
      select: { id: true }
    }));
    if (!restaurant) throw new NotFoundException('Active branch not found');
    const [health, website] = await Promise.all([
      this.operations.healthForScope(restaurantId, branchId),
      this.pages.publicationStatus(restaurantId, branchId).catch(()=>'Could not verify publication'),
    ]);
    return {
      checks: health.checks.map(({ id, label, ready, required, action }) => ({ id, label, ready, required, action })),
      website,
    };
  }
}
