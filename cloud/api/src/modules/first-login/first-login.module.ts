import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuditModule } from '../audit/audit.module';
import { FirstLoginService } from './first-login.service';
@Module({ imports: [JwtModule.register({}), AuditModule], providers: [FirstLoginService], exports: [FirstLoginService] })
export class FirstLoginModule {}
