import { describe, expect, it, vi } from 'vitest';

vi.mock('./clients', () => ({ api: {}, supabase: {} }));
import { landing } from './back';
import { emptyReceipt, newDraft, unfinished } from './draft';

describe('where Back lands', () => {
  it('goes to the screen already behind, the nearest one', () => {
    expect(landing(['/history', '/check', '/split'], 2, '/check')).toEqual({ at: 1, been: true });
    expect(landing(['/history', '/bills/a', '/history', '/scan'], 3, '/history')).toEqual({
      at: 2,
      been: true,
    });
  });
  it('a finished bill takes the place of every step it took', () => {
    expect(landing(['/history', '/check', '/split', '/share'], 3, '/bills/a')).toEqual({
      at: 1,
      been: false,
    });
  });
  it('an edited bill goes back to that bill', () => {
    expect(landing(['/history', '/bills/a', '/check', '/split', '/share'], 4, '/bills/a')).toEqual({
      at: 1,
      been: true,
    });
  });
  it('takes only this screen’s place when nothing is known behind it', () => {
    expect(landing([], 0, '/history')).toEqual({ at: 0, been: false });
    expect(landing([], 2, '/history')).toEqual({ at: 2, been: false });
    expect(landing(['/bills/a', '/send/a'], 1, '/tap/a')).toEqual({ at: 1, been: false });
  });
  it('ignores screens left over in front of this one', () => {
    expect(landing(['/history', '/scan', '/bills/a'], 1, '/bills/a')).toEqual({ at: 1, been: false });
  });
});

describe('a bill left before it was saved', () => {
  const blank = { ...newDraft(emptyReceipt()), scannedAt: undefined };
  it('is offered again when scanned or typed in', () => {
    expect(unfinished(newDraft(emptyReceipt()))).toBe(true);
    expect(unfinished({ ...blank, receipt: { ...blank.receipt, merchant: 'Kopi House' } })).toBe(true);
  });
  it('isn’t when there’s nothing in it, or it’s a saved bill being edited', () => {
    expect(unfinished(null)).toBe(false);
    expect(unfinished(blank)).toBe(false);
    expect(
      unfinished({ ...newDraft(emptyReceipt()), editing: { returnTo: '/bills/a', entry: 'check' } }),
    ).toBe(false);
  });
});
