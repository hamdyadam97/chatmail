/** تقييم الفروع: مصفوفة (فرع × قسم) بلون الدرجة، ومقارنة الفروع على مقياس واحد. */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, ChevronUp, Lock } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { Card } from '../../shared/ui';
import type { WkaRow, WkaScores } from './api';
import { AnimatedNumber, Change, Segmented, toneHex, useBranchColor, useTip } from './viz';
import { pctText } from './wka';

export const WKA_SECTIONS: Array<[keyof WkaScores['sections'], string]> = [['fin', 'المالي'], ['trn', 'التدريب'], ['mkt', 'التسويق'], ['adm', 'الإداري']];

export function heat(v: number | null): string {
  if (v === null) return 'bg-gray-100 text-gray-500';
  if (v >= 85) return 'bg-emerald-100 text-emerald-900';
  if (v >= 60) return 'bg-amber-100 text-amber-900';
  return 'bg-red-100 text-red-900';
}

type SortKey = 'final' | 'departments' | keyof WkaScores['sections'];

function Matrix({ rows, prev }: { rows: WkaRow[]; prev: WkaRow[] }) {
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'departments', desc: true });
  const color = useBranchColor();
  const tip = useTip();
  const value = (r: WkaRow, k: SortKey) => (k === 'final' || k === 'departments' ? r[k] : r.sections[k]);
  const list = [...rows].sort((a, b) => ((value(a, sort.key) ?? -1) - (value(b, sort.key) ?? -1)) * (sort.desc ? -1 : 1));
  const head = (k: SortKey, label: string) => {
    const on = sort.key === k;
    const Icon = on && !sort.desc ? ChevronUp : ChevronDown;
    return (
      <th key={k} className="p-1 font-medium" aria-sort={on ? (sort.desc ? 'descending' : 'ascending') : undefined}>
        <button type="button" onClick={() => setSort({ key: k, desc: on ? !sort.desc : true })} className={cn('inline-flex items-center gap-1 rounded text-xs hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', on ? 'text-primary-700' : 'text-gray-600')}>
          {label}
          <Icon className={cn('h-3.5 w-3.5 print:hidden', !on && 'opacity-30')} />
        </button>
      </th>
    );
  };
  return (
    <Card className="relative overflow-x-auto p-3">
      <table className="w-full min-w-[46rem] border-separate border-spacing-1 text-sm">
        <thead>
          <tr>
            <th className="p-1 text-start text-xs font-medium text-gray-600">الفرع</th>
            {WKA_SECTIONS.map(([k, label]) => head(k, label))}
            {head('final', 'الدرجة النهائية')}
            <th className="print:hidden" />
          </tr>
        </thead>
        <tbody>
          {list.map((r) => {
            const before = prev.find((p) => p.branch.id === r.branch.id);
            const missing = r.filled < r.expected;
            return (
              <tr key={r.branch.id} data-testid="wka-row" data-branch={r.branch.name}>
                <th className="min-w-[11rem] py-2 pe-3 text-start font-medium text-gray-900">
                  <span className="flex items-center gap-2"><span className="h-4 w-1 shrink-0 rounded-full" style={{ background: color(r.branch.id) }} />{r.branch.institute} — {r.branch.name}</span>
                  <span className={cn('ps-3 text-xs font-normal', missing ? 'text-amber-800' : 'text-gray-500')}>{missing ? `ناقص أرقام: ${r.filled} من ${r.expected}` : 'كل الأرقام مكتملة'}</span>
                </th>
                {WKA_SECTIONS.map(([k, label]) => {
                  const v = r.sections[k];
                  const p = before?.sections[k] ?? null;
                  return (
                    <td key={k} className="p-0">
                      <Link to={`/branch-meetings/wka/${r.wka_id}#wka-sec-${k}`} className={cn('flex h-16 flex-col items-center justify-center rounded-lg transition hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-600', heat(v))} {...tip(<><b className="block">{label}: {pctText(v)}</b>{r.branch.name}{p !== null && <span className="block">الشهر اللي فات: {pctText(p)}</span>}</>)}>
                        <span className="text-base font-semibold"><AnimatedNumber value={v} format={pctText} /></span>
                        {v !== null && p !== null && <Change d={v - p} />}
                      </Link>
                    </td>
                  );
                })}
                <td className="px-3 text-center">
                  <span className="text-xl font-semibold" style={{ color: toneHex(r.final) }}><AnimatedNumber value={r.final} format={pctText} /></span>
                  <span className="block whitespace-nowrap text-xs text-gray-600">
                    {r.visit === null ? 'بدون زيارة إشرافية' : <>الأقسام <bdi data-testid="wka-row-depts">{pctText(r.departments)}</bdi> · الزيارة <bdi>{pctText(r.visit)}</bdi></>}
                  </span>
                  {r.submitted && <span className="mt-0.5 inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 text-xs text-emerald-800" data-testid="wka-row-submitted"><Lock className="h-3 w-3" />مسلَّم بالتعهد</span>}
                </td>
                <td className="whitespace-nowrap px-2 text-center print:hidden">
                  <Link to={`/branch-meetings/wka/${r.wka_id}`} className="text-sm font-medium text-primary-700 hover:underline" data-testid="wka-open">فتح التقرير</Link>
                  <Link to={`/branch-meetings/wka/${r.wka_id}?print=1`} className="ms-3 text-sm font-medium text-primary-700 hover:underline" data-testid="wka-row-pdf">PDF</Link>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}

/** كل قسم سطر من 0 لـ100، وكل فرع نقطة عليه: الفرق بين الفروع بيبان على طول. */
function Compare({ rows }: { rows: WkaRow[] }) {
  const color = useBranchColor();
  const tip = useTip();
  const [focus, setFocus] = useState<string | null>(null);
  const lines: Array<[string, (r: WkaRow) => number | null]> = [...WKA_SECTIONS.map(([k, label]) => [label, (r: WkaRow) => r.sections[k]] as [string, (r: WkaRow) => number | null]), ['متوسط الأقسام', (r) => r.departments]];
  const byName = [...rows].sort((a, b) => a.branch.name.localeCompare(b.branch.name, 'ar'));
  return (
    <Card className="space-y-4 p-5">
      <div className="flex flex-wrap gap-2" role="group" aria-label="إبراز فرع">
        {byName.map((r) => (
          <button key={r.branch.id} type="button" aria-pressed={focus === r.branch.id} onClick={() => setFocus(focus === r.branch.id ? null : r.branch.id)} className={cn('flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs font-medium', focus === r.branch.id ? 'border-gray-900 text-gray-900' : 'border-gray-200 text-gray-700 hover:border-gray-400')}>
            <span className="h-3 w-3 rounded-full" style={{ background: color(r.branch.id) }} />{r.branch.name}
          </button>
        ))}
      </div>
      <ul>
        {lines.map(([label, get], i) => {
          const known = byName.map(get).filter((v): v is number => v !== null);
          const lo = Math.min(...known);
          const hi = Math.max(...known);
          return (
            <li key={label} className={cn('grid grid-cols-[6.5rem_minmax(0,1fr)_5rem] items-center gap-4 py-3', i === lines.length - 1 && 'border-t border-gray-200')}>
              <span className="text-sm font-medium text-gray-900">{label}</span>
              <div className="relative h-7">
                <span className="absolute inset-x-0 top-1/2 h-px bg-gray-200" />
                {[60, 85].map((t) => <span key={t} className="absolute inset-y-1 w-px bg-gray-300" style={{ insetInlineStart: `${t}%` }} />)}
                {known.length > 1 && <span className="bf-grow absolute top-1/2 h-1 -translate-y-1/2 rounded bg-gray-300" style={{ insetInlineStart: `${lo}%`, width: `${hi - lo}%` }} />}
                {byName.map((r) => {
                  const v = get(r);
                  if (v === null) return null;
                  return (
                    <button key={r.branch.id} type="button" onClick={() => setFocus(focus === r.branch.id ? null : r.branch.id)} aria-label={`${r.branch.name}، ${label}: ${pctText(v)}`} className={cn('bf-ease absolute top-1/2 flex h-7 w-7 -translate-y-1/2 translate-x-1/2 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-600', focus && focus !== r.branch.id && 'opacity-20', focus === r.branch.id && 'z-10')} style={{ insetInlineStart: `${v}%` }} {...tip(<><b className="block">{pctText(v)}</b>{r.branch.name} · {label}</>)}>
                      <span className="h-3.5 w-3.5 rounded-full ring-2 ring-white" style={{ background: color(r.branch.id) }} />
                    </button>
                  );
                })}
              </div>
              <span className="text-xs text-gray-600">{known.length > 1 ? <>الفرق <bdi className="font-semibold text-gray-900">{Math.round((hi - lo) * 10) / 10}</bdi></> : '—'}</span>
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-gray-500">اليمين 0 والشمال 100، والخطين الرأسيين عند 60% و85%. اضغط على فرع عشان تبرزه.</p>
    </Card>
  );
}

export function WkaBoard({ rows, prev }: { rows: WkaRow[]; prev: WkaRow[] }) {
  const [view, setView] = useState<'matrix' | 'compare'>('matrix');
  return (
    <div className="space-y-3">
      {rows.length > 1 && <Segmented label="طريقة العرض" value={view} options={[['matrix', 'درجات الفروع'], ['compare', 'مقارنة الفروع']]} onChange={setView} />}
      <div key={view} className="bf-rise">{view === 'matrix' ? <Matrix rows={rows} prev={prev} /> : <Compare rows={rows} />}</div>
    </div>
  );
}
