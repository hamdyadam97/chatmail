/** «مفيش جديد» في خانة تقرير القسم (2026-12-29): سبب بدل القيمة، عشان الخانة ما تتسابش فاضية ولا يتكتب فيها كلام مالوش لازمة. */
import { MinusCircle } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { NONE_LABEL, type NoneMark, type NoneReason, type WeeklyField } from './api';

export function NoneToggle({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => onChange(!on)}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ring-1',
        on ? 'bg-gray-700 text-white ring-gray-700' : 'bg-white text-gray-600 ring-gray-300 hover:bg-gray-50',
      )}
      data-testid="bm-none-toggle"
      data-box={label}
    >
      <MinusCircle className="h-3.5 w-3.5" />
      مفيش جديد
    </button>
  );
}

export function NoneEditor({ label, mark, onChange }: { label: string; mark: NoneMark; onChange: (m: NoneMark) => void }) {
  return (
    <div className="grid gap-2 rounded-lg bg-gray-50 p-2 sm:grid-cols-[12rem_1fr]" data-testid="bm-none-editor" data-box={label}>
      <select
        aria-label={`سبب «مفيش جديد» في ${label}`}
        value={mark.reason}
        onChange={(e) => onChange({ ...mark, reason: e.target.value as NoneReason })}
        className="rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm"
        data-testid="bm-none-reason"
      >
        {(Object.keys(NONE_LABEL) as NoneReason[]).map((k) => (
          <option key={k} value={k}>
            {NONE_LABEL[k]}
          </option>
        ))}
      </select>
      <input
        aria-label={`ملاحظة على «مفيش جديد» في ${label}`}
        placeholder="ملاحظة (اختياري) — مثلًا: اتأجل للأحد"
        maxLength={200}
        value={mark.note}
        onChange={(e) => onChange({ ...mark, note: e.target.value })}
        className="rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm"
      />
    </div>
  );
}

/** في المحضر المقروء: شارة رمادي بالسبب. */
export function NoneBadge({ mark }: { mark: NoneMark }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-700" data-testid="bm-none-badge">
      <MinusCircle className="h-3.5 w-3.5" />
      مفيش جديد — {NONE_LABEL[mark.reason] ?? mark.reason}
      {mark.note && <span className="text-gray-500">({mark.note})</span>}
    </span>
  );
}

/** في التقرير الأسبوعي/الشهري: «مفيش جديد 4 (لم يحدث شيء 3، مؤجل 1) · فاضية يومين»، وأصفر لو أيام كتير ورا بعض. */
export function NoneSummary({ f }: { f: WeeklyField }) {
  if (!f.none && !f.empty) return null;
  const reasons = Object.entries(f.none_reasons ?? {})
    .filter(([, n]) => n)
    .map(([k, n]) => `${NONE_LABEL[k as NoneReason] ?? k} ${n}`)
    .join('، ');
  return (
    <dd className={cn('text-xs', f.none_flag ? 'rounded bg-amber-50 px-1.5 py-0.5 text-amber-800' : 'text-gray-500')} data-testid="bm-none-summary">
      {f.none ? `مفيش جديد ${f.none} يوم${reasons ? ` (${reasons})` : ''}` : ''}
      {f.none && f.empty ? ' · ' : ''}
      {f.empty ? `فاضية ${f.empty} يوم` : ''}
      {f.none_flag && ` · ${f.none_run} مرات ورا بعض — اسأل عنها`}
    </dd>
  );
}
