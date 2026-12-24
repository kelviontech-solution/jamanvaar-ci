import { mergeCustomerLoyalty } from '@jamanvaar/types';
import { KeyValueStore } from './key_value_store';
import type { CashMovement, Category, ComboDeal, Coupon, CustomerAccount, CustomerFeedback, CustomerComplaint, SavedCustomerSegment, MarketingCampaign, CustomerCreditPayment, LoyaltyTier, LoyaltyReward, LoyaltyProgramSettings, MenuItem, ModifierGroup, Reservation, ShiftRecord, TaxGroup } from '@jamanvaar/types';
import { db } from './db';

/**
 * Cross-device sync for a list of records that any device may edit (BUG-149) - used for the menu (dishes and
 * categories). It replaces "every device uploads its whole list every 15 seconds", which had three faults:
 * a device overwrote the cloud's newer edit with its own stale copy before it downloaded anything; a deleted
 * dish came back within seconds because whoever still held it re-uploaded it; and the same 135 dishes were
 * re-written on every tick.
 *
 * Instead, like the floor plan (`TableSync`): local edits are detected and stamped with a time, only what
 * changed is pushed, a remote change is applied only when it is newer than the local copy, and a deletion
 * travels as a tombstone that stops the record coming back. A device that has never synced records a baseline
 * instead of stamping, so its untouched starter data can never overwrite a real menu someone else pushed.
 *
 * Deletions are recorded only when a person deletes a record (`recordDeletion`), never inferred from a record
 * being absent: clearing the demo menu on activation, or replacing a menu, must not delete anything in the cloud.
 */

const EPOCH = '1970-01-01T00:00:00.000Z';

interface SyncState {
  /** Signature of every record the last time this device looked; undefined until the first baseline. */
  sigs?: Record<string, string>;
  /** Signature of every record as last pushed to (or received from) the cloud. */
  pushed: Record<string, string>;
  /** Deleted records not yet pushed: id -> deletion time. */
  tombstones: Record<string, string>;
  versions?: Record<string, number>;
  conflicts?: Record<string, Omit<CollectionSyncConflict, 'local'>>;
}

export interface CollectionSyncConflict {
  externalId: string;
  scope: string;
  syncVersion: number;
  remote: Record<string, unknown>;
  local: Record<string, unknown>;
}

export interface CollectionSyncRecord {
  externalId: string;
  payload: Record<string, unknown>;
  baseSyncVersion?: number;
}

type Syncable = { updatedAt?: string };

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(obj[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
export { stable as stableCollectionSignature };

function time(value: unknown): number {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isNaN(ms) ? 0 : ms;
}

export class CollectionSync<T extends Syncable> {
  private memory: SyncState = { pushed: {}, tombstones: {} };
  private loaded = false;
  private storedState: string | null = null;

  constructor(
    private readonly storageKey: string,
    /** The live array (read each time: an app may replace the array itself). */
    private readonly list: () => T[],
    /** Whether a remote payload is a record of this kind at all. */
    private readonly accepts: (remote: Record<string, unknown>) => boolean,
    /** The field that identifies a record: `id`, or `phone` for a customer. */
    private readonly idKey: string = 'id',
    private readonly serialize?: (record: T) => Record<string, unknown>,
    private readonly materialize?: (record: T) => T,
    private readonly merge?: (existing: T, incoming: T) => T
  ) {}

  private idOf(record: T): string {
    return String((record as unknown as Record<string, unknown>)[this.idKey] ?? '');
  }

  private load(): SyncState {
    try {
      const raw = KeyValueStore.get(this.storageKey);
      if (this.loaded && raw === this.storedState) return this.memory;
      this.loaded = true;
      this.storedState = raw;
      this.memory = { pushed: {}, tombstones: {} };
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<SyncState>;
        this.memory = { sigs: parsed.sigs, pushed: parsed.pushed ?? {}, tombstones: parsed.tombstones ?? {}, versions: parsed.versions ?? {}, conflicts: parsed.conflicts ?? {} };
      }
    } catch {
      // Unreadable state just means this device re-baselines.
    }
    return this.memory;
  }

  private save(): void {
    try {
      KeyValueStore.set(this.storageKey, JSON.stringify(this.memory));
      // Another window can update the shared SQLite bookkeeping. Observe its next
      // version instead of treating its acknowledged menu as a fresh local edit.
      this.storedState = KeyValueStore.get(this.storageKey);
    } catch {
      // Storage unavailable - state stays in memory for this session.
    }
  }

  /** What counts as a change: every field except the change time itself. */
  private signature(record: Record<string, unknown>): string {
    const { updatedAt: _ignored, ...rest } = this.serialize ? this.serialize(record as unknown as T) : record;
    return stable(rest);
  }

  /** Records local edits: stamps changed records with `now`. The first call only records a baseline. */
  public stampChanges(now: string = new Date().toISOString()): void {
    const state = this.load();
    const baseline = state.sigs === undefined;
    const sigs: Record<string, string> = state.sigs ?? {};
    for (const record of this.list()) {
      const sig = this.signature(record as unknown as Record<string, unknown>);
      if (!baseline && sigs[this.idOf(record)] !== sig) record.updatedAt = now;
      sigs[this.idOf(record)] = sig;
    }
    state.sigs = sigs;
    this.save();
  }

  /** Called when a person deletes a record, so the deletion reaches the other devices. */
  public recordDeletion(id: string, now: string = new Date().toISOString()): void {
    const state = this.load();
    state.tombstones[id] = now;
    if (state.sigs) delete state.sigs[id];
    // Keep the acknowledged baseline until the tombstone is accepted, so a pull
    // of that unchanged baseline does not turn a deliberate deletion into a conflict.
    this.save();
  }

  /** Everything the cloud has not seen yet: changed records plus pending deletions. */
  public collectSyncRecords(scope?: string): CollectionSyncRecord[] {
    const state = this.load();
    const records: CollectionSyncRecord[] = [];
    for (const record of this.list()) {
      const asRecord = record as unknown as Record<string, unknown>;
      const id = this.idOf(record);
      if (state.conflicts?.[this.versionKey(scope, id)]) continue;
      if (state.pushed[id] !== this.signature(asRecord)) {
        records.push({ externalId: id, ...(scope ? { baseSyncVersion: state.versions?.[this.versionKey(scope, id)] ?? 0 } : {}), payload: structuredClone({ ...(this.serialize ? this.serialize(record) : asRecord), updatedAt: record.updatedAt ?? EPOCH }) });
      }
    }
    for (const [id, at] of Object.entries(state.tombstones)) {
      if (state.conflicts?.[this.versionKey(scope, id)]) continue;
      records.push({ externalId: id, ...(scope ? { baseSyncVersion: state.versions?.[this.versionKey(scope, id)] ?? 0 } : {}), payload: { [this.idKey]: id, deleted: true, updatedAt: at } });
    }
    return records;
  }

  /** Call after the cloud confirmed a push. */
  public markPushed(records: CollectionSyncRecord[], revision?: { scope: string; syncVersion: number }): void {
    const state = this.load();
    for (const r of records) {
      if (revision && Number.isSafeInteger(revision.syncVersion) && revision.syncVersion > 0) {
        const key = this.versionKey(revision.scope, r.externalId);
        (state.versions ??= {})[key] = Math.max(state.versions[key] ?? 0, revision.syncVersion);
      }
      if (r.payload.deleted) {
        delete state.tombstones[r.externalId];
        delete state.pushed[r.externalId];
      } else {
        state.pushed[r.externalId] = this.signature(r.payload);
      }
    }
    this.save();
  }

  /** Applies one record pulled from the cloud. The newer change wins; an older one is ignored. */
  public applyRemote(remote: Record<string, unknown>, opts: { authoritative?: boolean; scope?: string; syncVersion?: number } = {}): void {
    const id = remote?.[this.idKey];
    if (typeof id !== 'string' || !id) return;
    const state = this.load();
    const remoteTime = time(remote.updatedAt);
    const list = this.list();
    const idx = list.findIndex((r) => this.idOf(r) === id);

    if (opts.scope && Number.isSafeInteger(opts.syncVersion) && Number(opts.syncVersion) > 0 && !this.merge) {
      const key = this.versionKey(opts.scope, id), version = opts.syncVersion!;
      if (version < (state.versions?.[key] ?? 0)) return;
      const local = idx >= 0 ? list[idx] as unknown as Record<string, unknown> : null;
      const localDeleted = Boolean(state.tombstones[id]);
      const remoteSig = this.signature(remote);
      const localSig = local ? this.signature(local) : undefined;
      const same = remote.deleted === true ? localDeleted : !localDeleted && localSig === remoteSig;
      const dirty = localDeleted || local !== null && localSig !== state.pushed[id] && (state.pushed[id] !== undefined || time(local.updatedAt) > 0);
      if (!opts.authoritative && dirty && !same) {
        if (remoteSig !== state.pushed[id] || remote.deleted === true) {
          const conflict = { externalId: id, scope: opts.scope, syncVersion: version, remote: structuredClone(remote) };
          const changed = stable(state.conflicts?.[key]) !== stable(conflict);
          (state.conflicts ??= {})[key] = conflict;
          this.save();
          if (changed) db.notify();
          return;
        }
        // The server still has the exact baseline: keep the pending local work.
        (state.versions ??= {})[key] = version;
        if (state.conflicts) delete state.conflicts[key];
        this.save(); return;
      }
      (state.versions ??= {})[key] = version;
      if (state.conflicts) delete state.conflicts[key];
      if (remote.deleted === true) {
        if (idx >= 0) list.splice(idx, 1);
        delete state.tombstones[id]; delete state.pushed[id];
        if (state.sigs) delete state.sigs[id];
        this.save(); if (idx >= 0) db.notify(); return;
      }
      // A server revision is authoritative even if this device's clock is wrong.
      opts = { ...opts, authoritative: true };
    }

    if (remote.deleted === true) {
      if (idx >= 0 && (opts.authoritative || time(list[idx].updatedAt) <= remoteTime)) {
        list.splice(idx, 1);
        if (state.sigs) delete state.sigs[id];
        delete state.pushed[id];
        this.save();
        db.notify();
      }
      return;
    }
    if (!this.accepts(remote)) return;

    // We deleted it more recently than this copy was written: the deletion stands.
    const deletedAt = state.tombstones[id];
    if (!opts.authoritative && deletedAt && time(deletedAt) >= remoteTime) return;

    const parsed = { ...remote } as unknown as T;
    let incoming = this.materialize ? this.materialize(parsed) : parsed;
    if (typeof remote.updatedAt !== 'string') incoming.updatedAt = EPOCH;
    const remoteSig = this.signature(incoming as unknown as Record<string, unknown>);
    if (idx >= 0 && this.merge) incoming = this.merge(list[idx], incoming);

    const unchanged = idx >= 0 && remoteTime === time(list[idx].updatedAt)
      && this.signature(list[idx] as unknown as Record<string, unknown>) === this.signature(incoming as unknown as Record<string, unknown>);

    if (idx < 0) {
      list.push(incoming);
    } else {
      const local = list[idx];
      if (!this.merge && !opts.authoritative && remoteTime < time(local.updatedAt)) return;
      // Update in place: screens may hold references to these objects.
      const target = local as unknown as Record<string, unknown>;
      for (const key of Object.keys(target)) delete target[key];
      Object.assign(target, incoming);
    }

    const applied = this.list().find((r) => this.idOf(r) === id)!;
    const sig = this.signature(applied as unknown as Record<string, unknown>);
    if (state.sigs) state.sigs[id] = sig;
    state.pushed[id] = this.merge ? remoteSig : sig;
    delete state.tombstones[id];
    this.save();
    if (!unchanged) db.notify();
  }

  /** True when this device holds no record of this kind at all. */
  public isEmpty(): boolean {
    return this.list().length === 0;
  }

  /** Completeness checks use identity, not the visible/available item count. */
  public hasRecord(id: string): boolean {
    return this.list().some(record => this.idOf(record) === id);
  }

  private versionKey(scope: string | undefined, id: string): string { return JSON.stringify([scope ?? '', id]); }

  public getConflicts(scope: string): CollectionSyncConflict[] {
    const state = this.load();
    return Object.values(state.conflicts ?? {}).filter(conflict => conflict.scope === scope).map(conflict => ({
      ...structuredClone(conflict), local: structuredClone(state.tombstones[conflict.externalId]
        ? { [this.idKey]: conflict.externalId, deleted: true }
        : this.list().find(record => this.idOf(record) === conflict.externalId) as unknown as Record<string, unknown> ?? { [this.idKey]: conflict.externalId, deleted: true })
    }));
  }

  public resolveConflict(conflict: CollectionSyncConflict, choice: 'SERVER' | 'LOCAL'): void {
    const state = this.load(), key = this.versionKey(conflict.scope, conflict.externalId), saved = state.conflicts?.[key];
    const live = this.getConflicts(conflict.scope).find(item => item.externalId === conflict.externalId);
    if (!saved || !live || stable(saved.remote) !== stable(conflict.remote) || saved.syncVersion !== conflict.syncVersion || stable(live.local) !== stable(conflict.local)) throw new Error('This comparison changed. Review the latest versions before choosing.');
    if (choice === 'LOCAL' && saved.remote.deleted === true) throw new Error('This record was removed. Use the published version, then add a new record if needed.');
    (state.versions ??= {})[key] = saved.syncVersion;
    delete state.conflicts![key];
    if (choice === 'SERVER') {
      delete state.tombstones[conflict.externalId];
      this.save();
      this.applyRemote(saved.remote, { authoritative: true, scope: saved.scope, syncVersion: saved.syncVersion });
    } else {
      state.pushed[conflict.externalId] = this.signature(saved.remote);
      const local = this.list().find(record => this.idOf(record) === conflict.externalId);
      if (local) local.updatedAt = new Date().toISOString();
      else if (state.tombstones[conflict.externalId]) state.tombstones[conflict.externalId] = new Date().toISOString();
      this.save(); db.notify();
    }
  }

  /** Forget all bookkeeping: the next stamp is a fresh baseline (used when a device is activated to a restaurant). */
  public reset(): void {
    this.memory = { pushed: {}, tombstones: {} };
    this.loaded = true;
    this.save();
  }
}

export const MenuItemSync = new CollectionSync<MenuItem>(
  'jamanvaar_menu_item_sync_v1',
  () => db.menuItems,
  (r) => typeof r.name === 'string' && r.name.length > 0
);

/**
 * A dish's modifier groups and its tax group are part of its price, so they travel with the menu. The guest ordering
 * page prices from the restaurant's OWN groups and rates (never a platform-wide list), which means the restaurant has to
 * publish them next to its dishes.
 */
export const ModifierGroupSync = new CollectionSync<ModifierGroup & { updatedAt?: string }>(
  'jamanvaar_modifier_group_sync_v1',
  () => db.modifierGroups as Array<ModifierGroup & { updatedAt?: string }>,
  (r) => typeof r.name === 'string' && r.name.length > 0 && Array.isArray(r.options)
);

export const TaxGroupSync = new CollectionSync<TaxGroup & { updatedAt?: string }>(
  'jamanvaar_tax_group_sync_v1',
  () => db.taxGroups as Array<TaxGroup & { updatedAt?: string }>,
  (r) => typeof r.name === 'string' && r.name.length > 0
);

export const CategorySync = new CollectionSync<Category>(
  'jamanvaar_menu_category_sync_v1',
  () => db.categories,
  (r) => typeof r.name === 'string' && r.name.length > 0
);

// Kiosk Admin's combos and coupons and the guests' feedback (BUG-130/133/136): each lives in one device's local
// storage, so none of it reached the other devices. Same rules as the menu.
export const ComboSync = new CollectionSync<ComboDeal>(
  'jamanvaar_combo_sync_v1',
  () => db.combos,
  (r) => typeof r.name === 'string' && r.name.length > 0
);

export const CouponSync = new CollectionSync<Coupon>(
  'jamanvaar_coupon_sync_v1',
  () => db.coupons,
  (r) => typeof r.code === 'string' && r.code.length > 0
);

export const FeedbackSync = new CollectionSync<CustomerFeedback>(
  'jamanvaar_feedback_sync_v1',
  () => db.feedbacks,
  (r) => typeof r.rating === 'number'
);

// A complaint is edited after creation (status, assignment, resolution notes) from whichever
// device a staff member next opens it on, so the newest change must win (LAST_CHANGE_WINS_TYPES
// in the cloud service) rather than whichever device happens to sync first.
export const ComplaintSync = new CollectionSync<CustomerComplaint>(
  'jamanvaar_complaint_sync_v1',
  () => db.complaints,
  (r) => typeof r.description === 'string' && typeof r.category === 'string' && typeof r.status === 'string'
);

// Console-authored (owner/manager build these), same authority shape as LoyaltyTierSync/CouponSync.
export const SavedSegmentSync = new CollectionSync<SavedCustomerSegment>(
  'jamanvaar_saved_segment_sync_v1',
  () => db.savedSegments,
  (r) => typeof r.name === 'string' && r.name.length > 0 && typeof r.filter === 'object'
);

// Campaigns and their "already sent to" list (FX-09): used to live on one Restaurant Admin machine only, so a
// second console (or a reinstall) lost them and could message the same guests again.
export const MarketingCampaignSync = new CollectionSync<MarketingCampaign & { updatedAt?: string }>(
  'jamanvaar_marketing_campaign_sync_v1',
  () => db.marketingCampaigns as Array<MarketingCampaign & { updatedAt?: string }>,
  (r) => typeof r.name === 'string' && typeof r.messageTemplate === 'string' && Array.isArray(r.sentToPhones)
);

// Restaurant Admin configures these (tier point multipliers, the rewards catalog), but POS and Captain
// only ever read them — nothing synced either collection before, so a customer's real tier or an active
// reward never reached the counter where a purchase is actually rung up or a reward actually redeemed.
export const LoyaltyTierSync = new CollectionSync<LoyaltyTier & { updatedAt?: string }>(
  'jamanvaar_loyalty_tier_sync_v1',
  () => db.loyaltyTiers as Array<LoyaltyTier & { updatedAt?: string }>,
  (r) => typeof r.name === 'string' && r.name.length > 0
);

export const LoyaltyRewardSync = new CollectionSync<LoyaltyReward & { updatedAt?: string }>(
  'jamanvaar_loyalty_reward_sync_v1',
  () => db.loyaltyRewards as Array<LoyaltyReward & { updatedAt?: string }>,
  (r) => typeof r.name === 'string' && r.name.length > 0 && typeof r.pointsCost === 'number'
);

// The base earn rate (points per ₹ spent, before any tier multiplier): a single-row "collection" (id is
// always 'default'), reusing CollectionSync's diffing and conflict resolution instead of a second
// single-object sync mechanism — see LoyaltyProgramSettings.
export const LoyaltyProgramSettingsSync = new CollectionSync<LoyaltyProgramSettings>(
  'jamanvaar_loyalty_program_settings_sync_v1',
  () => db.loyaltyProgramSettings,
  (r) => typeof r.earnPoints === 'number' && typeof r.perRupeesSpent === 'number'
);

// Guests (BUG-159): registered at the POS, but the owner's CRM in Restaurant Admin never saw them. A guest is
// identified by phone number.
export const CustomerSync = new CollectionSync<CustomerAccount>(
  'jamanvaar_customer_sync_v1',
  () => db.customerAccounts,
  (r) => typeof r.phone === 'string' && r.phone.length > 0,
  'phone', undefined, undefined, mergeCustomerLoyalty
);

// B2-056: cash-drawer shifts and their cash movements (payouts/cash-drops) only ever lived on the
// POS device that opened them — Restaurant Admin's own Shift & Cash Drawer Ledger, Reconciliation
// and Official EOD Z-Report pages read from a local `db.shifts`/`db.cashMovements` that never
// received them, so it showed "No Active Register Shift" while POS had one genuinely open. Only
// POS ever opens/edits its own shift, so this is push-from-POS, pull-everywhere-else, the same
// shape as the menu. `ShiftRepository.getActiveShift()` already recomputes totals from this
// device's own (already-synced) orders on every read, so a synced-in shift's *identity* (id,
// status, openedAt, cashierName, posId) is what matters — its pulled totals get immediately
// overwritten by that device's own correct recompute the next time anything reads it.
export const ShiftSync = new CollectionSync<ShiftRecord>(
  'jamanvaar_shift_sync_v1',
  () => db.shifts,
  (r) => typeof r.posId === 'string' && r.posId.length > 0 && typeof r.status === 'string'
);

export const CashMovementSync = new CollectionSync<CashMovement>(
  'jamanvaar_cash_movement_sync_v1',
  () => db.cashMovements,
  (r) => typeof r.shiftId === 'string' && r.shiftId.length > 0
);

// Bookings: taken in Restaurant Admin, but the table hold has to show on the Captain's and the counter's floor too.
export const ReservationSync = new CollectionSync<Reservation>(
  'jamanvaar_reservation_sync_v1',
  () => db.reservations,
  (r) => typeof r.customerName === 'string' && typeof r.reservationTime === 'string'
);

// C-04: House Account settlements. Recorded at Restaurant Admin or the counter, read by both.
export const CustomerCreditPaymentSync = new CollectionSync<CustomerCreditPayment>(
  'jamanvaar_customer_credit_payment_sync_v1',
  () => db.customerCreditPayments,
  (r) => typeof r.phone === 'string' && typeof r.amount === 'number'
);
