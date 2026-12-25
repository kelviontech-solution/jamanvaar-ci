import { Body, Controller, Delete, Get, Param, Post, UseGuards, UsePipes } from '@nestjs/common';
import { PlatformUser } from '@prisma/client';
import { CurrentPlatformUser } from '../../common/decorators/current-platform-user.decorator';
import { PlatformAuthGuard } from '../../common/guards/platform-auth.guard';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { SandboxesService } from './sandboxes.service';
import { createSandboxSchema } from './dto/sandbox.dto';

@Controller('api/v1/platform/sandboxes')
@UseGuards(PlatformAuthGuard)
export class SandboxesController {
  constructor(private readonly sandboxesService: SandboxesService) {}

  @Get()
  list() {
    return this.sandboxesService.list();
  }

  @Get(':id')
  getOne(@Param('id') id: string) {
    return this.sandboxesService.getById(id);
  }

  @Post()
  @UsePipes(new ZodValidationPipe(createSandboxSchema))
  create(@Body() dto: ReturnType<typeof createSandboxSchema.parse>, @CurrentPlatformUser() actor: PlatformUser) {
    return this.sandboxesService.create(dto, actor);
  }

  @Delete(':id')
  delete(@Param('id') id: string, @CurrentPlatformUser() actor: PlatformUser) {
    return this.sandboxesService.delete(id, actor);
  }
}
