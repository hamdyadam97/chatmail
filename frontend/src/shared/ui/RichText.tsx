/**
 * عرض النص المنسّق وتحريره. العرض يبني <span> من النطاقات (لا innerHTML).
 * المحرر contentEditable: نرسم نحن محتواه من {text, marks} ونقرأه بالمشي على
 * العقد — ما يلصقه المستخدم يدخل نصًا عاديًا فقط.
 */
import { useEffect, useRef, useState } from 'react';
import { Bold, Eraser, Highlighter, Type } from 'lucide-react';
import { cn } from '../lib/cn';
import { MARK_CLASS, MARK_KINDS, fromSegments, segments, toggleMark, type Mark, type MarkKind, type Rich, type Segment } from '../lib/richtext';

function classOf(kinds: Set<MarkKind>) {
  return MARK_KINDS.filter((k) => kinds.has(k))
    .map((k) => MARK_CLASS[k])
    .join(' ');
}

/** نص بتنسيقه (أو نص عادي إن لا نطاقات). */
export function RichText({ text, marks, className }: { text: string; marks?: Mark[]; className?: string }) {
  return (
    <div className={cn('whitespace-pre-wrap break-words', className)}>
      {marks?.length
        ? segments(text, marks).map((p, i) => (p.kinds.size ? <span key={i} className={classOf(p.kinds)}>{p.text}</span> : p.text))
        : text}
    </div>
  );
}

// --- المحرر ---------------------------------------------------------------------

const BLOCK = new Set(['DIV', 'P', 'LI', 'H1', 'H2', 'H3', 'BLOCKQUOTE']);

function kindsOf(el: Element, inherited: Set<MarkKind>): Set<MarkKind> {
  const out = new Set(inherited);
  const fx = el.getAttribute('data-fx');
  if (fx) for (const k of fx.split(' ')) if ((MARK_KINDS as string[]).includes(k)) out.add(k as MarkKind);
  if (el.tagName === 'B' || el.tagName === 'STRONG') out.add('b');
  return out;
}

type Point = { node: Node; offset: number };

/** قراءة المحرر: النص والنطاقات، ومواضع نقاط (للتحديد) داخل النص. */
function readEditor(root: HTMLElement, points: Point[] = []): { rich: Rich; at: number[] } {
  const parts: Segment[] = [];
  let length = 0;
  let hasContent = false;
  let lineStart = true;
  const at = points.map(() => -1);
  const push = (text: string, kinds: Set<MarkKind>) => {
    parts.push({ text, kinds });
    length += text.length;
  };
  const mark = (node: Node, offset: number) => {
    points.forEach((p, i) => {
      if (at[i] < 0 && p.node === node && p.offset === offset) at[i] = length;
    });
  };
  const walk = (node: Node, kinds: Set<MarkKind>) => {
    node.childNodes.forEach((child, index) => {
      mark(node, index);
      if (child.nodeType === Node.TEXT_NODE) {
        const data = (child as Text).data;
        points.forEach((p, i) => {
          if (at[i] < 0 && p.node === child) at[i] = length + Math.min(p.offset, data.length);
        });
        if (data) {
          push(data, kinds);
          hasContent = true;
          lineStart = false;
        }
        return;
      }
      if (!(child instanceof Element)) return;
      if (child.tagName === 'BR') {
        const placeholder = !child.nextSibling && child.parentElement !== root && BLOCK.has(child.parentElement?.tagName ?? '');
        if (!placeholder) {
          push('\n', kinds);
          lineStart = true;
        }
        hasContent = true;
        return;
      }
      if (BLOCK.has(child.tagName)) {
        if (hasContent && !lineStart) push('\n', kinds);
        hasContent = true;
        lineStart = true;
        walk(child, kindsOf(child, kinds));
        lineStart = false;
        return;
      }
      walk(child, kindsOf(child, kinds));
    });
    mark(node, node.childNodes.length);
  };
  walk(root, new Set());
  return { rich: fromSegments(parts), at: at.map((v) => (v < 0 ? length : v)) };
}

/** رسم المحرر من النموذج: سطر = <div>، والقطع المنسّقة <span data-fx>. */
function paint(root: HTMLElement, rich: Rich) {
  root.replaceChildren();
  if (!rich.text) return;
  let line = document.createElement('div');
  root.append(line);
  const close = () => {
    if (!line.childNodes.length) line.append(document.createElement('br'));
  };
  for (const p of segments(rich.text, rich.marks)) {
    p.text.split('\n').forEach((piece, i) => {
      if (i > 0) {
        close();
        line = document.createElement('div');
        root.append(line);
      }
      if (!piece) return;
      if (p.kinds.size) {
        const span = document.createElement('span');
        span.setAttribute('data-fx', [...p.kinds].join(' '));
        span.className = classOf(p.kinds);
        span.textContent = piece;
        line.append(span);
      } else {
        line.append(document.createTextNode(piece));
      }
    });
  }
  close();
}

/** موضع في النص ← (عقدة، إزاحة) بعد paint. */
function locate(root: HTMLElement, pos: number): Point {
  let start = 0;
  const lines = [...root.children];
  for (const [i, line] of lines.entries()) {
    const len = line.textContent?.length ?? 0;
    if (pos <= start + len || i === lines.length - 1) {
      let left = Math.min(pos - start, len);
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode() as Text | null;
      while (node) {
        if (left <= node.data.length) return { node, offset: left };
        left -= node.data.length;
        node = walker.nextNode() as Text | null;
      }
      return { node: line, offset: 0 };
    }
    start += len + 1;
  }
  return { node: root, offset: 0 };
}

const same = (a: Rich, b: Rich) => a.text === b.text && JSON.stringify(a.marks) === JSON.stringify(b.marks);

const TOOLS: { kind: MarkKind | 'clear'; label: string; swatch?: string }[] = [
  { kind: 'b', label: 'عريض' },
  { kind: 'big', label: 'خط أكبر' },
  { kind: 'red', label: 'أحمر', swatch: 'bg-red-600' },
  { kind: 'green', label: 'أخضر', swatch: 'bg-green-700' },
  { kind: 'blue', label: 'أزرق', swatch: 'bg-blue-700' },
  { kind: 'hl', label: 'تظليل' },
  { kind: 'clear', label: 'بلا تنسيق' },
];

export function RichEditor({
  value,
  onChange,
  id,
  placeholder,
  ariaLabel,
  className,
  autoFocus,
  maxLength = 100_000,
}: {
  value: Rich;
  onChange: (v: Rich) => void;
  id?: string;
  placeholder?: string;
  ariaLabel: string;
  className?: string;
  autoFocus?: boolean;
  maxLength?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef<Rich>({ text: '', marks: [] });
  const [hint, setHint] = useState(false);

  // قيمة جاءت من الخارج (مسودة، تفريغ بعد الإرسال) تُرسم؛ ما كتبه المستخدم لا يُعاد رسمه.
  useEffect(() => {
    if (ref.current && !same(value, last.current)) {
      paint(ref.current, value);
      last.current = value;
    }
  }, [value]);

  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);

  const emit = (rich: Rich) => {
    last.current = rich;
    onChange(rich);
  };

  const apply = (kind: MarkKind | 'clear') => {
    const root = ref.current;
    const sel = window.getSelection();
    if (!root || !sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) return;
    const { rich, at } = readEditor(root, [
      { node: range.startContainer, offset: range.startOffset },
      { node: range.endContainer, offset: range.endOffset },
    ]);
    const [s, e] = [Math.min(at[0], at[1]), Math.max(at[0], at[1])];
    if (s === e) {
      setHint(true);
      return;
    }
    setHint(false);
    const next = toggleMark(rich, s, e, kind);
    paint(root, next);
    const a = locate(root, s);
    const b = locate(root, e);
    const r = document.createRange();
    r.setStart(a.node, a.offset);
    r.setEnd(b.node, b.offset);
    sel.removeAllRanges();
    sel.addRange(r);
    emit(next);
  };

  return (
    <div className={cn('flex flex-col', className)}>
      <div className="flex flex-wrap items-center gap-1 border-b border-gray-100 px-3 py-1.5" role="toolbar" aria-label="تنسيق النص" data-testid="format-bar">
        {TOOLS.map((t) => (
          <button
            key={t.kind}
            type="button"
            title={t.label}
            aria-label={t.label}
            data-fx-tool={t.kind}
            onMouseDown={(e) => e.preventDefault()} // يبقى التحديد في النص
            onClick={() => apply(t.kind)}
            className={cn(
              'inline-flex h-7 min-w-7 items-center justify-center gap-1 rounded-md px-1.5 text-xs text-gray-700 hover:bg-gray-100',
              t.kind === 'clear' && 'ms-1',
            )}
          >
            {t.kind === 'b' && <Bold className="h-4 w-4" />}
            {t.kind === 'big' && <Type className="h-4 w-4" />}
            {t.swatch && <span className={cn('h-4 w-4 rounded-full ring-1 ring-black/10', t.swatch)} />}
            {t.kind === 'hl' && <Highlighter className="h-4 w-4 text-yellow-600" />}
            {t.kind === 'clear' && <Eraser className="h-4 w-4" />}
          </button>
        ))}
        {hint && <span className="ms-2 text-xs text-amber-700">حدّد الكلام أولًا ثم اختر التنسيق.</span>}
      </div>
      <div
        ref={ref}
        id={id}
        role="textbox"
        aria-multiline="true"
        aria-label={ariaLabel}
        contentEditable
        suppressContentEditableWarning
        data-placeholder={placeholder}
        onInput={(e) => {
          const { rich } = readEditor(e.currentTarget);
          if (rich.text.length > maxLength) return;
          setHint(false);
          emit(rich);
        }}
        onPaste={(e) => {
          e.preventDefault();
          const text = e.clipboardData.getData('text/plain');
          if (text) document.execCommand('insertText', false, text);
        }}
        onDrop={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
            const k = e.key.toLowerCase();
            if (k === 'b' || k === 'i' || k === 'u') {
              e.preventDefault();
              if (k === 'b') apply('b');
            }
          }
        }}
        className="min-h-[inherit] flex-1 whitespace-pre-wrap break-words px-4 py-3 outline-none empty:before:pointer-events-none empty:before:text-gray-400 empty:before:content-[attr(data-placeholder)]"
      />
    </div>
  );
}

export const EMPTY_RICH: Rich = { text: '', marks: [] };
