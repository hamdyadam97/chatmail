import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '../lib/cn';

interface TabBarProps<T extends string> {
  tabs: ReadonlyArray<readonly [T, ReactNode]>;
  value: T | null;
  onChange: (value: T) => void;
  /** What the tabs switch between, for screen readers («أقسام التعاميم»). */
  label: string;
  className?: string;
  'data-testid'?: string;
}

/**
 * Tabs with an underline that glides to the open tab (2027-01-02). It follows the real tab's position and
 * width — when a count in a label changes, the window resizes or the bar scrolls — and RTL. Arrow keys,
 * Home and End move between tabs (in RTL ← is the next one); the open tab scrolls into view on phones.
 */
export function TabBar<T extends string>({ tabs, value, onChange, label, className, 'data-testid': testId }: TabBarProps<T>) {
  const bar = useRef<HTMLDivElement>(null);
  const [line, setLine] = useState<{ x: number; w: number } | null>(null);
  const placed = useRef(false);

  const measure = useCallback(() => {
    const el = bar.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    setLine(el ? { x: el.offsetLeft, w: el.offsetWidth } : null);
  }, []);

  useLayoutEffect(() => {
    measure();
    const root = bar.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    root.querySelectorAll('[role="tab"]').forEach((t) => ro.observe(t));
    return () => ro.disconnect();
  }, [measure, value, tabs]);

  useLayoutEffect(() => {
    bar.current?.querySelector('[role="tab"][aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [value]);

  // The first placement jumps; only later changes glide.
  const glide = placed.current;
  if (line) placed.current = true;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const keys = tabs.map(([k]) => k);
    const at = value ? keys.indexOf(value) : -1;
    const rtl = bar.current ? getComputedStyle(bar.current).direction === 'rtl' : true;
    let next: number | null = null;
    if (e.key === 'ArrowLeft') next = at + (rtl ? 1 : -1);
    else if (e.key === 'ArrowRight') next = at + (rtl ? -1 : 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = keys.length - 1;
    if (next === null || !keys.length) return;
    e.preventDefault();
    const k = keys[(next + keys.length) % keys.length];
    onChange(k);
    bar.current?.querySelector<HTMLElement>(`[role="tab"][data-key="${k}"]`)?.focus();
  };

  return (
    <div
      ref={bar}
      role="tablist"
      aria-label={label}
      onKeyDown={onKeyDown}
      data-testid={testId}
      className={cn(
        'relative flex gap-1 overflow-x-auto overflow-y-hidden shadow-[inset_0_-1px_0_theme(colors.gray.200)] [scrollbar-width:none]',
        className,
      )}
    >
      {tabs.map(([k, text]) => {
        const on = k === value;
        return (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={on || (value === null && k === tabs[0]?.[0]) ? 0 : -1}
            data-key={k}
            onClick={() => onChange(k)}
            className={cn(
              'shrink-0 whitespace-nowrap rounded-t-md px-4 py-2.5 text-sm font-medium transition-colors',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500',
              on ? 'text-primary-700' : 'text-gray-500 hover:text-gray-800',
            )}
          >
            {text}
          </button>
        );
      })}
      <span
        aria-hidden="true"
        data-testid="tab-line"
        className={cn(
          'pointer-events-none absolute bottom-0 left-0 h-0.5 rounded-full bg-primary-600',
          glide && 'transition-[transform,width] duration-200 ease-out motion-reduce:transition-none',
          !line && 'opacity-0',
        )}
        style={line ? { width: line.w, transform: `translateX(${line.x}px)` } : undefined}
      />
    </div>
  );
}
