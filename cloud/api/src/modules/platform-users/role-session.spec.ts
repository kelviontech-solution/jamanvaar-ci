import { expect, it, vi } from 'vitest';
import type { PlatformUser } from '@prisma/client';
import { PlatformUsersService } from './platform-users.service';

it('ends old sessions in the role update transaction, only when the role changes', async () => {
  const revoke = vi.fn();
  const tx = {
    platformUser: { update: vi.fn().mockResolvedValue({ id: 'member', email: 'member@example.invalid' }) },
    platformRefreshToken: { updateMany: revoke }
  };
  const db = {
    platformUser: { findUnique: async () => ({ id: 'member', role: 'SUPPORT_ADMIN' }) },
    $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx)
  };
  const notifyPlatformChange = vi.fn();
  const service = new PlatformUsersService(db as never, { log: vi.fn() } as never,
    { notifyPlatformChange } as never, { get: () => 'https://example.invalid' } as never);
  const owner = { id: 'owner', role: 'PLATFORM_OWNER' } as PlatformUser;
  await service.updateRole('member', { role: 'SUPPORT_ADMIN' }, owner);
  expect(notifyPlatformChange).not.toHaveBeenCalled();
  expect(revoke).not.toHaveBeenCalled();
  await service.updateRole('member', { role: 'READ_ONLY' }, owner);
  expect(notifyPlatformChange).toHaveBeenCalledWith('member@example.invalid', 'role');
  expect(revoke).toHaveBeenCalledWith({
    where: { platformUserId: 'member', terminatedAt: null },
    data: { revokedAt: expect.any(Date), terminatedAt: expect.any(Date) }
  });
});
