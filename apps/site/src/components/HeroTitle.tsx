import SplitText from '../vendor/react-bits/SplitText';

/** Hero headline, split and revealed with React Bits SplitText (GSAP). */
export default function HeroTitle() {
  return (
    <h1 className="serif hero-title">
      <SplitText
        text="Every line,"
        tag="span"
        splitType="chars"
        delay={28}
        duration={0.9}
        textAlign="left"
        trigger="load"
      />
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
