/**
 * «تقييم الأسبوع» — درجة مدير الفرع الأسبوعية من السجلات: الاجتماعات، تقارير
 * الأقسام، التوصيات، التقرير الأسبوعي، وزيارات الفصول. المدير التنفيذي بيحدد
 * الأوزان وحد التنبيه.
 */
import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { cn } from '../../shared/lib/cn';
import { Button, Card, Input, Label } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { branchMeetingsApi, type WeekEvaluation, type WeekEvalSettings } from './api';

export function scoreText(v: number | null | undefined): string {
  if (v == null) return '—';
  return `${Number.isInteger(v) ? v : v.toFixed(1)}%`;
}

export function scoreTone(v: number | null | undefined, line: number): string {
  if (v == null) return 'text-gray-400';
  if (v < line) return 'text-red-700';
  return v >= 85 ? 'text-emerald-700' : 'text-amber-700';
}

export function WeekEvalCard({ ev }: { ev: WeekEvaluation }) {
  const counted = ev.parts.filter((p) => p.pct !== null && p.weight > 0);
  return (
    <Card className="space-y-3 p-4" data-testid="bm-week-eval">
      <div className="flex flex-wrap items-baseline gap-3">
        <h3 className="font-semibold text-gray-900">تقييم الأسبوع لمدير الفرع</h3>
        <span className={cn('text-2xl font-semibold', scoreTone(ev.score, ev.line))} dir="ltr" data-testid="bm-week-eval-score">
          {scoreText(ev.score)}
        </span>
        {ev.score !== null && ev.score < ev.line && (
          <span className="rounded bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">تحت حد التنبيه ({ev.line}%)</span>
        )}
      </div>
      <table className="w-full text-sm">
        <thead className="text-xs text-gray-500">
          <tr>
            <th className="py-1 text-start font-medium">البند</th>
            <th className="py-1 font-medium">الوزن</th>
            <th className="py-1 font-medium">النسبة</th>
            <th className="py-1 text-start font-medium">على أي أساس</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {ev.parts.map((p) => (
            <tr key={p.key} className={cn(p.pct === null || p.weight === 0 ? 'text-gray-400' : 'text-gray-800')} data-testid="bm-week-eval-part" data-key={p.key}>
              <td className="py-1.5">{p.label}</td>
              <td className="py-1.5 text-center" dir="ltr">{p.weight}</td>
              <td className="py-1.5">
                <div className="mx-auto flex w-40 items-center gap-2">
                  <span className={cn('w-12 text-end font-medium', p.pct !== null && p.weight > 0 && scoreTone(p.pct, ev.line))} dir="ltr">{scoreText(p.pct)}</span>
                  <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-gray-100" aria-hidden="true">
                    {p.pct !== null && p.weight > 0 && <span className={cn('bf-grow block h-full rounded-full', p.pct < ev.line ? 'bg-red-600' : p.pct >= 85 ? 'bg-emerald-600' : 'bg-amber-500')} style={{ width: `${p.pct}%` }} />}
                  </span>
                </div>
              </td>
              <td className="py-1.5 text-xs">{p.weight === 0 ? 'وزنه صفر' : p.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-gray-500">
        {counted.length
          ? `التقييم = متوسط مرجّح للبنود المحسوبة (${counted.map((p) => p.label).join('، ')}). البند اللي لسه ما اتحسبش بيطلع من الحساب.`
          : 'لسه مفيش بيانات تتحسب الأسبوع ده.'}
      </p>
    </Card>
  );
}

export function WeekEvalConfig({ settings }: { settings: WeekEvalSettings }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [weights, setWeights] = useState<Record<string, string>>({});
  const [alert, setAlert] = useState('');
  useEffect(() => {
    setWeights(Object.fromEntries(Object.entries(settings.weights).map(([k, v]) => [k, String(v)])));
    setAlert(String(settings.alert));
  }, [settings]);
  const save = useMutation({
    mutationFn: () =>
      branchMeetingsApi.weekEvalConfig({
        weights: Object.fromEntries(Object.entries(weights).map(([k, v]) => [k, Number(v)])),
        alert: Number(alert),
      }),
    onSuccess: () => {
      setOpen(false);
      qc.invalidateQueries({ queryKey: ['branch-meetings', 'weekly-overview'] });
      qc.invalidateQueries({ queryKey: ['branch-meetings', 'weekly'] });
    },
  });
  if (!open) {
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)} data-testid="bm-week-eval-config-open">
        أوزان تقييم الأسبوع وحد التنبيه
      </Button>
    );
  }
  return (
    <Card className="space-y-3 p-4" data-testid="bm-week-eval-config">
      <h3 className="font-semibold text-gray-900">أوزان تقييم الأسبوع</h3>
      <div className="grid gap-2 sm:grid-cols-3">
        {settings.parts.map((p) => (
          <div key={p.key}>
            <Label htmlFor={`bm-week-w-${p.key}`}>{p.label}</Label>
            <Input id={`bm-week-w-${p.key}`} type="number" min={0} max={100} value={weights[p.key] ?? ''} onChange={(e) => setWeights((w) => ({ ...w, [p.key]: e.target.value }))} />
          </div>
        ))}
        <div>
          <Label htmlFor="bm-week-alert">حد التنبيه (%)</Label>
          <Input id="bm-week-alert" type="number" min={1} max={100} value={alert} onChange={(e) => setAlert(e.target.value)} />
        </div>
      </div>
      <p className="text-xs text-gray-500">
        لو تقييم الأسبوع اللي فات نزل تحت الحد، أو قلّ أسبوعين ورا بعض، بيروح تنبيه يوم الأحد للمدير الإقليمي والمدير التنفيذي ومتابعة الجودة.
      </p>
      <div className="flex gap-2">
        <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending}>
          حفظ
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          إلغاء
        </Button>
      </div>
      {save.error && <p className="text-sm text-red-600">{toUserMessage(save.error, 'تعذر الحفظ')}</p>}
    </Card>
  );
}
