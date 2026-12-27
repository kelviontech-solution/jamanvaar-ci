import { it, expect, vi } from 'vitest';
import { BackupAlertService } from './backup-alert.service';
it('sends one consolidated daily summary and one recovery notice when verified', async () => {
  let value: unknown = null;
  const tx = {
    platformSetting: {
      findUnique: async () => ({ value }),
      upsert: async ({ update }: any) => {
        value = update.value;
      }
    },
    platformUser: { findMany: async () => [{ email: 'test@example.invalid' }] }
  };
  const send = vi.fn().mockResolvedValue(true);
  const service = new BackupAlertService({ runAsPlatform: (fn: any) => fn(tx) } as any, { configured: true, send } as any);
  const row = { id: 'a', name: '<sample>', status: 'ACTIVE', protected: true, tested: true, offsite: true, alerts: ['Sync pending'] };
  const now = new Date('2026-12-26T03:00:00Z');
  await service.summary([row], now);
  await service.summary([row], now);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][2]).toContain('&lt;sample&gt;');
  await service.summary([{ ...row, alerts: [] }], now);
  await service.summary([{ ...row, alerts: [] }], now);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][1]).toContain('recovery confirmed');
});
