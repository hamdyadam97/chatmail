/**
 * (نسخة من frontend/src/shared/lib/richtext.ts للتطبيق.)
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

/**
 * بعد تعديل المستخدم للنص (كتابة/حذف/لصق في موضع واحد): تُزاح النطاقات
 * بمقدار التغيير، وما حُذف نصه يُحذف نطاقه. الكتابة بعد نهاية كلمة ملوّنة لا تلوَّن.
 */
export function shiftMarks(prev: Rich, text: string): Rich {
  const a = prev.text;
  let p = 0;
  while (p < a.length && p < text.length && a[p] === text[p]) p++;
  let q = 0;
  while (q < a.length - p && q < text.length - p && a[a.length - 1 - q] === text[text.length - 1 - q]) q++;
  const oldEnd = a.length - q;
  const delta = text.length - a.length;
  // البداية عند موضع الإدراج تتقدم معه، والنهاية عنده تبقى (لا يمتد اللون لما يُكتب بعده).
  const move = (x: number, isEnd: boolean) => ((isEnd ? x <= p : x < p) ? x : x >= oldEnd ? x + delta : p);
  const marks = prev.marks
    .map((m) => ({ ...m, s: move(m.s, false), e: move(m.e, true) }))
    .filter((m) => m.e > m.s);
  return { text, marks };
}
