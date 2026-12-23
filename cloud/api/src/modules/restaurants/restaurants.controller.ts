import { Body, Controller, ForbiddenException, Get, Param, Patch, Post, UseGuards, UsePipes } from '@nestjs/common';
import { PlatformUser } from '@prisma/client';
import { RestaurantsService } from './restaurants.service';
import { createRestaurantSchema } from './dto/create-restaurant.dto';
import { updateRestaurantSchema } from './dto/update-restaurant.dto';
import { importMenuSchema, menuPermissionSchema } from './dto/import-menu.dto';
import { deleteRestaurantSchema } from './dto/delete-restaurant.dto';
import { z } from 'zod';

// security-audit medium: Suspend used to take no reason at all, for an action that immediately
// blocks every terminal login, backup and order sync across every branch.
const suspendRestaurantSchema = z.object({ reason: z.string().trim().min(3, 'A reason is required').max(500) });
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { PlatformAuthGuard } from '../../common/guards/platform-auth.guard';
import { CurrentPlatformUser } from '../../common/decorators/current-platform-user.decorator';
import { permissionsForRole, PlatformRoleName } from '../../common/rbac/access';

@Controller('api/v1/restaurants')
@UseGuards(PlatformAuthGuard)
export class RestaurantsController {
  constructor(private readonly restaurants: RestaurantsService) {}

  @Post()
  @UsePipes(new ZodValidationPipe(createRestaurantSchema))
  create(@Body() body: ReturnType<typeof createRestaurantSchema.parse>, @CurrentPlatformUser() actor: PlatformUser) {
    return this.restaurants.createRestaurant(body, actor);
  }

  @Get()
  list() {
    return this.restaurants.listRestaurants();
  }

  // Ahead of the generic ":id" routes below, so "deleted" is never swallowed as an id.
  @Get('deleted')
  listDeleted() {
    return this.restaurants.listDeleted();
  }

  @Get('deleted/:id')
  deletedDetail(@Param('id') id: string) {
    return this.restaurants.getDeletedRestaurantById(id);
  }

  @Get(':id')
  detail(@Param('id') id: string, @CurrentPlatformUser() actor: PlatformUser) {
    return this.restaurants.getRestaurantById(id, actor.role as PlatformRoleName);
  }

  @Patch(':id')
  @UsePipes(new ZodValidationPipe(updateRestaurantSchema))
  update(
    @Param('id') id: string,
    @Body() body: ReturnType<typeof updateRestaurantSchema.parse>,
    @CurrentPlatformUser() actor: PlatformUser
  ) {
    return this.restaurants.update(id, body, actor);
  }

  @Patch(':id/suspend')
  @UsePipes(new ZodValidationPipe(suspendRestaurantSchema))
  suspend(
    @Param('id') id: string,
    @Body() body: ReturnType<typeof suspendRestaurantSchema.parse>,
    @CurrentPlatformUser() actor: PlatformUser
  ) {
    return this.restaurants.setStatus(id, 'SUSPENDED', actor, body.reason);
  }

  @Patch(':id/reactivate')
  reactivate(@Param('id') id: string, @CurrentPlatformUser() actor: PlatformUser) {
    return this.restaurants.setStatus(id, 'ACTIVE', actor);
  }

  @Patch(':id/delete')
  @UsePipes(new ZodValidationPipe(deleteRestaurantSchema))
  softDelete(
    @Param('id') id: string,
    @Body() body: ReturnType<typeof deleteRestaurantSchema.parse>,
    @CurrentPlatformUser() actor: PlatformUser
  ) {
    return this.restaurants.softDelete(id, body.reason, actor);
  }

  @Patch(':id/restore')
  restore(@Param('id') id: string, @CurrentPlatformUser() actor: PlatformUser) {
    return this.restaurants.restore(id, actor);
  }

  @Get(':id/menu')
  getMenu(@Param('id') id: string) {
    return this.restaurants.getMenu(id);
  }

  @Post(':id/menu/import')
  @UsePipes(new ZodValidationPipe(importMenuSchema))
  importMenu(
    @Param('id') id: string,
    @Body() body: ReturnType<typeof importMenuSchema.parse>,
    @CurrentPlatformUser() actor: PlatformUser
  ) {
    return this.restaurants.importMenu(id, body, actor);
  }

  @Patch(':id/menu/permission')
  @UsePipes(new ZodValidationPipe(menuPermissionSchema))
  setMenuPermission(
    @Param('id') id: string,
    @Body() body: ReturnType<typeof menuPermissionSchema.parse>,
    @CurrentPlatformUser() actor: PlatformUser
  ) {
    return this.restaurants.setMenuPermission(id, body.enabled, actor);
  }

  @Get(':id/staff')
  listStaff(@Param('id') id: string) {
    return this.restaurants.listStaff(id);
  }

  /** Same gate as seeing/sending a full activation-key code -- `devices:write` (Platform Owner, Super Admin, Platform Ops). */
  @Post(':id/staff/:staffId/reset-pin')
  resetStaffPin(@Param('id') id: string, @Param('staffId') staffId: string, @CurrentPlatformUser() actor: PlatformUser) {
    if (permissionsForRole(actor.role as PlatformRoleName).devices !== 'write') {
      throw new ForbiddenException('Not permitted to reset a staff PIN');
    }
    return this.restaurants.resetStaffPin(id, staffId, actor);
  }
}
