type Row = Record<string, unknown>;
const list = (x: unknown): Row[] => (Array.isArray(x) ? x.filter((v) => v && typeof v === 'object') : []);
export const crm = [
  ['CUSTOMER', 'Customers', 'Name|Phone|Visits|Spend (Rs.)|Points|Last visit', 'name phone totalVisits totalSpend loyaltyPoints lastVisitAt'],
  ['CUSTOMER_CREDIT_PAYMENT', 'Credit payments', 'Customer|Phone|Paid (Rs.)|Method|Received', 'customerName phone amount method receivedAt'],
  ['CUSTOMER_FEEDBACK', 'Guest feedback', 'Rating|Comments|Received', 'rating comments createdAt'],
  ['CUSTOMER_COMPLAINT', 'Complaints', 'Number|Category|Issue|Priority|Status', 'number category description priority status'],
  ['CUSTOMER_SEGMENT', 'Customer groups', 'Group|Updated', 'name updatedAt']
];
const groups = [
  ...crm,
  ['MENU_CATEGORY', 'Categories', 'Name', 'name'],
  ['MENU_ITEM', 'Menu', 'Dish|Category|Price (Rs.)|SKU', 'name categoryId price sku'],
  ['INVENTORY_ITEM', 'Inventory', 'Item|Stock|Unit|Status|Supplier', 'name currentStock unit status supplierName'],
  ['syncedOrders', 'Orders', 'Order|Type|Total (Rs.)|Payment|Status', 'externalOrderId orderType totalAmount paymentStatus status'],
  ['branches', 'Branches', 'Name|City|Status', 'name city status'],
  ['users', 'Staff', 'Name|Role|Status', 'fullName role status'],
  ['devices', 'Devices', 'Name|Type|Status', 'name type status']
];
export function snapshotView(snapshot: unknown, section = '', query = '', offset = 0) {
  const data = snapshot as Row;
  const entities = list(data.syncedEntities);
  const buckets = new Map<string, Row[]>();
  const categories = new Map<string, string>();
  for (const e of entities) {
    const key = String(e.entityType);
    const payload = (e.payload || {}) as Row;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(payload);
    if (key === 'MENU_CATEGORY') categories.set(String(e.externalId), String(payload.name || ''));
  }
  const sections = groups.map(([key, label]) => ({ key, label, count: (buckets.get(key) ?? list(data[key])).length }));
  const [key, , headers, fields] = groups.find((g) => g[0] === section) ?? groups[0];
  const source = buckets.get(key) ?? list(data[key]);
  const term = query.trim().toLowerCase();
  const rows: string[][] = [];
  let total = 0;
  for (const record of source) {
    const row = fields.split(' ').map((field) => {
      const v = record[field];
      if (v == null || typeof v === 'object') return '';
      if (field === 'categoryId') return categories.get(String(v)) || String(v);
      if (field === 'totalAmount') return (Number(v) / 100).toFixed(2);
      return String(v);
    });
    if (term && !row.some((cell) => cell.toLowerCase().includes(term))) continue;
    if (total++ >= offset && rows.length < 30) rows.push(row);
  }
  return { sections, key, columns: headers.split('|'), rows, total, offset };
}
