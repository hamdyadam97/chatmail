import { forwardRef, useLayoutEffect, useRef, type ButtonHTMLAttributes } from 'react';
import { cn } from '../lib/cn';
import { Spinner } from './spinner';

type Variant = 'primary' | 'outline' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  /** Shown instead of the label while loading («جارٍ الإرسال…»). */
  loadingText?: string;
}

const BASE =
  'inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 ' +
  'disabled:pointer-events-none disabled:opacity-50';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-primary-600 text-white hover:bg-primary-700',
  outline: 'border border-gray-300 bg-white text-gray-700 hover:bg-gray-50',
  ghost: 'text-gray-600 hover:bg-gray-100',
  danger: 'bg-red-600 text-white hover:bg-red-700',
};

const SIZES: Record<Size, string> = {
  sm: 'h-8 px-3 text-sm',
  md: 'h-10 px-4 text-sm',
  lg: 'h-11 px-6 text-base',
};

/**
 * While `loading` (2027-01-02): the button keeps at least its width (nothing next to it jumps), shows a
 * spinner — no made-up percentage — and `loadingText` if given, takes no second click, and screen readers
 * hear it through a polite live region beside it. Its caller shows the error and the button comes back.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', loading, loadingText, disabled, className, children, style, ...props },
  ref,
) {
  const inner = useRef<HTMLButtonElement | null>(null);
  const width = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!loading && inner.current) width.current = inner.current.offsetWidth;
  });
  const setRef = (el: HTMLButtonElement | null) => {
    inner.current = el;
    if (typeof ref === 'function') ref(el);
    else if (ref) ref.current = el;
  };
  const button = (
    <button
      ref={setRef}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(BASE, VARIANTS[variant], SIZES[size], className)}
      style={loading && width.current ? { minWidth: width.current, ...style } : style}
      {...props}
    >
      {loading && <Spinner size="sm" className="text-current" role="presentation" aria-hidden="true" aria-label={undefined} />}
      {loading && loadingText ? loadingText : children}
    </button>
  );
  if (loading === undefined) return button;
  return (
    <>
      {button}
      <span className="sr-only" role="status" aria-live="polite">{loading ? loadingText ?? 'جارٍ التنفيذ…' : ''}</span>
    </>
  );
});
