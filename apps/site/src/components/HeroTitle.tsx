import SplitText from '../vendor/react-bits/SplitText';

/**
 * Hero headline, split and revealed with React Bits SplitText (GSAP).
 * The <h1> opens with "The itemised bill splitter" (styled as the eyebrow), so
 * the heading search engines and AI assistants read names what Zeno is.
 */
export default function HeroTitle() {
  return (
    <h1 id="hero-title" className="serif hero-title">
      <span className="eyebrow hero-kicker">The itemised bill splitter</span>{' '}
      <SplitText
        text="Every line,"
        tag="span"
        splitType="chars"
        delay={28}
        duration={0.9}
        textAlign="left"
        trigger="load"
      />{' '}
      <SplitText
        text="fairly yours."
        tag="span"
        className="line-2"
        splitType="chars"
        delay={28}
        duration={0.9}
        textAlign="left"
        trigger="load"
      />
    </h1>
  );
}
