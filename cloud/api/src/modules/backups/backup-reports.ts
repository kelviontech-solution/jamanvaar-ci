import { BadRequestException } from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';

export function csv(rows: unknown[][]) {
  return (
    '\uFEFF' +
    rows
      .map((row) =>
        row
          .map((value) => {
            const text = String(value ?? '');
            const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(text) && typeof value !== 'number' ? "'" + text : text;
            return '"' + safe.replace(/"/g, '""') + '"';
          })
          .join(',')
      )
      .join('\r\n') +
    '\r\n'
  );
}

type Row = Record<string, unknown>;
function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.filter((x) => x && typeof x === 'object') : [];
}

export function selectScope(snapshot: unknown, scope: unknown) {
  if (scope === 'FULL') return snapshot;
  if (scope !== 'MENU') throw new BadRequestException('Unknown recovery scope');
  const items = rows((snapshot as Row)?.syncedEntities).filter((e) =>
    ['MENU_ITEM', 'MENU_CATEGORY'].includes(String(e.entityType))
  );
  if (!items.length) throw new BadRequestException('This snapshot contains no menu records');
  const categories = new Set(items.filter((e) => e.entityType === 'MENU_CATEGORY').map((e) => e.externalId));
  for (const e of items) {
    const payload = e.payload as Row;
    if (
      !e.externalId ||
      !payload ||
      typeof payload !== 'object' ||
      (e.entityType === 'MENU_ITEM' && payload.categoryId && !categories.has(payload.categoryId))
    ) {
      throw new BadRequestException('Incomplete menu or missing parent category');
    }
  }
  return { syncedEntities: items, syncedOrders: [] };
}

export function reportRows(snapshot: unknown) {
  const s = snapshot as Row;
  const records = rows(s?.syncedEntities).map((e) => {
    const data = (e.payload ?? {}) as Row;
    return [
      e.entityType,
      e.externalId,
      data.name,
      data.categoryId ?? data.category,
      data.price,
      data.sku,
      data.currentStock,
      data.unit,
      data.status, null, data.phone, data.totalVisits, data.totalSpend, data.loyaltyPoints, data.lastVisitAt, data.rating, data.comments, data.description, data.amount, data.receivedAt
    ];
  });
  return csv([
    ['Type', 'Record ID', 'Name', 'Category', 'Price', 'SKU', 'Stock', 'Unit', 'Status', 'Order total (paise)', 'Phone', 'Visits', 'Spend (Rs.)', 'Points', 'Last visit', 'Rating', 'Feedback', 'Issue', 'Payment (Rs.)', 'Received'],
    ...records,
    ...rows(s?.syncedOrders).map((o) => ['ORDER', o.externalOrderId, '', '', '', '', '', '', o.status, o.totalAmount, ...Array(10).fill('')])
  ]);
}

function index(snapshot: unknown) {
  const s = snapshot as Row;
  const map = new Map<string, Map<string, unknown>>();
  function add(group: string, id: unknown, value: unknown) {
    if (!map.has(group)) map.set(group, new Map());
    map.get(group)!.set(String(id), value);
  }
  for (const e of rows(s?.syncedEntities)) add(String(e.entityType), e.externalId, e.payload);
  for (const o of rows(s?.syncedOrders)) add('ORDERS', o.externalOrderId, o);
  for (const u of rows(s?.users)) add('ACCOUNTS', u.id, u);
  return map;
}

export function differences(previous: unknown, current: unknown) {
  const left = index(previous),
    right = index(current);
  return [...new Set([...left.keys(), ...right.keys()])].sort().map((group) => {
    const a = left.get(group) ?? new Map(),
      b = right.get(group) ?? new Map();
    const changes = [...new Set([...a.keys(), ...b.keys()])].flatMap((id) => {
      const change = !a.has(id) ? 'Added' : !b.has(id) ? 'Removed' : !isDeepStrictEqual(a.get(id), b.get(id)) ? 'Modified' : '';
      return change ? [{ id, change }] : [];
    });
    return { group, previous: a.size, current: b.size, changes };
  });
}
