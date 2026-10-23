import CountUp from '../vendor/react-bits/CountUp';

/** Money that counts up when it scrolls into view (React Bits CountUp). */
export default function Amount({ value, prefix = 'S$' }: { value: number; prefix?: string }) {
  return <CountUp to={value} decimals={2} prefix={prefix} duration={1.6} separator="," />;
}
