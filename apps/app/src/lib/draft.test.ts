import { describe, expect, it } from 'vitest';
import {
  billName,
  computeShares,
  emptyReceipt,
  fromBillDetail,
  itemsKey,
  newDraft,
  toBillInput,
  withCurrency,
  type Draft,
} from './draft';
import { firstName, fullName, shareCaption, shareText } from './share-image';
import type { BillDetail } from './types';

const receipt = {
  merchant: 'Midnight Poetry Cafe',
  date: '2026-10-23',
  time: '20:14',
  currency: 'SGD',
  items: [
    { name: 'Laksa', qty: 1, totalCents: 1800 },
    { name: 'Chicken rice', qty: 1, totalCents: 1400 },
    { name: 'Satay platter', qty: 1, totalCents: 2800 },
    { name: 'Nasi lemak', qty: 1, totalCents: 1600 },
    { name: 'Teh tarik', qty: 3, totalCents: 1350 },
    { name: 'Chendol', qty: 2, totalCents: 1200 },
    { name: 'Kopi C', qty: 1, totalCents: 450 },
    { name: 'Grilled fish', qty: 1, totalCents: 1400 },
  ],
  subtotalCents: 12000,
  adjustments: [
    { kind: 'discount' as const, label: 'Member 10%', ratePercent: 10, amountCents: -1200 },
    { kind: 'service' as const, label: 'Service 10%', ratePercent: 10, amountCents: 1080 },
    { kind: 'tax' as const, label: 'GST 9%', ratePercent: 9, amountCents: 1069 },
  ],
  totalCents: 12949,
};

function cafe(): Draft {
  const d = newDraft(receipt, undefined, 'Alicia');
  return {
    ...d,
    people: [
      { name: 'Alicia', colourIndex: 0, isOwner: true, paid: true },
      { name: 'Ben', colourIndex: 1, isOwner: false, paid: false },
      { name: 'Chen', colourIndex: 2, isOwner: false, paid: false },
    ],
    allocations: [[0], [1], [0, 1, 2], [2], [0, 1, 2], [0, 1], [2], [0]],
  };
}

describe('draft maths', () => {
  it('starts with every item unassigned', () => {
    const d = newDraft(receipt);
    expect(d.allocations.every((a) => a.length === 0)).toBe(true);
    expect(computeShares(d).unassigned).toHaveLength(8);
  });

  it('matches the Midnight Poetry Cafe example to the cent', () => {
    const { shares, unassigned } = computeShares(cafe());
    expect(unassigned).toEqual([]);
    expect(shares.map((s) => s.shareCents)).toEqual([5593, 3651, 3705]);
    expect(shares.reduce((a, s) => a + s.shareCents, 0)).toBe(12949);
  });

  it('converts each share into the settle currency, adding up exactly', () => {
    const d: Draft = { ...cafe(), fx: { to: 'MYR', rate: 3.4567, date: '2026-10-23', source: 'reference' } };
    const { shares, fx } = computeShares(d);
    expect(fx?.totalCents).toBe(44761); // S$129.49 × 3.4567
    expect(shares.reduce((a, s) => a + s.convertedCents!, 0)).toBe(44761);
    expect(toBillInput(d).fx).toEqual({
      currency: 'MYR',
      rate: 3.4567,
      date: '2026-10-23',
      source: 'reference',
    });
    // Converting into the receipt's own currency is no conversion at all.
    expect(computeShares({ ...d, fx: { ...d.fx!, to: 'SGD' } }).fx).toBeNull();
    expect(toBillInput({ ...d, fx: { ...d.fx!, rate: NaN } }).fx).toBeNull();
  });

  it('keeps the printed numbers when the receipt currency is corrected', () => {
    const r = withCurrency({ ...receipt, adjustments: [], subtotalCents: null, totalCents: 1200 }, 'JPY');
    expect(r.items[0]!.totalCents).toBe(18);
    expect(withCurrency(r, 'SGD').items[0]!.totalCents).toBe(1800);
  });

  it('splits evenly with the leftover cent going to the payer', () => {
    const d = { ...cafe(), mode: 'even' as const, payerIndex: 1 };
    expect(computeShares(d).shares.map((s) => s.shareCents)).toEqual([4316, 4317, 4316]);
  });

  it('builds a valid API body', () => {
    const body = toBillInput(cafe());
    expect(body.participants.filter((p) => p.isOwner)).toHaveLength(1);
    expect(body.participants[0]).toMatchObject({ isPayer: true, paid: true });
    expect(body.allocations).toHaveLength(8);
  });

  it('round-trips a saved bill, keeping participant ids', () => {
    const detail: BillDetail = {
      bill: {
        id: 'b1',
        owner_id: 'u1',
        merchant: 'Midnight Poetry Cafe',
        receipt_date: '2026-10-23',
        receipt_time: '20:14:00',
        currency: 'SGD',
        subtotal_cents: 12000,
        total_cents: 12949,
        adjustments: receipt.adjustments,
        category: 'Dining',
        split_mode: 'items',
        status: 'open',
        payer_participant_id: 'p0',
        created_at: '2026-10-23T12:00:00Z',
      },
      isOwner: true,
      items: receipt.items.map((it, i) => ({
        id: `i${i}`,
        position: i,
        name: it.name,
        qty: it.qty,
        total_cents: it.totalCents,
        unit_price_cents: null,
      })),
      participants: ['Alicia', 'Ben', 'Chen'].map((n, i) => ({
        id: `p${i}`,
        position: i,
        display_name: n,
        colour_index: i,
        invite_status: i === 0 ? 'accepted' : 'none',
        share_cents: 0,
        items_cents: 0,
        adjustments_cents: 0,
        paid_at: null,
        isMe: i === 0,
        isLinked: i === 0,
      })),
      allocations: cafe().allocations.flatMap((who, i) =>
        who.map((p) => ({ bill_item_id: `i${i}`, participant_id: `p${p}` })),
      ),
    };
    const d = fromBillDetail(detail);
    expect(d.receipt.time).toBe('20:14');
    expect(d.people[0]?.isOwner).toBe(true);
    expect(computeShares(d).shares.map((s) => s.shareCents)).toEqual([5593, 3651, 3705]);
    const body = toBillInput(d);
    expect(body.participants.map((p) => ('id' in p ? p.id : null))).toEqual(['p0', 'p1', 'p2']);
  });
});

describe('share image text', () => {
  it('uses full names', () => {
    expect(firstName('Alicia Tan')).toBe('Alicia');
    const text = shareText({
      merchant: 'Midnight Poetry Cafe',
      date: null,
      currency: 'SGD',
      totalCents: 12949,
      shares: computeShares(cafe()).shares,
      payerName: 'Alicia Tan',
      even: false,
    });
    expect(text).toContain('Alicia Tan paid the bill');
    expect(text).toContain('settle up with Alicia Tan');
    expect(text).toMatch(/Split fairly with zeno\nhttps:\/\/zeno\.midnightpoetry\.studio$/);
  });

  it('keeps the message with a file short, with Zeno and the link', () => {
    const input = {
      merchant: 'Midnight Poetry Cafe',
      date: null,
      currency: 'SGD',
      totalCents: 12949,
      shares: computeShares(cafe()).shares,
      payerName: 'Alicia Tan',
      even: true,
    };
    const caption = shareCaption(input, { pdf: true });
    expect(caption).toContain('Total S$129.49, split evenly between 3');
    expect(caption).toContain('in the PDF');
    expect(caption).toContain('Alicia Tan paid the bill. Settle up with Alicia Tan.');
    expect(caption).not.toContain('S$36.51');
    expect(caption.endsWith('Split fairly with zeno\nhttps://zeno.midnightpoetry.studio')).toBe(true);
    expect(shareCaption(input, { link: false })).not.toContain('https://');
  });
});

describe('names on the share', () => {
  it('shows the full name, numbers included', () => {
    expect(fullName('Person 1')).toBe('Person 1');
    expect(fullName('  Alicia   Tan ')).toBe('Alicia Tan');
  });
});

describe('a bill typed in by hand', () => {
  it('is dated now on the phone and has no printed total to check', () => {
    const r = emptyReceipt(new Date(2026, 10, 1, 0, 30));
    expect(r.date).toBe('2026-11-01');
    expect(r.time).toBe('00:30');
    expect(newDraft(r).receipt.printedTotalCents).toBeNull();
  });
});

describe('a name on the bill', () => {
  it('keeps at most 10 characters, spaces included', () => {
    expect(billName('Benjamin Lim Wei Jie')).toBe('Benjamin L');
    expect(billName('  Alicia   Tan ')).toBe('Alicia Tan');
    expect(billName('Person 1')).toBe('Person 1');
    expect(billName('Ben       Lim')).toBe('Ben Lim');
  });
});

describe('a scan whose items don’t match the count printed under them', () => {
  it('keeps the count for the Check screen, until the items change', () => {
    const receipt = {
      merchant: 'LEE HE TRADING PTE LTD',
      date: null,
      currency: 'SGD',
      items: [{ name: '泰国香菜', qty: 1, totalCents: 40 }],
      subtotalCents: null,
      adjustments: [],
      totalCents: 40,
    };
    const d = newDraft(receipt, {
      ok: false,
      issues: [{ code: 'count_vs_items', message: '', expectedCents: 965, actualCents: 1000 }],
      itemsTotalCents: 40,
      adjustmentsTotalCents: 0,
    });
    expect(d.countOff).toEqual({ printed: 9.65, read: 10, items: itemsKey(receipt.items) });
    expect(itemsKey([{ name: '泰国香菜', qty: 1, totalCents: 65 }])).not.toBe(d.countOff!.items);
    expect(newDraft(receipt).countOff).toBeUndefined();
    // A translated name is still the item that was read.
    const [first, ...rest] = receipt.items;
    expect(itemsKey([{ ...first!, name: 'Coriander', printed: first!.name }, ...rest])).toBe(
      d.countOff!.items,
    );
  });
});
