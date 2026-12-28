/** أدوات مشتركة لتقارير «متابعة الفروع»: زرار الـPDF، عنوان الورقة، ومثال التقرير الأسبوعي. */
import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FileDown } from 'lucide-react';
import { Button } from '../../shared/ui';
import type { WeeklyReport } from './api';

/** نافذة الطباعة، واسم الملف المقترح عند «حفظ كـ PDF» = اسم التقرير. */
export function printAs(title: string): void {
  const before = document.title;
  document.title = title;
  window.print();
  document.title = before;
}

export function PdfButton({ title, disabled }: { title: string; disabled?: boolean }) {
  return (
    <Button size="sm" variant="outline" className="print:hidden" disabled={disabled} title="من نافذة الطباعة اختر «حفظ كـ PDF»" onClick={() => printAs(title)} data-testid="bm-pdf">
      <FileDown className="h-4 w-4" />
      حفظ PDF
    </Button>
  );
}

/** عنوان يظهر على الورقة بس، لما أدوات الشاشة تختفي. */
export function PrintHeading({ title }: { title: string }) {
  return <h2 className="hidden text-lg font-semibold text-gray-900 print:block">{title}</h2>;
}

/** رابط «PDF» في القوائم بيفتح التقرير بـ?print=1، فتفتح نافذة الحفظ أول ما يحمّل. */
export function useAutoPrint(title: string | null): void {
  const [params, setParams] = useSearchParams();
  const wanted = params.get('print') === '1';
  useEffect(() => {
    if (!wanted || !title) return;
    const t = window.setTimeout(() => {
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          next.delete('print');
          return next;
        },
        { replace: true },
      );
      printAs(title);
    }, 500);
    return () => window.clearTimeout(t);
    // setParams بيتغير مع كل تنقل؛ المطلوب مرة واحدة لكل تقرير.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, title]);
}

/** ملخص خانة في تقرير مجمّع: الأرقام مجموعها، ونعم/لا عددها، والنص بعدد أيامه. */
export function fieldSummary(f: WeeklyReport['departments'][number]['fields'][number]): string {
  if (f.kind === 'number') return `${f.sum ?? 0}`;
  if (f.kind === 'yesno') return `نعم ${f.yes} · لا ${f.no}`;
  return `${f.count} يوم`;
}

/** نفس النص في أكتر من يوم يتكتب مرة واحدة ومعاه كل أيامه. */
export function groupEntries(entries: Array<{ date: string; value: string }>): Array<{ value: string; dates: string[] }> {
  const by = new Map<string, string[]>();
  for (const e of entries) by.set(e.value, [...(by.get(e.value) ?? []), e.date]);
  return [...by].map(([value, dates]) => ({ value, dates }));
}

export const SAMPLE_ID = 'sample';

/** مثال لشكل التقرير في بيئة التطوير بس — بيانات مخترعة، ومش بتتسجل في أي مكان. */
export function sampleWeekly(saturday: string): WeeklyReport {
  const [y, m, d] = saturday.split('-').map(Number);
  const day = (n: number) => {
    const x = new Date(y, m - 1, d + n);
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  };
  const num = (label: string, sum: number, count = 4) => ({ label, kind: 'number' as const, count, sum, yes: 0, no: 0, entries: [] });
  const text = (label: string, entries: Array<[number, string]>) => ({
    label, kind: 'text' as const, count: entries.length, sum: null, yes: 0, no: 0, entries: entries.map(([n, value]) => ({ date: day(n), value })),
  });
  const none = { meeting_id: null, mode: '', proofs: 0 };
  return {
    id: SAMPLE_ID,
    branch: { id: SAMPLE_ID, name: 'فرع المثال', institute: 'الأهلي' },
    week_start: day(0),
    week_end: day(6),
    deadline: day(6),
    submit_from: day(5),
    days: [
      { ...none, date: day(0), working: false, status: 'off', absent: 0 },
      { ...none, date: day(1), working: true, status: 'held', absent: 0 },
      { ...none, date: day(2), working: true, status: 'held', absent: 0 },
      { ...none, date: day(3), working: true, status: 'partial', absent: 2 },
      { ...none, date: day(4), working: true, status: 'missed', absent: 0 },
      { ...none, date: day(5), working: true, status: 'held', absent: 0 },
      { ...none, date: day(6), working: false, status: 'off', absent: 0 },
    ],
    counts: { held: 3, partial: 1, weak: 0, missed: 1, exempt: 0, working_days: 5 },
    meetings_rate: 80,
    departments: [
      { department: 'finance', label: 'القسم المالي', days: 4, approved: 4, fields: [num('التحصيل (ريال)', 42500), num('عدد المتعثرين اللي تم التواصل معهم', 18)] },
      { department: 'training', label: 'قسم التدريب', days: 4, approved: 4, fields: [num('المحاضرات المنفذة', 36), text('ملاحظات التدريب', [[1, 'تم تعديل جدول قاعة 2.'], [3, 'مدرب واحد متأخر في رفع التقارير.']])] },
      { department: 'marketing', label: 'قسم التسويق', days: 4, approved: 3, fields: [num('الزيارات الخارجية', 9), num('المسجلون الجدد', 14)] },
      { department: 'admin', label: 'القسم الإداري', days: 3, approved: 3, fields: [num('المعاملات المنجزة', 11, 3)] },
      { department: 'hr', label: 'الموارد البشرية', days: 3, approved: 2, fields: [num('حالات الغياب', 3, 3)] },
    ],
    decisions: [{ date: day(2), text: 'تخصيص يوم الثلاثاء لمتابعة المتعثرين في السداد.' }],
    directives: [{ date: day(3), department: 'training', label: 'قسم التدريب', text: 'رفع التقارير المتأخرة قبل نهاية الأسبوع.' }],
    actions: [
      { id: 's1', date: day(1), department: 'finance', text: 'إرسال كشف المتعثرين لمدير الفرع', status: 'done', done_at: day(2), carried: false },
      { id: 's2', date: day(2), department: 'marketing', text: 'زيارة 3 شركات من القطاع الخاص', status: 'done', done_at: day(5), carried: false },
      { id: 's3', date: day(1), department: 'admin', text: 'تحديث عقود الموظفين المنتهية', status: 'done', done_at: day(3), carried: true },
      { id: 's4', date: day(3), department: 'training', text: 'استكمال تقارير المدربين', status: 'open', done_at: null, carried: false },
    ],
    actions_done: 3,
    actions_total: 4,
    achievement: 75,
    notes: 'أسبوع مستقر. اجتماع الأربعاء ما اتعملش بسبب زيارة خارجية، وتقارير التدريب المتأخرة هتتقفل الأسبوع الجاي.',
    submitted_at: `${day(5)}T12:00:00`,
    submitted_by: null,
    late: false,
    can_edit: false,
    can_submit: false,
    evaluation: {
      score: 78.3,
      line: 60,
      week_start: day(0),
      parts: [
        { key: 'meetings', label: 'الاجتماعات اليومية', weight: 30, pct: 80, detail: '4 اجتماعات من 5 أيام عمل' },
        { key: 'reports', label: 'تقارير الأقسام', weight: 20, pct: 90, detail: '18 تقرير من 20' },
        { key: 'actions', label: 'التوصيات', weight: 25, pct: 75, detail: '3 توصيات تمت من 4' },
        { key: 'weekly', label: 'التقرير الأسبوعي', weight: 10, pct: 100, detail: 'اتسلّم في الميعاد' },
        { key: 'classes', label: 'زيارات الفصول', weight: 15, pct: 50, detail: '3 زيارات من 6' },
      ],
    },
  };
}
