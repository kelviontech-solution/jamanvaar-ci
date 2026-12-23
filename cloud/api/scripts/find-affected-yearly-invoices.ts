/**
 * security-audit (Phase 1): "Invoices charge the yearly price for a 30-day period. Bill by
 * the subscription's cycle. List affected invoices for my review; do not edit them."
 *
 * billingCycleFor() in invoices.service.ts already fixes this going forward -- a plan with
 * priceYearly set now bills that amount over a real 365-day period. This script only LISTS
 * historical invoices that were generated before that fix: a yearly-plan invoice (its plan
 * has priceYearly set, and this invoice charged that exact amount) whose own billing period
 * is close to 30 days instead of close to 365. Read-only. Never writes, updates, or deletes
 * anything -- it is for review, not correction; any credit/refund decision is yours to make.
 *
 * Run against whichever database DATABASE_URL points at (local/staging by your own choice --
 * this project's own rule is never run a database-connecting script against production
 * without deciding to do so deliberately):
 *
 *   npx tsx scripts/find-affected-yearly-invoices.ts
 */
import { PrismaClient } from '@prisma/client';

const DAY_MS = 86_400_000;
// A genuinely monthly invoice's period is ~28-31 days; a genuinely yearly one is ~365-366.
// Anything under 45 days is unambiguously "billed as if monthly" even though it charged the
// yearly amount.
const SUSPECT_PERIOD_DAYS_MAX = 45;

async function main() {
  const prisma = new PrismaClient();
  try {
    const invoices = await prisma.invoice.findMany({
      where: { planId: { not: null }, status: { not: 'VOID' } },
      select: {
        id: true,
        invoiceNumber: true,
        restaurantId: true,
        restaurant: { select: { name: true } },
        planId: true,
        plan: { select: { name: true, priceMonthly: true, priceYearly: true } },
        amount: true,
        billingPeriodStart: true,
        billingPeriodEnd: true,
        status: true,
        createdAt: true
      },
      orderBy: { createdAt: 'asc' }
    });

    const affected = invoices.filter((inv) => {
      if (!inv.plan || inv.plan.priceYearly == null) return false;
      if (inv.amount !== inv.plan.priceYearly) return false; // charged the monthly price -- not this bug
      const periodDays = (inv.billingPeriodEnd.getTime() - inv.billingPeriodStart.getTime()) / DAY_MS;
      return periodDays > 0 && periodDays <= SUSPECT_PERIOD_DAYS_MAX;
    });

    if (affected.length === 0) {
      console.log('No invoices found charging a yearly price over a ~30-day period.');
      return;
    }

    console.log(`${affected.length} invoice(s) charged the yearly price for a period close to 30 days, not ~365:\n`);
    console.log('Invoice #'.padEnd(16), 'Restaurant'.padEnd(30), 'Plan'.padEnd(20), 'Charged'.padEnd(12), 'Period (days)'.padEnd(14), 'Created');
    for (const inv of affected) {
      const periodDays = Math.round((inv.billingPeriodEnd.getTime() - inv.billingPeriodStart.getTime()) / DAY_MS);
      console.log(
        inv.invoiceNumber.padEnd(16),
        (inv.restaurant.name ?? '').slice(0, 29).padEnd(30),
        (inv.plan?.name ?? '').slice(0, 19).padEnd(20),
        `₹${(inv.amount / 100).toLocaleString('en-IN')}`.padEnd(12),
        String(periodDays).padEnd(14),
        inv.createdAt.toISOString().slice(0, 10)
      );
    }
    console.log('\nNothing above was changed. These are candidates for a credit/adjustment decision, not a fix applied here.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
