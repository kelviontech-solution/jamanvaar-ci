import type { TaxGroup } from '@jamanvaar/types';
import { db, TaxAuthoring, TaxGroupSync, newAuthoringId } from '@jamanvaar/database';
import { formatTaxPercent, resolveDefaultTaxGroup } from '@jamanvaar/utils';

/**
 * The admin's view of tax: one restaurant-wide GST rate plus, rarely, a few dishes with another rate.
 * Tax groups stay the stored form because every app prices from them, but the admin never manages them by hand.
 */
export const STANDARD_GST_PERCENT = 5;
export const GST_RATES = [0, 5, 18, 40] as const;

export const groupRate = (g: Pick<TaxGroup, 'cgstPercent' | 'sgstPercent' | 'igstPercent'>): number => (g.cgstPercent ?? 0) + (g.sgstPercent ?? 0) || (g.igstPercent ?? 0);
export const gstName = (rate: number): string => (rate === 0 ? 'No GST' : `GST ${formatTaxPercent(rate)}%`);

export interface GstException { itemId: string; name: string; rate: number }
export interface GstSettings {
  /** False when the restaurant has never chosen: dishes without a rate of their own carry no tax. */
  configured: boolean;
  chargesGst: boolean;
  /** On the GST composition scheme: no tax on bills, and each one is printed as a bill of supply. */
  composition: boolean;
  rate: number;
  inclusive: boolean;
  exceptions: GstException[];
}

export function readGstSettings(): GstSettings {
  const standard = resolveDefaultTaxGroup(db.taxGroups);
  const rate = standard ? groupRate(standard) : STANDARD_GST_PERCENT;
  const active = new Map(db.taxGroups.filter((g) => g.isActive).map((g) => [g.id, g]));
  const exceptions = db.menuItems.flatMap((item) => {
    const own = active.get(item.taxGroupId ?? '');
    if (item.archivedAt || !own || own.id === standard?.id) return [];
    if (standard && groupRate(own) === rate && own.isInclusive === standard.isInclusive) return [];
    return [{ itemId: item.id, name: item.name, rate: groupRate(own) }];
  });
  return { configured: !!standard, chargesGst: rate > 0, composition: rate === 0 && standard?.isComposition === true, rate, inclusive: standard?.isInclusive ?? false, exceptions: exceptions.sort((a, b) => a.name.localeCompare(b.name)) };
}

function removeGroup(id: string): void {
  db.taxGroups = db.taxGroups.filter((g) => g.id !== id);
  TaxGroupSync.recordDeletion(id);
}

const moveDishes = (fromId: string, toId: string): void => {
  for (const item of db.menuItems) if (item.taxGroupId === fromId) item.taxGroupId = toId;
};

/** Merges groups that mean the same thing and removes the ones nothing uses. */
function tidy(standard: TaxGroup): void {
  const keptByRate = new Map<number, TaxGroup>([[groupRate(standard), standard]]);
  for (const group of [...db.taxGroups]) {
    if (group.id === standard.id) continue;
    // A switched-off group already charges its dishes the default rate, so they move to it.
    const target = group.isActive ? keptByRate.get(groupRate(group)) : standard;
    if (target) moveDishes(group.id, target.id);
    if (target || !db.menuItems.some((i) => i.taxGroupId === group.id)) { removeGroup(group.id); continue; }
    const rate = groupRate(group);
    // One rule for the whole menu: every rate is either in the price or added on top.
    Object.assign(group, { name: gstName(rate), isInclusive: standard.isInclusive, isDefault: false, isComposition: false });
    keptByRate.set(rate, group);
  }
}

export function saveGstSettings(input: { chargesGst: boolean; rate: number; inclusive: boolean; composition?: boolean }): GstSettings {
  const rate = input.chargesGst ? input.rate : 0;
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Error('Enter a GST rate between 0 and 100.');
  if (input.chargesGst && rate === 0) throw new Error('Enter a GST rate above 0, or choose "No GST".');
  const current = resolveDefaultTaxGroup(db.taxGroups)
    ?? db.taxGroups.filter((g) => g.isActive && groupRate(g) === rate).sort((a, b) => TaxAuthoring.usedBy(b.id).length - TaxAuthoring.usedBy(a.id).length)[0];
  const saved = TaxAuthoring.save({
    id: current?.id, name: gstName(rate), cgstPercent: rate / 2, sgstPercent: rate / 2, igstPercent: rate,
    isInclusive: input.inclusive, isActive: true, isDefault: true, isComposition: !input.chargesGst && input.composition === true
  });
  const standard = db.taxGroups.find((g) => g.id === saved.id)!;
  // A restaurant that does not charge GST charges it on no dish at all.
  if (!input.chargesGst) for (const group of db.taxGroups) if (group.id !== standard.id) moveDishes(group.id, standard.id);
  tidy(standard);
  db.notify();
  return readGstSettings();
}

/** The group for a rate, reusing the restaurant's own rather than adding a second one that means the same. */
export function taxGroupIdForRate(rate: number): string {
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Error('Enter a GST rate between 0 and 100.');
  const standard = resolveDefaultTaxGroup(db.taxGroups);
  if (standard && groupRate(standard) === rate) return standard.id;
  const inclusive = standard?.isInclusive ?? false;
  const existing = db.taxGroups.find((g) => g.isActive && groupRate(g) === rate && g.isInclusive === inclusive);
  if (existing) return existing.id;
  return TaxAuthoring.save({ id: newAuthoringId('tax'), name: gstName(rate), cgstPercent: rate / 2, sgstPercent: rate / 2, igstPercent: rate, isInclusive: inclusive, isActive: true, isDefault: false }).id;
}

/** Gives dishes their own rate, or `null` to put them back on the restaurant's rate. */
export function setDishGst(itemIds: string[], rate: number | null): GstSettings {
  const standard = resolveDefaultTaxGroup(db.taxGroups);
  if (!standard) throw new Error('Save the restaurant GST first.');
  const id = rate === null ? standard.id : taxGroupIdForRate(rate);
  const wanted = new Set(itemIds);
  for (const item of db.menuItems) if (wanted.has(item.id)) item.taxGroupId = id;
  tidy(standard);
  db.notify();
  return readGstSettings();
}

/** What a ₹100 dish comes to, for the example on the page. */
export function gstExample(rate: number, inclusive: boolean, price = 100): { base: number; cgst: number; sgst: number; total: number } {
  const tax = Math.round((price * rate * 100) / (inclusive ? 100 + rate : 100)) / 100;
  const cgst = Math.round((tax * 100) / 2) / 100;
  return { base: inclusive ? Math.round((price - tax) * 100) / 100 : price, cgst, sgst: Math.round((tax - cgst) * 100) / 100, total: inclusive ? price : Math.round((price + tax) * 100) / 100 };
}
