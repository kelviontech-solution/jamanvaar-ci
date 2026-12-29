import { beforeEach, expect, it } from 'vitest';
import { db, StaffRepository as staff } from '@jamanvaar/database';

const employee = { fullName: 'Test Manager', username: 'testmanager', roleId: 'role-manager' };
beforeEach(() => { db.resetToDefaultSeed(); });

it('preserves leading zeros and propagates PIN replacement to a second roster', async () => {
  const user = await staff.createUser(employee, '0482');
  const first = staff.toSyncPayload(user);
  expect(first).not.toHaveProperty('issuedPin');
  expect(Object.values(first)).not.toContain('0482');
  const changed = await staff.resetPin(user.id, '5938');
  const next = staff.toSyncPayload(changed!);
  db.users = [];
  staff.applyRemoteUser(first);
  expect((await staff.verifyPin('0482'))?.user.id).toBe(user.id);
  staff.applyRemoteUser(next);
  expect(await staff.verifyPin('0482')).toBeNull();
  const verified = await staff.verifyPin('5938');
  expect(verified?.isManager).toBe(true);
  for (const app of ['POS','CAPTAIN','KDS','KIOSK'] as const)
    expect(staff.canUseTerminal(verified?.user.roleId, app)).toBe(true);
});

it('rejects invalid and duplicate choices including synced staff without a fingerprint', async () => {
  for (const pin of ['', '123', '1a45', '12345', '1111', '1234', '4321', '1212'])
    await expect(staff.createUser(employee, pin)).rejects.toThrow(/Choose/);
  const user = await staff.createUser(employee, '7083');
  const remote = staff.toSyncPayload(user);
  db.users = [];
  staff.applyRemoteUser(remote);
  await expect(staff.createUser({ ...employee, username: 'second' }, '7083')).rejects.toThrow(/different/);
  expect(db.users).toHaveLength(1);
  const chef = await staff.createUser({ ...employee, username: 'chef', roleId: 'role-chef' }, '0839');
  await expect(staff.resetPin(chef.id, '7083')).rejects.toThrow(/different/);
  const match = await staff.verifyPin('0839');
  expect(match?.isManager).toBe(false);
  expect(staff.canUseTerminal(match?.user.roleId, 'POS')).toBe(false);
  expect(staff.canUseTerminal(match?.user.roleId, 'KDS')).toBe(true);
});

it('uses the same synced manager PIN for the three staff sign-ins and kiosk manager approval', async () => {
  const { StaffApprovalService } = await import('../cloud/api/src/modules/entity-sync/staff-approval.service');
  const manager = await staff.createUser(employee, '0482');
  const payload = staff.toSyncPayload(manager);
  const tx = { syncedEntity: { findMany: async () => [{ externalId: manager.id, payload }] } };
  const api = new StaffApprovalService(
    { runAsTenant: (_rid: string, fn: (db: typeof tx) => unknown) => fn(tx) } as never,
    { log: async () => undefined } as never,
    { count: async () => 0 } as never,
    { issue: () => ({ token: 'fixture', expiresAt: 'fixture' }) } as never
  );
  const device = { restaurantId: db.restaurant.id, id: 'fixture' };
  for (const type of ['POS', 'CAPTAIN', 'KDS']) {
    const result = await api.signIn({ ...device, type } as never, '0482');
    expect(result.staffId).toBe(manager.id);
  }
  const result = await api.verifyManagerPin({ ...device, type: 'KIOSK' } as never, '0482');
  expect(result.approved).toBe(true);
});
