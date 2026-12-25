import { ForbiddenException, HttpException, Injectable } from '@nestjs/common';
import { pbkdf2Sync, timingSafeEqual } from 'node:crypto';
import { Device } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { DbCounters } from '../../common/db-counters';
import { MANAGER_ROLES, roleMaySignInOn } from './entity-authority';
import { StaffSessionService, RefundApprovalScope } from './staff-session.service';

const WINDOW_MS = 10 * 60_000;
const MAX_FAILURES_PER_DEVICE = 5;
const MAX_FAILURES_PER_RESTAURANT = 20;

interface FoundStaff { id: string; fullName: string; roleId: string }

/**
 * The server is the judge of a PIN. A public kiosk holds no PIN hashes, and a POS or Captain terminal proves WHO is signed in by
 * getting a signed session from here. The PIN is checked against the restaurant's staff records (PBKDF2-SHA256, 100,000 iterations,
 * the format the apps write), refused after a few wrong tries per terminal and per restaurant, and every attempt is audited. Only the
 * current PIN format is accepted: a legacy weak hash must be re-issued first.
 */
@Injectable()
export class StaffApprovalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly counters: DbCounters,
    private readonly sessions: StaffSessionService
  ) {}

  /** Reads the same two counters `reject()` bumps, without bumping them. Shared by the lockout check and the status a caller can poll. */
  private async lockoutStatus(device: Device): Promise<{ locked: boolean; lockedForMs: number }> {
    const [deviceFails, restaurantFails] = await Promise.all([
      this.counters.count(`mgrpin:d:${device.id}`, WINDOW_MS),
      this.counters.count(`mgrpin:r:${device.restaurantId}`, WINDOW_MS)
    ]);
    const locked = deviceFails >= MAX_FAILURES_PER_DEVICE || restaurantFails >= MAX_FAILURES_PER_RESTAURANT;
    // Windows are fixed-size buckets aligned to the epoch, not a rolling timer from the last
    // failure -- this is the time left in the current bucket, a reasonable caller-facing estimate.
    return { locked, lockedForMs: locked ? WINDOW_MS - (Date.now() % WINDOW_MS) : 0 };
  }

  /** Refuses a terminal or restaurant that has guessed wrong too often. */
  private async assertNotLocked(device: Device): Promise<void> {
    const { locked } = await this.lockoutStatus(device);
    if (locked) {
      throw new HttpException({ statusCode: 429, code: 'PIN_LOCKED', message: 'Too many wrong PINs. Ask a manager to try again in a few minutes.' }, 429);
    }
  }

  /**
   * POS audit follow-up #1/#3: a PIN a terminal checks against its own locally-synced copy (the
   * normal offline-first path for staff sign-in and a manager override, both of which only ever
   * reach this service's `signIn`/`verifyManagerPin` AFTER a local guess already succeeds) used
   * to never tell the server about a WRONG local guess at all -- the server's own lockout counters
   * only ever moved for a script calling verify-manager-pin/sign-in directly. Reporting every local
   * failure here too means the same two counters, and the same lockout, cover both paths: a human
   * standing at the counter and a script hitting the API directly are judged by the same rule.
   * Never carries the guessed PIN itself -- there is nothing to verify, only a failure to count.
   */
  async reportFailedAttempt(device: Device, context: 'STAFF_LOGIN' | 'MANAGER_OVERRIDE'): Promise<{ locked: boolean; lockedForMs: number }> {
    const bumps = [this.counters.add(`mgrpin:d:${device.id}`, WINDOW_MS)];
    // Mirrors reject()'s own carve-out (security-audit HIGH kiosk-pin-lockout-01): a KIOSK's wrong
    // guesses still cap out on its own device counter, they just never also lock every OTHER
    // terminal in the building via the shared restaurant-wide one.
    if (device.type !== 'KIOSK') bumps.push(this.counters.add(`mgrpin:r:${device.restaurantId}`, WINDOW_MS));
    await Promise.all(bumps);
    await this.audit.log({ actorType: 'TENANT', actorId: device.id, restaurantId: device.restaurantId, action: 'LOCAL_PIN_ATTEMPT_FAILED', category: 'AUTH', details: { deviceType: device.type, context } });
    return this.lockoutStatus(device);
  }

  private async findStaff(device: Device, pin: string, accept: (roleId: string) => boolean): Promise<FoundStaff | null> {
    const rid = device.restaurantId;
    const rows = await this.prisma.runAsTenant(rid, (tx) => tx.syncedEntity.findMany({ where: { restaurantId: rid, entityType: 'STAFF_USER' }, select: { externalId: true, payload: true } }));
    let matched: FoundStaff | null = null;
    for (const row of rows) {
      const p = row.payload as { branchId?: unknown; deleted?: unknown; isActive?: unknown; roleId?: unknown; pinHash?: unknown; fullName?: unknown; id?: unknown; pinScope?: unknown } | null;
      if (device.branchId && p?.branchId && p.branchId !== device.branchId) continue;
      if (!p || p.deleted === true || p.isActive === false || typeof p.roleId !== 'string' || !accept(p.roleId) || typeof p.pinHash !== 'string') continue;
      // The PIN was hashed under the restaurant id the console had at the time: normally the real one, but staff made before the console was
      // bound to its restaurant carry `pinScope` (or the built-in placeholder id).
      const scopes = [...new Set([rid, typeof p.pinScope === 'string' ? p.pinScope : '', 'rest-jamanvaar-main'].filter(Boolean))];
      if (scopes.some((scope) => this.matches(pin, scope, p.pinHash as string))) matched = { id: typeof p.id === 'string' ? p.id : row.externalId, fullName: typeof p.fullName === 'string' ? p.fullName : 'Staff', roleId: p.roleId };
    }
    return matched;
  }

  private async reject(device: Device, action: string): Promise<never> {
    // security-audit HIGH kiosk-pin-lockout-01: KIOSK is the one device type here with no staff
    // behind it -- any guest at the public self-order screen could hammer wrong PINs and, once
    // the restaurant-wide counter below hit MAX_FAILURES_PER_RESTAURANT, lock every manager
    // override and staff sign-in on every OTHER terminal (POS, Captain, KDS) in the building for
    // the next 10 minutes, repeatably. A KIOSK's own wrong guesses still trip its own per-device
    // limit (brute-forcing one kiosk is still capped), they just never count toward the shared
    // restaurant-wide one that staff-operated terminals rely on each other to stay under.
    const bumps = [this.counters.add(`mgrpin:d:${device.id}`, WINDOW_MS)];
    if (device.type !== 'KIOSK') bumps.push(this.counters.add(`mgrpin:r:${device.restaurantId}`, WINDOW_MS));
    await Promise.all(bumps);
    await this.audit.log({ actorType: 'TENANT', actorId: device.id, restaurantId: device.restaurantId, action, category: 'AUTH', details: { deviceType: device.type } });
    throw new ForbiddenException({ statusCode: 403, code: 'PIN_INVALID', message: 'That PIN was not accepted.' });
  }

  /**
   * Is this a manager PIN? Also returns a short approval token the terminal stamps onto the
   * sensitive action it just unlocked.
   *
   * POS audit follow-up #6: `auditContext` is purely descriptive (unlike `scope`, which the
   * signed approval token itself carries and REFUND's idempotency check later verifies against)
   * -- it has no say in whether this PIN is approved, it only says WHAT was approved, so a
   * high-discount override's amount/percent/order lands in this same audit entry instead of a
   * bare "a manager pin was approved" with no financial detail at all.
   */
  async verifyManagerPin(device: Device, pin: string, scope?: RefundApprovalScope, auditContext?: Record<string, unknown>): Promise<{ approved: true; staffName: string; roleId: string; approvalToken: string; approvalExpiresAt: string; approvalScope?: RefundApprovalScope }> {
    await this.assertNotLocked(device);
    const staff = await this.findStaff(device, pin, (r) => MANAGER_ROLES.includes(r));
    if (!staff) return this.reject(device, 'MANAGER_PIN_REJECTED');
    await this.audit.log({ actorType: 'TENANT', actorId: device.id, restaurantId: device.restaurantId, action: 'MANAGER_PIN_APPROVED', category: 'AUTH', details: { deviceType: device.type, staff: staff.fullName, ...(scope ? { scope } : {}), ...(auditContext ? { context: auditContext } : {}) } });
    const t = this.sessions.issue('approval', { restaurantId: device.restaurantId, deviceId: device.id, staffId: staff.id, role: staff.roleId, name: staff.fullName, scope });
    return { approved: true, staffName: staff.fullName, roleId: staff.roleId, approvalToken: t.token, approvalExpiresAt: t.expiresAt, approvalScope: scope };
  }

  /** A staff member signs in on a terminal: the server checks the PIN and that the role may use this kind of terminal, then issues the session. */
  async signIn(device: Device, pin: string): Promise<{ staffId: string; staffName: string; roleId: string; sessionToken: string; expiresAt: string }> {
    await this.assertNotLocked(device);
    const staff = await this.findStaff(device, pin, (r) => roleMaySignInOn(r, device.type));
    if (!staff) return this.reject(device, 'STAFF_SIGNIN_REJECTED');
    await this.audit.log({ actorType: 'TENANT', actorId: device.id, restaurantId: device.restaurantId, action: 'STAFF_SIGNIN', category: 'AUTH', details: { deviceType: device.type, staff: staff.fullName, role: staff.roleId } });
    const t = this.sessions.issue('session', { restaurantId: device.restaurantId, deviceId: device.id, staffId: staff.id, role: staff.roleId, name: staff.fullName });
    return { staffId: staff.id, staffName: staff.fullName, roleId: staff.roleId, sessionToken: t.token, expiresAt: t.expiresAt };
  }

  /**
   * Keeps a signed-in staff member's proof alive while the terminal is in use, without asking the PIN again. A session lasts
   * SESSION_TTL_MS (12 hours); a counter in use longer than that, or reopened within the owner's 2-hour idle window, used to
   * lose it, and every manager action it then synced (cancel, refund, big discount, credit) was refused as STAFF_UNVERIFIED.
   * The terminal sends the session it holds: it must be genuine, issued to this terminal, still valid, and name someone who is
   * still active with the same role and allowed on this kind of terminal. The terminal itself drops the session after 2 hours
   * of nobody using it, so this never keeps an unattended terminal signed in.
   */
  async renewSession(device: Device, sessionToken: string): Promise<{ staffId: string; staffName: string; roleId: string; sessionToken: string; expiresAt: string }> {
    const claims = this.sessions.verify(sessionToken, device.restaurantId, device.id, 'session');
    const refuse = (): never => { throw new ForbiddenException({ code: 'STAFF_SESSION_NOT_RENEWABLE', message: 'Sign in with the staff PIN again.' }); };
    if (!claims) return refuse();
    const rid = device.restaurantId;
    const row = await this.prisma.runAsTenant(rid, (tx) => tx.syncedEntity.findFirst({ where: { restaurantId: rid, entityType: 'STAFF_USER', externalId: claims.sid }, select: { payload: true } }));
    const p = row?.payload as { branchId?: unknown; deleted?: unknown; isActive?: unknown; roleId?: unknown; fullName?: unknown } | null | undefined;
    if (!p || p.deleted === true || p.isActive === false || p.roleId !== claims.role || !roleMaySignInOn(claims.role, device.type)) return refuse();
    if (device.branchId && p.branchId && p.branchId !== device.branchId) return refuse();
    const name = typeof p.fullName === 'string' ? p.fullName : claims.name;
    const t = this.sessions.issue('session', { restaurantId: rid, deviceId: device.id, staffId: claims.sid, role: claims.role, name });
    return { staffId: claims.sid, staffName: name, roleId: claims.role, sessionToken: t.token, expiresAt: t.expiresAt };
  }

  private matches(pin: string, restaurantId: string, stored: string): boolean {
    if (!stored.startsWith('pinv2:')) return false;
    const [saltHex, hashHex] = stored.slice('pinv2:'.length).split(':');
    if (!saltHex || !hashHex || !/^[0-9a-f]+$/i.test(saltHex) || !/^[0-9a-f]+$/i.test(hashHex)) return false;
    const derived = pbkdf2Sync(`${restaurantId}:${pin}`, Buffer.from(saltHex, 'hex'), 100_000, 32, 'sha256');
    const expected = Buffer.from(hashHex, 'hex');
    return expected.length === derived.length && timingSafeEqual(expected, derived);
  }
}
