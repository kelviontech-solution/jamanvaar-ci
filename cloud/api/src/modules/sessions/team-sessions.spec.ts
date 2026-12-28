import { it, expect, vi } from 'vitest';
import type { PlatformUser } from '@prisma/client';
import { SessionsController } from './sessions.controller';

const owner = { id: 'owner', role: 'PLATFORM_OWNER' } as PlatformUser;
function setup() {
  const records = { findMany: vi.fn(), findFirst: vi.fn() };
  const auth = { terminateSessions: vi.fn() };
  const audit = { log: vi.fn() };
  const controller = new SessionsController({ platformRefreshToken: records } as never, auth as never, audit as never);
  return { controller, records, auth, audit };
}

it('requires the platform owner for both operations', async () => {
  const { controller, records } = setup();
  const member = { id: 'example', role: 'SUPER_ADMIN' } as PlatformUser;
  await expect(controller.team(member)).rejects.toThrow('Owner access');
  await expect(controller.revokeTeam('example', member)).rejects.toThrow('Owner access');
  expect(records.findFirst).not.toHaveBeenCalled();
  expect(records.findMany).not.toHaveBeenCalled();
});

it('only requests live non-owner sessions and returns display fields', async () => {
  const { controller, records } = setup();
  records.findMany.mockResolvedValue([{ sessionId: 'fixture', platformUser: { fullName: 'Example', role: 'SUPPORT' },
    lastUsedAt: 'today', userAgent: null }]);
  expect(await controller.team(owner)).toEqual([{ id: 'fixture', name: 'Example', role: 'SUPPORT', lastActiveAt: 'today', device: expect.any(String) }]);
  expect(records.findMany.mock.calls[0][0].where).toMatchObject({ platformUser: { role: { not: 'PLATFORM_OWNER' } },
    revokedAt: null, terminatedAt: null, expiresAt: { gt: expect.any(Date) } });
});

it('limits sign-out to the selected member and session, then records an audit event', async () => {
  const { controller, records, auth, audit } = setup();
  records.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ platformUserId: 'member' });
  await expect(controller.revokeTeam('gone', owner)).rejects.toThrow('not found');
  expect(auth.terminateSessions).not.toHaveBeenCalled();
  await controller.revokeTeam('fixture', owner);
  expect(auth.terminateSessions).toHaveBeenCalledWith({ sessionId: 'fixture', platformUserId: 'member' });
  expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ actorId: owner.id, action: 'PLATFORM_TEAM_SESSION_REVOKED' }));
});
