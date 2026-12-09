/**
 * لوحات البريد بأسلوب Outlook (قرار المستخدم 2026-12-09):
 * - قائمة المجلدات تُصغَّر إلى شريط أيقونات (وتبدأ مصغّرة على الشاشات الضيقة).
 * - فاصل يُسحب بين قائمة الرسائل ولوحة القراءة (نقرتان تعيدانه).
 * - «توسيع»: الرسالة على عرض الشاشة كله (تختفي المجلدات والقائمة).
 * المقاسات تُحفظ على هذا الجهاز فقط (localStorage)، ولا شيء منها يصل الخادم.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';
import { cn } from '../../shared/lib/cn';

const KEY = 'mail.panes.v1';
export const LIST_DEFAULT = 380;
const LIST_MIN = 260;
const READING_MIN = 320;

interface Saved {
  foldersCollapsed?: boolean;
  listWidth?: number;
}

function load(): Saved {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}') as Saved;
  } catch {
    return {};
  }
}

function save(v: Saved) {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    // تخزين المتصفح غير متاح (نافذة خاصة…): يبقى المقاس لهذه الجلسة فقط.
  }
}

interface Panes {
  foldersCollapsed: boolean;
  toggleFolders: () => void;
  listWidth: number;
  setListWidth: (w: number) => void;
  /** «توسيع»: الرسالة على عرض الشاشة. */
  focus: boolean;
  setFocus: (v: boolean) => void;
}

const Ctx = createContext<Panes | null>(null);

export function MailPanesProvider({ children }: { children: ReactNode }) {
  const [saved] = useState(load);
  const [foldersCollapsed, setCollapsed] = useState(
    saved.foldersCollapsed ?? (typeof window !== 'undefined' && window.innerWidth < 1280),
  );
  const [listWidth, setWidth] = useState(saved.listWidth ?? LIST_DEFAULT);
  const [focus, setFocus] = useState(false);
  useEffect(() => save({ foldersCollapsed, listWidth }), [foldersCollapsed, listWidth]);
  const value = useMemo<Panes>(
    () => ({
      foldersCollapsed,
      toggleFolders: () => setCollapsed((c) => !c),
      listWidth,
      setListWidth: (w) => setWidth(Math.round(Math.max(LIST_MIN, w))),
      focus,
      setFocus,
    }),
    [foldersCollapsed, listWidth, focus],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** خارج البريد (مثلًا صفحة رسالة منفصلة): بلا لوحات قابلة للتغيير. */
const STATIC: Panes = {
  foldersCollapsed: false,
  toggleFolders: () => undefined,
  listWidth: LIST_DEFAULT,
  setListWidth: () => undefined,
  focus: false,
  setFocus: () => undefined,
};

export function useMailPanes(): Panes & { inMail: boolean } {
  const v = useContext(Ctx);
  return { ...(v ?? STATIC), inMail: v !== null };
}

/** عرض قائمة الرسائل (على الشاشات المتوسطة فأكبر) — عبر CSSOM لا style="" (سياسة المحتوى). */
export function useListWidthRef() {
  const { listWidth } = useMailPanes();
  const el = useRef<HTMLElement | null>(null);
  const apply = useCallback(
    (node: HTMLElement | null) => {
      el.current = node;
      if (node) node.style.setProperty('--mail-list-w', `${listWidth}px`);
    },
    [listWidth],
  );
  return apply;
}

/** الفاصل بين قائمة الرسائل ولوحة القراءة: سحب، أسهم لوحة المفاتيح، نقرتان = المقاس العادي. */
export function PaneSplitter() {
  const { listWidth, setListWidth, inMail } = useMailPanes();
  const drag = useRef<{ x: number; w: number; max: number; sign: number } | null>(null);
  const node = useRef<HTMLDivElement | null>(null);
  if (!inMail) return null;

  const maxWidth = () => {
    const list = node.current?.previousElementSibling as HTMLElement | null;
    const row = node.current?.parentElement;
    if (!list || !row) return 640;
    const others = row.clientWidth - list.offsetWidth - (node.current?.offsetWidth ?? 0);
    // ما يبقى للوحة القراءة لا يقل عن حدها الأدنى.
    return Math.max(LIST_MIN, list.offsetWidth + others - READING_MIN);
  };
  const clamp = (w: number, max: number) => Math.min(max, Math.max(LIST_MIN, w));

  return (
    <div
      ref={node}
      role="separator"
      aria-orientation="vertical"
      aria-label="تغيير عرض قائمة الرسائل"
      aria-valuenow={listWidth}
      tabIndex={0}
      data-testid="mail-splitter"
      title="اسحب لتغيير العرض — نقرتان للمقاس العادي"
      className="group relative hidden w-1.5 shrink-0 cursor-col-resize touch-none bg-gray-100 hover:bg-primary-200 focus:bg-primary-300 focus:outline-none md:block"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
        drag.current = { x: e.clientX, w: listWidth, max: maxWidth(), sign: rtl ? -1 : 1 };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        setListWidth(clamp(d.w + d.sign * (e.clientX - d.x), d.max));
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onDoubleClick={() => setListWidth(LIST_DEFAULT)}
      onKeyDown={(e) => {
        const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
        // السهم نحو لوحة القراءة يوسّع القائمة.
        const grow = rtl ? 'ArrowLeft' : 'ArrowRight';
        const shrink = rtl ? 'ArrowRight' : 'ArrowLeft';
        if (e.key === grow || e.key === shrink) {
          e.preventDefault();
          setListWidth(clamp(listWidth + (e.key === grow ? 24 : -24), maxWidth()));
        }
      }}
    >
      <span className="absolute inset-y-0 start-1/2 w-px bg-gray-200 group-hover:bg-primary-400" />
    </div>
  );
}

/** زر «توسيع» في شريط أوامر الرسالة (الشاشات المتوسطة فأكبر). */
export function FocusToggle({ className }: { className?: string }) {
  const { focus, setFocus, inMail } = useMailPanes();
  if (!inMail) return null;
  return (
    <button
      type="button"
      onClick={() => setFocus(!focus)}
      className={cn('hidden md:inline-flex', className)}
      aria-pressed={focus}
      title={focus ? 'رجوع للقائمة بجانب الرسالة' : 'الرسالة على عرض الشاشة'}
      data-testid="mail-focus"
    >
      {focus ? <Minimize2 className="h-4 w-4 text-gray-600" /> : <Maximize2 className="h-4 w-4 text-gray-600" />}
      {focus ? 'تصغير' : 'توسيع'}
    </button>
  );
}
