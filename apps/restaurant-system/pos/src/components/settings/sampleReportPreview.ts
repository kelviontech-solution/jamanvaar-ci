import type { ReportFullData } from '../../services/pdfReportBuilder';

/**
 * Realistic-looking numbers for one purpose only: letting someone compare the five report
 * designs side by side before picking a default, even on a brand-new restaurant with no real
 * sales yet to preview against. Never printed, downloaded or used for anything but this preview.
 */
export const SAMPLE_REPORT_DATA: ReportFullData = {
  title: 'Daily Sales Report',
  subtitle: 'Sample preview — not real data',
  periodLabel: 'Sample Day',
  startDate: new Date().toISOString(),
  endDate: new Date().toISOString(),
  generatedAt: new Date().toLocaleString('en-IN'),
  generatedBy: 'Sample Preview',
  summary: {
    dateStr: new Date().toLocaleDateString('en-IN'),
    grossSales: 48600,
    discountAmount: 1850,
    netSales: 46750,
    cgstAmount: 1168.75,
    sgstAmount: 1168.75,
    totalTax: 2337.5,
    totalCollected: 49087.5,
    refundsCount: 1,
    refundsAmount: 320,
    cancelledCount: 2,
    ordersCount: 64,
    avgOrderValue: 730,
    paymentBreakdown: { cash: 18200, upi: 21400, card: 9487.5, wallet: 0, split: 0, other: 0 },
    orderTypeBreakdown: {
      dineIn: { count: 38, total: 29200 },
      takeaway: { count: 19, total: 13850 },
      delivery: { count: 5, total: 4200 },
      token: { count: 2, total: 1637.5 }
    }
  },
  topItems: [
    { id: 'sample-1', name: 'Butter Chicken', sku: 'BC-01', categoryName: 'Main Course', quantitySold: 42, grossRevenue: 10920, avgPrice: 260 },
    { id: 'sample-2', name: 'Paneer Tikka', sku: 'PT-01', categoryName: 'Starters', quantitySold: 36, grossRevenue: 6480, avgPrice: 180 },
    { id: 'sample-3', name: 'Garlic Naan', sku: 'GN-01', categoryName: 'Breads', quantitySold: 58, grossRevenue: 3480, avgPrice: 60 },
    { id: 'sample-4', name: 'Masala Chai', sku: 'MC-01', categoryName: 'Beverages', quantitySold: 51, grossRevenue: 2040, avgPrice: 40 },
    { id: 'sample-5', name: 'Gulab Jamun', sku: 'GJ-01', categoryName: 'Desserts', quantitySold: 29, grossRevenue: 1740, avgPrice: 60 }
  ],
  cashiers: [
    { name: 'Sample Cashier 1', ordersCount: 38, netSales: 27800, cash: 11200, upi: 12600, card: 4000 },
    { name: 'Sample Cashier 2', ordersCount: 26, netSales: 18950, cash: 7000, upi: 8800, card: 3150 }
  ]
};
