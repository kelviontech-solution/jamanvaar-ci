import { expect, it, vi } from 'vitest';
import { requireRecentLogin } from './platform-auth.guard';

it('requires a live session from a recent interactive sign-in', async () => {
  const findFirst = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'example' });
  const db = { platformRefreshToken: { findFirst } } as never;
  await expect(requireRecentLogin(db, 'member')).rejects.toThrow('15 minutes');
  expect(findFirst).not.toHaveBeenCalled();
  await expect(requireRecentLogin(db, 'member', 'old')).rejects.toThrow('15 minutes');
  await requireRecentLogin(db, 'member', 'recent');
  const { where } = findFirst.mock.calls[1][0];
  expect(where).toMatchObject({ platformUserId: 'member', sessionId: 'recent', revokedAt: null, terminatedAt: null });
  expect(where.sessionStartedAt.lte.getTime() - where.sessionStartedAt.gte.getTime()).toBe(900000);
});
