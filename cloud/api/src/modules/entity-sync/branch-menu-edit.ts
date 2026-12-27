type Menu = Record<string, unknown>;
/** The reason a terminal writes when an ingredient ran out; a person's own choice never has the ingredient after it. */
const AUTOMATIC = /^Out of stock: /;

/**
 * The menu is shared by every branch, but a branch terminal receives a dish as its own branch sells it (own price,
 * switched off there) and sends the whole dish back when anything about it changes. Without this, one branch's price
 * or "off" became every branch's, and an ingredient running out in one branch took the dish off sale in all of them.
 *
 * Returns what belongs in the shared dish, and the branch's own settings when they changed (null: leave them alone).
 * - A price the branch has set for itself stays the branch's: editing it there changes that branch only.
 * - "Sold out" from the counter, or set automatically because an ingredient ran out, is a fact about that branch.
 * - Restaurant Admin switching a shared dish off by hand still applies to the whole restaurant, as before.
 */
export function splitBranchMenuEdit(input: {
  pushed: Menu;
  base: Menu | null;
  override: Menu | null;
  fromCounter: boolean;
  multiBranch: boolean;
  /** The sender proved it had seen the stored version, so "same as the shared price" is a choice and not an old copy. */
  upToDate: boolean;
}): { payload: Menu; override: Menu | null } {
  const { pushed, base, override } = input;
  if (!base || base.deleted === true) return { payload: pushed, override: null };
  const payload = { ...pushed };
  const next: Menu = { ...(override ?? {}) };
  let changed = false;

  if (typeof override?.price === 'number' && typeof pushed.price === 'number' && typeof base.price === 'number') {
    payload.price = base.price;
    if (pushed.price !== override.price) {
      if (pushed.price !== base.price) {
        next.price = pushed.price;
        changed = true;
      } else if (input.upToDate) {
        delete next.price;
        changed = true;
      }
    }
  }

  // Counted portions of a branch have their own stock API; their availability follows the count.
  if (typeof override?.stockQuantity !== 'number' && typeof pushed.isAvailable === 'boolean') {
    const sharedOn = base.isAvailable !== false;
    const branchHasOwn = typeof override?.isAvailable === 'boolean';
    const branchOn = branchHasOwn ? override!.isAvailable : sharedOn;
    const soldOutHere =
      input.multiBranch && pushed.isAvailable === false && (input.fromCounter || AUTOMATIC.test(String(pushed.soldOutReason ?? '')));
    if (branchHasOwn || (pushed.isAvailable !== branchOn && soldOutHere)) {
      if (pushed.isAvailable !== branchOn) {
        if (pushed.isAvailable === sharedOn) {
          delete next.isAvailable;
          delete next.soldOutReason;
        } else {
          next.isAvailable = pushed.isAvailable;
          if (pushed.isAvailable === false && typeof pushed.soldOutReason === 'string') next.soldOutReason = pushed.soldOutReason;
          else delete next.soldOutReason;
        }
        changed = true;
      }
      for (const field of ['isAvailable', 'soldOutReason']) {
        if (base[field] === undefined) delete payload[field];
        else payload[field] = base[field];
      }
    }
  }
  return { payload, override: changed ? next : null };
}

const canonical = (value: unknown): string =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(',')}]`
    : value && typeof value === 'object'
      ? `{${Object.entries(value as Menu).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`
      : JSON.stringify(value) ?? 'null';
const withoutAvailability = ({ updatedAt: _u, isAvailable: _a, soldOutReason: _r, ...rest }: Menu) => canonical(rest);

/**
 * Whether a counter terminal is only reporting that an ingredient ran out (or is back), which selling food does by
 * itself. That needs no manager: refusing it left the dish on sale to QR and kiosk guests whenever a cashier was signed
 * in. Any other difference from the dish as this branch sees it is a menu edit and still needs one.
 */
export function isAutomaticStockChange(pushed: Menu, base: Menu | null, override: Menu | null): boolean {
  if (!base || base.deleted === true || pushed.deleted === true) return false;
  const seen: Menu = { ...base };
  for (const field of ['price', 'stockQuantity']) if (typeof override?.[field] === 'number') seen[field] = override[field];
  if (typeof override?.isAvailable === 'boolean') {
    seen.isAvailable = override.isAvailable;
    seen.soldOutReason = override.isAvailable ? undefined : override.soldOutReason;
  }
  const wentOff = pushed.isAvailable === false && seen.isAvailable !== false && AUTOMATIC.test(String(pushed.soldOutReason ?? ''));
  const cameBack = pushed.isAvailable === true && seen.isAvailable === false && AUTOMATIC.test(String(seen.soldOutReason ?? ''));
  return (wentOff || cameBack) && withoutAvailability(pushed) === withoutAvailability(seen);
}
