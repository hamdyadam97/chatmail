/** «إنشاء مهمة» داخل المحادثة أو الطلب: الزر، ونموذج التكليف، وحالة ما كُلّف به. */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ListPlus } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { Button, Card, Label } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { RecipientPicker } from '../correspondence/components';
import { useAuth } from '../auth/AuthContext';
import { taskOrdersApi, type TaskOrder } from './api';

export function useTaskOrderMeta() {
  return useQuery({ queryKey: ['task-orders', 'meta'], queryFn: taskOrdersApi.meta, staleTime: 60_000 });
}

export function TaskStatusPill({ o }: { o: Pick<TaskOrder, 'status' | 'late'> }) {
  const [tone, label] = o.late
    ? ['bg-red-100 text-red-700', 'لم يتفاعل']
    : o.status === 'open'
      ? ['bg-amber-100 text-amber-800', 'بانتظار إنشاء المهمة']
      : o.status === 'created'
        ? ['bg-emerald-100 text-emerald-800', 'أُنشئت المهمة']
        : ['bg-gray-100 text-gray-600', 'نُقل لموظف آخر'];
  return (
    <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', tone)} data-testid="to-status" data-status={o.late ? 'late' : o.status}>
      {label}
    </span>
  );
}

/** يظهر للمدير التنفيذي والإقليمي ومدير الفرع ومدير النظام فقط. */
export function TaskOrderButton({ onClick, className }: { onClick: () => void; className: string }) {
  const { data: meta } = useTaskOrderMeta();
  if (!meta?.can_order) return null;
  return (
    <button type="button" className={className} onClick={onClick} data-testid="task-order-btn" title="تكليف موظف بإنشاء مهمة على برنامج المهام">
      <ListPlus className="h-4 w-4 text-primary-600" />
      إنشاء مهمة
    </button>
  );
}

export function ConfirmButton({ order, onDone }: { order: TaskOrder; onDone?: (o: TaskOrder) => void }) {
  const queryClient = useQueryClient();
  const act = useMutation({
    mutationFn: () => taskOrdersApi.created(order.id),
    onSuccess: (o) => {
      onDone?.(o);
      void queryClient.invalidateQueries({ queryKey: ['task-orders'] });
      void queryClient.invalidateQueries({ queryKey: ['correspondences'] });
      void queryClient.invalidateQueries({ queryKey: ['correspondence-counts'] });
    },
  });
  return (
    <>
      <Button size="sm" loading={act.isPending} onClick={() => act.mutate()} data-testid="to-confirm">
        <CheckCircle2 className="h-4 w-4" />
        تم إنشاء المهمة
      </Button>
      {act.isError && <span className="text-xs text-red-600">{toUserMessage(act.error, 'تعذر الحفظ')}</span>}
    </>
  );
}

function OrderForm({ sourceId, approvalId, onClose }: { sourceId: string; approvalId?: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [assignee, setAssignee] = useState<string[]>([]);
  const [performer, setPerformer] = useState<string[]>([]);
  const [forMe, setForMe] = useState(false);
  const [note, setNote] = useState('');
  const { user } = useAuth();
  // اسم مكتوب لم يُختر من القائمة كان يُتجاهل بصمت: لا إرسال حتى يُختار.
  const [typedAssignee, setTypedAssignee] = useState('');
  const [typedPerformer, setTypedPerformer] = useState('');
  const unpicked = Boolean(typedAssignee.trim()) || (!forMe && Boolean(typedPerformer.trim()));
  const performerId = forMe ? String(user?.id ?? '') : performer[0] ?? null;
  const send = useMutation({
    mutationFn: () =>
      taskOrdersApi.create({ source_id: sourceId, approval_id: approvalId, assignee_id: assignee[0], performer_id: performerId || null, note }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['task-orders'] });
      void queryClient.invalidateQueries({ queryKey: ['correspondence'] });
      onClose();
    },
  });
  return (
    <Card className="space-y-3 border-primary-200 p-4" data-testid="to-form">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-900">
        <ListPlus className="h-4 w-4 text-primary-700" />
        إنشاء مهمة بخصوص هذه المحادثة
      </h3>
      <RecipientPicker id="to-assignee" label="من ستكلّف بإنشاء المهمة؟" value={assignee} onChange={(v) => setAssignee(v.slice(-1))} onPending={setTypedAssignee} />
      <div className="space-y-1.5">
        {!forMe && (
          <RecipientPicker id="to-performer" label="المهمة لمن؟ (اختياري)" value={performer} onChange={(v) => setPerformer(v.slice(-1))} onPending={setTypedPerformer} />
        )}
        <label className="inline-flex items-center gap-2 text-sm text-gray-800">
          <input
            type="checkbox"
            className="accent-primary-600"
            checked={forMe}
            onChange={(e) => setForMe(e.target.checked)}
            data-testid="to-for-me"
          />
          المهمة لي أنا
        </label>
      </div>
      {!forMe && !performer.length && <p className="text-xs text-gray-500">لو تركتها فارغة، يحدد من ينشئ المهمة المسؤول عن إنجازها.</p>}
      <div>
        <Label htmlFor="to-note">ملاحظات (اختياري)</Label>
        <textarea
          id="to-note"
          rows={2}
          maxLength={4000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm"
        />
      </div>
      {assignee.length > 0 && (
        <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900" data-testid="to-share-notice">
          من ستكلّفه بإنشاء المهمة سيرى هذه المحادثة كلها بمرفقاتها، ويُضاف إليها «نسخة» إن لم يكن فيها.
        </p>
      )}
      {unpicked && (
        <p className="text-sm text-red-600" data-testid="to-unpicked">
          اختر الاسم من القائمة التي تظهر تحت الخانة (يصير شريحة بعلامة ×)، أو امسح ما كتبته.
        </p>
      )}
      {send.isError && <p className="text-sm text-red-600">{toUserMessage(send.error, 'تعذر إرسال التكليف')}</p>}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={onClose} disabled={send.isPending}>
          إلغاء
        </Button>
        <Button size="sm" disabled={!assignee.length || unpicked} loading={send.isPending} onClick={() => send.mutate()} data-testid="to-send">
          إرسال التكليف
        </Button>
      </div>
    </Card>
  );
}

/** حالة تكليفات هذه المحادثة لكل من فيها، والنموذج عند الضغط على «إنشاء مهمة». */
export function ConversationTasks({ sourceId, approvalId, ordering, onClose }: {
  sourceId: string;
  approvalId?: string;
  ordering: boolean;
  onClose: () => void;
}) {
  const { data } = useQuery({
    queryKey: ['task-orders', 'conversation', sourceId],
    queryFn: () => taskOrdersApi.forConversation(sourceId),
  });
  if (!ordering && !data?.length) return null;
  return (
    <div className="space-y-2">
      {ordering && <OrderForm sourceId={sourceId} approvalId={approvalId} onClose={onClose} />}
      {data?.map((o) => (
        <div key={o.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm" data-testid="to-strip">
          <ListPlus className="h-4 w-4 shrink-0 text-gray-500" />
          <span className="text-gray-800">
            {o.ordered_by.full_name} كلّف {o.assignee.full_name} بإنشاء مهمة
            {o.performer ? ` ينجزها ${o.performer.full_name}` : ''}
          </span>
          <TaskStatusPill o={o} />
          <span className="ms-auto flex flex-wrap items-center gap-3">
            {o.can_confirm && <ConfirmButton order={o} />}
            {o.is_party && (
              <Link to={`/task-orders/${o.id}`} className="text-primary-700 hover:underline" data-testid="to-open">
                {o.can_decide ? 'اتخاذ قرار' : 'التفاصيل'}
              </Link>
            )}
          </span>
        </div>
      ))}
    </div>
  );
}
