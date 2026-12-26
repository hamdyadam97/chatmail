/**
 * «نظرة عامة» — شاشة المدير التنفيذي والإقليمي: كل فرع في صف واحد، واللي محتاج
 * تدخل متجمع من التقارير نفسها ومعاه زرار الإجراء. لا أرقام جديدة هنا: كل تنبيه
 * قاعدة مكتوبة في `attention` على بيانات الشاشات التانية.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueries, useQuery } from '@tanstack/react-query';
import { AlertTriangle, BarChart3, CheckCircle2, ChevronDown, ChevronLeft, FileCheck2, Info, OctagonAlert, type LucideIcon } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { Card, EmptyState, Spinner } from '../../shared/ui';
import { branchMeetingsApi, STATUS_LABEL, wkaApi, type HistoryRow, type MeetingMeta, type ReportRow, type TodayCard, type WeeklyRow, type WkaRow } from './api';
import { AnimatedNumber, Bar, Change, Sparkline, STATUS_MARK, Timeline, toneHex, useBranchColor, useTip, type TimelineEvent } from './viz';
import { addDays, dayLabel, isoDay, pct, saturdayOf, shiftWeek, shortDay, thisMonth, weekday } from './time';
import { scoreText } from './week-eval';
import { KpiTiles, METRIC, Ranking, reportIndex, type Focus } from './highlights';

export const WEEKS_BACK = 6;
const GRID = 'md:grid-cols-[minmax(8rem,1fr)_13.75rem_minmax(11rem,1fr)_minmax(5rem,.6fr)_7rem]';
const GRID_WKA = 'md:grid-cols-[minmax(8rem,1fr)_13.75rem_minmax(11rem,1fr)_minmax(5rem,.6fr)_4rem_7rem]';

export interface WeekData {
  week: string;
  rows: WeeklyRow[];
  alert: number;
}

/** آخر `n` أسابيع، من الأقدم للأحدث. نفس طلب شاشة التقرير الأسبوعي ونفس الكاش. */
export function useWeeks(n: number, enabled = true): { weeks: WeekData[]; loading: boolean; error: unknown } {
  const now = saturdayOf(new Date());
  const keys = Array.from({ length: n }, (_, i) => shiftWeek(now, i - n + 1));
  const out = useQueries({
    queries: keys.map((week) => ({ queryKey: ['branch-meetings', 'weekly-overview', week], queryFn: () => branchMeetingsApi.weeklyOverview(week), enabled, staleTime: 60_000 })),
  });
  return {
    weeks: keys.map((week, i) => ({ week, rows: out[i].data?.rows ?? [], alert: out[i].data?.evaluation.alert ?? 0 })),
    loading: enabled && out.some((q) => q.isLoading),
    error: out.find((q) => q.error)?.error ?? null,
  };
}

type Level = 'high' | 'mid' | 'low';
interface Alert {
  key: string;
  branch: string;
  level: Level;
  text: string;
  detail: string;
  to: string;
  action: string;
}

const LEVEL: Record<Level, { label: string; icon: LucideIcon; text: string; order: number }> = {
  high: { label: 'عاجل', icon: OctagonAlert, text: 'text-red-700', order: 0 },
  mid: { label: 'متابعة', icon: AlertTriangle, text: 'text-amber-700', order: 1 },
  low: { label: 'للعلم', icon: Info, text: 'text-gray-600', order: 2 },
};

interface Facts {
  card: TodayCard;
  month: ReportRow | undefined;
  weeks: WeekData[];
  wka: WkaRow | undefined;
}

function weekOf(f: Facts, i: number): WeeklyRow | undefined {
  return f.weeks[i]?.rows.find((r) => r.branch.id === f.card.branch.id);
}

function attention(f: Facts): Alert[] {
  const out: Alert[] = [];
  const id = f.card.branch.id;
  const add = (key: string, level: Level, text: string, detail: string, to: string, action: string) => out.push({ key: `${id}-${key}`, branch: id, level, text, detail, to, action });
  const minutes = f.card.meeting_id ? `/branch-meetings/${f.card.meeting_id}` : '/branch-meetings?tab=today';
  const last = f.weeks.length - 1;
  const cur = weekOf(f, last);
  const prev = weekOf(f, last - 1);

  if (f.card.status === 'missed') add('today', 'high', 'اجتماع النهارده لم يُعقد', dayLabel(isoDay(new Date())), minutes, 'افتح اليوم');
  if (f.card.status === 'weak') add('weak', 'mid', 'اجتماع النهارده إثباته ضعيف', 'أقل من المطلوب من إثباتات الحضور داخل الفرع', minutes, 'افتح المحضر');
  if (!f.card.has_manager) add('manager', 'high', 'مفيش مدير مسجّل للفرع', 'الاجتماع اليومي محتاج مدير فرع يبدأه', '/branch-meetings?tab=today', 'افتح اليوم');

  if (cur && cur.score !== null && f.weeks[last].alert && cur.score < f.weeks[last].alert) {
    add('score', 'high', `تقييم الأسبوع ${scoreText(cur.score)}، تحت حد التنبيه`, `الحد ${f.weeks[last].alert}%${prev?.score != null ? `، والأسبوع اللي فات ${scoreText(prev.score)}` : ''}`, cur.report_id ? `/branch-meetings/weekly/${cur.report_id}` : '/branch-meetings?tab=weekly', 'افتح التقرير');
  } else if (cur?.score != null && prev?.score != null && cur.score - prev.score <= -5) {
    add('drop', 'mid', `تقييم الأسبوع نزل ${Math.round((prev.score - cur.score) * 10) / 10} نقطة`, `من ${scoreText(prev.score)} إلى ${scoreText(cur.score)}`, cur.report_id ? `/branch-meetings/weekly/${cur.report_id}` : '/branch-meetings?tab=weekly', 'افتح التقرير');
  }
  const late = f.weeks.map((w) => ({ w, r: w.rows.find((r) => r.branch.id === id) })).filter((x) => x.r && x.r.late && !x.r.submitted_at);
  if (late.length) {
    const first = late[late.length - 1];
    add('late', 'high', late.length === 1 ? 'تقرير أسبوعي متأخر لم يُسلّم' : late.length === 2 ? 'تقريرين أسبوعيين متأخرين لم يُسلّموا' : `${late.length} تقارير أسبوعية متأخرة لم تُسلّم`, `أسبوع ${late.map((x) => shortDay(x.w.week)).join('، ')}`, first.r!.report_id ? `/branch-meetings/weekly/${first.r!.report_id}` : '/branch-meetings?tab=weekly', 'افتح التقرير');
  }
  if (f.month?.warnings) add('warn', 'high', f.month.warnings === 1 ? 'إنذار واحد الشهر ده' : f.month.warnings === 2 ? 'إنذارين الشهر ده' : `${f.month.warnings} إنذارات الشهر ده`, 'عدم عقد الاجتماع أو غياب متكرر لرئيس قسم', `/branch-meetings?tab=report&branch=${id}`, 'تقرير الشهر');
  if (f.month && f.month.missed > 0) add('missed', f.month.missed >= 3 ? 'mid' : 'low', f.month.missed === 1 ? 'اجتماع واحد لم يُعقد الشهر ده' : f.month.missed === 2 ? 'اجتماعين لم يُعقدوا الشهر ده' : `${f.month.missed} اجتماعات لم تُعقد الشهر ده`, `نسبة الانعقاد ${pct(f.month.rate)}`, `/branch-meetings?tab=report&branch=${id}`, 'تقرير الشهر');
  const openActions = cur ? cur.actions_total - cur.actions_done : 0;
  if (openActions >= 3) add('actions', 'mid', `${openActions} توصيات لسه ما تمتش`, `تم ${cur!.actions_done} من ${cur!.actions_total} لحد دلوقتي`, cur!.report_id ? `/branch-meetings/weekly/${cur!.report_id}` : '/branch-meetings?tab=weekly', 'افتح التوصيات');
  if (f.wka) {
    const to = `/branch-meetings/wka/${f.wka.wka_id}`;
    // 0 من 38: الشهر لسه ما اتدخلش فيه حاجة — ده العادي لحد آخر الشهر، مش تنبيه.
    if (f.wka.filled > 0 && f.wka.filled < f.wka.expected) add('figures', 'mid', 'أرقام تقييم WKA ناقصة', `دخل ${f.wka.filled} من ${f.wka.expected}، فالدرجة لسه مش نهائية`, to, 'افتح التقييم');
    else if (f.wka.departments !== null && f.wka.departments < 60) add('wka', 'high', `تقييم WKA ${scoreText(f.wka.departments)}`, 'أقل من 60%', to, 'افتح التقييم');
    if (f.wka.visit === null) add('visit', 'low', 'مفيش زيارة إشرافية مسجلة الشهر ده', 'الزيارة نصف الدرجة النهائية', to, 'افتح التقييم');
  }
  return out.sort((a, b) => LEVEL[a.level].order - LEVEL[b.level].order);
}

function WeekRail({ week, rows, branch }: { week: string; rows: HistoryRow[]; branch: string }) {
  const tip = useTip();
  const today = isoDay(new Date());
  return (
    <ul className="flex gap-1" aria-label="اجتماعات الأسبوع">
      {Array.from({ length: 7 }, (_, i) => addDays(week, i)).map((d) => {
        const m = rows.find((r) => r.branch.id === branch && r.date === d);
        const mark = m && STATUS_MARK[m.status];
        const text = m ? STATUS_LABEL[m.status] : d > today ? 'لسه ما جاش' : 'مفيش محضر';
        const cls = cn('flex h-7 w-7 items-center justify-center rounded-md text-[11px] transition-transform', mark ? `${mark.fill} text-white` : 'bg-gray-100 text-gray-500', d === today && 'ring-2 ring-primary-600 ring-offset-1');
        const inner = mark ? <mark.icon className="h-3.5 w-3.5" /> : weekday(d, 'narrow');
        const props = tip(<><b className="block">{text}</b>{dayLabel(d)}</>);
        return (
          <li key={d}>
            {m ? (
              <Link to={`/branch-meetings/${m.id}`} className={cn(cls, 'hover:scale-110')} aria-label={`${dayLabel(d)}: ${text}`} {...props}>{inner}</Link>
            ) : (
              <span className={cls} title={`${dayLabel(d)}: ${text}`}>{inner}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Lane({ f, history, alerts, open, onOpen, canWka }: { f: Facts; history: HistoryRow[]; alerts: Alert[]; open: boolean; onOpen: () => void; canWka: boolean }) {
  const color = useBranchColor()(f.card.branch.id);
  const last = f.weeks.length - 1;
  const cur = weekOf(f, last);
  const prev = weekOf(f, last - 1);
  const urgent = alerts.filter((a) => a.level === 'high').length;
  const mark = STATUS_MARK[f.card.status];
  const id = f.card.branch.id;
  const links: Array<[string, string, string]> = [
    [`/branch-meetings/branch/${id}`, 'بطاقة الفرع', 'الشهر كله في صفحة واحدة، وتتطبع PDF'],
    ...(cur?.report_id ? ([[`/branch-meetings/weekly/${cur.report_id}`, 'تقرير الأسبوع', `التوصيات ${cur.actions_done} من ${cur.actions_total}، و${cur.submitted_at ? 'التقرير اتسلّم' : 'التقرير لسه ما اتسلمش'}`]] as Array<[string, string, string]>) : []),
    [`/branch-meetings?tab=report&branch=${id}`, 'تقرير الشهر', f.month ? `اتعقد ${f.month.held + f.month.partial + f.month.weak} من ${f.month.working_days - f.month.exempt} اجتماع` : ''],
    ...(f.wka ? ([[`/branch-meetings/wka/${f.wka.wka_id}`, 'تقييم WKA', `الأقسام ${scoreText(f.wka.departments)}، والزيارة ${f.wka.visit === null ? 'لسه' : scoreText(f.wka.visit)}`]] as Array<[string, string, string]>) : []),
    ...(f.card.meeting_id ? ([[`/branch-meetings/${f.card.meeting_id}`, 'محضر النهارده', STATUS_LABEL[f.card.status]]] as Array<[string, string, string]>) : []),
  ];
  return (
    <li data-testid="ov-lane" data-branch={f.card.branch.name}>
      <div className={cn('grid grid-cols-2 items-center gap-x-5 gap-y-3 px-4 py-4 transition-colors hover:bg-gray-50', canWka ? GRID_WKA : GRID)}>
        <div className="min-w-0">
          <p className="flex items-center gap-2 font-semibold text-gray-900">
            <span className="h-4 w-1 rounded-full" style={{ background: color }} />
            {f.card.branch.name}
          </p>
          <span className={cn('mt-1 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium', mark.soft)}>
            <mark.icon className="h-3 w-3" />
            {f.card.starts_on && f.card.status === 'not_started' ? `يبدأ ${weekday(f.card.starts_on)}` : `النهارده: ${f.card.status === 'exempt' ? 'معفى' : STATUS_LABEL[f.card.status]}`}
          </span>
        </div>
        <div className="col-span-2 md:col-span-1">
          <WeekRail week={f.weeks[last].week} rows={history} branch={id} />
        </div>
        <div className="flex items-center gap-3">
          <div className="w-16">
            <p className="text-xl font-semibold leading-6" style={{ color: toneHex(cur?.score ?? null, f.weeks[last].alert) }}>
              <AnimatedNumber value={cur?.score ?? null} format={scoreText} />
            </p>
            <Change d={cur?.score != null && prev?.score != null ? cur.score - prev.score : null} />
          </div>
          <Sparkline values={f.weeks.map((_, i) => weekOf(f, i)?.score ?? null)} color={color} label={`تقييم ${f.card.branch.name} في آخر ${f.weeks.length} أسابيع`} />
        </div>
        <div>
          <p className="mb-1 text-sm font-medium text-gray-900"><span className="text-xs font-normal text-gray-600 md:hidden">انعقاد الشهر </span><AnimatedNumber value={f.month?.rate ?? null} format={(v) => pct(v)} /></p>
          <Bar value={f.month?.rate ?? null} color={color} height={6} />
        </div>
        {canWka && (
          <div className="md:text-center">
            <span className="text-xs text-gray-600 md:hidden">WKA </span>
            {f.wka && f.wka.filled === 0 ? (
              <span className="text-xs text-gray-500" data-testid="ov-wka-empty">لسه ما اتدخلش</span>
            ) : (
              <>
                <span className="text-sm font-semibold" style={{ color: toneHex(f.wka?.departments ?? null) }}><bdi>{scoreText(f.wka?.departments)}</bdi></span>
                {f.wka && f.wka.filled < f.wka.expected && <span className="block text-[11px] text-amber-800">أرقام ناقصة</span>}
              </>
            )}
          </div>
        )}
        <button type="button" onClick={onOpen} aria-expanded={open} className={cn('flex items-center gap-1.5 justify-self-end rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', urgent ? 'bg-red-50 text-red-800 hover:bg-red-100' : 'bg-gray-100 text-gray-700 hover:bg-gray-200')}>
          {urgent ? `${urgent} عاجل` : alerts.length ? `${alerts.length} للمتابعة` : 'تمام'}
          <ChevronDown className={cn('h-4 w-4 transition-transform', open && 'rotate-180')} />
        </button>
      </div>
      {open && (
        <div className="bf-rise grid gap-2 border-t border-gray-100 bg-gray-50 px-4 py-3 sm:grid-cols-2 xl:grid-cols-4">
          {links.map(([to, label, note]) => (
            <Link key={to} to={to} className="group flex items-center justify-between gap-2 rounded-lg px-3 py-2 transition-colors hover:bg-white">
              <span>
                <span className="block text-sm font-medium text-primary-700">{label}</span>
                <span className="block text-xs text-gray-600">{note}</span>
              </span>
              <ChevronLeft className="h-4 w-4 text-gray-400 transition-transform group-hover:-translate-x-1" />
            </Link>
          ))}
        </div>
      )}
    </li>
  );
}

function Queue({ alerts, names }: { alerts: Alert[]; names: Map<string, string> }) {
  const [branch, setBranch] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const color = useBranchColor();
  const list = alerts.filter((a) => !branch || a.branch === branch);
  const shown = all ? list : list.slice(0, 7);
  return (
    <section aria-labelledby="ov-queue" className="flex flex-col" data-testid="ov-queue">
      <h3 id="ov-queue" className="font-semibold text-gray-900">محتاج تدخل</h3>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {[...names].map(([id, name]) => {
          const n = alerts.filter((a) => a.branch === id).length;
          return (
            <button key={id} type="button" aria-pressed={branch === id} disabled={!n} onClick={() => { setBranch(branch === id ? null : id); setAll(false); }} className={cn('flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs font-medium transition-colors disabled:opacity-50', branch === id ? 'border-primary-600 bg-primary-50 text-primary-800' : 'border-gray-200 bg-white text-gray-700 hover:border-gray-400')}>
              <span className="h-2 w-2 rounded-full" style={{ background: color(id) }} />
              {name} <bdi className="tabular-nums text-gray-500">{n}</bdi>
            </button>
          );
        })}
      </div>
      {!list.length ? (
        <p className="mt-4 flex items-center gap-2 text-sm text-emerald-800"><CheckCircle2 className="h-5 w-5" /> مفيش حاجة محتاجة تدخل دلوقتي.</p>
      ) : (
        <ul className="mt-3 divide-y divide-gray-200">
          {shown.map((a, i) => {
            const l = LEVEL[a.level];
            return (
              <li key={a.key} className="bf-rise" style={{ animationDelay: `${i * 30}ms` }} data-testid="ov-alert" data-level={a.level}>
                <Link to={a.to} className="group flex gap-2.5 rounded-lg px-2 py-2.5 transition-colors hover:bg-white">
                  <l.icon className={cn('mt-0.5 h-4 w-4 shrink-0', l.text)} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-gray-900">{a.text}</span>
                    <span className="block text-xs text-gray-600"><span className={cn('font-medium', l.text)}>{l.label}</span> · {names.get(a.branch)} · {a.detail}</span>
                  </span>
                  <span className="self-center whitespace-nowrap text-xs font-medium text-primary-700 group-hover:underline">{a.action}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {list.length > 7 && (
        <button type="button" onClick={() => setAll((v) => !v)} className="mt-2 self-start text-sm font-medium text-primary-700 hover:underline">
          {all ? 'عرض الأهم بس' : `عرض الباقي (${list.length - 7})`}
        </button>
      )}
    </section>
  );
}

export function Overview({ meta }: { meta: MeetingMeta }) {
  const month = thisMonth();
  const [open, setOpen] = useState<string | null>(null);
  const [focus, setFocus] = useState<Focus | null>(null);
  const today = useQuery({ queryKey: ['branch-meetings', 'today'], queryFn: branchMeetingsApi.today, refetchInterval: 30_000 });
  const report = useQuery({ queryKey: ['branch-meetings', 'report', month], queryFn: () => branchMeetingsApi.report(month) });
  const history = useQuery({ queryKey: ['branch-meetings', 'history', month], queryFn: () => branchMeetingsApi.history(month) });
  const week = saturdayOf(new Date());
  const before = week.slice(0, 7) !== month ? week.slice(0, 7) : null; // أسبوع بيبدأ في الشهر اللي فات
  const older = useQuery({ queryKey: ['branch-meetings', 'history', before], queryFn: () => branchMeetingsApi.history(before!), enabled: before !== null });
  const wka = useQuery({ queryKey: ['branch-meetings', 'wka-overview', month], queryFn: () => wkaApi.overview(month), enabled: meta.can_wka });
  const { weeks, loading } = useWeeks(WEEKS_BACK);
  const months = useWeeks(10); // «ترتيب الفروع»: الشهر ده واللي قبله
  if (today.isLoading || report.isLoading || loading || history.isLoading || wka.isLoading) return <Spinner />;
  const cards = (today.data?.cards ?? []).filter((c) => report.data?.rows.some((r) => r.branch.id === c.branch.id));
  if (!cards.length) return <EmptyState title="لا فروع تتابعها في الاجتماع اليومي" />;
  const facts: Facts[] = cards.map((card) => ({
    card,
    month: report.data?.rows.find((r) => r.branch.id === card.branch.id),
    weeks,
    wka: wka.data?.rows.find((r) => r.branch.id === card.branch.id),
  }));
  const alerts = facts.map(attention);
  const urgent = (i: number) => alerts[i].filter((a) => a.level === 'high').length;
  const base = facts.map((_, i) => i).sort((a, b) => urgent(b) - urgent(a) || alerts[b].length - alerts[a].length);
  const at = reportIndex(weeks);
  const metricOf = (i: number) => (focus && focus !== 'urgent' ? METRIC[focus].of(weeks[at]?.rows.find((r) => r.branch.id === cards[i].branch.id) ?? ({} as WeeklyRow)) ?? null : null);
  const order = focus === 'urgent' ? base.filter((i) => urgent(i) > 0)
    : focus ? [...base].sort((a, b) => (metricOf(a) ?? 101) - (metricOf(b) ?? 101))
    : base;
  const names = new Map(cards.map((c) => [c.branch.id, c.branch.name]));
  const top = order[0];
  const meetings = [...(history.data ?? []), ...(older.data ?? [])];
  const events: Array<TimelineEvent & { sort: string }> = [
    ...meetings.map((m) => ({
      key: m.id,
      sort: `${m.date}T10`,
      when: dayLabel(m.date),
      title: <Link to={`/branch-meetings/${m.id}`} className="hover:underline">اجتماع {m.branch.name}: <b className="font-semibold">{m.status === 'exempt' ? 'معفى' : STATUS_LABEL[m.status]}</b></Link>,
      note: m.absent > 0 ? `غياب ${m.absent}` : undefined,
      dot: STATUS_MARK[m.status].fill,
      icon: STATUS_MARK[m.status].icon,
    })),
    ...weeks.flatMap((w) => w.rows.filter((r) => r.submitted_at).map((r) => ({
      key: `w-${r.branch.id}-${w.week}`,
      sort: r.submitted_at!,
      when: dayLabel(isoDay(new Date(r.submitted_at!))),
      title: <Link to={r.report_id ? `/branch-meetings/weekly/${r.report_id}` : '/branch-meetings?tab=weekly'} className="hover:underline">{r.branch.name} سلّم التقرير الأسبوعي</Link>,
      note: r.late ? 'متأخر' : 'في ميعاده',
      dot: 'bg-primary-600',
      icon: FileCheck2,
    }))),
  ].sort((a, b) => b.sort.localeCompare(a.sort)).slice(0, 9);
  return (
    <div className="space-y-6" data-testid="bm-overview">
      <p className="max-w-3xl text-lg leading-8 text-gray-900" data-testid="ov-headline">
        {urgent(top) ? (
          <>
            <b className="font-semibold">{cards[top].branch.name}</b> أكتر فرع محتاج تدخل: {urgent(top) === 1 ? 'تنبيه عاجل واحد' : urgent(top) === 2 ? 'تنبيهين عاجلين' : `${urgent(top)} تنبيهات عاجلة`}، أولها {alerts[top][0].text}.
          </>
        ) : (
          'مفيش تنبيهات عاجلة على أي فرع دلوقتي.'
        )}
      </p>
      <KpiTiles weeks={weeks} urgent={base.filter((i) => urgent(i) > 0).length} total={cards.length} focus={focus} onFocus={setFocus} />
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-6">
          <Card className="overflow-hidden">
            <div className={cn('hidden items-end gap-x-5 border-b border-gray-200 bg-gray-50 px-4 py-2 text-xs text-gray-600 md:grid', meta.can_wka ? GRID_WKA : GRID)}>
              <span>الفرع</span>
              <span>اجتماعات الأسبوع ده</span>
              <span>تقييم الأسبوع، وآخر {WEEKS_BACK} أسابيع</span>
              <span>انعقاد الشهر</span>
              {meta.can_wka && <span className="text-center">WKA</span>}
              <span className="text-end">المتابعة</span>
            </div>
            <ul className="divide-y divide-gray-200">
              {order.map((i) => (
                <Lane key={cards[i].branch.id} f={facts[i]} history={meetings} alerts={alerts[i]} canWka={meta.can_wka} open={open === cards[i].branch.id} onOpen={() => setOpen(open === cards[i].branch.id ? null : cards[i].branch.id)} />
              ))}
            </ul>
          </Card>
          {events.length > 0 && (
            <section>
              <h3 className="mb-3 font-semibold text-gray-900">آخر الأحداث</h3>
              <Timeline events={events} />
            </section>
          )}
        </div>
        <div className="space-y-6">
          {meta.can_wka_analysis && (
            <Link
              to="/branch-meetings/compare"
              className="flex items-center gap-3 rounded-xl border border-primary-200 bg-primary-50 p-3 text-primary-800 hover:bg-primary-100 print:hidden"
              data-testid="cmp-open"
            >
              <BarChart3 className="h-5 w-5 shrink-0" />
              <span>
                <span className="block text-sm font-semibold">قارن الفترات والفروع</span>
                <span className="block text-xs text-primary-700">أسبوع بأسبوع، شهر بشهر، فرع بفرع — برسومات وتحليل بالذكاء الاصطناعي</span>
              </span>
            </Link>
          )}
          {!months.loading && <Ranking weeks={months.weeks} />}
          <Queue alerts={base.flatMap((i) => alerts[i]).sort((a, b) => LEVEL[a.level].order - LEVEL[b.level].order)} names={names} />
        </div>
      </div>
    </div>
  );
}
