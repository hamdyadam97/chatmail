import { useId, useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { cn } from '../lib/cn';

interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** The setting's name — the switch's accessible name. */
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  className?: string;
  'data-testid'?: string;
}

/**
 * «مفتاح التبديل» (2027-01-02) for on/off settings (a choice among people or items stays a checkbox).
 * The value changes at once; the track then squashes a little and the knob slides. The knob carries a ✓
 * when on, so the state is not colour alone. The whole row is the target (44px high), Space/Enter toggle
 * it as any button, and RTL puts «off» at the start (right).
 */
export function Switch({ checked, onChange, label, description, disabled, className, 'data-testid': testId }: SwitchProps) {
  const id = useId();
  const [pulse, setPulse] = useState(0);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={`${id}-l`}
      aria-describedby={description ? `${id}-d` : undefined}
      disabled={disabled}
      onClick={() => {
        onChange(!checked);
        setPulse((p) => p + 1);
      }}
      data-testid={testId}
      className={cn(
        'group flex min-h-11 items-center gap-3 rounded-lg py-1.5 text-start',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2',
        'disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
    >
      <span
        key={pulse}
        aria-hidden="true"
        className={cn(
          'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-200 motion-reduce:transition-none',
          checked ? 'border-primary-600 bg-primary-600' : 'border-gray-300 bg-gray-200 group-hover:bg-gray-300',
          pulse > 0 && 'ui-squash',
        )}
      >
        <span
          className={cn(
            'absolute start-0.5 grid h-5 w-5 place-items-center rounded-full bg-white shadow-sm transition-transform duration-200 ease-out motion-reduce:transition-none',
            checked ? 'ltr:translate-x-5 rtl:-translate-x-5' : 'translate-x-0',
          )}
        >
          {checked && <Check className="h-3 w-3 text-primary-700" strokeWidth={3} />}
        </span>
      </span>
      <span className="min-w-0">
        <span id={`${id}-l`} className="block text-sm text-gray-800">{label}</span>
        {description && <span id={`${id}-d`} className="block text-xs leading-5 text-gray-500">{description}</span>}
      </span>
    </button>
  );
}
