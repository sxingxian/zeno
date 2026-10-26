/**
 * The landing page FAQ. Also published as FAQPage structured data and in
 * llms.txt, so the wording must stay exactly what visitors see.
 */
export interface Faq {
  q: string;
  a: string;
  /** Show "Read the privacy policy" under the answer. */
  link?: boolean;
}

export const faqs: Faq[] = [
  {
    q: 'Do I need an account?',
    a: 'No. Open Zeno on your phone and start as a guest. A free account keeps your history if you change phones.',
  },
  {
    q: 'Do my friends need Zeno?',
    a: 'No. They get a picture of who owes what and why, and settle up with you however your group usually does.',
  },
  {
    q: 'What happens to my receipt photos?',
    a: 'They are read by our AI and then discarded. We never store the image, only the items and amounts you confirm. Location data is removed on your phone before upload.',
  },
  {
    q: 'Can I add friends who use Zeno?',
    a: "Yes. With an account, add anyone by name, or add a friend's Zeno account. They choose whether to accept; then their share appears in their own history, and on their computer too if they're on Plus.",
  },
  {
    q: 'How is my data protected?',
    a: "Everything is encrypted in transit and at rest, and kept in Singapore. We follow Singapore's Personal Data Protection Act, and you can download or delete your account and history yourself at any time.",
    link: true,
  },
  {
    q: 'How do I keep my account secure?',
    a: 'Each sign-in is confirmed with a code sent to your email. For extra protection, add an authenticator app in Account › Security.',
  },
  {
    q: 'Do I pay my friends through Zeno?',
    a: 'No. Zeno never handles money or payment details. Everyone settles their own way, and you mark people as paid.',
  },
  {
    q: 'Why is the computer version only on Plus?',
    a: 'Scanning and splitting happen best on your phone. On a computer, Zeno is built for looking back: your dashboard, insights and reports.',
  },
];
