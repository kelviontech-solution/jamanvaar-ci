// One-off/idempotent: seeds starter Combo Plans on top of the Product Modules catalog
// (see seed-product-modules.ts). Safe to re-run -- upserts by name. Run with:
//   npx ts-node prisma/seed-product-bundles.ts
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const bundles = [
    {
      name: 'POS + Captain App',
      description: 'The core system plus table-side ordering for service staff.',
      moduleCodes: ['POS_ADMIN_CORE', 'CAPTAIN_APP'],
      priceMonthly: 450000, // ₹4,500 (vs ₹5,500 separately)
      highlight: false,
      sortOrder: 10
    },
    {
      name: 'POS + Self-ordering Kiosk',
      description: 'The core system plus guest-facing self-ordering kiosks.',
      moduleCodes: ['POS_ADMIN_CORE', 'SELF_ORDER_KIOSK'],
      priceMonthly: 1100000, // ₹11,000 (vs ₹12,000 separately)
      highlight: false,
      sortOrder: 20
    },
    {
      name: 'POS + WhatsApp Campaigns',
      description: 'The core system plus customer outreach and promotional campaigns.',
      moduleCodes: ['POS_ADMIN_CORE', 'WHATSAPP_CAMPAIGNS'],
      priceMonthly: 900000, // ₹9,000 (vs ₹10,000 separately)
      highlight: false,
      sortOrder: 30
    },
    {
      name: 'POS + QR Ordering',
      description: 'The core system plus guest ordering from their own phone.',
      moduleCodes: ['POS_ADMIN_CORE', 'QR_ORDERING'],
      priceMonthly: 700000, // ₹7,000 (vs ₹8,000 separately)
      highlight: true,
      sortOrder: 40
    },
    {
      name: 'POS + QR Ordering + Website',
      description: 'The core system, guest ordering and a dedicated restaurant website.',
      moduleCodes: ['POS_ADMIN_CORE', 'QR_ORDERING_WEBSITE'],
      priceMonthly: 800000, // ₹8,000 (vs ₹9,000 separately)
      highlight: false,
      sortOrder: 50
    }
  ];

  for (const [i, b] of bundles.entries()) {
    const existing = await prisma.productBundle.findFirst({ where: { name: b.name } });
    if (existing) {
      await prisma.productBundle.update({ where: { id: existing.id }, data: b });
    } else {
      await prisma.productBundle.create({ data: b });
    }
    console.log(`[${i + 1}/${bundles.length}] upserted ${b.name}`);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
