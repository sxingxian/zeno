import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';

/**
 * Date, time and date-and-time pickers shared by the app and the admin portal
 * (Paper & ink). Values are plain wall-clock strings so nothing shifts with the
 * device's time zone:
 *   date      'YYYY-MM-DD'
 *   time      'HH:MM' (24-hour)
 *   datetime  'YYYY-MM-DDTHH:MM'
 * On phones the picker opens as a bottom sheet; elsewhere as a popover under the field.
 * Keyboard: arrows move days, Page Up/Down months, Home/End the week, Esc closes.
 */

// ---------------------------------------------------------------- date helpers
interface Ymd {
  y: number;
  m: number; // 1-12
  d: number;
}

const pad = (n: number) => String(n).padStart(2, '0');
export const toIsoDate = ({ y, m, d }: Ymd) => `${y}-${pad(m)}-${pad(d)}`;

export function parseIsoDate(v: string | null | undefined): Ymd | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v ?? '');
  if (!m) return null;
  const out = { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  const t = new Date(Date.UTC(out.y, out.m - 1, out.d));
  return t.getUTCMonth() === out.m - 1 ? out : null;
}

function parseTime(v: string | null | undefined): { h: number; min: number } | null {
  const m = /^(\d{2}):(\d{2})/.exec(v ?? '');
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? { h, min } : null;
}

const utc = ({ y, m, d }: Ymd) => new Date(Date.UTC(y, m - 1, d));
const fromUtc = (t: Date): Ymd => ({ y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() });
const addDays = (v: Ymd, n: number) => fromUtc(new Date(utc(v).getTime() + n * 864e5));
function addMonths(v: Ymd, n: number): Ymd {
  const first = new Date(Date.UTC(v.y, v.m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return { y: first.getUTCFullYear(), m: first.getUTCMonth() + 1, d: Math.min(v.d, last) };
}
const cmp = (a: Ymd, b: Ymd) => utc(a).getTime() - utc(b).getTime();
const same = (a: Ymd | null, b: Ymd | null) => !!a && !!b && cmp(a, b) === 0;

/** Today in the given time zone (default: this device). */
export function todayIso(timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  return parts;
}

function nowTime(timeZone?: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false })
    .format(new Date())
    .replace(/^24/, '00');
}

export function formatDateLabel(v: string | null | undefined): string {
  const p = parseIsoDate(v);
  if (!p) return '';
  return utc(p).toLocaleDateString('en-SG', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export function formatTimeLabel(v: string | null | undefined): string {
  const t = parseTime(v);
  if (!t) return '';
  const h12 = t.h % 12 || 12;
  return `${h12}:${pad(t.min)} ${t.h < 12 ? 'am' : 'pm'}`;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// ---------------------------------------------------------------- popover shell
function usePhone(): boolean {
  const q = '(max-width: 600px)';
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(q).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(q);
    if (!mq) return;
    const on = () => setPhone(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return phone;
}

function Popover({
  open,
  onClose,
  label,
  anchor,
  children,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  anchor: React.RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const phone = usePhone();
  const ref = useRef<HTMLDivElement>(null);
  const [above, setAbove] = useState(false);
  const [end, setEnd] = useState(false);

  useLayoutEffect(() => {
    if (!open || phone || !anchor.current || !ref.current) return;
    const r = anchor.current.getBoundingClientRect();
    const h = ref.current.offsetHeight;
    const w = ref.current.offsetWidth;
    setAbove(r.bottom + h + 12 > window.innerHeight && r.top - h - 12 > 0);
    // Keep it on screen: line it up with the field's right edge when it would overflow.
    setEnd(r.left + w > window.innerWidth - 16 && r.right - w >= 16);
  }, [open, phone, anchor]);

  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor.current?.contains(t)) return;
      onClose();
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        anchor.current?.focus();
      }
    };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('keydown', key);
    };
  }, [open, onClose, anchor]);

  if (!open) return null;
  return (
    <>
      {phone && <div className="z-dt-scrim" aria-hidden="true" />}
      <div
        ref={ref}
        role="dialog"
        aria-modal={phone || undefined}
        aria-label={label}
        className={`z-dt-pop${phone ? ' z-dt-pop--sheet' : ''}${above ? ' z-dt-pop--above' : ''}${end ? ' z-dt-pop--end' : ''}`}
      >
        {phone && <span className="z-dt-grabber" aria-hidden="true" />}
        {children}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- calendar
function Calendar({
  value,
  onPick,
  min,
  max,
  autoFocus,
}: {
  value: Ymd | null;
  onPick: (v: Ymd) => void;
  min?: Ymd | null;
  max?: Ymd | null;
  autoFocus?: boolean;
}) {
  const today = parseIsoDate(todayIso())!;
  const [focus, setFocus] = useState<Ymd>(() => value ?? clamp(today));
  const [view, setView] = useState<{ y: number; m: number }>({ y: focus.y, m: focus.m });
  const grid = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const moved = useRef(false);

  // Follow a value chosen elsewhere (e.g. a preset) to its month.
  const valueKey = value ? toIsoDate(value) : '';
  useEffect(() => {
    if (!value) return;
    setFocus(value);
    setView({ y: value.y, m: value.m });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valueKey]);

  function clamp(v: Ymd): Ymd {
    if (min && cmp(v, min) < 0) return min;
    if (max && cmp(v, max) > 0) return max;
    return v;
  }
  const disabled = (v: Ymd) => (!!min && cmp(v, min) < 0) || (!!max && cmp(v, max) > 0);

  useEffect(() => {
    if (!moved.current && !autoFocus) return;
    grid.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus();
  }, [focus, autoFocus]);

  const weeks = useMemo(() => {
    const first = { y: view.y, m: view.m, d: 1 };
    const lead = (utc(first).getUTCDay() + 6) % 7; // Monday first
    const start = addDays(first, -lead);
    const days = new Date(Date.UTC(view.y, view.m, 0)).getUTCDate();
    const rows = Math.ceil((lead + days) / 7);
    return Array.from({ length: rows }, (_, w) =>
      Array.from({ length: 7 }, (_, i) => addDays(start, w * 7 + i)),
    );
  }, [view]);

  function go(next: Ymd) {
    moved.current = true;
    const n = clamp(next);
    setFocus(n);
    if (n.y !== view.y || n.m !== view.m) setView({ y: n.y, m: n.m });
  }

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const map: Record<string, () => Ymd> = {
      ArrowLeft: () => addDays(focus, -1),
      ArrowRight: () => addDays(focus, 1),
      ArrowUp: () => addDays(focus, -7),
      ArrowDown: () => addDays(focus, 7),
      PageUp: () => addMonths(focus, e.shiftKey ? -12 : -1),
      PageDown: () => addMonths(focus, e.shiftKey ? 12 : 1),
      Home: () => addDays(focus, -((utc(focus).getUTCDay() + 6) % 7)),
      End: () => addDays(focus, 6 - ((utc(focus).getUTCDay() + 6) % 7)),
    };
    const f = map[e.key];
    if (!f) return;
    e.preventDefault();
    go(f());
  }

  const prevMonth = addMonths({ ...view, d: 1 }, -1);
  const nextMonth = addMonths({ ...view, d: 1 }, 1);
  const canPrev =
    !min || cmp({ ...prevMonth, d: new Date(Date.UTC(prevMonth.y, prevMonth.m, 0)).getUTCDate() }, min) >= 0;
  const canNext = !max || cmp(nextMonth, max) <= 0;

  return (
    <div className="z-cal">
      <div className="z-cal-head">
        <button
          type="button"
          className="z-cal-nav"
          aria-label="Previous month"
          disabled={!canPrev}
          onClick={() => setView({ y: prevMonth.y, m: prevMonth.m })}
        >
          <Chevron dir="left" />
        </button>
        <p className="z-cal-title" id={titleId} aria-live="polite">
          {MONTHS[view.m - 1]} <span>{view.y}</span>
        </p>
        <button
          type="button"
          className="z-cal-nav"
          aria-label="Next month"
          disabled={!canNext}
          onClick={() => setView({ y: nextMonth.y, m: nextMonth.m })}
        >
          <Chevron dir="right" />
        </button>
      </div>
      <div role="grid" aria-labelledby={titleId} className="z-cal-grid" ref={grid} onKeyDown={onKey}>
        <div role="row" className="z-cal-row z-cal-dow">
          {WEEKDAYS.map((w) => (
            <span role="columnheader" key={w} aria-label={w}>
              {w.slice(0, 2)}
            </span>
          ))}
        </div>
        {weeks.map((week, wi) => (
          <div role="row" className="z-cal-row" key={wi}>
            {week.map((day) => {
              const outside = day.m !== view.m;
              const focusInView = focus.y === view.y && focus.m === view.m;
              const tabbable = !outside && (focusInView ? same(day, focus) : day.d === 1);
              return (
                <span role="gridcell" key={toIsoDate(day)} aria-selected={same(day, value)}>
                  <button
                    type="button"
                    tabIndex={tabbable ? 0 : -1}
                    className={`z-cal-day${outside ? ' is-outside' : ''}${same(day, value) ? ' is-selected' : ''}${same(day, today) ? ' is-today' : ''}`}
                    aria-label={formatDateLabel(toIsoDate(day))}
                    aria-current={same(day, today) ? 'date' : undefined}
                    disabled={disabled(day)}
                    onClick={() => {
                      setFocus(day);
                      onPick(day);
                    }}
                  >
                    {day.d}
                  </button>
                </span>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

function Chevron({ dir }: { dir: 'left' | 'right' }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        d={dir === 'left' ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7'}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CalendarIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect
        x="3.5"
        y="5"
        width="17"
        height="15.5"
        rx="3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      />
      <path d="M3.5 10h17M8 3v4M16 3v4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

// ---------------------------------------------------------------- time columns
function Column({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { v: number; text: string }[];
  value: number;
  onChange: (v: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const base = useId();
  // While the wheel turns, the number in the middle is highlighted; when it
  // stops, that number is chosen (no extra tap needed).
  const [live, setLive] = useState<number | null>(null);
  const settle = useRef<number | undefined>(undefined);
  const frame = useRef<number | undefined>(undefined);
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };
  useLayoutEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (el && ref.current)
      ref.current.scrollTop = el.offsetTop - ref.current.clientHeight / 2 + el.offsetHeight / 2;
  }, [value]);
  useEffect(
    () => () => {
      window.clearTimeout(settle.current);
      if (frame.current) cancelAnimationFrame(frame.current);
    },
    [],
  );
  /** The option whose middle is nearest the wheel's middle. */
  function centred(): number | null {
    const col = ref.current;
    if (!col) return null;
    const mid = col.scrollTop + col.clientHeight / 2;
    let best: { v: number; d: number } | null = null;
    col.querySelectorAll<HTMLElement>('[data-v]').forEach((el) => {
      const d = Math.abs(el.offsetTop + el.offsetHeight / 2 - mid);
      if (!best || d < best.d) best = { v: Number(el.dataset.v), d };
    });
    return (best as { v: number; d: number } | null)?.v ?? null;
  }
  function choose() {
    const v = centred();
    setLive(null);
    if (v != null && v !== latest.current.value) latest.current.onChange(v);
  }
  function onScroll() {
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => setLive(centred()));
    // Chosen once the wheel stops (scrollend where the browser has it; a short pause otherwise).
    window.clearTimeout(settle.current);
    settle.current = window.setTimeout(choose, 160);
  }
  function onScrollEnd() {
    window.clearTimeout(settle.current);
    choose();
  }
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const i = options.findIndex((o) => o.v === value);
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = options[(i + step + options.length) % options.length]!;
    onChange(next.v);
  }
  const shown = live ?? value;
  return (
    <div
      className="z-time-col"
      role="listbox"
      aria-label={label}
      tabIndex={0}
      ref={ref}
      onKeyDown={onKey}
      onScroll={onScroll}
      onScrollEnd={onScrollEnd}
      aria-activedescendant={`${base}-${value}`}
    >
      {options.map((o) => (
        <div
          key={o.v}
          id={`${base}-${o.v}`}
          data-v={o.v}
          role="option"
          aria-selected={o.v === value}
          className={`z-time-opt${o.v === shown ? ' is-selected' : ''}`}
          onClick={() => onChange(o.v)}
        >
          {o.text}
        </div>
      ))}
    </div>
  );
}

const HOURS = Array.from({ length: 12 }, (_, i) => ({ v: i === 0 ? 12 : i, text: String(i === 0 ? 12 : i) }));

function TimeColumns({
  value,
  onChange,
  minuteStep = 1,
}: {
  value: { h: number; min: number };
  onChange: (v: { h: number; min: number }) => void;
  minuteStep?: number;
}) {
  const minutes = useMemo(
    () =>
      Array.from({ length: Math.ceil(60 / minuteStep) }, (_, i) => ({
        v: i * minuteStep,
        text: pad(i * minuteStep),
      })),
    [minuteStep],
  );
  const pm = value.h >= 12;
  const h12 = value.h % 12 || 12;
  const set = (h12v: number, min: number, isPm: boolean) =>
    onChange({ h: (h12v % 12) + (isPm ? 12 : 0), min });
  return (
    <div className="z-time">
      <Column label="Hour" options={HOURS} value={h12} onChange={(v) => set(v, value.min, pm)} />
      <span className="z-time-colon" aria-hidden="true">
        :
      </span>
      <Column
        label="Minute"
        options={minutes}
        value={minutes.some((m) => m.v === value.min) ? value.min : minutes[0]!.v}
        onChange={(v) => set(h12, v, pm)}
      />
      <div className="z-time-ampm" role="radiogroup" aria-label="Morning or afternoon">
        {(['am', 'pm'] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={(k === 'pm') === pm}
            className={(k === 'pm') === pm ? 'is-selected' : ''}
            onClick={() => set(h12, value.min, k === 'pm')}
          >
            {k.toUpperCase()}
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- fields
interface BaseProps {
  id?: string;
  /** Visible label is supplied by the caller's <label htmlFor>; this names the dialog. */
  label: string;
  placeholder?: string;
  disabled?: boolean;
  /** Offer "Clear" in the picker when there is a value. */
  clearable?: boolean;
  className?: string;
  /** Time zone shown next to times, e.g. "SGT". */
  zoneLabel?: string;
}

function Trigger({
  id,
  open,
  setOpen,
  text,
  placeholder,
  icon,
  disabled,
  btn,
  className,
  suffix,
}: {
  id?: string;
  open: boolean;
  setOpen: (o: boolean) => void;
  text: string;
  placeholder: string;
  icon: ReactNode;
  disabled?: boolean;
  btn: React.RefObject<HTMLButtonElement | null>;
  className?: string;
  suffix?: string;
}) {
  return (
    <div className={`z-dt${className ? ` ${className}` : ''}`}>
      <button
        id={id}
        ref={btn}
        type="button"
        className={`z-input z-dt-trigger${text ? '' : ' is-empty'}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        <span className="z-dt-icon">{icon}</span>
        <span className="z-dt-text">{text || placeholder}</span>
        {suffix && text && <span className="z-dt-zone">{suffix}</span>}
      </button>
    </div>
  );
}

export interface DateFieldProps extends BaseProps {
  value: string | null;
  onChange: (v: string | null) => void;
  min?: string | null;
  max?: string | null;
  /** Quick picks shown under the calendar. Default: Today (when allowed). */
  presets?: { label: string; value: string }[];
}

export function DateField({
  id,
  label,
  value,
  onChange,
  min,
  max,
  placeholder = 'Pick a date',
  disabled,
  clearable,
  className,
  presets,
}: DateFieldProps) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const lo = parseIsoDate(min);
  const hi = parseIsoDate(max);
  const today = todayIso();
  const allowed = (v: string) => {
    const p = parseIsoDate(v)!;
    return !(lo && cmp(p, lo) < 0) && !(hi && cmp(p, hi) > 0);
  };
  const quick = (presets ?? [{ label: 'Today', value: today }]).filter((p) => allowed(p.value));
  const pick = (v: string | null) => {
    onChange(v);
    setOpen(false);
    btn.current?.focus();
  };
  return (
    <div className="z-dt-wrap">
      <Trigger
        id={id}
        open={open}
        setOpen={setOpen}
        text={formatDateLabel(value)}
        placeholder={placeholder}
        icon={<CalendarIcon />}
        disabled={disabled}
        btn={btn}
        className={className}
      />
      <Popover open={open} onClose={close} label={label} anchor={btn}>
        <Calendar
          value={parseIsoDate(value)}
          min={lo}
          max={hi}
          autoFocus
          onPick={(d) => pick(toIsoDate(d))}
        />
        {(quick.length > 0 || (clearable && value)) && (
          <div className="z-dt-foot">
            {quick.map((p) => (
              <button key={p.label} type="button" className="z-dt-chip" onClick={() => pick(p.value)}>
                {p.label}
              </button>
            ))}
            {clearable && value && (
              <button type="button" className="z-dt-chip z-dt-chip--quiet" onClick={() => pick(null)}>
                Clear
              </button>
            )}
          </div>
        )}
      </Popover>
    </div>
  );
}

export interface TimeFieldProps extends BaseProps {
  value: string | null;
  onChange: (v: string | null) => void;
  minuteStep?: number;
}

export function TimeField({
  id,
  label,
  value,
  onChange,
  placeholder = 'Pick a time',
  disabled,
  clearable,
  className,
  minuteStep = 1,
  zoneLabel,
}: TimeFieldProps) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState(() => parseTime(value) ?? parseTime(nowTime())!);
  const close = useCallback(() => setOpen(false), []);
  const toggle = (o: boolean) => {
    if (o) setDraft(parseTime(value) ?? parseTime(nowTime())!);
    setOpen(o);
  };
  const done = (v: string | null) => {
    onChange(v);
    setOpen(false);
    btn.current?.focus();
  };
  return (
    <div className="z-dt-wrap">
      <Trigger
        id={id}
        open={open}
        setOpen={toggle}
        text={formatTimeLabel(value)}
        placeholder={placeholder}
        icon={<ClockIcon />}
        disabled={disabled}
        btn={btn}
        className={className}
        suffix={zoneLabel}
      />
      <Popover open={open} onClose={close} label={label} anchor={btn}>
        <p className="z-dt-readout" aria-live="polite">
          {formatTimeLabel(`${pad(draft.h)}:${pad(draft.min)}`)}
          {zoneLabel && <span> {zoneLabel}</span>}
        </p>
        <TimeColumns value={draft} onChange={setDraft} minuteStep={minuteStep} />
        <div className="z-dt-foot">
          <button type="button" className="z-dt-chip" onClick={() => setDraft(parseTime(nowTime())!)}>
            Now
          </button>
          {clearable && value && (
            <button type="button" className="z-dt-chip z-dt-chip--quiet" onClick={() => done(null)}>
              Clear
            </button>
          )}
          <button
            type="button"
            className="z-dt-done"
            onClick={() => done(`${pad(draft.h)}:${pad(draft.min)}`)}
          >
            Done
          </button>
        </div>
      </Popover>
    </div>
  );
}

export interface DateTimeFieldProps extends BaseProps {
  /** 'YYYY-MM-DDTHH:MM' wall-clock time (in `timeZone` when given). */
  value: string | null;
  onChange: (v: string | null) => void;
  min?: string | null;
  minuteStep?: number;
  /** IANA zone used for "Now" and "Today", e.g. 'Asia/Singapore'. */
  timeZone?: string;
}

export function DateTimeField({
  id,
  label,
  value,
  onChange,
  min,
  placeholder = 'Pick a date and time',
  disabled,
  clearable,
  className,
  minuteStep = 1,
  timeZone,
  zoneLabel,
}: DateTimeFieldProps) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const split = (v: string | null) => {
    const [d, t] = (v ?? '').split('T');
    return { d: parseIsoDate(d), t: parseTime(t) };
  };
  const fresh = () => {
    const s = split(value);
    const now = parseTime(nowTime(timeZone))!;
    const rounded = { h: now.h, min: Math.min(55, Math.ceil(now.min / minuteStep) * minuteStep) };
    return { d: s.d ?? parseIsoDate(todayIso(timeZone))!, t: s.t ?? rounded };
  };
  const [draft, setDraft] = useState(fresh);
  const toggle = (o: boolean) => {
    if (o) setDraft(fresh());
    setOpen(o);
  };
  const s = split(value);
  const text =
    s.d && s.t
      ? `${formatDateLabel(toIsoDate(s.d))} · ${formatTimeLabel(`${pad(s.t.h)}:${pad(s.t.min)}`)}`
      : '';
  const out = `${toIsoDate(draft.d)}T${pad(draft.t.h)}:${pad(draft.t.min)}`;
  const minDate = parseIsoDate((min ?? '').split('T')[0]);
  const tooEarly = !!min && out < min.slice(0, 16);
  const done = (v: string | null) => {
    onChange(v);
    setOpen(false);
    btn.current?.focus();
  };
  return (
    <div className="z-dt-wrap">
      <Trigger
        id={id}
        open={open}
        setOpen={toggle}
        text={text}
        placeholder={placeholder}
        icon={<CalendarIcon />}
        disabled={disabled}
        btn={btn}
        className={className}
        suffix={zoneLabel}
      />
      <Popover open={open} onClose={close} label={label} anchor={btn}>
        <div className="z-dt-split">
          <Calendar value={draft.d} min={minDate} autoFocus onPick={(d) => setDraft((x) => ({ ...x, d }))} />
          <div className="z-dt-side">
            <p className="z-dt-readout" aria-live="polite">
              {formatTimeLabel(`${pad(draft.t.h)}:${pad(draft.t.min)}`)}
              {zoneLabel && <span> {zoneLabel}</span>}
            </p>
            <TimeColumns
              value={draft.t}
              onChange={(t) => setDraft((x) => ({ ...x, t }))}
              minuteStep={minuteStep}
            />
          </div>
        </div>
        {tooEarly && (
          <p className="z-dt-warn">
            Pick a time after {formatTimeLabel(min!.slice(11, 16))} on {formatDateLabel(min!.slice(0, 10))}.
          </p>
        )}
        <div className="z-dt-foot">
          <span className="z-dt-summary">{formatDateLabel(toIsoDate(draft.d))}</span>
          {clearable && value && (
            <button type="button" className="z-dt-chip z-dt-chip--quiet" onClick={() => done(null)}>
              Clear
            </button>
          )}
          <button type="button" className="z-dt-done" disabled={tooEarly} onClick={() => done(out)}>
            Done
          </button>
        </div>
      </Popover>
    </div>
  );
}

// ---------------------------------------------------------------- Singapore time helpers (admin)
/** ISO instant → 'YYYY-MM-DDTHH:MM' wall clock in Singapore. */
export function isoToSgt(iso: string | null | undefined): string | null {
  if (!iso || Number.isNaN(Date.parse(iso))) return null;
  const t = new Date(Date.parse(iso) + 8 * 3600e3);
  return t.toISOString().slice(0, 16);
}

/** 'YYYY-MM-DDTHH:MM' Singapore wall clock → ISO instant with offset. */
export function sgtToIso(v: string | null | undefined): string | null {
  if (!v || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return null;
  return `${v}:00+08:00`;
}
