import type { Cents } from './money';
import { largestRemainder } from './split';

/**
 * What an item is: a meal, a coffee, groceries. Worked out from its name and
 * the bill's category, in code, so it costs nothing and works for bills that
 * are already saved. The person can move an item, once or for good.
 */
export const KINDS_OF_ITEM = [
  'meals',
  'coffee',
  'soft',
  'alcohol',
  'dessert',
  'groceries',
  'household',
  'clothes',
  'transport',
  'travel',
  'fun',
  'other',
] as const;
export type ItemKind = (typeof KINDS_OF_ITEM)[number];
/** Paying for friends is its own line: it's yours to pay, but not something you had. */
export type SpendKind = ItemKind | 'treats';

export const KIND_LABEL: Record<SpendKind, string> = {
  meals: 'Meals',
  coffee: 'Coffee and tea',
  soft: 'Soft drinks',
  alcohol: 'Alcohol',
  dessert: 'Dessert and snacks',
  groceries: 'Groceries',
  household: 'Household',
  clothes: 'Clothes',
  transport: 'Getting around',
  travel: 'Travel',
  fun: 'Fun',
  other: 'Other',
  treats: 'Treating friends',
};

const words = (list: string) => new RegExp(`(^|[^\\p{L}])(${list})(?=[^\\p{L}]|$)`, 'iu');

/** Food words that win over a drink word beside them: "beer-battered fish", "bak kut teh", "coffee ribs". */
const DISH = words(
  'bak kut teh|battered|ribs?|chicken|ayam|pork|beef|daging|fish|ikan|prawns?|udang|rice|nasi|noodles?|mee|mie|pasta|spaghetti|burger|sandwich|toast|soup|sup|salad|steak|curry|kari|eggs?|telur|pizza|sausage|bun|dumplings?|satay|lamb|duck|tofu|risotto|sashimi|sushi|spinach|kang ?kong|chestnuts?|fries|hotpot|claypot',
);
const DESSERT = new RegExp(
  `${words('ice[- ]?cream|gelato|sorbet|sundae|cakes?|cheesecake|cupcakes?|muffins?|brownies?|cookies?|biscuits?|donuts?|doughnuts?|waffles?|pancakes?|tarts?|pies?|pudding|puding|tiramisu|mochi|chendol|cendol|ice kacang|kuih|kueh|mousse|macarons?|churros?|parfait|affogato|eclairs?|croissants?|pastry|pastries|desserts?|chocolates?|candy|sweets|chips|crisps|snacks?|popcorn|crackers?|nuts').source}|冰淇淋|冰激凌|雪糕|蛋糕|甜品|甜点|布丁|饼干|薯片|糖水|アイス|ケーキ|プリン|デザート|아이스크림|케이크`,
  'iu',
);
const ALCOHOL = new RegExp(
  `${words('beers?|lagers?|ales?|ipa|stouts?|pilsn?er|draught|draft beer|bir|wines?|prosecco|champagne|cava|merlot|shiraz|cabernet|sauvignon|chardonnay|riesling|pinot|rosé|cocktails?|mojito|margarita|negroni|martini|spritz|sangria|whiske?y|bourbon|scotch|gin|vodka|rum|tequila|brandy|cognac|sake|soju|makgeolli|umeshu|highball|ciders?|tiger|heineken|carlsberg|asahi|guinness|hoegaarden|somersby|corona|shots?|house pour').source}|啤酒|红酒|白酒|清酒|烧酒|ビール|生ビール|ワイン|日本酒|焼酎|ハイボール|サワー|맥주|소주|와인|เบียร์`,
  'iu',
);
/** "Ginger beer" and "root beer" aren't. */
const NOT_ALCOHOL =
  /\b(root|ginger|butter)[- ]?beer|\bginger ale\b|non[- ]?alcohol|alcohol[- ]?free|\bmocktail/i;
const COFFEE = new RegExp(
  `${words('coffee|kopi|lattes?|cappuccino|americano|espresso|macchiato|mocha|flat white|long black|piccolo|cortado|cold brew|frappuccino|frappe|cafe|café|teas?|teh|tehs?|chai|matcha|hojicha|oolong|sencha|earl grey|genmaicha|yuan ?yang|milo|hot chocolate|bubble tea|boba|milk tea').source}|咖啡|奶茶|红茶|绿茶|乌龙|烏龍|抹茶|茶$|^茶|珍珠|コーヒー|ラテ|紅茶|緑茶|ウーロン茶|お茶|커피|라떼|녹차|กาแฟ|ชา`,
  'iu',
);
const SOFT = new RegExp(
  `${words('sodas?|coke|coca[- ]?cola|cola|pepsi|sprite|fanta|7[- ]?up|100 ?plus|tonic|lemonade|limeade|juices?|jus|smoothies?|milkshakes?|shakes?|water|air|mineral|sparkling|soft drinks?|root beer|ginger beer|ginger ale|mocktails?|bandung|barley|lime|calamansi|coconut|isotonic|red bull|kombucha|drinks?|minuman').source}|汽水|可乐|果汁|矿泉水|雪碧|コーラ|ジュース|水$|콜라|주스|น้ำ`,
  'iu',
);
const HOUSEHOLD = new RegExp(
  `${words('detergent|laundry|softener|bleach|dish soap|dishwash(?:ing|er)?|soap|shampoo|conditioner|body wash|toothpaste|toothbrush|tissues?|toilet (?:roll|paper)|kitchen towels?|paper towels?|bin liners?|trash bags?|garbage bags?|sponges?|cleaners?|disinfectant|wipes|diapers?|nappies|batter(?:y|ies)|light ?bulbs?|foil|cling wrap|insecticide|plates?|mugs?|pillows?|bed ?sheets?|plasters?|sanitary|pads|razors?|deodorant|sunscreen|lotion').source}|洗衣|洗发|洗碗|纸巾|牙膏|洗剤|ティッシュ`,
  'iu',
);
const CLOTHES = new RegExp(
  `${words('t-?shirts?|shirts?|blouses?|tops?|dress(?:es)?|skirts?|trousers|pants|jeans|shorts|jackets?|coats?|hoodies?|sweaters?|cardigans?|socks?|underwear|bras?|shoes?|sneakers?|sandals?|slippers?|boots?|caps?|hats?|scarf|scarves|belts?|bags?|backpacks?|baju').source}|衣|裤|鞋|シャツ|パンツ|靴`,
  'iu',
);
const TRANSPORT = words(
  'taxi|ride|grab(?:car|ride)?|gojek|tada|zig|uber|bus|mrt|lrt|train|ferry|parking|carpark|erp|petrol|diesel|fuel|toll|ez-?link|car ?wash',
);
const FUN = words(
  'movies?|cinema|tickets?|karaoke|ktv|bowling|concert|museum|games?|arcade|entry|admission|escape room|lane',
);
const TRAVEL = words('hotel|hostel|room night|flight|airfare|luggage|baggage|visa|tour|airbnb|resort');

const CATEGORY_KIND: Record<string, ItemKind> = {
  Dining: 'meals',
  Groceries: 'groceries',
  Retail: 'other',
  Transport: 'transport',
  Travel: 'travel',
  Entertainment: 'fun',
  Other: 'other',
};

/** What this item most likely is. */
export function kindOfItem(name: string, category: string | null | undefined): ItemKind {
  const base = (category && CATEGORY_KIND[category]) || null;
  const n = name.normalize('NFC');
  if (base === 'transport' || base === 'travel') return base;
  const hot = /hot choc|choc(olate)? (milk|latte|drink)/i.test(n);
  const alcohol = ALCOHOL.test(n) && !NOT_ALCOHOL.test(n);
  // A supermarket's coffee, biscuits and juice are groceries; its beer and detergent are worth seeing apart.
  if (base === 'groceries') {
    if (HOUSEHOLD.test(n)) return 'household';
    return alcohol && !DISH.test(n) ? 'alcohol' : 'groceries';
  }
  if (category === 'Retail') {
    if (HOUSEHOLD.test(n)) return 'household';
    if (CLOTHES.test(n)) return 'clothes';
  }
  if (hot) return 'coffee';
  if (
    DESSERT.test(n) &&
    !/\bcrab ?cakes?|fish ?cakes?|rice ?cakes?|carrot cake|radish cake|fish and chips|cottage pie|shepherd/i.test(
      n,
    )
  )
    return 'dessert';
  if (!DISH.test(n)) {
    if (alcohol) return 'alcohol';
    if (COFFEE.test(n)) return 'coffee';
    if (SOFT.test(n)) return 'soft';
  }
  if (base) return base;
  // No category on the bill: the name is all there is.
  if (DISH.test(n)) return 'meals';
  if (HOUSEHOLD.test(n)) return 'household';
  if (TRANSPORT.test(n)) return 'transport';
  if (TRAVEL.test(n)) return 'travel';
  if (FUN.test(n)) return 'fun';
  if (CLOTHES.test(n)) return 'clothes';
  return 'other';
}

/** One name for the same item, however it was typed or printed. */
export const itemKey = (name: string): string =>
  name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, 120);

/** Where the person moved an item: on one bill, or (no bill) everywhere. */
export interface KindRule {
  name: string;
  kind: ItemKind;
  billId: string | null;
}

/** One bill you were on, with what you had. */
export interface SpendBill {
  id: string;
  merchant: string | null;
  /** YYYY-MM-DD */
  date: string;
  category: string | null;
  /** What it was settled in, and the totals in that currency. */
  currency: string;
  totalCents: Cents;
  mineCents: Cents;
  /** The part of `mineCents` that paid for friends you treated. */
  treatingCents: Cents;
  /** The currency the lines are printed in. */
  receiptCurrency: string;
  lines: {
    name: string;
    qty: number;
    /** Your part of the line before fees, used only to share out `mineCents`. */
    cents: Cents;
    /** The printed price of one. */
    eachCents: Cents;
    /** Nobody else had it. */
    alone: boolean;
    /** How many of them you had, when it was split by count. */
    count: number | null;
  }[];
}

export interface SpendLine {
  billId: string;
  merchant: string | null;
  date: string;
  currency: string;
  name: string;
  key: string;
  kind: SpendKind;
  times: number;
  /** Your share of it, with your part of the charges. */
  cents: Cents;
  eachCents: Cents;
  eachCurrency: string;
}

/** Your share of a bill, laid over what you had. Always adds up to your share, to the cent. */
export function spendLines(b: SpendBill, rules: readonly KindRule[] = []): SpendLine[] {
  const mine = Math.max(0, b.mineCents);
  if (mine === 0) return [];
  const treating = Math.min(mine, Math.max(0, b.treatingCents));
  const base = { billId: b.id, merchant: b.merchant, date: b.date, currency: b.currency };
  const had = b.lines.filter((l) => l.cents > 0);
  const own = mine - treating;
  const out: SpendLine[] = [];
  if (treating > 0)
    out.push({
      ...base,
      name: KIND_LABEL.treats,
      key: 'treats',
      kind: 'treats',
      times: 1,
      cents: treating,
      eachCents: treating,
      eachCurrency: b.currency,
    });
  if (own === 0) return out;
  if (had.length === 0)
    return [
      ...out,
      {
        ...base,
        name: b.merchant ?? 'Bill',
        key: itemKey(b.merchant ?? 'bill'),
        kind: (b.category && CATEGORY_KIND[b.category]) || 'other',
        times: 1,
        cents: own,
        eachCents: own,
        eachCurrency: b.currency,
      },
    ];
  const shares = largestRemainder(
    own,
    had.map((l) => BigInt(l.cents)),
    had.map((_, i) => i),
  );
  had.forEach((l, i) => {
    const key = itemKey(l.name);
    const rule =
      rules.find((r) => r.billId === b.id && r.name === key) ??
      rules.find((r) => !r.billId && r.name === key);
    out.push({
      ...base,
      name: l.name,
      key,
      kind: rule?.kind ?? kindOfItem(l.name, b.category),
      times: l.count ?? (l.alone ? l.qty : 1),
      cents: shares[i]!,
      eachCents: l.eachCents,
      eachCurrency: b.receiptCurrency,
    });
  });
  return out;
}

export interface PriceRise {
  name: string;
  merchant: string;
  fromCents: Cents;
  toCents: Cents;
  currency: string;
  /** YYYY-MM-DD */
  fromDate: string;
  toDate: string;
}
/** Things you buy again at the same place that now cost more, the biggest rise first. */
export function priceRises(lines: readonly SpendLine[]): PriceRise[] {
  const by = new Map<string, SpendLine[]>();
  for (const l of lines) {
    // Groceries are often sold by weight, so their price for one isn't comparable.
    if (!l.merchant || l.kind === 'treats' || l.kind === 'groceries' || l.eachCents <= 0) continue;
    const k = `${itemKey(l.merchant)}|${l.key}|${l.eachCurrency}`;
    by.set(k, [...(by.get(k) ?? []), l]);
  }
  return [...by.values()]
    .flatMap((list): PriceRise[] => {
      const s = [...list].sort((a, b) => a.date.localeCompare(b.date));
      const now = s[s.length - 1]!;
      // The earliest in the period looked at, against the latest.
      const was = s.find((l) => l.date < now.date);
      if (!was || now.eachCents <= was.eachCents * 1.01) return [];
      return [
        {
          name: now.name,
          merchant: now.merchant!,
          fromCents: was.eachCents,
          toCents: now.eachCents,
          currency: now.eachCurrency,
          fromDate: was.date,
          toDate: now.date,
        },
      ];
    })
    .sort((a, b) => b.toCents / b.fromCents - a.toCents / a.fromCents);
}
