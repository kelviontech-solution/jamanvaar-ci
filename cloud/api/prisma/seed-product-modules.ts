// One-off/idempotent: seeds the brochure's Product & Pricing catalog (see schema.prisma's
// ProductModule comment). Safe to re-run -- every row upserts on its own unique `code`, so it
// never duplicates and never touches any other seed data. Run with:
//   npx ts-node prisma/seed-product-modules.ts
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const modules = [
    {
      code: 'POS_ADMIN_CORE',
      name: 'POS + Admin',
      description:
        'Billing, KOT, kitchen display, inventory, menu and table administration, GST invoices, settlements, offline operation and owner reports in one connected system.',
      category: 'CORE' as const,
      priceMonthly: 400000, // ₹4,000
      appCodes: ['POS', 'POS_ADMIN', 'KDS'] as const,
      isRequired: true,
      sortOrder: 0
    },
    {
      code: 'CAPTAIN_APP',
      name: 'Captain App',
      description: 'Table-side ordering for service staff. Take orders at the table and send them to the kitchen.',
      category: 'ADDON' as const,
      priceMonthly: 150000, // ₹1,500
      appCodes: ['CAPTAIN'] as const,
      isRequired: false,
      sortOrder: 10
    },
    {
      code: 'SELF_ORDER_KIOSK',
      name: 'Self-ordering Kiosk',
      description: 'Guest-facing ordering with menu browsing, order building and kiosk administration.',
      category: 'ADDON' as const,
      priceMonthly: 800000, // ₹8,000
      appCodes: ['KIOSK', 'KIOSK_ADMIN'] as const,
      isRequired: false,
      sortOrder: 20
    },
    {
      code: 'WHATSAPP_CAMPAIGNS',
      name: 'WhatsApp Campaigns',
      description: 'Customer outreach, campaign management and promotional offers.',
      category: 'DIGITAL' as const,
      priceMonthly: 600000, // ₹6,000
      appCodes: ['WHATSAPP_ORDERING'] as const,
      isRequired: false,
      sortOrder: 30
    },
    {
      code: 'QR_ORDERING',
      name: 'QR Ordering',
      description: 'Digital menu, table QR codes and guest ordering from their own phone.',
      category: 'DIGITAL' as const,
      priceMonthly: 400000, // ₹4,000
      appCodes: ['QR_ORDERING'] as const,
      isRequired: false,
      sortOrder: 40
    },
    {
      code: 'QR_ORDERING_WEBSITE',
      name: 'QR Ordering + Website',
      description: 'Everything in QR Ordering, plus a dedicated restaurant website and online menu for a complete digital presence.',
      category: 'DIGITAL' as const,
      priceMonthly: 500000, // ₹5,000
      appCodes: ['QR_ORDERING'] as const,
      isRequired: false,
      sortOrder: 50
    }
  ];

  for (const [i, m] of modules.entries()) {
    await prisma.productModule.upsert({
      where: { code: m.code },
      update: { ...m, appCodes: [...m.appCodes] },
      create: { ...m, appCodes: [...m.appCodes] }
    });
    console.log(`[${i + 1}/${modules.length}] upserted ${m.code}`);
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
