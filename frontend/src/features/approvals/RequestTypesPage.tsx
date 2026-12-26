import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff, FileSignature, Pencil, Plus, Trash2 } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { Button, Card, EmptyState, Input, Label, Spinner } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { RecipientPicker } from '../correspondence/components';
import { useAuth } from '../auth/AuthContext';
import { BranchAuditSettingsCard } from '../branch-audits/pages';
import { TaskOrderSettingsCard } from '../task-orders/pages';
import { approvalsApi, ROLE_OPTIONS, ROLE_SCOPE, SCOPE_OPTIONS, type FilerRole, type SelectorScope, type WorkflowTemplate } from './api';

/** role = USER_PICK: موظف محدد بالاسم بدل الدور. */
const USER_PICK = '__user';

interface DraftStep {
  role: string;
  scope: SelectorScope;
  userIds: string[];
}

const NEW_STEP = (role = 'branch_manager', scope: SelectorScope = 'sender_branch'): DraftStep => ({ role, scope, userIds: [] });

const roleLabel = (code: string) => ROLE_OPTIONS.find((r) => r.code === code)?.label ?? code;
const scopeLabel = (code: string) => SCOPE_OPTIONS.find((s) => s.code === code)?.label ?? code;

/** خطوات النوع المحفوظ في صيغة النموذج (للتعديل). */
function toDraft(t: WorkflowTemplate): DraftStep[] {
  return t.steps.map((s) => {
    const sel = s.approver_selectors[0] ?? {};
    return sel.user
      ? { role: USER_PICK, scope: 'sender_branch' as SelectorScope, userIds: [sel.user] }
      : {
          role: sel.role ?? 'branch_manager',
          // نوع قديم بنطاق لا يناسب الدور (مثل «مدير الفرع — مركزي»): يُصحَّح هنا.
          scope: ROLE_SCOPE[sel.role ?? ''] ?? (sel.scope as SelectorScope) ?? 'sender_branch',
          userIds: [],
        };
  });
}

function describe(t: WorkflowTemplate): string {
  return t.steps
    .map((s) => s.approver_selectors.map((sel) => (sel.role ? roleLabel(sel.role) : sel.name ?? 'موظف محدد')).join(' أو '))
    .join(' ← ');
}

/** «مطّلعون على كل الطلبات» (مثل المدير التنفيذي): كل طلب يُرفع يضيفهم نسخة للعلم، إلا من له دور فيه. */
function ObserversCard() {
  const queryClient = useQueryClient();
  const { data } = useQuery({ queryKey: ['approvals', 'observers'], queryFn: approvalsApi.observers });
  const [ids, setIds] = useState<string[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const current = (data?.items ?? []).map((u) => u.id);
  const value = ids ?? current;
  const dirty = ids !== null && (ids.length !== current.length || ids.some((x, i) => x !== current[i]));
  const save = useMutation({
    mutationFn: () => approvalsApi.setObservers(value),
    onSuccess: (r) => {
      queryClient.setQueryData(['approvals', 'observers'], r);
      void queryClient.invalidateQueries({ queryKey: ['approvals', 'request-types'] });
      setIds(null);
      setMessage('حُفظ — يسري على الطلبات التي تُرفع من الآن.');
    },
    onError: (err) => setMessage(toUserMessage(err, 'تعذر الحفظ')),
  });
  if (!data) return null;
  return (
    <Card className="space-y-2 p-5" data-testid="observers-card">
      <h3 className="text-sm font-semibold text-gray-900">مطّلعون على كل الطلبات</h3>
      <p className="text-xs text-gray-500">
        مثل المدير التنفيذي: كل طلب يُرفع — من أي نوع، وطلب الاعتماد على خطاب — يصلهم نسخة للعلم ويُبلَّغون بنتيجته. لا
        يعتمدون ولا يرفضون. من كان معتمدًا في الطلب أو مقدّمه أو منفّذه لا يُضاف للعلم (يصله بدوره).
      </p>
      {data.can_edit ? (
        <>
          <div className="md:w-2/3">
            <RecipientPicker id="rt-observers" label="المطّلعون" value={value} onChange={(v) => { setIds(v); setMessage(null); }} />
          </div>
          <div className="flex items-center justify-end gap-2">
            {message && <span className="text-xs text-emerald-700" data-testid="observers-msg">{message}</span>}
            <Button size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()} data-testid="observers-save">
              حفظ
            </Button>
          </div>
        </>
      ) : (
        <p className="text-sm text-gray-800">
          {data.items.length ? data.items.map((u) => u.full_name).join('، ') : 'لا أحد'}
          <span className="block text-xs text-gray-500">تعديل القائمة لمدير النظام المركزي.</span>
        </p>
      )}
    </Card>
  );
}

/** أنواع الطلبات بتوقيع (صرف، إجازة…): يحدد المسؤول مرة واحدة من يوقّع كل نوع وبأي ترتيب. */
/** «من يقدّمه»: الكل، أو أصحاب أدوار بعينها. */
const FILER_OPTIONS: Array<{ key: string; roles: FilerRole[]; label: string }> = [
  { key: 'all', roles: [], label: 'كل الموظفين' },
  { key: 'bm', roles: ['branch_manager'], label: 'مديرو الفروع' },
  { key: 'rm', roles: ['regional_manager'], label: 'المدير الإقليمي' },
  { key: 'bm-rm', roles: ['branch_manager', 'regional_manager'], label: 'مديرو الفروع والإقليمي' },
];
const filerKey = (roles: FilerRole[] | undefined) =>
  FILER_OPTIONS.find((o) => o.roles.length === (roles ?? []).length && o.roles.every((r) => (roles ?? []).includes(r)))?.key ?? 'all';

/** «أنواع الطلبات» لمدير النظام بس (قرار المستخدم 2026-12-26) — والخادم بيرفض لغيره. */
export function RequestTypesPage() {
  const { user } = useAuth();
  if (!user?.can_define_types) {
    return <EmptyState icon={FileSignature} title="أنواع الطلبات لمدير النظام فقط" description="تعريف الأنواع ومين يوقّع عليها من صلاحية مدير النظام." />;
  }
  return <RequestTypesEditor />;
}

function RequestTypesEditor() {
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ['approvals', 'signable-types'], queryFn: approvalsApi.signableTypes });
  const [name, setName] = useState('');
  const [steps, setSteps] = useState<DraftStep[]>([NEW_STEP()]);
  const [error, setError] = useState<string | null>(null);
  /** «بعد الاعتماد يُنفّذه»: موظف واحد (مثل المحاسب) أو لا أحد. */
  const [executor, setExecutor] = useState<string[]>([]);
  /** «يقبل طلبات موقّعة مسبقًا» (يحتاج منفّذًا). */
  const [allowPresigned, setAllowPresigned] = useState(false);
  /** «بعد التنفيذ يدققه»: موظف واحد أو لا أحد (يحتاج منفّذًا). */
  const [auditor, setAuditor] = useState<string[]>([]);
  /** «مهلة التدقيق» بالساعات ('' = بلا مهلة). */
  const [auditHours, setAuditHours] = useState('');
  const [filer, setFiler] = useState('all');
  /** النوع الجاري تعديله (null = نوع جديد). */
  const [editing, setEditing] = useState<WorkflowTemplate | null>(null);
  const reset = () => {
    setName('');
    setSteps([NEW_STEP()]);
    setExecutor([]);
    setAllowPresigned(false);
    setAuditor([]);
    setAuditHours('');
    setFiler('all');
    setError(null);
    setEditing(null);
  };
  const startEdit = (t: WorkflowTemplate) => {
    setEditing(t);
    setName(t.name);
    setSteps(toDraft(t));
    setExecutor(t.executor ? [t.executor.id] : []);
    setAllowPresigned(!!t.allow_presigned);
    setAuditor(t.auditor ? [t.auditor.id] : []);
    setAuditHours(t.audit_hours ? String(t.audit_hours) : '');
    setFiler(filerKey(t.filer_roles));
    setError(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['approvals', 'signable-types'] });
    void queryClient.invalidateQueries({ queryKey: ['approvals', 'request-types'] });
  };
  const create = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(),
        steps: steps.map((s) => ({
          type: 'any' as const,
          approver_selectors:
            s.role === USER_PICK ? s.userIds.map((id) => ({ user: id })) : [{ role: s.role, scope: ROLE_SCOPE[s.role] ?? s.scope }],
        })),
        executor_id: executor[0] ?? null,
        allow_presigned: allowPresigned && executor.length > 0,
        auditor_id: executor.length > 0 ? auditor[0] ?? null : null,
        audit_hours: executor.length > 0 && auditor.length > 0 && Number(auditHours) > 0 ? Math.round(Number(auditHours)) : null,
        filer_roles: FILER_OPTIONS.find((o) => o.key === filer)?.roles ?? [],
      };
      return editing ? approvalsApi.updateType(editing.id, body) : approvalsApi.createType({ ...body, signable: true });
    },
    onSuccess: () => {
      reset();
      refresh();
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر الحفظ')),
  });
  const visibility = useMutation({
    mutationFn: ({ id, visible }: { id: string; visible: boolean }) => approvalsApi.setTypeVisible(id, visible),
    onSuccess: refresh,
  });
  const [search, setSearch] = useState('');
  const q = search.trim();
  const setStep = (i: number, patch: Partial<DraftStep>) => setSteps((all) => all.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-gray-900">أنواع الطلبات بتوقيع</h2>
        <p className="text-sm text-gray-500">
          مثل طلب الصرف أو الإجازة: الموظف يرفع ملف الطلب من «الموافقات ← طلب جديد»، ويمر على المعتمدين بالترتيب، وكل
          معتمد يوقّع على الملف.
        </p>
      </div>

      <Card className={editing ? 'space-y-3 border-primary-300 p-5' : 'space-y-3 p-5'} data-testid="new-request-type">
        <h3 className="text-sm font-semibold text-gray-900">{editing ? `تعديل «${editing.name}»` : 'نوع جديد'}</h3>
        {editing && (
          <p className="text-xs text-gray-500">الطلبات المقدّمة من قبل تكمل بخطواتها كما هي؛ التعديل يسري على الطلبات الجديدة.</p>
        )}
        <div className="md:w-1/2">
          <Label htmlFor="rt-name">اسم النوع</Label>
          <Input id="rt-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="طلب صرف" />
        </div>
        <div className="md:w-1/2">
          <Label htmlFor="rt-filer">من يقدّمه</Label>
          <select id="rt-filer" value={filer} onChange={(e) => setFiler(e.target.value)} className="h-10 w-full rounded-lg border border-gray-300 bg-white px-2 text-sm">
            {FILER_OPTIONS.map((o) => (
              <option key={o.key} value={o.key}>
                {o.label}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-gray-500">يظهر النوع في «طلب جديد» لهؤلاء فقط.</p>
        </div>
        <div className="space-y-2">
          {steps.map((s, i) => (
            <div key={i} className="flex flex-wrap items-end gap-2 rounded-lg bg-gray-50 p-3">
              <span className="w-20 pb-2 text-sm font-medium text-gray-700">التوقيع {i + 1}</span>
              <div>
                <Label htmlFor={`rt-role-${i}`}>من يوقّع</Label>
                <select id={`rt-role-${i}`} value={s.role} onChange={(e) => setStep(i, { role: e.target.value, ...(ROLE_SCOPE[e.target.value] ? { scope: ROLE_SCOPE[e.target.value] } : {}) })} className="h-10 rounded-lg border border-gray-300 bg-white px-2 text-sm">
                  {ROLE_OPTIONS.map((r) => (
                    <option key={r.code} value={r.code}>
                      {r.label}
                    </option>
                  ))}
                  <option value={USER_PICK}>موظف محدد…</option>
                </select>
              </div>
              {s.role === USER_PICK ? (
                <div className="min-w-[16rem] flex-1">
                  <RecipientPicker
                    id={`rt-user-${i}`}
                    label="الموظف"
                    value={s.userIds}
                    onChange={(ids) => setStep(i, { userIds: ids.slice(-1) })}
                  />
                </div>
              ) : ROLE_SCOPE[s.role] ? (
                <div className="pb-2 text-sm text-gray-600" data-testid={`rt-scope-fixed-${i}`}>
                  {scopeLabel(ROLE_SCOPE[s.role])}
                </div>
              ) : (
              <div>
                <Label htmlFor={`rt-scope-${i}`}>النطاق</Label>
                <select id={`rt-scope-${i}`} value={s.scope} onChange={(e) => setStep(i, { scope: e.target.value as SelectorScope })} className="h-10 rounded-lg border border-gray-300 bg-white px-2 text-sm">
                  {SCOPE_OPTIONS.map((o) => (
                    <option key={o.code} value={o.code}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
              )}
              {steps.length > 1 && (
                <Button size="sm" variant="ghost" aria-label="حذف الخطوة" onClick={() => setSteps((all) => all.filter((_, j) => j !== i))}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </div>
          ))}
          {steps.length < 5 && (
            <Button size="sm" variant="outline" onClick={() => setSteps((all) => [...all, NEW_STEP('executive', 'central')])}>
              <Plus className="h-4 w-4" />
              إضافة توقيع
            </Button>
          )}
        </div>
        <p className="text-xs text-gray-500">
          المدير التنفيذي ومدير النظام دورهما على مستوى النظام كله؛ مدير الفرع والإقليمي «في فرع مقدّم الطلب». الدور يرسل
          الطلب لكل من يحمله؛ لشخص واحد بعينه اختر «موظف محدد».
        </p>
        <div className="space-y-1 rounded-lg border border-dashed border-violet-200 bg-violet-50/40 p-3" data-testid="rt-executor">
          <div className="md:w-1/2">
            <RecipientPicker
              id="rt-executor"
              label="بعد الاعتماد يُنفّذه (اختياري)"
              value={executor}
              onChange={(ids) => setExecutor(ids.slice(-1))}
            />
          </div>
          <p className="text-xs text-gray-500">
            مثل المحاسب في طلب الصرف: بعد آخر توقيع يصله الطلب الموقّع في «بانتظار التنفيذ»، ويعلّمه «تم التنفيذ» (بإيصال
            اختياري) فيُبلَّغ مقدّم الطلب والمعتمدون. لا يرى الطلب قبل اعتماده.
          </p>
          <label className="mt-2 flex items-start gap-2 text-sm text-gray-800">
            <input
              type="checkbox"
              className="mt-1 h-4 w-4"
              checked={allowPresigned && executor.length > 0}
              disabled={!executor.length}
              onChange={(e) => setAllowPresigned(e.target.checked)}
              data-testid="rt-allow-presigned"
            />
            <span>
              يقبل طلبات موقّعة مسبقًا
              <span className="block text-xs text-gray-500">
                مقدّم الطلب يرفع ملفًا موقّعًا ورقيًا ويختار من وقّعه من معتمدي النوع، فيذهب للمنفّذ مباشرة بلا خطوات. يُبلَّغ الموقّع
                المذكور ويستطيع أن يرد «لم أوقّعه» فيتوقف الطلب.{!executor.length && ' (يحتاج منفّذًا.)'}
              </span>
            </span>
          </label>
          <div className="mt-3 border-t border-violet-100 pt-3" data-testid="rt-auditor">
            <div className="md:w-1/2">
              <RecipientPicker
                id="rt-auditor"
                label="بعد التنفيذ يدققه (اختياري)"
                value={executor.length ? auditor : []}
                onChange={(ids) => setAuditor(ids.slice(-1))}
              />
            </div>
            <p className="text-xs text-gray-500">
              أول ما يضغط المنفّذ «تم التنفيذ» يصل الطلب للمدقق بالملف والإيصال. «سليم» يقفله، و«ملاحظة تدقيق» تعيده للمنفّذ
              ليصحّح ويرد، ثم يعود للمدقق.{!executor.length && ' (يحتاج منفّذًا.)'}
            </p>
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <div className="w-40">
                <Label htmlFor="rt-audit-hours">مهلة التدقيق (ساعات)</Label>
                <Input
                  id="rt-audit-hours"
                  type="number"
                  min={1}
                  max={720}
                  inputMode="numeric"
                  value={auditHours}
                  disabled={!executor.length || !auditor.length}
                  onChange={(e) => setAuditHours(e.target.value)}
                  placeholder="بلا مهلة"
                />
              </div>
              <p className="flex-1 pb-2 text-xs text-gray-500">
                مثل 24: إن لم يدقق المدقق خلالها يُغلق الطلب «تدقيق تلقائي» ولا يدققه بعدها، ويُذكَّر قبل انتهائها بـ4 ساعات.
                تبدأ من وصول الطلب إليه، وتتوقف أثناء «ملاحظة تدقيق» ثم تبدأ من جديد حين يعيده المنفّذ.
                <span data-testid="rt-audit-hours-workdays"> ساعات عمل: الجمعة والإجازات الرسمية (المسجلة في إعدادات «متابعة الفروع») ما تتحسبش.</span>
              </p>
            </div>
          </div>
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end gap-2">
          {editing && (
            <Button size="sm" variant="outline" onClick={reset}>
              إلغاء التعديل
            </Button>
          )}
          <Button
            size="sm"
            disabled={!name.trim() || steps.some((s) => s.role === USER_PICK && s.userIds.length === 0)}
            loading={create.isPending}
            onClick={() => create.mutate()}
          >
            {editing ? 'حفظ التعديل' : 'حفظ النوع'}
          </Button>
        </div>
      </Card>

      <ObserversCard />

      <BranchAuditSettingsCard />

      <TaskOrderSettingsCard />

      {isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      ) : !data?.length ? (
        <EmptyState icon={FileSignature} title="لا أنواع بعد" description="أضف نوعًا مثل «طلب صرف» أو «طلب إجازة»." />
      ) : (
        <div className="space-y-3">
          <div className="md:w-1/2">
            <Input
              aria-label="بحث في الأنواع"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="بحث باسم النوع…"
              data-testid="request-type-search"
            />
          </div>
          {FILER_OPTIONS.map((group) => {
            const rows = data.filter((t) => filerKey(t.filer_roles) === group.key && (!q || t.name.includes(q)));
            if (!rows.length) return null;
            const hiddenCount = rows.filter((t) => t.is_active === false).length;
            return (
              <Card key={group.key} className="overflow-hidden" data-testid={`request-type-group-${group.key}`}>
                <div className="border-b border-gray-100 bg-gray-50 px-4 py-2 text-sm font-semibold text-gray-800">
                  يقدّمها: {group.label} ({rows.length}){hiddenCount ? ` — مخفي ${hiddenCount}` : ''}
                </div>
                <div className="divide-y divide-gray-100">
                  {rows.map((t) => {
                    const hidden = t.is_active === false;
                    return (
                      <div
                        key={t.id}
                        className={cn('flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm', hidden && 'bg-gray-50/70')}
                        data-testid="request-type-row"
                      >
                        <span className={cn(hidden && 'opacity-60')}>
                          <span className="font-medium text-gray-900">{t.name}</span>
                          {hidden && (
                            <span className="ms-2 rounded bg-gray-200 px-1.5 py-0.5 text-xs text-gray-700" data-testid="request-type-hidden">
                              مخفي
                            </span>
                          )}
                          <span className="ms-2 text-gray-500">{describe(t)}</span>
                          <span className="ms-2 text-xs text-gray-400">
                            ({t.steps.map((s) => (s.approver_selectors[0]?.scope ? scopeLabel(s.approver_selectors[0].scope) : 'بالاسم')).join('، ')})
                          </span>
                          {t.executor && <span className="ms-2 text-xs text-violet-700">← يُنفّذه {t.executor.full_name}</span>}
                          {t.allow_presigned && <span className="ms-2 text-xs text-gray-500">· يقبل الموقّع مسبقًا</span>}
                          {t.auditor && (
                            <span className="ms-2 text-xs text-sky-700">
                              ← يدققه {t.auditor.full_name}
                              {t.audit_hours ? ` خلال ${t.audit_hours} ساعة` : ''}
                            </span>
                          )}
                        </span>
                        <span className="flex gap-1">
                          <Button size="sm" variant="ghost" onClick={() => startEdit(t)} data-testid="request-type-edit">
                            <Pencil className="h-4 w-4" />
                            تعديل
                          </Button>
                          <Button
                            size="sm"
                            variant={hidden ? 'outline' : 'ghost'}
                            loading={visibility.isPending && visibility.variables?.id === t.id}
                            onClick={() => visibility.mutate({ id: t.id, visible: hidden })}
                            data-testid="request-type-visibility"
                          >
                            {hidden ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                            {hidden ? 'إظهار' : 'إخفاء'}
                          </Button>
                        </span>
                      </div>
                    );
                  })}
                </div>
              </Card>
            );
          })}
          <p className="text-xs text-gray-500">
            المخفي لا يظهر في «طلب جديد» لأحد، والطلبات المقدّمة منه تكمل عادي. «إظهار» يعيده بمساره وإعداداته.
          </p>
        </div>
      )}
    </div>
  );
}
