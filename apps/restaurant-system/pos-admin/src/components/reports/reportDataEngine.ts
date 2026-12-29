import { db, isUnpaidOpenOrder, BusinessDayRepository, resolveOperatingProfile, InventoryControl } from '@jamanvaar/database';
import { Order, StockMovement, User } from '@jamanvaar/types';
import { formatDate } from '@jamanvaar/utils';

/**
 * R02: every preset below used to anchor on `new Date(y, m, d, 0, 0, 0, 0)` — the *device's* local
 * midnight, via the JS Date constructor's own local-timezone interpretation — instead of the
 * restaurant's configured timezone and business-day cutoff hour (e.g. a 6:30 PM UTC start for an
 * Asia/Kolkata restaurant with the default 00:00 IST cutoff). A UTC-clocked device and an IST
 * restaurant disagreed by a full business day on what "Today" even meant. Billing/EOD already get
 * this right through `BusinessDayRepository.getCanonicalBusinessDate`; these helpers put reports on
 * the exact same authoritative boundary instead of reinventing a device-local one.
 */
function zonedTimeToUtc(y: number, m: number, d: number, hour: number, timezone: string): Date {
  const utcGuess = Date.UTC(y, m - 1, d, hour, 0, 0, 0);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(new Date(utcGuess)).reduce((acc, p) => { acc[p.type] = p.value; return acc; }, {} as Record<string, string>);
  const asIfUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return new Date(utcGuess - (asIfUtc - utcGuess));
}

function businessDayStartUtc(dateKey: string, profile: { timezone: string; cutoffHour: number }): Date {
  const [y, m, d] = dateKey.split('-').map(Number);
  return zonedTimeToUtc(y, m, d, profile.cutoffHour, profile.timezone);
}

function currentOperatingProfile() {
  return resolveOperatingProfile(db.restaurant, db.outlet);
}

export type ReportPeriodPreset =
  | 'TODAY'
  | 'YESTERDAY'
  | 'LAST_7_DAYS'
  | 'LAST_30_DAYS'
  | 'THIS_MONTH'
  | 'LAST_MONTH'
  | 'THIS_YEAR'
  | 'CUSTOM';

export type ComparePeriodPreset =
  | 'NONE'
  | 'PREVIOUS_PERIOD'
  | 'PREVIOUS_DAY'
  | 'PREVIOUS_WEEK'
  | 'PREVIOUS_MONTH'
  | 'PREVIOUS_YEAR';

export type ReportCategoryKey =
  | 'SALES'
  | 'MENU'
  | 'FINANCIAL'
  | 'OPERATIONS'
  | 'CUSTOMERS'
  | 'INVENTORY';

export type ReportDesignTheme =
  | 'MODERN_RESTAURANT'
  | 'CLASSIC_ACCOUNTING'
  | 'EXECUTIVE_DASHBOARD'
  | 'COMPACT_POS'
  | 'PREMIUM_INSIGHTS';

export interface ReportDateRange {
  startDate: Date;
  endDate: Date;
  preset: ReportPeriodPreset;
  label: string;
}

export interface ReportFilterOptions {
  orderType?: string;
  paymentMethod?: string;
  categoryId?: string;
  station?: string;
  captainId?: string;
  cashierId?: string;
  tableNumber?: string;
  customerPhone?: string;
  searchQuery?: string;
}

export interface MetricWithVariance {
  current: number;
  previous?: number;
  diffPercent?: number;
  diffAmount?: number;
  isPositiveGood?: boolean;
}

export interface ReportSummaryMetrics {
  grossSales: MetricWithVariance;
  discountAmount: MetricWithVariance;
  cgstAmount: MetricWithVariance;
  sgstAmount: MetricWithVariance;
  totalTax: MetricWithVariance;
  netSales: MetricWithVariance;
  ordersCount: MetricWithVariance;
  avgOrderValue: MetricWithVariance;
  cashCollected: MetricWithVariance;
  upiCollected: MetricWithVariance;
  cardCollected: MetricWithVariance;
  splitCollected: MetricWithVariance;
  otherCollected: MetricWithVariance;
  refundsCount: MetricWithVariance;
  refundsAmount: MetricWithVariance;
  cancelledCount: MetricWithVariance;
  cancelledAmount: MetricWithVariance;
  totalGuests: MetricWithVariance;
  avgPrepTimeMinutes: MetricWithVariance;
}

export interface HourlySalesBucket {
  hour: number;
  label: string;
  sales: number;
  ordersCount: number;
  avgOrderValue: number;
}

export interface DayRow {
  dateKey: string;
  displayDate: string;
  ordersCount: number;
  grossSales: number;
  discount: number;
  tax: number;
  netSales: number;
  cash: number;
  upi: number;
  card: number;
  avgOrderValue: number;
}

export interface DishPerformanceRow {
  id: string;
  name: string;
  sku: string;
  categoryName: string;
  quantitySold: number;
  grossRevenue: number;
  avgSellingPrice: number;
  revenueSharePercent: number;
  /** Null when this dish has no active recipe, or the recipe is missing an ingredient cost — never guessed. */
  foodCostEstimate: number | null;
  grossMarginPercent: number | null;
}

/** Real ingredient cost for one dish from its active recipe, or null if there's no recipe or a cost is missing. Mirrors the server's own `dishMargins` (operations-analytics.ts) so Reports and Operations Hub never disagree. */
function recipeFoodCost(menuItemId: string): number | null {
  const recipe = db.recipes.find((r) => r.menuItemId === menuItemId && r.isActive !== false);
  if (!recipe?.ingredients.length) return null;
  let cost = 0;
  for (const ingredient of recipe.ingredients) {
    const item = db.inventoryItems.find((i) => i.id === ingredient.inventoryItemId);
    const unitCost = item?.costPerUnit;
    if (typeof unitCost !== 'number' || !Number.isFinite(unitCost) || unitCost < 0) return null;
    if (typeof ingredient.quantityPerPortion !== 'number' || !Number.isFinite(ingredient.quantityPerPortion) || ingredient.quantityPerPortion < 0) return null;
    cost += unitCost * ingredient.quantityPerPortion;
  }
  return cost;
}

export interface CategoryPerformanceRow {
  categoryId: string;
  categoryName: string;
  dishesCount: number;
  itemsSold: number;
  grossRevenue: number;
  revenueSharePercent: number;
}

export interface TablePerformanceRow {
  tableNumber: string;
  tableName: string;
  capacity: number;
  ordersCount: number;
  grossSales: number;
  avgOrderValue: number;
  turnoverCount: number;
}

export interface StaffPerformanceRow {
  staffId: string;
  staffName: string;
  role: string;
  ordersCount: number;
  grossSales: number;
  avgOrderValue: number;
  cashCollected: number;
  upiCollected: number;
  cardCollected: number;
}

export interface StationPerformanceRow {
  stationName: string;
  kotCount: number;
  itemsCount: number;
  // null when no KOT at this station in-range has actually reached READY
  // yet — there is no real timing data to average, so we say so instead
  // of guessing a number.
  avgPrepMinutes: number | null;
  delayedKotCount: number;
}

export interface CustomerReportRow {
  phone: string;
  name?: string;
  ordersInRange: number;
  spendInRange: number;
  lastVisitAt?: string;
  tags?: string[];
}

export interface CustomerReportResult {
  matchedOrders: number;
  unmatchedOrders: number;
  newCustomers: number;
  repeatCustomers: number;
  topSpenders: CustomerReportRow[];
  avgSpendPerVisit: MetricWithVariance;
  /** Share of customers seen in the period who came two or more times in it (0-100). */
  repeatVisitRatePercent: number;
  /** Lifetime value: the customers with the highest all-time spend, independent of the period. */
  lifetimeTop: Array<{ phone: string; name?: string; lifetimeSpend: number; lifetimeVisits: number; avgOrderValue: number }>;
  avgLifetimeSpend: number;
}

/** Food cost and gross margin from the sales mix: only dishes with a complete recipe are costed, never guessed. */
export interface FoodCostSummary {
  costedRevenue: number;
  costedFoodCost: number;
  foodCostPercent: number | null;
  grossMarginPercent: number | null;
  uncostedDishes: number;
  uncostedRevenue: number;
}

export interface PurchaseConsumptionRow {
  itemId: string;
  itemName: string;
  unit: string;
  purchasedQty: number;
  purchasedValue: number;
  soldQty: number;
  wastedQty: number;
  adjustedQty: number;
  consumedValue: number;
}

export interface LoyaltyReportResult {
  pointsIssued: number;
  pointsRedeemed: number;
  pointsReversed: number;
  outstandingPoints: number;
  customersWithBalance: number;
  topBalances: Array<{ phone: string; name?: string; points: number }>;
}

export interface InventoryReportRow {
  itemId: string;
  name: string;
  sku: string;
  currentStock: number;
  unit: string;
  status: 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK';
  costImpactInRange?: number;
}

export interface InventoryMovementSummary {
  type: StockMovement['type'];
  count: number;
  quantityTotal: number;
  costImpactTotal: number;
}

export interface InventoryReportResult {
  lowStock: InventoryReportRow[];
  movementsInRange: InventoryMovementSummary[];
  topWastageByCost: InventoryReportRow[];
}

export interface GstTaxBreakdownRow {
  taxRatePercent: number;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  totalTax: number;
  invoicesCount: number;
}

export interface EodReconciliationData {
  openingCash: number;
  cashSales: number;
  cashRefunds: number;
  cashExpenses: number;
  expectedCash: number;
  // null until the business day(s) covering this range have actually been
  // closed with a manager-entered cash count — never fabricated to match
  // expectedCash, since that would hide a real shortage/overage.
  actualCashCounted: number | null;
  cashDifference: number | null;
  isBalanced: boolean | null;
  upiSales: number;
  cardSales: number;
  totalSales: number;
  totalOrders: number;
  cancelledOrders: number;
  discountsTotal: number;
  taxTotal: number;
}

export class ReportDataEngine {
  /**
   * Resolve Date Range from Preset or Custom Dates
   */
  public static getDateRange(preset: ReportPeriodPreset, customStart?: string, customEnd?: string): ReportDateRange {
    const now = new Date();
    const profile = currentOperatingProfile();
    const todayKey = BusinessDayRepository.getCanonicalBusinessDate(now).dateKey;
    const todayStart = businessDayStartUtc(todayKey, profile);
    // Business "end of today" is the live, still-running day: up to now, not up to a fixed 23:59:59
    // that a cutoff-hour restaurant (e.g. cutoff 05:00) would never actually reach before the next
    // business day has already begun.
    const todayEndLive = now;
    const todayEndFull = new Date(todayStart.getTime() + 86400000 - 1);

    switch (preset) {
      case 'TODAY':
        // The label must show the canonical business date (todayStart), not the wall-clock
        // calendar date (now): near a cutoff-hour boundary the two disagree -- e.g. a 5am cutoff
        // restaurant at 2am is still inside yesterday's business day, but the wall clock has
        // already rolled to the new calendar date. Orders/Billing read the business date; this
        // label used to read the wall clock instead, so the two screens showed different dates
        // for what both called "Today" (the owner audit's confirmed finding).
        return {
          startDate: todayStart,
          endDate: todayEndLive,
          preset,
          label: `Today (${formatDate(todayStart)})`
        };

      case 'YESTERDAY': {
        const yStart = new Date(todayStart.getTime() - 86400000);
        const yEnd = new Date(todayStart.getTime() - 1);
        return {
          startDate: yStart,
          endDate: yEnd,
          preset,
          label: `Yesterday (${formatDate(yStart)})`
        };
      }

      case 'LAST_7_DAYS': {
        const s = new Date(todayStart.getTime() - 6 * 86400000);
        return {
          startDate: s,
          endDate: todayEndLive,
          preset,
          label: `Last 7 Days (${formatDate(s)} - ${formatDate(todayStart)})`
        };
      }

      case 'LAST_30_DAYS': {
        const s = new Date(todayStart.getTime() - 29 * 86400000);
        return {
          startDate: s,
          endDate: todayEndLive,
          preset,
          label: `Last 30 Days (${formatDate(s)} - ${formatDate(todayStart)})`
        };
      }

      case 'THIS_MONTH': {
        const s = businessDayStartUtc(`${todayKey.slice(0, 7)}-01`, profile);
        return {
          startDate: s,
          endDate: todayEndLive,
          preset,
          label: `This Month (${s.toLocaleString('default', { month: 'long', year: 'numeric', timeZone: profile.timezone })})`
        };
      }

      case 'LAST_MONTH': {
        const thisMonthStart = businessDayStartUtc(`${todayKey.slice(0, 7)}-01`, profile);
        const e = new Date(thisMonthStart.getTime() - 1);
        // Walk back from the first of this month to find the first of the previous one — robust
        // across year boundaries without reconstructing a new local Date from parts.
        const lastMonthProbe = new Date(thisMonthStart.getTime() - 86400000);
        const lastMonthKey = BusinessDayRepository.getCanonicalBusinessDate(lastMonthProbe).dateKey;
        const s = businessDayStartUtc(`${lastMonthKey.slice(0, 7)}-01`, profile);
        return {
          startDate: s,
          endDate: e,
          preset,
          label: `Last Month (${s.toLocaleString('default', { month: 'long', year: 'numeric', timeZone: profile.timezone })})`
        };
      }

      case 'THIS_YEAR': {
        const s = businessDayStartUtc(`${todayKey.slice(0, 4)}-01-01`, profile);
        return {
          startDate: s,
          endDate: todayEndLive,
          preset,
          label: `This Year (${todayKey.slice(0, 4)})`
        };
      }

      case 'CUSTOM':
      default: {
        const s = customStart ? businessDayStartUtc(customStart, profile) : todayStart;
        const e = customEnd ? new Date(businessDayStartUtc(customEnd, profile).getTime() + 86400000 - 1) : todayEndFull;
        return {
          startDate: s,
          endDate: e,
          preset: 'CUSTOM',
          label: `${formatDate(s)} - ${formatDate(e)}`
        };
      }
    }
  }

  /**
   * Resolve Comparison Date Range
   */
  public static getCompareDateRange(current: ReportDateRange, comparePreset: ComparePeriodPreset): ReportDateRange | null {
    if (comparePreset === 'NONE') return null;

    const curStart = current.startDate.getTime();
    const curEnd = current.endDate.getTime();
    const durationMs = curEnd - curStart;

    if (comparePreset === 'PREVIOUS_PERIOD') {
      const prevEnd = new Date(curStart - 1);
      const prevStart = new Date(prevEnd.getTime() - durationMs);
      return {
        startDate: prevStart,
        endDate: prevEnd,
        preset: 'CUSTOM',
        label: `Previous Period (${formatDate(prevStart)} - ${formatDate(prevEnd)})`
      };
    }

    if (comparePreset === 'PREVIOUS_DAY') {
      const pStart = new Date(current.startDate);
      pStart.setDate(pStart.getDate() - 1);
      const pEnd = new Date(current.endDate);
      pEnd.setDate(pEnd.getDate() - 1);
      return {
        startDate: pStart,
        endDate: pEnd,
        preset: 'CUSTOM',
        label: `Previous Day (${formatDate(pStart)})`
      };
    }

    if (comparePreset === 'PREVIOUS_WEEK') {
      const pStart = new Date(current.startDate);
      pStart.setDate(pStart.getDate() - 7);
      const pEnd = new Date(current.endDate);
      pEnd.setDate(pEnd.getDate() - 7);
      return {
        startDate: pStart,
        endDate: pEnd,
        preset: 'CUSTOM',
        label: `Previous Week (${formatDate(pStart)} - ${formatDate(pEnd)})`
      };
    }

    if (comparePreset === 'PREVIOUS_MONTH') {
      const pStart = new Date(current.startDate);
      pStart.setMonth(pStart.getMonth() - 1);
      const pEnd = new Date(current.endDate);
      pEnd.setMonth(pEnd.getMonth() - 1);
      return {
        startDate: pStart,
        endDate: pEnd,
        preset: 'CUSTOM',
        label: `Previous Month (${formatDate(pStart)} - ${formatDate(pEnd)})`
      };
    }

    if (comparePreset === 'PREVIOUS_YEAR') {
      const pStart = new Date(current.startDate);
      pStart.setFullYear(pStart.getFullYear() - 1);
      const pEnd = new Date(current.endDate);
      pEnd.setFullYear(pEnd.getFullYear() - 1);
      return {
        startDate: pStart,
        endDate: pEnd,
        preset: 'CUSTOM',
        label: `Previous Year (${pStart.getFullYear()})`
      };
    }

    return null;
  }

  /**
   * Filter orders by date range and additional criteria
   *
   * B2-041: this only ever excluded CANCELLED orders, so every order sent to the kitchen (or a
   * kiosk "pay at counter" checkout the guest walked away from) but never actually paid counted
   * here as a "completed transaction" and as cash/UPI collected — the exact BUG-151 defect
   * already fixed on the Dashboard and Payments & Split pages (both of which use a different
   * code path, `CentralReportingService`/`isUnpaidOpenOrder`), but never on this report engine,
   * which is what the PDF/CSV an owner files or sends to an accountant is built from. Same
   * canonical check now applies here too, so every screen agrees.
   */
  public static getOrders(range: ReportDateRange, filters?: ReportFilterOptions, includeCancelled = false): Order[] {
    const all = db.orders || [];
    const result: Order[] = [];
    // db.orders is always newest-first (every full rebuild in db.ts re-sorts descending by
    // createdAt; the only append, in repositories.ts, is unshift — correct for a just-created
    // order; in-place updates there never move an order or touch its createdAt). A report asking
    // about a narrow recent window otherwise scanned the restaurant's entire order history on
    // every render; relying on that invariant lets it stop once it passes the window's start,
    // instead of visiting however many years of older orders remain. Orders newer than the
    // window (e.g. today's, while viewing "Yesterday") sit ahead of it in this order and are
    // skipped without stopping.
    for (const o of all) {
      const oDate = new Date(o.createdAt);
      if (oDate > range.endDate) continue;
      if (oDate < range.startDate) break;

      if (!includeCancelled && o.orderStatus === 'CANCELLED') continue;
      // Independent of includeCancelled — an unpaid open order was never money collected
      // regardless of whether cancelled orders are also being shown.
      if (isUnpaidOpenOrder(o)) continue;

      if (filters?.orderType && filters.orderType !== 'ALL' && o.orderType !== filters.orderType) continue;
      if (filters?.paymentMethod && filters.paymentMethod !== 'ALL' && o.paymentMethod !== filters.paymentMethod) continue;
      if (filters?.tableNumber && filters.tableNumber !== 'ALL' && o.tableNumber !== filters.tableNumber) continue;
      if (filters?.captainId && filters.captainId !== 'ALL' && ((o as any).captainId !== filters.captainId && o.captainName !== filters.captainId)) continue;
      if (filters?.cashierId && filters.cashierId !== 'ALL' && ((o as any).cashierId !== filters.cashierId && o.cashierName !== filters.cashierId)) continue;
      if (filters?.customerPhone && o.customerPhone !== filters.customerPhone) continue;

      if (filters?.searchQuery) {
        const q = filters.searchQuery.toLowerCase();
        const matchesOrder = o.orderNumber?.toLowerCase().includes(q) || o.tokenNumber?.toLowerCase().includes(q);
        const matchesCust = o.customerName?.toLowerCase().includes(q) || o.customerPhone?.toLowerCase().includes(q);
        const matchesItem = o.items?.some((i) => i.name?.toLowerCase().includes(q) || i.sku?.toLowerCase().includes(q));
        if (!matchesOrder && !matchesCust && !matchesItem) continue;
      }

      result.push(o);
    }
    return result;
  }

  /**
   * Calculate High-Level Summary Metrics
   */
  public static calculateSummary(currentOrders: Order[], prevOrders?: Order[]): ReportSummaryMetrics {
    const calc = (orders: Order[]) => {
      let gross = 0;
      let discounts = 0;
      let cgst = 0;
      let sgst = 0;
      let net = 0;
      let cash = 0;
      let upi = 0;
      let card = 0;
      let split = 0;
      let other = 0;
      let refunds = 0;
      let refundsTotal = 0;
      let guests = 0;
      let totalPrepMinutes = 0;
      let prepCount = 0;

      orders.forEach((o) => {
        if (o.orderStatus === 'CANCELLED') return;

        gross += Number(o.subtotal || 0);
        discounts += Number(o.discountAmount || 0);
        cgst += Number(o.cgstAmount || 0);
        sgst += Number(o.sgstAmount || 0);
        const total = Number(o.totalAmount || 0);
        net += total;
        guests += Number(o.guestCount || 1);

        const pm = (o.paymentMethod || '').toUpperCase();
        if (pm === 'CASH' || pm === 'CASH_AT_COUNTER') cash += total;
        else if (pm === 'UPI' || pm === 'BHARAT_QR') upi += total;
        else if (pm === 'CARD' || pm === 'POS_CARD') card += total;
        else if (pm === 'SPLIT') split += total;
        else other += total;

        const anyO = o as any;
        if (anyO.refundStatus === 'FULL_REFUND' || anyO.refundStatus === 'PARTIAL_REFUND') {
          refunds++;
          refundsTotal += Number(anyO.refundAmount || 0);
        }

        if (anyO.completedAt && o.createdAt) {
          const latency = (new Date(anyO.completedAt).getTime() - new Date(o.createdAt).getTime()) / 60000;
          if (latency > 0 && latency < 180) {
            totalPrepMinutes += latency;
            prepCount++;
          }
        }
      });

      const totalTax = cgst + sgst;
      const count = orders.filter((o) => o.orderStatus !== 'CANCELLED').length;
      const aov = count > 0 ? Math.round(net / count) : 0;
      const avgPrep = prepCount > 0 ? Math.round(totalPrepMinutes / prepCount) : 14;

      return {
        gross,
        discounts,
        cgst,
        sgst,
        totalTax,
        net,
        count,
        aov,
        cash,
        upi,
        card,
        split,
        other,
        refunds,
        refundsTotal,
        guests,
        avgPrep
      };
    };

    const cur = calc(currentOrders);
    const prev = prevOrders ? calc(prevOrders) : undefined;

    const makeMetric = (currVal: number, prevVal?: number, isPositiveGood = true): MetricWithVariance => {
      if (prevVal === undefined || prevVal === 0) {
        return { current: currVal, isPositiveGood };
      }
      const diffAmount = currVal - prevVal;
      const diffPercent = Math.round((diffAmount / prevVal) * 1000) / 10;
      return {
        current: currVal,
        previous: prevVal,
        diffAmount,
        diffPercent,
        isPositiveGood
      };
    };

    return {
      grossSales: makeMetric(cur.gross, prev?.gross, true),
      discountAmount: makeMetric(cur.discounts, prev?.discounts, false),
      cgstAmount: makeMetric(cur.cgst, prev?.cgst, true),
      sgstAmount: makeMetric(cur.sgst, prev?.sgst, true),
      totalTax: makeMetric(cur.totalTax, prev?.totalTax, true),
      netSales: makeMetric(cur.net, prev?.net, true),
      ordersCount: makeMetric(cur.count, prev?.count, true),
      avgOrderValue: makeMetric(cur.aov, prev?.aov, true),
      cashCollected: makeMetric(cur.cash, prev?.cash, true),
      upiCollected: makeMetric(cur.upi, prev?.upi, true),
      cardCollected: makeMetric(cur.card, prev?.card, true),
      splitCollected: makeMetric(cur.split, prev?.split, true),
      otherCollected: makeMetric(cur.other, prev?.other, true),
      refundsCount: makeMetric(cur.refunds, prev?.refunds, false),
      refundsAmount: makeMetric(cur.refundsTotal, prev?.refundsTotal, false),
      cancelledCount: makeMetric(0, 0, false),
      cancelledAmount: makeMetric(0, 0, false),
      totalGuests: makeMetric(cur.guests, prev?.guests, true),
      avgPrepTimeMinutes: makeMetric(cur.avgPrep, prev?.avgPrep, false)
    };
  }

  /**
   * Complete local-hour breakdown. Overnight and early trading must not disappear from reports.
   */
  public static getHourlySales(orders: Order[]): HourlySalesBucket[] {
    const buckets: Record<number, { sales: number; count: number }> = {};
    for (let h = 0; h < 24; h++) {
      buckets[h] = { sales: 0, count: 0 };
    }

    orders.forEach((o) => {
      if (o.orderStatus === 'CANCELLED') return;
      const d = new Date(o.createdAt);
      const h = d.getHours();
      if (buckets[h]) {
        buckets[h].sales += Number(o.totalAmount || 0);
        buckets[h].count += 1;
      }
    });

    return Object.keys(buckets).map((k) => {
      const h = parseInt(k, 10);
      const b = buckets[h];
      const ampm = h >= 12 ? 'PM' : 'AM';
      const displayHour = h % 12 === 0 ? 12 : h % 12;
      return {
        hour: h,
        label: `${displayHour} ${ampm}`,
        sales: b.sales,
        ordersCount: b.count,
        avgOrderValue: b.count > 0 ? Math.round(b.sales / b.count) : 0
      };
    });
  }

  /**
   * Day-by-Day Matrix
   */
  public static getDayByDayRows(orders: Order[]): DayRow[] {
    const map: Record<string, DayRow> = {};

    orders.forEach((o) => {
      if (o.orderStatus === 'CANCELLED') return;
      const d = new Date(o.createdAt);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

      if (!map[key]) {
        map[key] = {
          dateKey: key,
          displayDate: formatDate(d),
          ordersCount: 0,
          grossSales: 0,
          discount: 0,
          tax: 0,
          netSales: 0,
          cash: 0,
          upi: 0,
          card: 0,
          avgOrderValue: 0
        };
      }

      const row = map[key];
      row.ordersCount += 1;
      row.grossSales += Number(o.subtotal || 0);
      row.discount += Number(o.discountAmount || 0);
      row.tax += Number((o.cgstAmount || 0) + (o.sgstAmount || 0));
      const total = Number(o.totalAmount || 0);
      row.netSales += total;

      const pm = (o.paymentMethod || '').toUpperCase();
      if (pm === 'CASH' || pm === 'CASH_AT_COUNTER') row.cash += total;
      else if (pm === 'UPI' || pm === 'BHARAT_QR') row.upi += total;
      else if (pm === 'CARD' || pm === 'POS_CARD') row.card += total;
    });

    return Object.values(map)
      .sort((a, b) => b.dateKey.localeCompare(a.dateKey))
      .map((r) => ({
        ...r,
        avgOrderValue: r.ordersCount > 0 ? Math.round(r.netSales / r.ordersCount) : 0
      }));
  }

  /**
   * Top Selling & Slow Moving Dishes
   */
  public static getDishPerformance(orders: Order[]): DishPerformanceRow[] {
    const dishMap: Record<string, { qty: number; gross: number; sku: string; name: string; catId: string }> = {};

    orders.forEach((o) => {
      if (o.orderStatus === 'CANCELLED') return;
      (o.items || []).forEach((it) => {
        const id = it.menuItemId || (it as any).id || it.name;
        if (!dishMap[id]) {
          dishMap[id] = {
            qty: 0,
            gross: 0,
            sku: it.sku || 'SKU-00',
            name: it.name,
            catId: (it as any).categoryId || ''
          };
        }
        dishMap[id].qty += Number(it.quantity || 1);
        dishMap[id].gross += Number(it.totalPrice || ((it.unitPrice || 0) * (it.quantity || 1)));
      });
    });

    const totalRevenue = Object.values(dishMap).reduce((acc, d) => acc + d.gross, 0) || 1;

    return Object.entries(dishMap)
      .map(([id, d]) => {
        const menuItem = (db.menuItems || []).find((m) => m.id === id || m.name === d.name);
        const category = (db.categories || []).find((c) => c.id === (menuItem?.categoryId || d.catId));
        const avgSellingPrice = d.qty > 0 ? Math.round(d.gross / d.qty) : 0;
        const recipeCost = recipeFoodCost(id);
        const foodCostEstimate = recipeCost !== null ? Math.round(recipeCost) : null;
        const grossMarginPercent =
          recipeCost !== null && avgSellingPrice > 0
            ? Math.round(((avgSellingPrice - recipeCost) / avgSellingPrice) * 100)
            : null;

        return {
          id,
          name: d.name,
          sku: menuItem?.sku || d.sku,
          categoryName: category?.name || 'Main Menu',
          quantitySold: d.qty,
          grossRevenue: d.gross,
          avgSellingPrice,
          revenueSharePercent: Math.round((d.gross / totalRevenue) * 1000) / 10,
          foodCostEstimate,
          grossMarginPercent
        };
      })
      .sort((a, b) => b.grossRevenue - a.grossRevenue);
  }

  /**
   * Category Breakdown
   */
  public static getCategoryPerformance(orders: Order[]): CategoryPerformanceRow[] {
    const catMap: Record<string, { name: string; count: number; itemsSold: number; gross: number }> = {};

    orders.forEach((o) => {
      if (o.orderStatus === 'CANCELLED') return;
      (o.items || []).forEach((it) => {
        const menuItem = (db.menuItems || []).find((m) => m.id === it.menuItemId || m.name === it.name);
        const cat = (db.categories || []).find((c) => c.id === (menuItem?.categoryId || (it as any).categoryId)) || {
          id: 'cat-general',
          name: 'General'
        };

        if (!catMap[cat.id]) {
          catMap[cat.id] = { name: cat.name, count: 0, itemsSold: 0, gross: 0 };
        }
        catMap[cat.id].itemsSold += Number(it.quantity || 1);
        catMap[cat.id].gross += Number(it.totalPrice || ((it.unitPrice || 0) * (it.quantity || 1)));
      });
    });

    const totalRev = Object.values(catMap).reduce((acc, c) => acc + c.gross, 0) || 1;

    return Object.entries(catMap).map(([id, c]) => {
      const dishesCount = (db.menuItems || []).filter((m) => m.categoryId === id).length;
      return {
        categoryId: id,
        categoryName: c.name,
        dishesCount: dishesCount || 1,
        itemsSold: c.itemsSold,
        grossRevenue: c.gross,
        revenueSharePercent: Math.round((c.gross / totalRev) * 1000) / 10
      };
    }).sort((a, b) => b.grossRevenue - a.grossRevenue);
  }

  /**
   * Table Performance Breakdown
   */
  public static getTablePerformance(orders: Order[]): TablePerformanceRow[] {
    const tableMap: Record<string, { name: string; capacity: number; count: number; sales: number }> = {};

    (db.tables || []).forEach((tbl) => {
      tableMap[tbl.tableNumber] = {
        name: `Table ${tbl.tableNumber} (${tbl.zone || 'Hall'})`,
        capacity: tbl.capacity || 4,
        count: 0,
        sales: 0
      };
    });

    orders.forEach((o) => {
      if (o.orderStatus === 'CANCELLED' || !o.tableNumber) return;
      if (!tableMap[o.tableNumber]) {
        tableMap[o.tableNumber] = {
          name: `Table ${o.tableNumber}`,
          capacity: 4,
          count: 0,
          sales: 0
        };
      }
      tableMap[o.tableNumber].count += 1;
      tableMap[o.tableNumber].sales += Number(o.totalAmount || 0);
    });

    return Object.entries(tableMap).map(([num, t]) => ({
      tableNumber: num,
      tableName: t.name,
      capacity: t.capacity,
      ordersCount: t.count,
      grossSales: t.sales,
      avgOrderValue: t.count > 0 ? Math.round(t.sales / t.count) : 0,
      turnoverCount: t.count
    })).sort((a, b) => b.grossSales - a.grossSales);
  }

  /**
   * Staff (Captain & Cashier) Performance
   */
  public static getStaffPerformance(orders: Order[]): StaffPerformanceRow[] {
    const staffMap: Record<string, StaffPerformanceRow> = {};

    (db.users || []).forEach((st: User) => {
      staffMap[st.id] = {
        staffId: st.id,
        staffName: st.fullName || st.username,
        role: st.roleId || 'Staff',
        ordersCount: 0,
        grossSales: 0,
        avgOrderValue: 0,
        cashCollected: 0,
        upiCollected: 0,
        cardCollected: 0
      };
    });

    orders.forEach((o) => {
      if (o.orderStatus === 'CANCELLED') return;
      const anyO = o as any;
      const sId = anyO.captainId || anyO.cashierId || 'staff-admin';
      if (!staffMap[sId]) {
        staffMap[sId] = {
          staffId: sId,
          staffName: o.captainName || o.cashierName || 'Staff Member',
          role: anyO.captainId ? 'CAPTAIN' : 'CASHIER',
          ordersCount: 0,
          grossSales: 0,
          avgOrderValue: 0,
          cashCollected: 0,
          upiCollected: 0,
          cardCollected: 0
        };
      }

      const row = staffMap[sId];
      row.ordersCount += 1;
      const total = Number(o.totalAmount || 0);
      row.grossSales += total;

      const pm = (o.paymentMethod || '').toUpperCase();
      if (pm === 'CASH') row.cashCollected += total;
      else if (pm === 'UPI') row.upiCollected += total;
      else if (pm === 'CARD') row.cardCollected += total;
    });

    return Object.values(staffMap)
      .filter((s) => s.ordersCount > 0)
      .map((s) => ({
        ...s,
        avgOrderValue: s.ordersCount > 0 ? Math.round(s.grossSales / s.ordersCount) : 0
      }))
      .sort((a, b) => b.grossSales - a.grossSales);
  }

  /**
   * Kitchen Station Preparation Breakdown
   */
  /**
   * R04: this used to assume a fixed list of six station names and fuzzy-match them against each
   * menu item's *current* `kitchenStation` assignment — a real station like "Pizza Oven" never
   * appeared at all, and evaluating an old order against today's menu could misattribute it if a
   * dish had since moved stations. `KOTRecord.station` is a real field stamped on the ticket at
   * creation time (see domain.ts), so building the station list and every count from the KOTs
   * actually in range is both complete (whatever stations were really used) and historically
   * accurate (the station the ticket was actually routed to when it was made), not a guess from
   * today's configuration.
   */
  public static getStationPerformance(orders: Order[]): StationPerformanceRow[] {
    // No restaurant-configurable prep-time SLA exists yet; this default is an honest placeholder
    // used only to flag outliers for this report, not a setting an owner has agreed to.
    const DEFAULT_DELAY_THRESHOLD_MINUTES = 15;
    const now = Date.now();

    const orderIds = new Set(orders.filter((o) => o.orderStatus !== 'CANCELLED').map((o) => o.id));
    const kotsInRange = (db.kots || []).filter((k) => orderIds.has(k.orderId));

    const byStation = new Map<string, { kotCount: number; itemsCount: number; prepMinutesSum: number; prepSamples: number; delayed: number }>();
    for (const k of kotsInRange) {
      const stationName = k.station || 'Unassigned';
      const row = byStation.get(stationName) ?? { kotCount: 0, itemsCount: 0, prepMinutesSum: 0, prepSamples: 0, delayed: 0 };
      row.kotCount++;
      row.itemsCount += k.items.reduce((acc, i) => acc + (i.quantity || 1), 0);
      const createdMs = new Date(k.createdAt).getTime();
      if (k.readyAt) {
        const prepMinutes = (new Date(k.readyAt).getTime() - createdMs) / 60000;
        row.prepMinutesSum += prepMinutes;
        row.prepSamples++;
        if (prepMinutes > DEFAULT_DELAY_THRESHOLD_MINUTES) row.delayed++;
      } else if ((now - createdMs) / 60000 > DEFAULT_DELAY_THRESHOLD_MINUTES) {
        // Still cooking and already past the threshold — a real, currently-running delay,
        // not yet captured by a readyAt timestamp.
        row.delayed++;
      }
      byStation.set(stationName, row);
    }

    return [...byStation.entries()]
      .map(([stationName, row]) => ({
        stationName,
        kotCount: row.kotCount,
        itemsCount: row.itemsCount,
        avgPrepMinutes: row.prepSamples > 0 ? Math.round(row.prepMinutesSum / row.prepSamples) : null,
        delayedKotCount: row.delayed
      }))
      .sort((a, b) => b.kotCount - a.kotCount);
  }

  /** Customer report: new vs. repeat, top spenders, and average spend per matched visit, from
   * already-fetched orders joined against db.customerAccounts by phone. `range` is required to
   * classify new vs. repeat (an account's createdAt is compared against range.startDate); when
   * omitted, every matched customer is counted as repeat since there is nothing to compare against. */
  public static getCustomerReport(orders: Order[], range?: ReportDateRange): CustomerReportResult {
    const byPhone = new Map<string, { ordersInRange: number; spendInRange: number; lastVisitAt?: string }>();
    let matchedOrders = 0;
    let unmatchedOrders = 0;

    for (const order of orders) {
      const phone = order.customerPhone;
      const account = phone ? db.customerAccounts.find((c) => c.phone === phone) : undefined;
      if (!phone || !account) {
        unmatchedOrders++;
        continue;
      }
      matchedOrders++;
      const entry = byPhone.get(phone) ?? { ordersInRange: 0, spendInRange: 0, lastVisitAt: undefined };
      entry.ordersInRange++;
      entry.spendInRange += order.totalAmount;
      if (!entry.lastVisitAt || order.createdAt > entry.lastVisitAt) entry.lastVisitAt = order.createdAt;
      byPhone.set(phone, entry);
    }

    const rangeStart = range?.startDate;
    let newCustomers = 0;
    let repeatCustomers = 0;
    for (const phone of byPhone.keys()) {
      const account = db.customerAccounts.find((c) => c.phone === phone);
      if (!account) continue;
      const createdInRange = rangeStart && account.createdAt ? new Date(account.createdAt) >= rangeStart : false;
      if (createdInRange) newCustomers++; else repeatCustomers++;
    }

    const topSpenders: CustomerReportRow[] = [...byPhone.entries()]
      .map(([phone, v]) => {
        const account = db.customerAccounts.find((c) => c.phone === phone);
        return { phone, name: account?.name, ordersInRange: v.ordersInRange, spendInRange: v.spendInRange, lastVisitAt: v.lastVisitAt, tags: account?.tags };
      })
      .sort((a, b) => b.spendInRange - a.spendInRange)
      .slice(0, 10);

    const totalSpend = [...byPhone.values()].reduce((sum, v) => sum + v.spendInRange, 0);
    const avgSpendPerVisit: MetricWithVariance = { current: matchedOrders > 0 ? Math.round((totalSpend / matchedOrders) * 100) / 100 : 0 };

    const seen = [...byPhone.values()];
    const repeatVisitRatePercent = seen.length > 0 ? Math.round((seen.filter((v) => v.ordersInRange >= 2).length / seen.length) * 100) : 0;
    const lifetime = db.customerAccounts.filter((c) => (c.totalSpend ?? 0) > 0);
    const lifetimeTop = [...lifetime]
      .sort((a, b) => (b.totalSpend ?? 0) - (a.totalSpend ?? 0))
      .slice(0, 10)
      .map((c) => ({ phone: c.phone, name: c.name, lifetimeSpend: c.totalSpend ?? 0, lifetimeVisits: c.totalVisits ?? 0, avgOrderValue: (c.totalVisits ?? 0) > 0 ? Math.round((c.totalSpend ?? 0) / (c.totalVisits ?? 1)) : 0 }));
    const avgLifetimeSpend = lifetime.length > 0 ? Math.round(lifetime.reduce((sum, c) => sum + (c.totalSpend ?? 0), 0) / lifetime.length) : 0;

    return { matchedOrders, unmatchedOrders, newCustomers, repeatCustomers, topSpenders, avgSpendPerVisit, repeatVisitRatePercent, lifetimeTop, avgLifetimeSpend };
  }

  /** Theoretical food cost of what was sold (recipe cost x quantity) against what it sold for. */
  public static getFoodCostSummary(dishes: DishPerformanceRow[]): FoodCostSummary {
    let costedRevenue = 0, costedFoodCost = 0, uncostedDishes = 0, uncostedRevenue = 0;
    for (const d of dishes) {
      if (d.foodCostEstimate === null) { uncostedDishes++; uncostedRevenue += d.grossRevenue; continue; }
      costedRevenue += d.grossRevenue;
      costedFoodCost += d.foodCostEstimate * d.quantitySold;
    }
    const foodCostPercent = costedRevenue > 0 ? Math.round((costedFoodCost / costedRevenue) * 1000) / 10 : null;
    return { costedRevenue: Math.round(costedRevenue), costedFoodCost: Math.round(costedFoodCost), foodCostPercent, grossMarginPercent: foodCostPercent === null ? null : Math.round((100 - foodCostPercent) * 10) / 10, uncostedDishes, uncostedRevenue: Math.round(uncostedRevenue) };
  }

  /** What was bought (goods received) against what was used (sold, wasted, counted adjustments), per stock item. */
  public static getPurchaseVsConsumption(range: ReportDateRange): PurchaseConsumptionRow[] {
    const rows = new Map<string, PurchaseConsumptionRow>();
    const row = (itemId: string, itemName: string, unit: string) => {
      let r = rows.get(itemId);
      if (!r) { r = { itemId, itemName, unit, purchasedQty: 0, purchasedValue: 0, soldQty: 0, wastedQty: 0, adjustedQty: 0, consumedValue: 0 }; rows.set(itemId, r); }
      return r;
    };
    for (const g of db.goodsReceipts ?? []) {
      const t = Date.parse(g.receivedAt);
      if (t < range.startDate.getTime() || t > range.endDate.getTime()) continue;
      for (const l of g.lines) { const r = row(l.itemId, l.itemName, l.unit); r.purchasedQty += l.quantity; r.purchasedValue += l.lineTotal; }
    }
    for (const c of InventoryControl.getConsumptionReport(range.startDate, range.endDate)) {
      const r = row(c.itemId, c.itemName, c.unit);
      r.soldQty = c.sold; r.wastedQty = c.wasted; r.adjustedQty = c.adjusted; r.consumedValue = c.valueConsumed;
    }
    const round = (n: number) => Math.round(n * 100) / 100;
    return [...rows.values()]
      .map((r) => ({ ...r, purchasedQty: round(r.purchasedQty), purchasedValue: round(r.purchasedValue) }))
      .filter((r) => r.purchasedQty || r.soldQty || r.wastedQty || r.adjustedQty)
      .sort((a, b) => b.consumedValue + b.purchasedValue - (a.consumedValue + a.purchasedValue));
  }

  /** Points given out, spent and taken back in the period (from each customer's ledger), and what is still owed. */
  public static getLoyaltyReport(range: ReportDateRange): LoyaltyReportResult {
    let pointsIssued = 0, pointsRedeemed = 0, pointsReversed = 0;
    for (const c of db.customerAccounts) {
      for (const [key, e] of Object.entries(c.loyaltyLedger ?? {})) {
        const t = Date.parse(e.at);
        if (Number.isNaN(t) || t < range.startDate.getTime() || t > range.endDate.getTime()) continue;
        if (key.startsWith('redeem:')) pointsRedeemed += -e.points;
        else if (key.startsWith('refund:') || key.includes('-refund-') || key.startsWith('expire:')) pointsReversed += -e.points;
        else if (e.points > 0) pointsIssued += e.points;
        else pointsRedeemed += -e.points;
      }
    }
    const withBalance = db.customerAccounts.filter((c) => (c.loyaltyPoints ?? 0) > 0);
    return {
      pointsIssued, pointsRedeemed, pointsReversed,
      outstandingPoints: withBalance.reduce((sum, c) => sum + c.loyaltyPoints, 0),
      customersWithBalance: withBalance.length,
      topBalances: [...withBalance].sort((a, b) => b.loyaltyPoints - a.loyaltyPoints).slice(0, 10).map((c) => ({ phone: c.phone, name: c.name, points: c.loyaltyPoints }))
    };
  }

  /** Inventory report: a live low-stock snapshot (NOT period-scoped — db.inventoryItems.status is
   * the current truth regardless of the selected date range), plus stock movements and wastage
   * actually recorded inside `range`. Takes `range` alone, not `orders`: inventory has nothing to
   * do with the order list, only stock state and movement records. */
  public static getInventoryReport(range: ReportDateRange): InventoryReportResult {
    const lowStock: InventoryReportRow[] = (db.inventoryItems ?? [])
      .filter((item) => item.status !== 'IN_STOCK')
      .map((item) => ({ itemId: item.id, name: item.name, sku: item.sku, currentStock: item.currentStock, unit: item.unit, status: item.status }))
      .sort((a, b) => a.currentStock - b.currentStock);

    const inRange = (db.stockMovements ?? []).filter((m) => {
      const t = new Date(m.timestamp).getTime();
      return t >= range.startDate.getTime() && t <= range.endDate.getTime();
    });

    const movementsByType = new Map<string, InventoryMovementSummary>();
    for (const m of inRange) {
      const entry = movementsByType.get(m.type) ?? { type: m.type, count: 0, quantityTotal: 0, costImpactTotal: 0 };
      entry.count++;
      entry.quantityTotal += m.quantityDelta;
      entry.costImpactTotal += m.costImpact ?? 0;
      movementsByType.set(m.type, entry);
    }

    const wastageByItem = new Map<string, number>();
    for (const m of inRange) {
      if (m.type !== 'WASTE' && m.type !== 'SPOILAGE') continue;
      wastageByItem.set(m.itemId, (wastageByItem.get(m.itemId) ?? 0) + (m.costImpact ?? 0));
    }
    const topWastageByCost: InventoryReportRow[] = [...wastageByItem.entries()]
      .map(([itemId, costImpactInRange]) => {
        const item = (db.inventoryItems ?? []).find((i) => i.id === itemId);
        return { itemId, name: item?.name ?? 'Unknown item', sku: item?.sku ?? '', currentStock: item?.currentStock ?? 0, unit: item?.unit ?? '', status: item?.status ?? 'IN_STOCK', costImpactInRange };
      })
      .sort((a, b) => (b.costImpactInRange ?? 0) - (a.costImpactInRange ?? 0))
      .slice(0, 10);

    return { lowStock, movementsInRange: [...movementsByType.values()], topWastageByCost };
  }

  /**
   * GST Tax Summary (CGST 2.5% + SGST 2.5% = 5% Standard Restaurant GST)
   */
  public static getGstReport(orders: Order[]): GstTaxBreakdownRow[] {
    let taxable = 0;
    let cgst = 0;
    let sgst = 0;
    let invoices = 0;

    orders.forEach((o) => {
      if (o.orderStatus === 'CANCELLED') return;
      invoices++;
      taxable += Number(o.subtotal || 0) - Number(o.discountAmount || 0);
      cgst += Number(o.cgstAmount || 0);
      sgst += Number(o.sgstAmount || 0);
    });

    // Round the total once and split it, so CGST + SGST always equals the tax shown beside them.
    const totalTaxRounded = Math.round(cgst + sgst);
    const cgstRounded = Math.round(cgst);
    return [
      {
        taxRatePercent: 5.0,
        taxableAmount: Math.round(taxable),
        cgstAmount: cgstRounded,
        sgstAmount: totalTaxRounded - cgstRounded,
        totalTax: totalTaxRounded,
        invoicesCount: invoices
      }
    ];
  }

  /**
   * End of Day Reconciliation. Pulls the real cash-drawer state from
   * db.businessDays for whichever business day(s) fall inside the report's
   * date range, instead of assuming a fixed opening float / zero cash-drops
   * / an always-balanced drawer — those were previously hardcoded and could
   * never surface a genuine cash shortage or overage.
   */
  public static getEodReconciliation(orders: Order[], range?: ReportDateRange): EodReconciliationData {
    let cashSales = 0;
    let upiSales = 0;
    let cardSales = 0;
    let totalSales = 0;
    let discounts = 0;
    let taxTotal = 0;
    let refunds = 0;
    let cancelled = 0;

    orders.forEach((o) => {
      if (o.orderStatus === 'CANCELLED') {
        cancelled++;
        return;
      }

      const total = Number(o.totalAmount || 0);
      totalSales += total;
      discounts += Number(o.discountAmount || 0);
      taxTotal += Number((o.cgstAmount || 0) + (o.sgstAmount || 0));

      const pm = (o.paymentMethod || '').toUpperCase();
      if (pm === 'CASH' || pm === 'CASH_AT_COUNTER') cashSales += total;
      else if (pm === 'UPI' || pm === 'BHARAT_QR') upiSales += total;
      else if (pm === 'CARD' || pm === 'POS_CARD') cardSales += total;

      const anyO = o as any;
      if (anyO.refundAmount) {
        refunds += Number(anyO.refundAmount);
      }
    });

    // Resolve the real business day(s) covering this date range.
    const matchingDays = range
      ? (db.businessDays || []).filter((d) => {
          const opened = new Date(d.openedAt);
          return opened >= range.startDate && opened <= range.endDate;
        })
      : (db.businessDays || []).filter((d) => d.status === 'OPEN' || d.status === 'CLOSING' || d.status === 'REOPENED');

    const sortedByOpen = [...matchingDays].sort((a, b) => new Date(a.openedAt).getTime() - new Date(b.openedAt).getTime());
    const opening = sortedByOpen.length > 0 ? Number(sortedByOpen[0].openingCash || 0) : 0;
    const cashIn = matchingDays.reduce((acc, d) => acc + Number(d.cashIn || 0), 0);
    const cashDrops = matchingDays.reduce((acc, d) => acc + Number(d.cashOut || 0), 0);
    const expectedCash = opening + cashSales + cashIn - refunds - cashDrops;

    const allClosed = matchingDays.length > 0 && matchingDays.every((d) => d.status === 'CLOSED' && d.closingCash !== undefined);
    const actualCashCounted = allClosed ? matchingDays.reduce((acc, d) => acc + Number(d.closingCash || 0), 0) : null;
    const cashDifference = actualCashCounted !== null ? actualCashCounted - expectedCash : null;

    return {
      openingCash: opening,
      cashSales,
      cashRefunds: refunds,
      cashExpenses: cashDrops,
      expectedCash,
      actualCashCounted,
      cashDifference,
      upiSales,
      cardSales,
      totalSales,
      totalOrders: orders.filter((o) => o.orderStatus !== 'CANCELLED').length,
      cancelledOrders: cancelled,
      discountsTotal: discounts,
      taxTotal,
      isBalanced: cashDifference !== null ? Math.abs(cashDifference) < 1 : null
    };
  }
}
