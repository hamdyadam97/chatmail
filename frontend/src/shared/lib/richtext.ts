/**
 * تنسيق خفيف لنص الرسالة: النص يبقى نصًا عاديًا (المعاينة والبحث والاقتباس)،
 * والتنسيق نطاقات بجانبه {s, e, t} بوحدات طول سلاسل JS (UTF-16) كما يحسبها الخادم.
 * لا HTML يُرسل للخادم ولا يُعرض منه — العرض يبني عناصره من النطاقات.
 */
export type MarkKind = 'b' | 'big' | 'red' | 'green' | 'blue' | 'hl';
export interface Mark {
  s: number;
  e: number;
  t: MarkKind;
}
export interface Rich {
  text: string;
  marks: Mark[];
}

export const MARK_KINDS: MarkKind[] = ['b', 'big', 'red', 'green', 'blue', 'hl'];
const COLORS: MarkKind[] = ['red', 'green', 'blue'];

/** أصناف Tailwind لكل نوع (مكتوبة صراحة ليجدها Tailwind). */
export const MARK_CLASS: Record<MarkKind, string> = {
  b: 'font-bold',
  big: 'text-[1.3em] leading-snug',
  red: 'text-red-600',
  green: 'text-green-700',
  blue: 'text-blue-700',
  hl: 'bg-yellow-200 rounded-sm',
};

export interface Segment {
  text: string;
  kinds: Set<MarkKind>;
}

/** النص مقسّمًا حيث يبدأ نطاق أو ينتهي. */
export function segments(text: string, marks: Mark[] = []): Segment[] {
  const cuts = new Set([0, text.length]);
  for (const m of marks) {
    cuts.add(Math.max(0, Math.min(text.length, m.s)));
    cuts.add(Math.max(0, Math.min(text.length, m.e)));
  }
  const points = [...cuts].sort((a, b) => a - b);
  const out: Segment[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const [a, b] = [points[i], points[i + 1]];
    if (a >= b) continue;
    out.push({ text: text.slice(a, b), kinds: new Set(marks.filter((m) => m.s <= a && m.e >= b).map((m) => m.t)) });
  }
  return out;
}

/** قطع متتالية (نص + أنواع) ← نطاقات مدمجة. */
export function fromSegments(parts: Segment[]): Rich {
  let text = '';
  const open = new Map<MarkKind, number>();
  const marks: Mark[] = [];
  for (const p of parts) {
    if (!p.text) continue;
    for (const [t, s] of [...open]) {
      if (!p.kinds.has(t)) {
        marks.push({ s, e: text.length, t });
        open.delete(t);
      }
    }
    for (const t of p.kinds) if (!open.has(t)) open.set(t, text.length);
    text += p.text;
  }
  for (const [t, s] of open) marks.push({ s, e: text.length, t });
  return { text, marks: marks.filter((m) => m.e > m.s).sort((x, y) => x.s - y.s || x.e - y.e) };
}

/** تبديل نوع على مدى: إن كان المدى كله عليه يُزال، وإلا يُضاف (والألوان لا تجتمع). */
export function toggleMark(rich: Rich, s: number, e: number, kind: MarkKind | 'clear'): Rich {
  if (s >= e) return rich;
  const parts = segments(rich.text, rich.marks);
  const split: Segment[] = [];
  let pos = 0;
  for (const p of parts) {
    const end = pos + p.text.length;
    for (const [a, b] of [
      [pos, Math.max(pos, Math.min(end, s))],
      [Math.max(pos, s), Math.min(end, e)],
      [Math.max(pos, Math.min(end, e)), end],
    ]) {
      if (b > a) split.push({ text: rich.text.slice(a, b), kinds: new Set(p.kinds) });
    }
    pos = end;
  }
  let at = 0;
  const inside: Segment[] = [];
  for (const p of split) {
    if (at >= s && at + p.text.length <= e) inside.push(p);
    at += p.text.length;
  }
  const all = kind !== 'clear' && inside.every((p) => p.kinds.has(kind));
  for (const p of inside) {
    if (kind === 'clear') p.kinds.clear();
    else if (all) p.kinds.delete(kind);
    else {
      if (COLORS.includes(kind)) for (const c of COLORS) p.kinds.delete(c);
      p.kinds.add(kind);
    }
  }
  return fromSegments(split);
}

export function isPlain(rich: Rich): boolean {
  return rich.marks.length === 0;
}
