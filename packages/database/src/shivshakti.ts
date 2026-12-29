import type { MenuTemplate, MenuTemplateCategory } from './menu_templates_data';

const shake = ['Regular', 'With Ice Cream'];
const categories: MenuTemplateCategory[] = [];

function section(name: string, cover: number, first: number, rows: string, labels?: string[], suffix = '') {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const iconName = /Pack/.test(name) ? 'Package' : /Shake|Frappe|Juice|Lassi|Faluda/.test(name) ? 'CupSoda' : 'IceCreamBowl';
  categories.push({
    name,
    slug,
    iconName,
    description: name,
    imageUrl: `/assets/menu/shivshakti/category-${cover}.webp`,
    items: rows.split('|').map((row, index) => {
      const split = row.lastIndexOf(' ');
      const title = row.slice(0, split) + suffix;
      const prices = row
        .slice(split + 1)
        .split('/')
        .map(Number);
      const photo = first + index;
      return {
        name: title,
        sku: 'SSI-' + String(photo).padStart(3, '0'),
        description: title + ' · ' + name,
        suggestedPrice: prices[0],
        variants: labels?.map((label, i) => ({ name: label, price: prices[i] })),
        dietaryType: 'VEG',
        spiceLevel: 'NONE',
        prepTimeMinutes: 5,
        imageUrl: `/assets/menu/shivshakti/item-${photo}.webp`,
        imageSource: 'AI_GENERATED_STARTER_PHOTO'
      };
    })
  });
}

section(
  'Dry Fruit Ice Cream',
  165,
  0,
  'Butterscotch 60|Fruit & Nuts Mix 70|Mix Dry Fruit 80|American Dry Fruit 70|Kaju Gulkhand 70|Kesar Pista 70|Badam/Kaju Anjeer 80|Rajbogh 80|Tajmahal Dry Fruit 80|Ksr. Mawa Malai Pista 90|Afghan Dry Fruit 80|Badam Carnival 80|Dryfruit Overload 80',
  undefined,
  ' Ice Cream'
);
section('Fruit Ice Cream (Seasonal)', 166, 13, 'Mango 70|Black Currant 70|Mix Fruit 80|Strawberry 70|Pineapple 70|Sitafal 90', undefined, ' Fruit Ice Cream');
section(
  'Chocolate Ice Cream',
  167,
  19,
  'Choco Chips 80|Oreo 80|Coffee 80|Cookie Dusk 90|Tiramisu 90|Belgium Choco Cream 90|Nutella 90|Black Forest 100|Brownie Fudge 90|Lotus Biscoff 80',
  undefined,
  ' Ice Cream'
);
section(
  'New Ice Cream',
  168,
  29,
  'Mocca Almond 90|Blueberry Cheesecake 90|Fruit Bonanza 90|Filter Coffee 90|Tropical Blast 90|Orange Candy 90|Arabian Delight 120|Jamaican Nuts 120|Pure Pistachio 130|Dubai Chocolate 130',
  undefined,
  ' Ice Cream'
);
section('Sp. Dryfruit Rangoli', 169, 43, 'Sp. Rangoli Single 100|Sp. Rangoli Double 190|Sp. Rangoli Triple 270');
section('Plain Ice Cream', 170, 39, 'Vanilla 40|Pista 40|Mango 70|Strawberry 70', undefined, ' Plain Ice Cream');
section('Kulfi', 171, 46, 'Mawa Malai Kulfi 40|Dryfruit Kulfi 60|Kulfi with Rabdi 90');
section('Rabdi Special', 172, 49, 'Kulfi Mix Rabdi 90|Plain Rabdi 90|Fruit Mix Rabdi 100|Rabdi Mix Laccha 110|Mango Rabdi 120|Royal Rabdi 140');
section('Mastani (Shakes)', 173, 55, 'Mango Mastani 80|Badam Mastani 80|Coco Mastani 80|Royal Mastani 100');
section('Sugar Free', 174, 162, 'Kesar Pista 90|Badam Anjeer 90|Vanilla 80|Chocolate 100', undefined, ' Sugar Free Ice Cream');
section('Popsicles', 175, 59, 'Jamun Popsicle 50|Pink Guava Popsicle 50');
section(
  'Faluda',
  176,
  61,
  'Classic 90/100|Rose 110/120|Mango 110/120|Kesar 110/120|Chocolate 110/120|Strawberry 110/120|Butterscotch 110/120|Dryfruit 110/120|Oreo 110/120|Pineapple 110/120|Black Currant 110/120|Special 140/150|Rajwadi 150/160|Rabdi 120/130',
  ['Sev', 'Without Sev'],
  ' Faluda'
);
section(
  'Lassi',
  177,
  75,
  'Plain 60|Ice Cream 60|Kesar 70|Mango 70|Pineapple 70|Rose 70|Chocolate 70|Strawberry 70|Butterscotch 70|Blackcurrant 70|Dryfruit 80',
  undefined,
  ' Lassi'
);
section(
  'Juice',
  178,
  86,
  'Orange 70/80|Watermelon 80/90|Mosambi 90/100|Pineapple 90/100|Mix 100/110|Apple 120/130',
  ['Regular', 'Without Ice & Sugar'],
  ' Juice'
);
section(
  'Shake',
  179,
  92,
  'Pineapple Shake 60/70|Fruit Salad 70/90|Badam Shake 80/100|Kaju Shake 80/100|Anjir Shake 80/100|Shikanji 90/110|New Badam Shake 100/120|Manpasand 100/120|Sugar Free Shake 100/120',
  shake
);
section(
  'Milk Shake',
  180,
  101,
  'Cold Coffee 90/110|Chocolate Milk Shake 90/110|Black Currant Milk Shake 90/110|Strawberry Milk Shake 90/110|Butter Scotch Milk Shake 90/110|Pineapple Milk Shake 90/110|Vanilla Milk Shake 90/110|Mango Badam Milk Shake 100/120|Kaju Mango Milk Shake 100/120|Mix Dryfruit Milk Shake 100/120|Oreo Milk Shake 100/120|Rose Milk Shake 100/120|Mango Milk Shake 100/120|Sitafal Milk Shake 100/120|Chikoo Milk Shake 100/120|Belgium Dark Shake 120/140|Biscoff Shake 120/140|Nutella Shake 120/140',
  shake
);
section(
  'Thick Shake',
  181,
  119,
  'Belgium Brownie 160|Nutella Oreo 160|Royal Dry Fruits 150|Kit Kat Crunchy 150|Mocha 150|Belgium Dark 150|Oreo 150|Rose Rani 150|Coffee Cold 150|Nutty Nutella Crunch 150|Bisc Biscoff 150|Creamy Vanilla 150',
  undefined,
  ' Thick Shake'
);
section('Frappe', 182, 131, 'Belgium 120|Nutella 120|Oreo 120|Mocha 120|Chocolate 120|Brownie 120', undefined, ' Frappe');
section(
  'Family Parcel Pack',
  183,
  137,
  'Kesar Pista Mava Malai 330/590|Tajmahal Dryfruit 330/590|Afghan Dryfruit 330/590|Rajbhog 330/590|Badam Anjeer 330/590|Fruit & Nuts Mix 330/590|Mix Fruit 330/590|American Dryfruit 290/510|Mix Dryfruit 330/590|Pineapple 290/510|Strawberry 290/510|Mango 290/510|Kaju Gulkand 290/510|Kesar Pista 290/510|Choco Chips 290/510|Butterscotch 250/430|Plain Pista 230/390|Vanilla 200/320|Oreo 290/510|All New Flavours 330/590',
  ['500 ml', '1 L'],
  ' Family Pack'
);
section('Bulk Pack', 184, 157, 'Vanilla 800|Butterscotch 1000|American 1200|Chocolate 1100|All Other 1600', undefined, ' Bulk Pack (4 L)');

export const shivshakti: MenuTemplate = {
  id: 'tpl-shivshakti',
  name: 'Ice Cream Parlour',
  cuisine: 'Indian Ice Cream & Beverages',
  categoryTypeGroup: 'BEVERAGES_SWEETS',
  priceRange: '₹40 – ₹1,600',
  icon: 'IceCreamBowl',
  description: 'Ice cream, kulfi, faluda, shakes, juices, family parcel packs and 4 L bulk packs.',
  categories,
  categoryCount: categories.length,
  approxItemCount: categories.reduce((sum, c) => sum + c.items.length, 0)
};
