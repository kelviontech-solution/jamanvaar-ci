import { Body, Controller, Get, Param, Patch, Post, UseGuards, UsePipes } from '@nestjs/common';
import { PlatformUser } from '@prisma/client';
import { ProductModulesService } from './product-modules.service';
import { createProductModuleSchema, updateProductModuleSchema } from './dto/product-module.dto';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { PlatformAuthGuard } from '../../common/guards/platform-auth.guard';
import { CurrentPlatformUser } from '../../common/decorators/current-platform-user.decorator';

@Controller('api/v1/product-modules')
@UseGuards(PlatformAuthGuard)
export class ProductModulesController {
  constructor(private readonly modules: ProductModulesService) {}

  @Get()
  list() {
    return this.modules.list();
  }

  @Get('restaurants/:restaurantId/pricing')
  pricingForRestaurant(@Param('restaurantId') restaurantId: string) {
    return this.modules.pricingForRestaurant(restaurantId);
  }

  @Get(':id')
  detail(@Param('id') id: string) {
    return this.modules.getById(id);
  }

  @Post()
  @UsePipes(new ZodValidationPipe(createProductModuleSchema))
  create(@Body() body: ReturnType<typeof createProductModuleSchema.parse>, @CurrentPlatformUser() actor: PlatformUser) {
    return this.modules.create(body, actor);
  }

  @Patch(':id')
  @UsePipes(new ZodValidationPipe(updateProductModuleSchema))
  update(
    @Param('id') id: string,
    @Body() body: ReturnType<typeof updateProductModuleSchema.parse>,
    @CurrentPlatformUser() actor: PlatformUser
  ) {
    return this.modules.update(id, body, actor);
  }

  @Patch(':id/activate')
  activate(@Param('id') id: string, @CurrentPlatformUser() actor: PlatformUser) {
    return this.modules.setStatus(id, 'ACTIVE', actor);
  }

  @Patch(':id/deactivate')
  deactivate(@Param('id') id: string, @CurrentPlatformUser() actor: PlatformUser) {
    return this.modules.setStatus(id, 'INACTIVE', actor);
  }
}
