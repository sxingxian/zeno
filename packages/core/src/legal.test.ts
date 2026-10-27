import { describe, expect, it } from 'vitest';
import {
  diffMarkdown,
  FaqItemsSchema,
  markdownProblems,
  nextVersion,
  noticeDays,
  parseMarkdown,
  renderInline,
  renderMarkdown,
  safeHref,
  SummarySchema,
} from './legal';

describe('legal markdown', () => {
  it('renders the subset', () => {
    const html = renderMarkdown(
      '## Plus {#plus}\n\nPlus is **paid**,\nbilled monthly.\n\n- one\n- two\n  continued\n\n1. first\n\n### Sub',
    );
    expect(html).toBe(
      [
        '<h2 id="plus">Plus</h2>',
        '<p>Plus is <strong>paid</strong>, billed monthly.</p>',
        '<ul><li>one</li><li>two continued</li></ul>',
        '<ol><li>first</li></ol>',
        '<h3>Sub</h3>',
      ].join('\n'),
    );
  });

  it('never passes HTML through', () => {
    const evil = [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '[x](javascript:alert(1))',
      '[x](JaVaScRiPt:alert(1))',
      '[x](data:text/html;base64,PHNjcmlwdD4=)',
      '[x](//evil.example/a)',
      '[x](https://ok.example/" onmouseover="alert(1))',
      '[x](vbscript:msgbox)',
      '**<b>x</b>**',
      '## <svg onload=alert(1)> {#ok}',
      '[<img src=x onerror=1>](https://ok.example)',
      "<a href='https://x'>x</a>",
    ];
    for (const e of evil) {
      const html = renderMarkdown(e);
      expect(html).not.toMatch(/<(script|img|svg|b|iframe)\b/i);
      expect(html).not.toMatch(/href="(?:javascript|vbscript|data):/i);
      expect(html).not.toMatch(/<[^>]*\son\w+=/i);
      expect(html).not.toMatch(/href="\/\//);
    }
  });

  it('only allows safe links', () => {
    expect(safeHref('https://zeno.midnightpoetry.studio/privacy#ads')).toBeTruthy();
    expect(safeHref('mailto:zeno-support@app.midnightpoetry.studio')).toBeTruthy();
    expect(safeHref('/privacy#ads')).toBe('/privacy#ads');
    expect(safeHref('#contact')).toBe('#contact');
    for (const bad of [
      'http://x.com',
      'javascript:x',
      '//x.com',
      'https://',
      'mailto:x',
      'ftp://x.com',
      '/\\x',
    ])
      expect(safeHref(bad)).toBeNull();
    expect(renderInline('[Stripe](https://stripe.com)')).toBe(
      '<a href="https://stripe.com" rel="noopener noreferrer">Stripe</a>',
    );
    expect(renderInline('[mail](mailto:a@b.co)')).toBe('<a href="mailto:a@b.co">mail</a>');
    expect(renderInline('[bad](javascript:x)')).toBe('[bad](javascript:x)');
    expect(renderInline('[x](HTTPS://stripe.com)')).toContain('rel="noopener noreferrer"');
  });

  it('flags things that would show as plain text', () => {
    expect(markdownProblems('ok **fine** [a](https://x.co)')).toEqual([]);
    expect(markdownProblems('<b>x</b>').length).toBe(1);
    expect(markdownProblems('[a](http://x.co)').length).toBe(1);
    expect(markdownProblems('# Title').length).toBe(1);
    expect(markdownProblems('## A {#x}\n\n## B {#x}').length).toBe(1);
  });

  it('parses headings with anchors and folds deeper levels', () => {
    expect(parseMarkdown('#### Deep\n# Top {#top}')).toEqual([
      { type: 'h3', text: 'Deep', id: null },
      { type: 'h2', text: 'Top', id: 'top' },
    ]);
  });
});

describe('legal changes', () => {
  it('marks added, removed and edited blocks', () => {
    const before = '## Fair use\n\nScans are limited.\n\n## Old\n\nGone soon.\n\n- a\n- b';
    const after = '## Fair use\n\nScans are limited by plan.\n\n## New {#new}\n\nHello.\n\n- a\n- b\n- c';
    const { html, stats } = diffMarkdown(before, after);
    expect(stats).toEqual({ added: 1, removed: 0, changed: 3 });
    expect(html).toContain('<h2>Fair use</h2>');
    expect(html).toContain('Scans are limited<ins> by plan</ins>.');
    expect(html).toContain('<li class="md-added">c</li>');
    expect(html).toContain('<ul><li>a</li><li>b</li>');
  });

  it('escapes inside changes too', () => {
    const { html } = diffMarkdown('Hello there', 'Hello <script>x</script>');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('reports no changes for the same text', () => {
    expect(diffMarkdown('## A\n\nB', '## A\n\nB').stats).toEqual({ added: 0, removed: 0, changed: 0 });
  });
});

describe('legal versions and notice', () => {
  it('numbers versions', () => {
    expect(nextVersion(null, 'material')).toBe('1');
    expect(nextVersion('2', 'minor')).toBe('2.1');
    expect(nextVersion('2.1', 'minor')).toBe('2.2');
    expect(nextVersion('2.3', 'material')).toBe('3');
  });

  it('counts notice in Singapore days', () => {
    const now = new Date('2026-10-27T05:00:00Z'); // 13:00 SGT on 27 Oct
    expect(noticeDays('2026-11-11T16:00:00Z', now)).toBe(16); // 00:00 SGT 12 Nov
    expect(noticeDays('2026-10-27T16:00:00Z', now)).toBe(1);
    expect(noticeDays(now, now)).toBe(0);
  });

  it('validates summaries and FAQ items', () => {
    expect(SummarySchema.safeParse(['One line']).success).toBe(true);
    expect(SummarySchema.safeParse(['a', 'b', 'c', 'd']).success).toBe(false);
    expect(SummarySchema.safeParse(['two\nlines']).success).toBe(false);
    expect(SummarySchema.safeParse(['x'.repeat(121)]).success).toBe(false);
    const item = { id: 'abc123', q: 'Question?', a: 'Answer.', privacyLink: false, visible: true };
    expect(FaqItemsSchema.safeParse([item]).success).toBe(true);
    expect(FaqItemsSchema.safeParse([item, item]).success).toBe(false);
    expect(FaqItemsSchema.safeParse([{ ...item, id: 'Bad id' }]).success).toBe(false);
  });
});
