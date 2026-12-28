/**
 * إضافات «متابعة الفروع» للعرض والشرح (قرار المستخدم 2026-12-26، «إضافات من غير ما
 * نمسح حاجة»): كروت الأرقام فوق «نظرة عامة»، وكارت «ترتيب الفروع»، و«بطاقة الفرع»
 * في صفحة واحدة. لا أرقام جديدة: كله من التقرير الأسبوعي وتقرير الشهر وWKA.
 */
import type { ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQueries, useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowRight, ArrowUp, CalendarCheck2, ListChecks, Minus, Siren, Star, type LucideIcon } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { Card, EmptyState, Spinner } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { branchMeetingsApi, STATUS_LABEL, wkaApi, type MeetingStatus, type WeeklyRow } from './api';
import { MonthNav } from './month-nav';
import { PdfButton, PrintHeading } from './report-tools';
import { AnimatedNumber, Bar, Change, Ring, Sparkline, StatusLegend, STATUS_MARK, toneHex, TrendChart, useBranchColor, useTip } from './viz';
import { addDays, dayLabel, isoDay, monthDays, pct, reportWeek, saturdayOf, shiftWeek, shortDay, thisMonth } from './time';
import { scoreText } from './week-eval';
import { monthLabel, shiftMonth } from './wka';
import type { WeekData } from './overview';

// --- أرقام مجمّعة من صفوف الأسبوع -------------------------------------------------------

const ratio = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
const mean = (xs: Array<number | null>) => {
  const k = xs.filter((x): x is number => x !== null);
  return k.length ? Math.round((k.reduce((a, b) => a + b, 0) / k.length) * 10) / 10 : null;
};

export type Focus = 'meetings' | 'score' | 'actions' | 'urgent';

export const METRIC: Record<Exclude<Focus, 'urgent'>, { label: string; of: (r: WeeklyRow) => number | null; all: (rows: WeeklyRow[]) => number | null }> = {
  meetings: { label: 'انعقاد الاجتماعات', of: (r) => r.meetings_rate, all: (rows) => ratio(rows.reduce((a, r) => a + r.held, 0), rows.reduce((a, r) => a + r.working_days, 0)) },
  score: { label: 'تقييم الأسبوع', of: (r) => r.score, all: (rows) => mean(rows.map((r) => r.score)) },
  actions: { label: 'إنجاز التوصيات', of: (r) => r.achievement, all: (rows) => ratio(rows.reduce((a, r) => a + r.actions_done, 0), rows.reduce((a, r) => a + r.actions_total, 0)) },
};

/** مكان أسبوع التقرير في `weeks` (من السبت للأربع اللي فات، والخميس والجمعة الحالي). */
export function reportIndex(weeks: WeekData[]): number {
  const i = weeks.findIndex((w) => w.week === reportWeek());
  return i >= 0 ? i : weeks.length - 1;
}

// --- ١) كروت الأرقام فوق «نظرة عامة» ----------------------------------------------------

function Tile({ id, icon: Icon, label, value, format, change, spark, note, focus, onFocus }: {
  id: Focus; icon: LucideIcon; label: string; value: number | null; format: (v: number | null) => string;
  change: number | null; spark?: Array<number | null>; note: string; focus: Focus | null; onFocus: (f: Focus | null) => void;
}) {
  const on = focus === id;
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => onFocus(on ? null : id)}
      className={cn('flex min-w-0 flex-col gap-1 rounded-xl border bg-white p-4 text-start transition-colors hover:border-primary-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', on ? 'border-primary-600 ring-1 ring-primary-600' : 'border-gray-200')}
      data-testid="ov-kpi"
      data-kpi={id}
    >
      <span className="flex items-center gap-1.5 text-xs font-medium text-gray-600"><Icon className="h-4 w-4 text-primary-600" />{label}</span>
      <span className="flex items-end justify-between gap-2">
        <span>
          <span className="block text-2xl font-semibold leading-8 text-gray-900" style={id === 'urgent' ? undefined : { color: toneHex(value) }}>
            <AnimatedNumber value={value} format={format} />
          </span>
          {id !== 'urgent' && <Change d={change} />}
        </span>
        {spark && <Sparkline values={spark} color="#4f46e5" label={`${label} في آخر ${spark.length} أسابيع`} />}
      </span>
      <span className="text-xs text-gray-500">{note}</span>
    </button>
  );
}

export function KpiTiles({ weeks, urgent, total, focus, onFocus }: { weeks: WeekData[]; urgent: number; total: number; focus: Focus | null; onFocus: (f: Focus | null) => void }) {
  const i = reportIndex(weeks);
  const upto = weeks.slice(0, i + 1);
  const week = weeks[i];
  const label = week ? `أسبوع ${shortDay(week.week)}` : '';
  const tiles = (Object.keys(METRIC) as Array<keyof typeof METRIC>).map((k) => {
    const m = METRIC[k];
    const cur = week ? m.all(week.rows) : null;
    const prev = i > 0 ? m.all(weeks[i - 1].rows) : null;
    return { id: k, label: m.label, value: cur, change: cur !== null && prev !== null ? Math.round((cur - prev) * 10) / 10 : null, spark: upto.map((w) => m.all(w.rows)) };
  });
  const icons: Record<keyof typeof METRIC, LucideIcon> = { meetings: CalendarCheck2, score: Star, actions: ListChecks };
  return (
    <section aria-label="أرقام الأسبوع" className="space-y-2">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {tiles.map((t) => (
          <Tile key={t.id} id={t.id} icon={icons[t.id]} label={t.label} value={t.value} format={(v) => (t.id === 'score' ? scoreText(v) : pct(v))} change={t.change} spark={t.spark} note={`كل الفروع — ${label}`} focus={focus} onFocus={onFocus} />
        ))}
        <Tile id="urgent" icon={Siren} label="فروع محتاجة تدخّل" value={urgent} format={(v) => `${v ?? 0} من ${total}`} change={null} note="فيها تنبيه عاجل دلوقتي" focus={focus} onFocus={onFocus} />
      </div>
      <p className="text-xs text-gray-500">
        {focus
          ? focus === 'urgent' ? 'معروض الفروع اللي فيها تنبيه عاجل بس — دوس على الكارت تاني ترجع للكل.' : `الفروع مترتبة من الأضعف في «${METRIC[focus].label}» — دوس على الكارت تاني ترجع للترتيب العادي.`
          : 'دوس على أي كارت ترتب الفروع تحت عليه. السهم = الفرق عن الأسبوع اللي قبله.'}
      </p>
    </section>
  );
}

// --- ٢) ترتيب الفروع في الشهر ------------------------------------------------------------

interface Ranked { id: string; name: string; avg: number; rank: number; prev: number | null }

function monthAverages(weeks: WeekData[], month: string): Map<string, { name: string; avg: number }> {
  const sums = new Map<string, { name: string; xs: number[] }>();
  for (const w of weeks.filter((x) => x.week.slice(0, 7) === month)) {
    for (const r of w.rows) {
      if (r.score === null) continue;
      const e = sums.get(r.branch.id) ?? { name: r.branch.name, xs: [] };
      e.xs.push(r.score);
      sums.set(r.branch.id, e);
    }
  }
  return new Map([...sums].map(([id, e]) => [id, { name: e.name, avg: mean(e.xs) as number }]));
}

function rankOf(avgs: Map<string, { name: string; avg: number }>): Map<string, number> {
  return new Map([...avgs].sort((a, b) => b[1].avg - a[1].avg).map(([id], n) => [id, n + 1]));
}

export function Ranking({ weeks }: { weeks: WeekData[] }) {
  const color = useBranchColor();
  const month = thisMonth();
  const last = shiftMonth(month, -1);
  const now = monthAverages(weeks, month);
  const before = rankOf(monthAverages(weeks, last));
  const ranks = rankOf(now);
  const list: Ranked[] = [...now].map(([id, e]) => ({ id, name: e.name, avg: e.avg, rank: ranks.get(id)!, prev: before.get(id) ?? null })).sort((a, b) => a.rank - b.rank);
  const shown: Array<Ranked | 'gap'> = list.length <= 6 ? list : [...list.slice(0, 3), 'gap', ...list.slice(-3)];
  return (
    <Card className="p-4" data-testid="ov-ranking">
      <h3 className="font-semibold text-gray-900">ترتيب الفروع — {monthLabel(month)}</h3>
      <p className="text-xs text-gray-500">متوسط تقييم الأسابيع، والسهم = طلع ولا نزل عن {monthLabel(last)}.</p>
      {!list.length ? (
        <p className="mt-3 text-sm text-gray-600">لسه مفيش تقييمات أسابيع الشهر ده.</p>
      ) : (
        <ol className="mt-3 space-y-1.5">
          {shown.map((r) =>
            r === 'gap' ? (
              <li key="gap" className="py-0.5 text-center text-xs text-gray-400" aria-hidden="true">⋯</li>
            ) : (
              <li key={r.id} data-testid="ov-rank-row" data-branch={r.name}>
                <Link to={`/branch-meetings/branch/${r.id}`} className="flex items-center gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-gray-50">
                  <span className={cn('flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold', r.rank === 1 ? 'bg-amber-400 text-amber-950' : r.rank === 2 ? 'bg-gray-300 text-gray-900' : r.rank === 3 ? 'bg-orange-300 text-orange-950' : 'bg-gray-100 text-gray-700')}>
                    {r.rank}
                  </span>
                  <span className="h-3 w-1 rounded-full" style={{ background: color(r.id) }} />
                  <span className="min-w-0 flex-1 truncate text-sm text-gray-900">{r.name}</span>
                  <bdi className="text-sm font-semibold tabular-nums" style={{ color: toneHex(r.avg) }}>{scoreText(r.avg)}</bdi>
                  <RankMove now={r.rank} prev={r.prev} />
                </Link>
              </li>
            ),
          )}
        </ol>
      )}
    </Card>
  );
}

function RankMove({ now, prev }: { now: number; prev: number | null }) {
  if (prev === null) return <span className="w-12 text-end text-[11px] text-gray-500">جديد</span>;
  const d = prev - now;
  if (!d) return <span className="flex w-12 items-center justify-end gap-0.5 text-[11px] text-gray-500" aria-label="نفس المركز"><Minus className="h-3 w-3" /></span>;
  const up = d > 0;
  return (
    <span className={cn('flex w-12 items-center justify-end gap-0.5 text-[11px] font-medium', up ? 'text-emerald-700' : 'text-red-700')} aria-label={up ? `طلع ${d}` : `نزل ${-d}`}>
      {up ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />}
      {Math.abs(d)}
    </span>
  );
}

// --- ٣) بطاقة الفرع ------------------------------------------------------------------------

/** أسابيع الشهر (كل أسبوع بيبدأ يوم سبت جوه الشهر، أو بيغطي أوله). */
function weeksOf(month: string): string[] {
  const days = monthDays(month);
  const out: string[] = [];
  for (let w = saturdayOf(new Date(`${days[0]}T12:00:00`)); w <= days[days.length - 1]; w = shiftWeek(w, 1)) out.push(w);
  return out;
}

function MonthStrip({ month, rows }: { month: string; rows: Array<{ id: string; date: string; status: MeetingStatus }> }) {
  const tip = useTip();
  const today = isoDay(new Date());
  return (
    <ul className="grid grid-cols-7 gap-1.5 sm:grid-cols-[repeat(16,minmax(0,1fr))]" aria-label="اجتماعات الشهر يوم بيوم" data-testid="bc-strip">
      {monthDays(month).map((d) => {
        const m = rows.find((r) => r.date === d);
        const mark = m && STATUS_MARK[m.status];
        const text = m ? (m.status === 'exempt' ? 'معفى' : STATUS_LABEL[m.status]) : d > today ? 'لسه ما جاش' : 'مفيش محضر';
        const cls = cn('flex h-9 flex-col items-center justify-center rounded-md text-[11px] leading-3', mark ? `${mark.fill} text-white` : 'bg-gray-100 text-gray-500');
        const inner = (
          <>
            <span className="font-semibold">{Number(d.slice(8))}</span>
            {mark && <mark.icon className="mt-0.5 h-3 w-3" />}
          </>
        );
        return (
          <li key={d}>
            {m ? (
              <Link to={`/branch-meetings/${m.id}`} className={cn(cls, 'hover:opacity-90')} aria-label={`${dayLabel(d)}: ${text}`} {...tip(<><b className="block">{text}</b>{dayLabel(d)}</>)}>{inner}</Link>
            ) : (
              <span className={cls} title={`${dayLabel(d)}: ${text}`}>{inner}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function Stat({ label, children, note }: { label: string; children: ReactNode; note?: string }) {
  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4">
      <p className="text-xs font-medium text-gray-600">{label}</p>
      <div className="mt-1">{children}</div>
      {note && <p className="mt-1 text-xs text-gray-500">{note}</p>}
    </div>
  );
}

export function BranchCardPage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const month = params.get('month') || thisMonth();
  const setMonth = (m: string) => setParams((p) => { p.set('month', m); return p; }, { replace: true });
  const color = useBranchColor()(id);
  const meta = useQuery({ queryKey: ['branch-meetings', 'meta'], queryFn: branchMeetingsApi.meta, staleTime: 5 * 60_000 });
  const report = useQuery({ queryKey: ['branch-meetings', 'report', month], queryFn: () => branchMeetingsApi.report(month) });
  const history = useQuery({ queryKey: ['branch-meetings', 'history', month], queryFn: () => branchMeetingsApi.history(month) });
  const wka = useQuery({ queryKey: ['branch-meetings', 'wka-overview', month], queryFn: () => wkaApi.overview(month), enabled: Boolean(meta.data?.can_wka) });
  const keys = weeksOf(month);
  const weekly = useQueries({ queries: keys.map((w) => ({ queryKey: ['branch-meetings', 'weekly-overview', w], queryFn: () => branchMeetingsApi.weeklyOverview(w), staleTime: 60_000 })) });
  if (report.isLoading || history.isLoading || meta.isLoading || weekly.some((q) => q.isLoading)) return <Spinner />;
  if (report.error) return <p className="text-sm text-red-600">{toUserMessage(report.error, 'تعذر تحميل بطاقة الفرع')}</p>;
  const row = report.data?.rows.find((r) => r.branch.id === id);
  if (!row) return <EmptyState title="الفرع ده مش ضمن الفروع اللي بتتابعها" />;
  const meetings = (history.data ?? []).filter((m) => m.branch.id === id);
  const weeks = keys.map((w, i) => ({ week: w, row: weekly[i].data?.rows.find((r) => r.branch.id === id), alert: weekly[i].data?.evaluation.alert ?? 0 }));
  const scored = weeks.filter((w) => w.row?.score != null);
  const avg = mean(scored.map((w) => w.row!.score));
  const lastWeek = [...weeks].reverse().find((w) => w.row);
  const w = wka.data?.rows.find((r) => r.branch.id === id);
  const held = row.held + row.partial + row.weak;
  const counted = row.working_days - row.exempt;
  const parts: Array<[MeetingStatus, number]> = [['held', row.held], ['partial', row.partial], ['weak', row.weak], ['missed', row.missed], ['exempt', row.exempt]];
  const sum = parts.reduce((a, [, n]) => a + n, 0);
  const title = `بطاقة ${row.branch.name} — ${monthLabel(month)}`;
  const sections: Array<[string, number | null]> = w ? [['المالي', w.sections.fin], ['التدريب', w.sections.trn], ['التسويق', w.sections.mkt], ['الإداري', w.sections.adm]] : [];

  return (
    <div className="mx-auto max-w-5xl space-y-5" data-testid="bc-page">
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <Link to="/branch-meetings?tab=overview" className="flex items-center gap-1 text-sm text-primary-700 hover:underline"><ArrowRight className="h-4 w-4" />نظرة عامة</Link>
        <span className="ms-auto flex items-center gap-2">
          <MonthNav month={month} onMonth={setMonth} />
          <PdfButton title={title} />
        </span>
      </div>
      <PrintHeading title={title} />
      <header className="flex items-center gap-3">
        <span className="h-10 w-1.5 rounded-full" style={{ background: color }} />
        <div>
          <h2 className="text-xl font-semibold text-gray-900" data-testid="bc-title">{row.branch.name}</h2>
          <p className="text-sm text-gray-600">{row.branch.institute} · {monthLabel(month)}</p>
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="انعقاد الاجتماعات" note={`اتعقد ${held} من ${counted} يوم عمل`}>
          <p className="text-2xl font-semibold" style={{ color: toneHex(row.rate) }} data-testid="bc-rate"><AnimatedNumber value={row.rate} format={pct} /></p>
          <div className="mt-2"><Bar value={row.rate} color={color} height={6} /></div>
        </Stat>
        <Stat label="متوسط تقييم الأسابيع" note={scored.length ? `من ${scored.length} ${scored.length === 1 ? 'أسبوع' : 'أسابيع'}` : 'لسه مفيش تقييم'}>
          <p className="text-2xl font-semibold" style={{ color: toneHex(avg) }}><AnimatedNumber value={avg} format={scoreText} /></p>
        </Stat>
        <Stat label="التوصيات" note={lastWeek?.row ? `آخر أسبوع: ${shortDay(lastWeek.week)}` : undefined}>
          {lastWeek?.row ? (
            <>
              <p className="text-2xl font-semibold text-gray-900">{lastWeek.row.actions_done} <span className="text-base font-normal text-gray-600">من {lastWeek.row.actions_total} اتعملت</span></p>
              <p className="text-xs text-gray-600">{lastWeek.row.actions_total - lastWeek.row.actions_done} لسه مفتوحة</p>
            </>
          ) : <p className="text-sm text-gray-600">—</p>}
        </Stat>
        {meta.data?.can_wka ? (
          <Stat label="تقييم WKA" note={w ? (w.filled < w.expected ? `أرقام ناقصة: ${w.filled} من ${w.expected}` : 'كل الأرقام متدخلة') : 'مفيش تقييم للشهر ده'}>
            <div className="flex items-center gap-3">
              <Ring value={w?.final ?? null} color={toneHex(w?.final ?? null)} size={72}>
                <span className="text-sm font-semibold text-gray-900">{scoreText(w?.final)}</span>
              </Ring>
              <span className="text-xs text-gray-600">الزيارة الإشرافية: {w?.visit == null ? 'لسه' : scoreText(w.visit)}</span>
            </div>
          </Stat>
        ) : (
          <Stat label="الإنذارات" note="الشهر ده"><p className="text-2xl font-semibold text-gray-900">{row.warnings}</p></Stat>
        )}
      </div>

      <Card className="space-y-3 p-4">
        <h3 className="font-semibold text-gray-900">الاجتماعات يوم بيوم</h3>
        <MonthStrip month={month} rows={meetings} />
        <StatusLegend only={['held', 'partial', 'weak', 'missed', 'exempt']} />
        {sum > 0 && (
          <div className="space-y-1.5">
            <div className="flex h-3 w-full overflow-hidden rounded-full bg-gray-100" aria-hidden="true">
              {parts.filter(([, n]) => n).map(([s, n]) => <span key={s} className={STATUS_MARK[s].fill} style={{ width: `${(n / sum) * 100}%` }} />)}
            </div>
            <p className="text-xs text-gray-600">
              {parts.filter(([, n]) => n).map(([s, n]) => `${s === 'exempt' ? 'معفى' : STATUS_LABEL[s]} ${n}`).join(' · ')}
              {row.remote > 0 && ` · عن بُعد ${row.remote}`}
              {row.head_absences > 0 && ` · غياب رؤساء أقسام ${row.head_absences}`}
              {row.warnings > 0 && ` · إنذارات ${row.warnings}`}
            </p>
          </div>
        )}
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card className="space-y-2 p-4">
          <h3 className="font-semibold text-gray-900">تقييم الأسابيع</h3>
          {scored.length >= 2 ? (
            <TrendChart
              label={`تقييم ${row.branch.name} أسبوع بأسبوع`}
              labels={weeks.map((x) => shortDay(x.week))}
              series={[{ id, name: row.branch.name, color, values: weeks.map((x) => x.row?.score ?? null) }]}
              line={weeks[0]?.alert ? { value: weeks[0].alert, label: `حد التنبيه ${weeks[0].alert}%` } : undefined}
              height={200}
            />
          ) : (
            <ul className="space-y-1.5">
              {weeks.map((x) => (
                <li key={x.week} className="flex items-center justify-between text-sm">
                  <span className="text-gray-600">أسبوع {shortDay(x.week)} – {shortDay(addDays(x.week, 6))}</span>
                  <bdi className="font-semibold" style={{ color: toneHex(x.row?.score ?? null, x.alert) }}>{scoreText(x.row?.score ?? null)}</bdi>
                </li>
              ))}
            </ul>
          )}
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-600">
            {weeks.map((x) => x.row && (
              <li key={x.week}>
                {x.row.report_id ? <Link to={`/branch-meetings/weekly/${x.row.report_id}`} className="text-primary-700 hover:underline">تقرير {shortDay(x.week)}</Link> : `أسبوع ${shortDay(x.week)}`}
              </li>
            ))}
          </ul>
        </Card>
        {w ? (
          <Card className="space-y-3 p-4">
            <h3 className="font-semibold text-gray-900">أقسام WKA</h3>
            <ul className="space-y-2.5">
              {sections.map(([label, v]) => (
                <li key={label}>
                  <div className="mb-1 flex justify-between text-sm"><span className="text-gray-700">{label}</span><bdi className="font-semibold" style={{ color: toneHex(v) }}>{scoreText(v)}</bdi></div>
                  <Bar value={v} color={toneHex(v)} height={6} />
                </li>
              ))}
            </ul>
            <Link to={`/branch-meetings/wka/${w.wka_id}`} className="inline-block text-sm font-medium text-primary-700 hover:underline print:hidden">افتح تقييم WKA</Link>
          </Card>
        ) : (
          <Card className="space-y-2 p-4">
            <h3 className="font-semibold text-gray-900">تقرير الشهر</h3>
            <p className="text-sm text-gray-700">أيام العمل {row.working_days}، اتعقد {held}، ولم يُعقد {row.missed}.</p>
          </Card>
        )}
      </div>
      <p className="text-center text-xs text-gray-500 print:hidden">
        <Link to={`/branch-meetings/month/${id}?month=${month}`} className="font-medium text-primary-700 hover:underline" data-testid="bc-month-detail">التقرير المفصّل: التوصيات وتقارير الأقسام والتسويق</Link>
        {' · '}
        <Link to={`/branch-meetings?tab=report&branch=${id}`} className="text-primary-700 hover:underline">تقرير الشهر كامل</Link>
      </p>
    </div>
  );
}
