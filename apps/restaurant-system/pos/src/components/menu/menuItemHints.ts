import type { ComboDeal, MenuItem } from '@jamanvaar/types';

/**
 * A line that tells apart tiles a cashier would otherwise see as identical (same name, same price): what is in the
 * deal, else its description, else its code. Dishes with a unique name and price get none.
 */
export function menuItemHints(items: MenuItem[], combos: ComboDeal[], allItems: MenuItem[]): Map<string, string> {
  const groups = new Map<string, MenuItem[]>();
  for (const item of items) {
    const key = `${item.name.trim().toLowerCase()}|${item.price}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const nameOf = new Map(allItems.map((i) => [i.id, i.name]));
  const contents = (item: MenuItem) => {
    const combo = combos.find((c) => `combo-${c.id}` === item.id);
    if (!combo) return '';
    return [...combo.mainItemIds, ...combo.sideItemIds, ...combo.drinkItemIds, ...combo.dessertItemIds]
      .map((id) => nameOf.get(id)).filter(Boolean).join(' + ');
  };
  const hints = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (const source of [contents, (i: MenuItem) => i.description?.trim() ?? '', (i: MenuItem) => i.sku]) {
      const values = group.map(source);
      if (values.every(Boolean) && new Set(values).size === group.length) {
        group.forEach((item, at) => hints.set(item.id, values[at]));
        break;
      }
    }
  }
  return hints;
}
