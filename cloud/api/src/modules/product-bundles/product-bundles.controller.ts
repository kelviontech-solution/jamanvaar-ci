import { Body, Controller, Get, Param, Patch, Post, UseGuards, UsePipes } from '@nestjs/common';
import { PlatformUser } from '@prisma/client';
import { ProductBundlesService } from './product-bundles.service';
import { createProductBundleSchema, updateProductBundleSchema } from './dto/product-bundle.dto';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { PlatformAuthGuard } from '../../common/guards/platform-auth.guard';
import { CurrentPlatformUser } from '../../common/decorators/current-platform-user.decorator';

@Controller('api/v1/product-bundles')
@UseGuards(PlatformAuthGuard)
export class ProductBundlesController {
  constructor(private readonly bundles: ProductBundlesService) {}

  @Get()
  list() {
    return this.bundles.list();
  }

  @Get(':id')
  detail(@Param('id') id: string) {
    return this.bundles.getById(id);
  }

  @Post()
  @UsePipes(new ZodValidationPipe(createProductBundleSchema))
  create(@Body() body: ReturnType<typeof createProductBundleSchema.parse>, @CurrentPlatformUser() actor: PlatformUser) {
    return this.bundles.create(body, actor);
  }

  @Patch(':id')
  @UsePipes(new ZodValidationPipe(updateProductBundleSchema))
  update(
    @Param('id') id: string,
    @Body() body: ReturnType<typeof updateProductBundleSchema.parse>,
    @CurrentPlatformUser() actor: PlatformUser
  ) {
    return this.bundles.update(id, body, actor);
  }

  @Patch(':id/activate')
  activate(@Param('id') id: string, @CurrentPlatformUser() actor: PlatformUser) {
    return this.bundles.setStatus(id, 'ACTIVE', actor);
  }

  @Patch(':id/deactivate')
  deactivate(@Param('id') id: string, @CurrentPlatformUser() actor: PlatformUser) {
    return this.bundles.setStatus(id, 'INACTIVE', actor);
  }
}
