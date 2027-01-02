import { Fragment, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlarmClock, BellRing, CheckCircle2, Download, FileDown, Megaphone, Paperclip, Plus, Users, X } from 'lucide-react';
import { Button, Card, EmptyState, Input, Label, Spinner } from '../../shared/ui';
import { cn } from '../../shared/lib/cn';
import { FileDrop } from '../../shared/ui/FileDrop';
import { nameWithUnit, unitLabel } from '../../shared/lib/userUnit';
import { toUserMessage } from '../../shared/api';
import { saveBlob } from '../../shared/lib/download';
import { PrivacyNote, RecipientPicker, formatDate } from '../correspondence/components';
import { correspondenceApi, type AttachmentMeta } from '../correspondence/api';
import { downloadAttachment } from '../correspondence/content';
import {
  announcementsApi,
  PRIORITY_LABELS,
  TARGET_LABELS,
  type Announcement,
  type AnnouncementPriority,
  type AudienceTarget,
  type Compliance,
  type ComplianceRow,
  type ViolationDecision,
  type TargetType,
  type UserRef,
} from './api';

/** رسائل أخطاء العميل (Error عادي) كما هي، وأخطاء الخادم عبر toUserMessage. */
function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && !('status' in err)) return err.message;
  return toUserMessage(err, fallback);
}

// ---------------------------------------------------------------------------
// القائمة
// ---------------------------------------------------------------------------

function StatusLine({ a }: { a: Announcement }) {
  if (a.status === 'withdrawn') return <span className="text-xs text-gray-500">مسحوب</span>;
  if (a.status === 'draft') return <span className="text-xs text-gray-500">لم يُنشر</span>;
  if (a.mine) {
    if (a.mine.observer) return <span className="text-xs text-gray-500">للاطلاع</span>;
    if (a.mine.acknowledged_at) return <span className="text-xs text-emerald-700">أقررتَ بالاطلاع</span>;
    if (a.requires_ack) {
      const overdue = a.ack_due_at && new Date(a.ack_due_at) < new Date();
      return (
        <span className={cn('text-xs font-medium', overdue ? 'text-red-600' : 'text-amber-700')}>
          {overdue ? 'تجاوز موعد الإقرار' : 'بانتظار إقرارك'}
        </span>
      );
    }
  }
  return null;
}

function AnnouncementList({ box }: { box: 'received' | 'published' }) {
  const [page, setPage] = useState(1);
  const { data, isLoading, error } = useQuery({
    queryKey: ['announcements', box, page],
    queryFn: () => announcementsApi.list(box, page),
  });
  if (isLoading) {
    return (
      <div className="flex justify-center py-16">
        <Spinner size="lg" />
      </div>
    );
  }
  if (error) return <Card className="p-6 text-sm text-red-600">{toUserMessage(error)}</Card>;
  if (!data?.results.length) return <EmptyState icon={Megaphone} title="لا تعاميم" />;
  return (
    <div className="space-y-3">
      <Card className="overflow-hidden">
        {data.results.map((a) => (
          <Link
            key={a.id}
            to={`/announcements/${a.id}`}
            className={cn(
              'flex items-center gap-3 border-b border-gray-100 px-4 py-3 text-sm last:border-0 hover:bg-gray-50',
              a.mine && !a.mine.read_at && 'bg-primary-50/40',
            )}
          >
            <span dir="ltr" className="w-44 shrink-0 font-mono text-xs text-gray-600">
              {a.reference_number ?? '—'}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium text-gray-900">{a.content?.title ?? 'تعميم مسحوب'}</span>
              <span className="block truncate text-xs text-gray-500">
                {box === 'received' ? a.publisher.full_name : `${TARGET_LABELS[a.target.type]}${a.target.name ? `: ${a.target.name}` : ''}`}
                {' '}({a.recipient_count} مستلم)
              </span>
            </span>
            {a.priority !== 'normal' && (
              <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-700">{PRIORITY_LABELS[a.priority]}</span>
            )}
            <StatusLine a={a} />
            <span className="w-36 text-end text-xs text-gray-500">{formatDate(a.published_at ?? a.created_at)}</span>
          </Link>
        ))}
      </Card>
      {(data.next || data.previous) && (
        <div className="flex justify-center gap-3">
          <Button variant="outline" size="sm" disabled={!data.previous} onClick={() => setPage((p) => p - 1)}>
            السابق
          </Button>
          <Button variant="outline" size="sm" disabled={!data.next} onClick={() => setPage((p) => p + 1)}>
            التالي
          </Button>
        </div>
      )}
    </div>
  );
}

/** «تقرير مخالفات التعاميم» (2027-01-02): المدير التنفيذي ينزّل Excel بمخالفات شهر —
 * مين اتنبّه ومين اتخصم منه وكام يوم — حسب موعد الإقرار. */
function ViolationsReportCard() {
  const now = new Date();
  const [month, setMonth] = useState(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);
  const [error, setError] = useState<string | null>(null);
  const download = useMutation({
    mutationFn: () => announcementsApi.violationsReport(month),
    onSuccess: (blob) => {
      setError(null);
      saveBlob(blob, `مخالفات-التعاميم-${month}.xlsx`);
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر تنزيل التقرير')),
  });
  return (
    <Card className="flex flex-wrap items-end gap-3 p-4" data-testid="violations-report">
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-semibold text-gray-900">تقرير مخالفات التعاميم</h3>
        <p className="mt-1 text-xs text-gray-500">
          لكل شهر: مين ماأقرّش في المهلة، والقرار (معذور، تنبيه، إنذار، خصم) وعدد أيام الخصم. التعاميم اللي موعد إقرارها في الشهر ده.
        </p>
      </div>
      <div>
        <Label htmlFor="violations-month">الشهر</Label>
        <Input id="violations-month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="w-44" />
      </div>
      <Button onClick={() => download.mutate()} loading={download.isPending} disabled={!month} data-testid="violations-report-download">
        <FileDown className="h-4 w-4" />
        تنزيل Excel
      </Button>
      {error && <p className="basis-full text-sm text-red-600">{error}</p>}
    </Card>
  );
}

/**
 * «متابعة التعاميم»: كل تعميم في نطاق المتابعة برقمه وناشره وأعداده. العنوان
 * والنص لا يظهران إلا لمن هو مستلم أو ناشر — والضغط يفتح تقرير الالتزام هنا.
 */
function TrackingList() {
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const { data, isLoading, error } = useQuery({
    queryKey: ['announcements', 'tracking', page],
    queryFn: () => announcementsApi.list('tracking', page),
  });
  if (isLoading) {
    return (
      <div className="flex justify-center py-16">
        <Spinner size="lg" />
      </div>
    );
  }
  if (error) return <Card className="p-6 text-sm text-red-600">{toUserMessage(error)}</Card>;
  if (!data?.results.length) return <EmptyState icon={Megaphone} title="لا تعاميم في نطاق متابعتك" />;
  const pct = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0);
  return (
    <div className="space-y-3">
      <p className="text-xs text-gray-500">
        مين شاف ومين أقر لكل تعميم في نطاقك. عنوان التعميم ونصه يظهران فقط إن كنت من مستلميه أو ناشره.
      </p>
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-xs text-gray-500">
            <tr>
              <th className="px-4 py-2 text-start font-medium">الرقم</th>
              <th className="px-4 py-2 text-start font-medium">الناشر</th>
              <th className="px-4 py-2 text-start font-medium">موجّه إلى</th>
              <th className="px-4 py-2 text-start font-medium">التاريخ</th>
              <th className="px-3 py-2 text-center font-medium">المستلمون</th>
              <th className="px-3 py-2 text-center font-medium">اطّلعوا</th>
              <th className="px-3 py-2 text-center font-medium">أقرّوا</th>
            </tr>
          </thead>
          <tbody>
            {data.results.map((a) => {
              const c = a.counts ?? { recipients: a.recipient_count, read: 0, acknowledged: 0 };
              const expanded = open === a.id;
              return (
                <Fragment key={a.id}>
                  <tr
                    data-testid="tracking-row"
                    onClick={() => setOpen(expanded ? null : a.id)}
                    className={cn('cursor-pointer border-t border-gray-100 hover:bg-gray-50', expanded && 'bg-primary-50/40')}
                  >
                    <td className="px-4 py-2">
                      <span dir="ltr" className="font-mono text-xs text-gray-700">{a.reference_number ?? '—'}</span>
                      {a.content?.title && <span className="block truncate text-xs text-gray-500">{a.content.title}</span>}
                      {a.status === 'withdrawn' && <span className="block text-xs text-red-600">مسحوب</span>}
                    </td>
                    <td className="px-4 py-2">{a.publisher.full_name}</td>
                    <td className="px-4 py-2 text-gray-700">
                      {TARGET_LABELS[a.target.type]}
                      {a.target.name ? `: ${a.target.name}` : ''}
                    </td>
                    <td className="px-4 py-2 text-xs text-gray-500">{formatDate(a.published_at ?? a.created_at)}</td>
                    <td className="px-3 py-2 text-center">{c.recipients}</td>
                    <td className="px-3 py-2 text-center">
                      {c.read} <span className="text-xs text-gray-400">({pct(c.read, c.recipients)}%)</span>
                    </td>
                    <td className="px-3 py-2 text-center">
                      {a.requires_ack ? (
                        <span className="text-emerald-700">
                          {c.acknowledged} <span className="text-xs text-gray-400">({pct(c.acknowledged, c.recipients)}%)</span>
                        </span>
                      ) : (
                        <span className="text-xs text-gray-400">لا يتطلب</span>
                      )}
                    </td>
                  </tr>
                  {expanded && (
                    <tr>
                      <td colSpan={7} className="bg-gray-50 p-3">
                        <ComplianceCard a={a} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </Card>
      {(data.next || data.previous) && (
        <div className="flex justify-center gap-3">
          <Button variant="outline" size="sm" disabled={!data.previous} onClick={() => setPage((p) => p - 1)}>
            السابق
          </Button>
          <Button variant="outline" size="sm" disabled={!data.next} onClick={() => setPage((p) => p + 1)}>
            التالي
          </Button>
        </div>
      )}
    </div>
  );
}

export function Announcements() {
  const navigate = useNavigate();
  const [tab, setTab] = useState<'received' | 'published' | 'tracking'>('received');
  const { data: targets } = useQuery({ queryKey: ['announcements', 'targets'], queryFn: announcementsApi.targets });
  const canPublish = !!targets && (targets.all || targets.institutes.length > 0 || targets.branches.length > 0);
  return (
    <>
      <div className="mx-auto max-w-5xl space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-gray-900">التعاميم</h2>
          {canPublish && (
            <Button onClick={() => navigate('/announcements/new')}>
              <Plus className="h-4 w-4" />
              تعميم جديد
            </Button>
          )}
        </div>
        <div className="flex gap-1 border-b border-gray-200">
          {(
            [
              ['received', 'الواردة إليّ'],
              ['published', 'التي أصدرتُها'],
              ...(targets?.can_track ? ([['tracking', 'متابعة التعاميم']] as const) : []),
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={cn(
                '-mb-px border-b-2 px-4 py-2 text-sm font-medium',
                tab === key ? 'border-primary-600 text-primary-700' : 'border-transparent text-gray-500 hover:text-gray-800',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {tab === 'tracking' && targets?.can_report_violations && <ViolationsReportCard />}
        {tab === 'tracking' ? <TrackingList /> : <AnnouncementList key={tab} box={tab} />}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// الإنشاء: الكتابة ← مراجعة الجمهور ← النشر
// ---------------------------------------------------------------------------

function ComposeForm() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [targetType, setTargetType] = useState<TargetType>('branch');
  const [targetId, setTargetId] = useState('');
  const [users, setUsers] = useState<string[]>([]);
  const [priority, setPriority] = useState<AnnouncementPriority>('normal');
  const [requiresAck, setRequiresAck] = useState(true);
  const [dueAt, setDueAt] = useState('');
  const [penalty, setPenalty] = useState(false);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<{ target: AudienceTarget; recipients: UserRef[] } | null>(null);
  const [busy, setBusy] = useState(false);

  const [branchIds, setBranchIds] = useState<string[] | null>(null);
  // الخادم يحدد أين يحق لي النشر حسب دوري: مدير الفرع فرعه، والإقليمي فروعه، والتنفيذي الكل.
  const { data: targets, isLoading: targetsLoading } = useQuery({ queryKey: ['announcements', 'targets'], queryFn: announcementsApi.targets });
  const allowedTypes = useMemo<TargetType[]>(() => {
    if (!targets) return [];
    const t: TargetType[] = [];
    if (targets.all) t.push('all');
    if (targets.branches.length > 1 && !targets.all) t.push('branches');
    if (targets.institutes.length) t.push('institute');
    if (targets.branches.length) t.push('branch');
    if (t.length) t.push('users');
    return t;
  }, [targets]);
  // الافتراضي: أوسع ما يحق لي.
  useEffect(() => {
    if (!targets || !allowedTypes.length) return;
    setTargetType(allowedTypes[0]);
    setTargetId(allowedTypes[0] === 'branch' && targets.branches.length === 1 ? targets.branches[0].id : '');
  }, [targets, allowedTypes]);
  const units = useMemo(
    () => ({ institute: targets?.institutes ?? [], branch: targets?.branches ?? [], department: [] as Array<{ id: string; name: string; code: string }> }),
    [targets],
  );
  const chosenBranches = branchIds ?? (targets?.branches ?? []).map((b) => b.id);

  const onPrepare = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!subject.trim()) return setError('العنوان مطلوب');
    if (targetType === 'users' && users.length === 0) return setError('اختر موظفًا واحدًا على الأقل');
    if (['department', 'branch', 'institute'].includes(targetType) && !targetId) return setError('اختر الوحدة');
    if (targetType === 'branches' && chosenBranches.length === 0) return setError('اختر فرعًا واحدًا على الأقل');
    setBusy(true);
    try {
      const target: AudienceTarget = {
        target_type: targetType,
        target_id: targetType === 'users' || targetType === 'all' || targetType === 'branches' ? null : targetId,
        user_ids: targetType === 'users' ? users : [],
        branch_ids: targetType === 'branches' ? chosenBranches : [],
      };
      const audience = await announcementsApi.previewAudience(target);
      setReview({ target, recipients: audience.recipients });
    } catch (err) {
      setError(getErrorMessage(err, 'تعذر إعداد التعميم'));
    } finally {
      setBusy(false);
    }
  };

  const onPublish = async () => {
    if (!review) return;
    setBusy(true);
    setError(null);
    try {
      // الملفات تُرفع عند النشر فقط (لا ملفات يتيمة لو رجع للتعديل)، وتُربط بالتعميم في الطلب نفسه.
      const attachmentIds: string[] = [];
      for (const f of files) attachmentIds.push((await correspondenceApi.upload(f)).id);
      const published = await announcementsApi.publish({
        ...review.target,
        priority,
        requires_ack: requiresAck,
        ack_due_at: requiresAck && dueAt ? new Date(dueAt).toISOString() : null,
        ack_penalty: requiresAck && Boolean(dueAt) && penalty,
        client_ref: crypto.randomUUID(),
        title: subject.trim(),
        body,
        attachment_ids: attachmentIds,
      });
      await queryClient.invalidateQueries({ queryKey: ['announcements'] });
      navigate(`/announcements/${published.id}`, { replace: true });
    } catch (err) {
      setError(getErrorMessage(err, 'تعذر نشر التعميم'));
    } finally {
      setBusy(false);
    }
  };

  const onCancelReview = () => setReview(null);

  if (targetsLoading) return <Spinner />;
  if (!allowedTypes.length) {
    return (
      <EmptyState
        icon={Megaphone}
        title="إصدار التعاميم لمدير الفرع والمدير الإقليمي والمدير التنفيذي"
        description="اطلب من مسؤول النظام إسناد الدور المناسب إن كان عملك يتطلب ذلك."
        className="mx-auto mt-8 max-w-lg"
      />
    );
  }

  if (review) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <h2 className="text-lg font-semibold text-gray-900">مراجعة الجمهور قبل النشر</h2>
        <Card className="space-y-3 p-6">
          <p className="flex items-center gap-2 text-sm text-gray-800">
            <Users className="h-4 w-4" />
            سيصل التعميم إلى <strong>{review.recipients.length}</strong> مستلمًا فقط، ولا يطلع عليه غيرهم. هذه القائمة معلنة
            لكل المستلمين.
          </p>
          <div className="max-h-72 overflow-y-auto rounded-lg border border-gray-200 p-3 text-sm text-gray-700">
            {review.recipients.map((u) => nameWithUnit(u)).join('، ')}
          </div>
          {files.length > 0 && (
            <p className="flex items-center gap-2 text-sm text-gray-700">
              <Paperclip className="h-4 w-4" />
              مرفقات: {files.map((f) => f.name).join('، ')}
            </p>
          )}
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onCancelReview} disabled={busy}>
              رجوع للتعديل
            </Button>
            <Button onClick={() => void onPublish()} loading={busy}>
              {busy ? 'جارٍ النشر…' : 'نشر'}
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <form onSubmit={onPrepare} className="mx-auto max-w-3xl space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-gray-900">تعميم جديد</h2>
        <PrivacyNote />
      </div>
      <Card className="space-y-4 p-6">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <Label htmlFor="target">الجمهور</Label>
            <select
              id="target"
              value={targetType}
              onChange={(e) => {
                setTargetType(e.target.value as TargetType);
                setTargetId('');
              }}
              className="h-10 w-full rounded-lg border border-gray-300 bg-white px-2 text-sm"
            >
              {allowedTypes.map((t) => (
                <option key={t} value={t}>
                  {t === 'branches' ? 'كل فروعي' : TARGET_LABELS[t]}
                </option>
              ))}
            </select>
          </div>
          {(targetType === 'department' || targetType === 'branch' || targetType === 'institute') && (
            <div>
              <Label htmlFor="unit">الوحدة</Label>
              <select
                id="unit"
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
                className="h-10 w-full rounded-lg border border-gray-300 bg-white px-2 text-sm"
              >
                <option value="">اختر…</option>
                {units[targetType].map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.code})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        {targetType === 'branches' && (
          <fieldset className="space-y-1">
            <legend className="mb-1 text-sm font-medium text-gray-700">الفروع</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {(targets?.branches ?? []).map((b) => (
                <label key={b.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="accent-primary-600"
                    checked={chosenBranches.includes(b.id)}
                    onChange={(e) =>
                      setBranchIds(e.target.checked ? [...chosenBranches, b.id] : chosenBranches.filter((x) => x !== b.id))
                    }
                  />
                  {b.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {targetType === 'users' && <RecipientPicker id="ann-users" label="الموظفون" value={users} onChange={setUsers} />}
        <p className="text-xs text-gray-500">
          يحدد الخادم المستلمين من الهيكل التنظيمي الحالي (العضويات السارية)، ويتحقق من صلاحيتك للنشر في هذا النطاق. ستراجع
          القائمة قبل النشر.
        </p>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <Label htmlFor="ann-priority">الأهمية</Label>
            <select
              id="ann-priority"
              value={priority}
              onChange={(e) => setPriority(e.target.value as AnnouncementPriority)}
              className="h-10 w-full rounded-lg border border-gray-300 bg-white px-2 text-sm"
            >
              {(Object.keys(PRIORITY_LABELS) as AnnouncementPriority[]).map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_LABELS[p]}
                </option>
              ))}
            </select>
          </div>
          <label className="mt-7 flex items-center gap-2 text-sm text-gray-700">
            <input type="checkbox" checked={requiresAck} onChange={(e) => setRequiresAck(e.target.checked)} className="accent-primary-600" />
            يتطلب تأكيد الاطلاع
          </label>
          {requiresAck && (
            <div>
              <Label htmlFor="ann-due">الموعد النهائي للإقرار</Label>
              <Input id="ann-due" type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} />
            </div>
          )}
          {requiresAck && (
            <label className="flex items-start gap-2 text-sm text-gray-700 sm:col-span-2">
              <input type="checkbox" checked={penalty} onChange={(e) => setPenalty(e.target.checked)} className="mt-1 accent-primary-600" data-testid="ann-penalty" />
              <span>
                عدم الإقرار في المهلة يترتب عليه إنذار/خصم
                <span className="block text-xs text-gray-500">
                  {dueAt ? 'بعد الموعد، اللي ما أقرّش يوصله إنذار، والمدير التنفيذي يقرر: تنبيه، إنذار، أو خصم.' : 'حدد الموعد النهائي للإقرار الأول.'}
                </span>
              </span>
            </label>
          )}
        </div>

        <div>
          <Label htmlFor="ann-subject">العنوان</Label>
          <Input id="ann-subject" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={500} />
        </div>
        <div>
          <Label htmlFor="ann-body">نص التعميم</Label>
          <textarea
            id="ann-body"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={10}
            maxLength={100_000}
            className="w-full rounded-lg border border-gray-300 p-3 text-sm leading-7 focus:border-primary-500 focus:outline-none focus:ring-2 focus:ring-primary-100"
          />
        </div>
        <FileDrop
          onFiles={(picked) => {
            if (files.length + picked.length > 20) setError('الحد الأقصى ٢٠ ملفًا');
            else setFiles([...files, ...picked]);
          }}
          testId="ann-drop"
        >
          <Label htmlFor="ann-files">مرفقات (خطاب PDF أو غيره — اختياري)</Label>
          <input
            id="ann-files"
            type="file"
            multiple
            onChange={(e) => {
              const picked = Array.from(e.target.files ?? []);
              if (files.length + picked.length > 20) setError('الحد الأقصى ٢٠ ملفًا');
              else setFiles([...files, ...picked]);
              e.target.value = '';
            }}
            className="block w-full text-sm text-gray-700 file:me-3 file:rounded-md file:border-0 file:bg-primary-50 file:px-3 file:py-1.5 file:text-primary-700"
          />
          {files.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-2" data-testid="ann-files-list">
              {files.map((f, i) => (
                <li key={`${f.name}-${i}`} className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1 text-xs text-gray-700">
                  <Paperclip className="h-3.5 w-3.5" />
                  {f.name}
                  <button
                    type="button"
                    aria-label={`إزالة ${f.name}`}
                    onClick={() => setFiles(files.filter((_, j) => j !== i))}
                    className="rounded p-0.5 text-gray-500 hover:bg-gray-200 hover:text-gray-800"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </FileDrop>
      </Card>
      {error && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      <div className="flex justify-end">
        <Button type="submit" loading={busy}>
          متابعة لمراجعة الجمهور
        </Button>
      </div>
    </form>
  );
}

export function ComposeAnnouncement() {
  return (
    <ComposeForm />
  );
}

// ---------------------------------------------------------------------------
// التفاصيل: المحتوى، الإقرار الموقّع، الالتزام والتذكير
// ---------------------------------------------------------------------------

type ComplianceFilter = 'all' | 'delivered' | 'read' | 'acknowledged' | 'overdue';

const FILTER_LABEL: Record<ComplianceFilter, string> = {
  all: 'كل المستلمين',
  delivered: 'استلموا',
  read: 'اطّلعوا',
  acknowledged: 'أقرّوا',
  overdue: 'متأخرون',
};

function matchesFilter(r: ComplianceRow, f: ComplianceFilter): boolean {
  if (f === 'delivered') return Boolean(r.delivered_at);
  if (f === 'read') return Boolean(r.read_at);
  if (f === 'acknowledged') return Boolean(r.acknowledged_at);
  if (f === 'overdue') return r.overdue;
  return true;
}

/** فرع الموظف (وإلا معهده) — لفلتر «الفرع» في تقرير الالتزام. */
function placeOf(u: ComplianceRow['user']): string {
  const x = u as { branch?: string | null; institute?: string | null; primary_membership?: { branch?: string | null; institute?: string | null } | null };
  const m = x.primary_membership;
  return x.branch ?? m?.branch ?? x.institute ?? m?.institute ?? 'بلا فرع';
}

/** «المخالفون» (2026-12-31): على تعميم بإنذار/خصم، اللي ما أقرّوش في المهلة — والمدير التنفيذي يقرر
 * لواحد أو أكتر مرة واحدة: معذور، تنبيه، إنذار، أو خصم بالأيام. النظام بيسجّل القرار بس. */
function Violations({ a, data }: { a: Announcement; data: Compliance }) {
  const queryClient = useQueryClient();
  const rows = data.rows.filter((r) => r.violation);
  const [picked, setPicked] = useState<string[]>([]);
  const [decision, setDecision] = useState<ViolationDecision>('warning');
  const [days, setDays] = useState('1');
  const decide = useMutation({
    mutationFn: () => announcementsApi.decide(a.id, {
      user_ids: picked, decision, days: decision === 'deduction' ? Number(days) : null,
    }),
    onSuccess: (c) => {
      setPicked([]);
      queryClient.setQueryData(['announcements', 'compliance', a.id], c);
    },
  });
  if (!rows.length) {
    return (
      <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900" data-testid="violations-note">
        عدم الإقرار في المهلة يترتب عليه إنذار/خصم — اللي ما يقرّش لحد الموعد يظهر هنا، والمدير التنفيذي يقرر.
      </p>
    );
  }
  const all = picked.length === rows.length;
  return (
    <section className="space-y-2 rounded-xl border border-red-200 bg-red-50/40 p-3" data-testid="violations">
      <h3 className="text-sm font-semibold text-red-900">
        المخالفون — ما أقرّوش في المهلة ({rows.length}{data.undecided ? `، ${data.undecided} بلا قرار` : ''})
      </h3>
      {data.can_decide && (
        <label className="flex items-center gap-2 text-xs text-gray-700">
          <input type="checkbox" className="accent-primary-600" checked={all}
            onChange={() => setPicked(all ? [] : rows.map((r) => r.user.id))} data-testid="violations-all" />
          تحديد الكل
        </label>
      )}
      <ul className="divide-y divide-red-100 rounded-lg bg-white">
        {rows.map((r) => {
          const v = r.violation!;
          return (
            <li key={r.user.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm" data-testid="violation-row" data-name={r.user.full_name}>
              {data.can_decide && (
                <input type="checkbox" className="accent-primary-600" aria-label={`تحديد ${r.user.full_name}`}
                  checked={picked.includes(r.user.id)}
                  onChange={(e) => setPicked((xs) => (e.target.checked ? [...xs, r.user.id] : xs.filter((x) => x !== r.user.id)))} />
              )}
              <span className="font-medium text-gray-900">{r.user.full_name}</span>
              <span className="text-xs text-gray-500">{unitLabel(r.user) || ''}</span>
              <span className={cn('rounded-full px-2 py-0.5 text-xs', v.state === 'late_ack' ? 'bg-amber-50 text-amber-800' : 'bg-red-50 text-red-700')}>
                {v.state_label}
              </span>
              <span className="ms-auto text-xs" data-testid="violation-decision">
                {v.decision ? (
                  <span className={v.decision === 'excused' ? 'text-gray-600' : 'font-medium text-red-800'}>
                    {v.decision_label}{v.decision === 'deduction' && v.decision_days ? ` ${v.decision_days} ${v.decision_days === 1 ? 'يوم' : 'أيام'}` : ''}
                    <span className="font-normal text-gray-500"> — {v.decided_by}، {formatDate(v.decided_at)}</span>
                  </span>
                ) : (
                  <span className="text-gray-400">بانتظار قرار المدير التنفيذي</span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      {data.can_decide && (
        <div className="flex flex-wrap items-end gap-2">
          <select aria-label="القرار" value={decision} onChange={(e) => setDecision(e.target.value as ViolationDecision)}
            className="h-9 rounded-lg border border-gray-300 bg-white px-2 text-sm" data-testid="violation-choice">
            {(data.decisions ?? []).map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
          </select>
          {decision === 'deduction' && (
            <label className="flex items-center gap-1.5 text-sm text-gray-700">
              <Input aria-label="أيام الخصم" className="w-16 text-center" dir="ltr" inputMode="numeric" value={days}
                onChange={(e) => setDays(e.target.value)} data-testid="violation-days" />
              يوم
            </label>
          )}
          <Button size="sm" disabled={!picked.length} loading={decide.isPending} onClick={() => decide.mutate()} data-testid="violation-apply">
            تطبيق على المحددين ({picked.length})
          </Button>
          {decide.isError && <p className="w-full text-sm text-red-600">{toUserMessage(decide.error, 'تعذر تسجيل القرار')}</p>}
        </div>
      )}
    </section>
  );
}

/** جدول الالتزام نفسه — على الشاشة بسكرول، وفي الطباعة كله. */
function ComplianceTable({ rows }: { rows: ComplianceRow[] }) {
  return (
    <table className="w-full text-sm">
      <thead className="sticky top-0 bg-white text-xs text-gray-500 print:static">
        <tr>
          <th className="py-2 text-start font-medium">الموظف</th>
          <th className="py-2 text-start font-medium">الفرع</th>
          <th className="py-2 text-start font-medium">الاستلام</th>
          <th className="py-2 text-start font-medium">الاطلاع</th>
          <th className="py-2 text-start font-medium">الإقرار</th>
          <th className="py-2 text-start font-medium">التذكيرات</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.user.id} className={cn('border-t border-gray-100', r.overdue && 'bg-red-50/50')} data-testid="compliance-row">
            <td className="py-2">{r.user.full_name}</td>
            <td className="py-2 text-xs text-gray-600">{unitLabel(r.user) || '—'}</td>
            <td className="py-2 text-xs text-gray-600">{formatDate(r.delivered_at)}</td>
            <td className="py-2 text-xs text-gray-600">{formatDate(r.read_at)}</td>
            <td className={cn('py-2 text-xs', r.acknowledged_at ? 'text-emerald-700' : r.overdue ? 'text-red-600' : 'text-gray-400')}>
              {r.acknowledged_at ? formatDate(r.acknowledged_at) : r.overdue ? 'متأخر' : '—'}
            </td>
            <td className="py-2 text-xs text-gray-600">{r.reminder_count}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ComplianceCard({ a }: { a: Announcement }) {
  const queryClient = useQueryClient();
  const { data } = useQuery({ queryKey: ['announcements', 'compliance', a.id], queryFn: () => announcementsApi.compliance(a.id) });
  const [message, setMessage] = useState<string | null>(null);
  const [filter, setFilter] = useState<ComplianceFilter>('all');
  const [branch, setBranch] = useState('');
  const [printing, setPrinting] = useState(false);
  const remind = useMutation({
    mutationFn: () => announcementsApi.remind(a.id),
    onSuccess: (r) => {
      setMessage(`أُرسل تذكير إلى ${r.reminded} مستلم.`);
      void queryClient.invalidateQueries({ queryKey: ['announcements', 'compliance', a.id] });
    },
    onError: (err) => setMessage(toUserMessage(err, 'تعذر إرسال التذكير')),
  });
  const newMembers = useQuery({
    queryKey: ['announcements', 'new-members', a.id],
    queryFn: () => announcementsApi.newMembers(a.id),
    enabled: a.status === 'published',
  });
  const addNew = useMutation({
    mutationFn: () => announcementsApi.addNewMembers(a.id),
    onSuccess: (r) => {
      setMessage(`وصل التعميم إلى ${r.added} موظف جديد.`);
      void queryClient.invalidateQueries({ queryKey: ['announcements'] });
    },
    onError: (err) => setMessage(toUserMessage(err, 'تعذر إضافة الموظفين الجدد')),
  });
  // الطباعة: ورقة لوحدها فيها الجدول المفلتر كله (من غير سكرول ولا محتوى التعميم)، وبعدها تختفي.
  useEffect(() => {
    if (!printing) return;
    const title = `تقرير الالتزام — ${FILTER_LABEL[filter]}${branch ? ` — ${branch}` : ''}${a.reference_number ? ` — ${a.reference_number}` : ''}`;
    const before = document.title;
    document.body.classList.add('print-one');
    document.title = title;
    const done = () => {
      document.body.classList.remove('print-one');
      document.title = before;
      setPrinting(false);
    };
    const t = window.setTimeout(() => {
      window.print();
      done();
    }, 50);
    return () => window.clearTimeout(t);
  }, [printing, filter, branch, a.reference_number]);
  const missing = newMembers.data?.can_add ? newMembers.data.users : [];
  if (!data) return null;
  // الفرع الأول، والأرقام في المربعات بتتحسب له؛ وبعدين فلتر الحالة.
  const branches = [...new Map(data.rows.map((r) => [placeOf(r.user), 0])).keys()].sort((x, y) => x.localeCompare(y, 'ar'));
  const inBranch = branch ? data.rows.filter((r) => placeOf(r.user) === branch) : data.rows;
  const counts = {
    all: inBranch.length,
    delivered: inBranch.filter((r) => matchesFilter(r, 'delivered')).length,
    read: inBranch.filter((r) => matchesFilter(r, 'read')).length,
    acknowledged: inBranch.filter((r) => matchesFilter(r, 'acknowledged')).length,
    overdue: inBranch.filter((r) => matchesFilter(r, 'overdue')).length,
  };
  const rows = inBranch.filter((r) => matchesFilter(r, filter));
  const stat = (key: ComplianceFilter, value: number, tone = 'text-gray-900') => (
    <button
      type="button"
      aria-pressed={filter === key}
      onClick={() => setFilter(filter === key ? 'all' : key)}
      title={filter === key ? 'اضغط تاني لعرض الكل' : `عرض ${FILTER_LABEL[key]} بس`}
      className={cn(
        'rounded-lg p-3 text-center ring-1 transition-colors',
        filter === key ? 'bg-primary-50 ring-primary-500' : 'bg-gray-50 ring-transparent hover:bg-gray-100',
      )}
      data-testid={`compliance-filter-${key}`}
    >
      <div className={cn('text-xl font-semibold', tone)}>{value}</div>
      <div className="text-xs text-gray-500">{key === 'all' ? 'المستلمون' : FILTER_LABEL[key]}</div>
    </button>
  );
  return (
    <Card className="space-y-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-gray-900">تقرير الالتزام</h3>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={!rows.length} onClick={() => setPrinting(true)} title="من نافذة الطباعة اختر «حفظ كـ PDF»" data-testid="compliance-pdf">
            <FileDown className="h-4 w-4" />
            حفظ PDF
          </Button>
          {a.requires_ack && a.status === 'published' && (
            <Button variant="outline" size="sm" loading={remind.isPending} onClick={() => remind.mutate()}>
              <BellRing className="h-4 w-4" />
              تذكير من لم يقر
            </Button>
          )}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {stat('all', counts.all)}
        {stat('delivered', counts.delivered)}
        {stat('read', counts.read)}
        {stat('acknowledged', counts.acknowledged, 'text-emerald-700')}
        {stat('overdue', counts.overdue, counts.overdue ? 'text-red-600' : 'text-gray-900')}
      </div>
      {missing.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3" data-testid="announcement-new-members">
          <div className="text-sm text-amber-900">
            <span className="font-medium">{missing.length} موظف انضموا للنطاق بعد النشر ولم يصلهم التعميم: </span>
            <span className="text-amber-800">
              {missing.slice(0, 5).map((u) => u.full_name).join('، ')}
              {missing.length > 5 && ` و${missing.length - 5} آخرون`}
            </span>
          </div>
          <Button size="sm" loading={addNew.isPending} onClick={() => addNew.mutate()}>
            إرساله لهم
          </Button>
        </div>
      )}
      {message && <p className="text-sm text-gray-700">{message}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-600">
        <div className="flex flex-wrap items-center gap-2">
          {branches.length > 1 && (
            <select
              aria-label="الفرع"
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              className="rounded-lg border border-gray-300 bg-white px-2 py-1 text-xs text-gray-700"
              data-testid="compliance-branch"
            >
              <option value="">كل الفروع ({branches.length})</option>
              {branches.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          )}
          <span data-testid="compliance-shown">
            {branch && `${branch} — `}
            {filter === 'all' ? `كل المستلمين: ${inBranch.length}` : `${FILTER_LABEL[filter]}: ${rows.length} من ${inBranch.length}`}
          </span>
        </div>
        {(filter !== 'all' || branch) && (
          <button
            type="button"
            className="font-medium text-primary-700 hover:underline"
            onClick={() => {
              setFilter('all');
              setBranch('');
            }}
          >
            عرض الكل
          </button>
        )}
      </div>
      <div className="max-h-96 overflow-y-auto">
        {rows.length ? <ComplianceTable rows={rows} /> : <p className="py-6 text-center text-sm text-gray-400">مفيش حد هنا.</p>}
      </div>
      {data.penalty && <Violations a={a} data={data} />}
      <p className="text-xs text-gray-500">بيانات وصفية فقط — التقرير لا يكشف محتوى التعميم لمن ليس من مستلميه.</p>
      {printing &&
        createPortal(
          <div className="print-sheet space-y-3 p-2 text-gray-900" dir="rtl" data-testid="compliance-print">
            <h1 className="text-lg font-semibold">
              تقرير الالتزام — {FILTER_LABEL[filter]}
              {branch && ` — ${branch}`}
            </h1>
            <p className="text-xs text-gray-600">
              {a.reference_number && <>التعميم رقم {a.reference_number} · </>}
              {a.published_at && <>نُشر {formatDate(a.published_at)} · </>}
              {branch ? `${branch}: ` : ''}المستلمون {counts.all} · أقرّوا {counts.acknowledged} · متأخرون {counts.overdue} · طُبع {formatDate(new Date().toISOString())}
            </p>
            <p className="text-sm font-medium">
              {FILTER_LABEL[filter]}: {rows.length}
            </p>
            <ComplianceTable rows={rows} />
          </div>,
          document.body,
        )}
    </Card>
  );
}

function FileChip({ meta }: { meta: AttachmentMeta }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      data-testid="ann-file"
      onClick={async () => {
        setBusy(true);
        try {
          await downloadAttachment(meta);
        } finally {
          setBusy(false);
        }
      }}
      className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-2.5 py-1 text-xs text-gray-700 hover:bg-gray-50"
    >
      {busy ? <Spinner size="sm" /> : <Download className="h-3.5 w-3.5" />}
      {meta.name}
    </button>
  );
}

function Detail({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const { data: a, isLoading, error } = useQuery({ queryKey: ['announcements', 'detail', id], queryFn: () => announcementsApi.get(id) });
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (a?.content && a.mine && !a.mine.read_at) {
      void announcementsApi.markRead(a.id).then(() => queryClient.invalidateQueries({ queryKey: ['announcements'] }));
    }
  }, [a, queryClient]);

  const ack = useMutation({
    mutationFn: () => announcementsApi.ack(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['announcements'] }),
    onError: (err) => setActionError(getErrorMessage(err, 'تعذر تسجيل الإقرار')),
  });
  const withdraw = useMutation({
    mutationFn: () => announcementsApi.withdraw(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['announcements'] }),
  });

  if (isLoading) {
    return (
      <div className="flex justify-center py-16">
        <Spinner size="lg" />
      </div>
    );
  }
  if (error || !a) {
    return (
      <Card className="mx-auto mt-10 max-w-md p-8 text-center text-sm text-gray-600">
        {toUserMessage(error, 'لا تملك صلاحية الاطلاع على هذا التعميم')}
      </Card>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <Card className="space-y-4 p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-xl font-semibold text-gray-900">
              {a.content?.title ?? 'تعميم مسحوب'}
            </h2>
            <p className="text-xs text-gray-500">
              <span dir="ltr" className="font-mono">{a.reference_number ?? 'غير منشور'}</span> — من {a.publisher.full_name} —{' '}
              {TARGET_LABELS[a.target.type]}
              {a.target.name ? `: ${a.target.name}` : ''} ({a.recipient_count} مستلم) — {formatDate(a.published_at)}
            </p>
            {a.requires_ack && (
              <p className="text-xs text-gray-600">
                يتطلب تأكيد الاطلاع{a.ack_due_at ? ` قبل ${formatDate(a.ack_due_at)}` : ''}
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {a.status === 'published' && a.content && (
              <Link
                to={`/reminders?new=1&from=announcement&id=${a.id}`}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-gray-300 px-3 text-sm text-gray-700 hover:bg-gray-50"
                title={a.is_publisher ? 'تنبيه قبل الموعد يصل لكل مستلمي التعميم' : 'تنبيه لك قبل الموعد'}
                data-testid="reminder-from-announcement"
              >
                <AlarmClock className="h-4 w-4 text-violet-600" />
                تذكير بموعد
              </Link>
            )}
            {a.is_publisher && a.status === 'published' && (
              <Button variant="outline" size="sm" loading={withdraw.isPending} onClick={() => withdraw.mutate()}>
                سحب التعميم
              </Button>
            )}
          </div>
        </div>
        {a.status === 'withdrawn' && (
          <p className="rounded-lg bg-gray-100 p-3 text-sm text-gray-700">
            سُحب هذا التعميم في {formatDate(a.withdrawn_at)}، ولم يعد محتواه ظاهرًا للمستلمين.
          </p>
        )}

        {a.content && (a.content.body || !a.attachments.length) && (
          <div className="whitespace-pre-wrap break-words text-sm leading-7 text-gray-800">{a.content.body || '—'}</div>
        )}
        {a.attachments.length > 0 && (
          <div className="space-y-2" data-testid="ann-attachments">
            <p className="flex items-center gap-1.5 text-xs font-medium text-gray-600">
              <Paperclip className="h-3.5 w-3.5" />
              المرفقات
            </p>
            <div className="flex flex-wrap gap-2">
              {a.attachments.map((f) => (
                <FileChip key={f.id} meta={f} />
              ))}
            </div>
          </div>
        )}

        {a.mine && !a.mine.observer && a.requires_ack && a.status === 'published' && (
          <div className="rounded-lg border border-gray-200 p-4">
            {a.mine.acknowledged_at ? (
              <p className="flex items-center gap-2 text-sm text-emerald-700">
                <CheckCircle2 className="h-4 w-4" />
                أقررتَ بالاطلاع في {formatDate(a.mine.acknowledged_at)}.
              </p>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-gray-700">
                  يُسجَّل إقرارك مع وقته ونسخة التعميم التي اطلعت عليها (دليل داخل النظام، لا توقيع نظامي قانوني).
                </p>
                <Button onClick={() => ack.mutate()} loading={ack.isPending}>
                  أقر بالاطلاع
                </Button>
              </div>
            )}
          </div>
        )}
        {actionError && <p className="text-sm text-red-600">{actionError}</p>}
        <PrivacyNote />
      </Card>
      {a.can_track && a.status !== 'draft' && <ComplianceCard a={a} />}
    </div>
  );
}

export function AnnouncementDetail() {
  const { id } = useParams<{ id: string }>();
  return id ? <Detail key={id} id={id} /> : null;
}

export const AnnouncementsPages = { Announcements, Compose: ComposeAnnouncement, Detail: AnnouncementDetail };
