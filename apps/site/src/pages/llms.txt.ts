import type { APIRoute } from 'astro';
import { getFaqs } from '../data/content';
import { getPlans, scanLimit, sgd } from '../data/plans';
import { PAGES, SITE_URL, STUDIO, absolute } from '../data/seo';
import { APP_URL, CONTACT_EMAIL } from '../data/site';
import { steps } from '../data/steps';

/**
 * llms.txt (llmstxt.org): a plain summary of Zeno for AI assistants, built
 * from the same data as the landing page so the facts always match it.
 */
export const GET: APIRoute = async () => {
  const [plans, faqs] = await Promise.all([getPlans(), getFaqs()]);
  const monthly = sgd(plans.prices?.monthly);
  const yearly = sgd(plans.prices?.yearly);
  const plusPrice =
    monthly && yearly
      ? ` ${monthly} a month or ${yearly} a year.`
      : monthly
        ? ` ${monthly} a month.`
        : yearly
          ? ` ${yearly} a year.`
          : ' Monthly or yearly.';

  const text = `# Zeno

> Zeno is a bill-splitting web app from Singapore. Snap a photo of a receipt, AI reads every line, you tap who had what, and Zeno shares tax (such as GST), service charge and discounts in proportion to what each person ordered. Everyone gets an itemised picture of what they owe.

Zeno works in a phone's web browser at ${APP_URL}, with nothing to install. Nobody needs an account to start, and friends don't need the app to see their share.

## Key facts

- Receipt photos are read by AI and then discarded. Zeno never stores the image, only the items and amounts the user confirms.
- Shared dishes are divided evenly between the people who had them, and the cents always add up to the receipt total.
- Tax, service charge, tips and discounts are shared by what each person ordered, not split evenly.
- Zeno never handles money or payment details. People settle up their own way and mark each other as paid.
- Data is encrypted in transit and at rest and kept in Singapore, under Singapore's Personal Data Protection Act (PDPA).
- Made by ${STUDIO}, Singapore. Contact: ${CONTACT_EMAIL}

## How it works

${steps.map((s, i) => `${i + 1}. ${s.title}: ${s.body}`).join('\n')}

## Plans

- Guest: free, no account. ${scanLimit(plans, 'guest', 'A few AI scans')} on your phone. Bills stay on that phone.
- Free account: everything in Guest, ${scanLimit(plans, 'free', 'more AI scans')}, history saved to the account, and friends who use Zeno can be added to a split.
- Zeno Plus: everything in Free with ${scanLimit(plans, 'paid', 'the most AI scans')}, Zeno on a computer too, a spending dashboard and insights, PDF and CSV reports emailed monthly, and history kept for years.${plusPrice}

## FAQ

${faqs.map((f) => `### ${f.q}\n\n${f.a}`).join('\n\n')}

## Pages

- [Zeno home](${SITE_URL}/): what Zeno does, how it works, plans and FAQ
- [Privacy policy](${absolute(PAGES.privacy.path)}): what personal data Zeno collects and the choices users have
- [Terms of use](${absolute(PAGES.terms.path)}): accounts, Zeno Plus and Lifetime Plus
- [Open Zeno](${APP_URL}): the web app itself
`;
  return new Response(text, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
