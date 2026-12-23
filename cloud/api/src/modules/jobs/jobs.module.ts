import { Module } from '@nestjs/common';
import { ActivationKeysModule } from '../activation-keys/activation-keys.module';
import { BackupsModule } from '../backups/backups.module';
import { BillingModule } from '../billing/billing.module';
import { OfflinePolicyModule } from '../offline-policy/offline-policy.module';
import { PlatformNotificationsModule } from '../platform-notifications/platform-notifications.module';
import { PlatformAuthModule } from '../platform-auth/platform-auth.module';
import { PaymentsModule } from '../payments/payments.module';
import { WhatsAppOutboundWebhookModule } from '../whatsapp-outbound/whatsapp-outbound-webhook.module';
import { DigestModule } from '../digest/digest.module';
import { SupportTicketsModule } from '../support-tickets/support-tickets.module';
import { JobsController } from './jobs.controller';
import { JobsService } from './jobs.service';

@Module({
  imports: [PlatformAuthModule, BillingModule, ActivationKeysModule, OfflinePolicyModule, BackupsModule, PlatformNotificationsModule, PaymentsModule, WhatsAppOutboundWebhookModule, DigestModule, SupportTicketsModule],
  controllers: [JobsController],
  providers: [JobsService],
  exports: [JobsService]
})
export class JobsModule {}
