import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Check, Pencil, Plus, Trash2, Users, X } from 'lucide-react';
import { Button, Card, Input, Spinner } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { adminApi, type TitleItem, type TitleKind, type TitleList } from '../admin/api';

const META: Record<TitleKind, { title: string; note: string; placeholder: string; example: (n: string) => string }> = {
  honorifics: {
    title: 'الألقاب',
    note: 'تظهر قبل الاسم في كل مكان: البريد والمحادثات والطلبات والتوقيع.',
    placeholder: 'مثل: د.',
    example: (n) => `${n} خالد الدوسري`,
  },
  positions: {
    title: 'المناصب',
    note: 'تظهر بعد الاسم. ترتيبها هنا يحدد من يأتي أولًا في قوائم الأشخاص. للعرض فقط — لا تمنح أي صلاحية.',
    placeholder: 'مثل: المدير التنفيذي',
    example: (n) => `خالد الدوسري — ${n}`,
  },
};

function Row({
  kind,
  item,
  first,
  last,
  canEdit,
  busy,
  onMove,
  onRename,
  onDelete,
  unset,
  onFill,
}: {
  unset: number;
  onFill: () => void;
  kind: TitleKind;
  item: TitleItem;
  first: boolean;
  last: boolean;
  canEdit: boolean;
  busy: boolean;
  onMove: (dir: -1 | 1) => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(item.name);
  const [confirming, setConfirming] = useState(false);
  const [filling, setFilling] = useState(false);
  const none = kind === 'honorifics' ? 'لقب' : 'منصب';
  return (
    <li className="flex flex-wrap items-center gap-2 py-2" data-testid={`title-row-${kind}`}>
      {editing ? (
        <form
          className="flex flex-1 items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && name.trim() !== item.name) onRename(name.trim());
            setEditing(false);
          }}
        >
          <Input value={name} onChange={(e) => setName(e.target.value)} className="h-9" autoFocus aria-label="الاسم الجديد" />
          <Button type="submit" size="sm" variant="outline" aria-label="حفظ">
            <Check className="h-4 w-4" />
          </Button>
          <Button type="button" size="sm" variant="ghost" aria-label="إلغاء" onClick={() => { setName(item.name); setEditing(false); }}>
            <X className="h-4 w-4" />
          </Button>
        </form>
      ) : (
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-gray-900">{item.name}</p>
          <p className="text-xs text-gray-500">{META[kind].example(item.name)} · {item.people ? `${item.people} موظف` : 'لا أحد بعد'}</p>
        </div>
      )}
      {canEdit && !editing && unset > 0 && (
        filling ? (
          <span className="flex shrink-0 items-center gap-1">
            <Button size="sm" loading={busy} onClick={() => { onFill(); setFilling(false); }} data-testid={`title-fill-confirm-${kind}`}>
              تأكيد: «{item.name}» لـ{unset} موظف
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setFilling(false)}>
              تراجع
            </Button>
          </span>
        ) : (
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            onClick={() => setFilling(true)}
            title={`أعطِ «${item.name}» لكل من ليس له ${none} — من له ${none} يبقى كما هو`}
            data-testid={`title-fill-${kind}`}
          >
            <Users className="h-4 w-4" />
            لكل من بلا {none}
          </Button>
        )
      )}
      {canEdit && !editing && !filling && (
        <div className="flex shrink-0 items-center gap-1">
          <Button size="sm" variant="ghost" disabled={first || busy} onClick={() => onMove(-1)} aria-label="لأعلى">
            <ArrowUp className="h-4 w-4" />
          </Button>
          <Button size="sm" variant="ghost" disabled={last || busy} onClick={() => onMove(1)} aria-label="لأسفل">
            <ArrowDown className="h-4 w-4" />
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)} aria-label="تعديل">
            <Pencil className="h-4 w-4" />
          </Button>
          {confirming ? (
            <span className="flex items-center gap-1">
              <Button size="sm" variant="danger" loading={busy} onClick={onDelete}>
                حذف{item.people ? ` (يُزال من ${item.people})` : ''}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                تراجع
              </Button>
            </span>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setConfirming(true)} aria-label="حذف">
              <Trash2 className="h-4 w-4 text-red-600" />
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

function TitleListCard({ kind }: { kind: TitleKind }) {
  const qc = useQueryClient();
  const key = ['admin', 'titles', kind];
  const { data, isLoading, error } = useQuery({ queryKey: key, queryFn: () => adminApi.titles(kind) });
  const [name, setName] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const done = (list: TitleList) => {
    qc.setQueryData(key, list);
    setMessage(null);
    // الأسماء المعروضة تتغير مع اللقب.
    void qc.invalidateQueries({ queryKey: ['admin', 'managed'] });
    void qc.invalidateQueries({ queryKey: ['directory-users'] });
  };
  const op = useMutation({
    mutationFn: (fn: () => Promise<TitleList>) => fn(),
    onSuccess: done,
    onError: (err) => setMessage(toUserMessage(err, 'تعذرت العملية')),
  });
  const items = data?.items ?? [];
  const canEdit = !!data?.can_edit;
  const move = (index: number, dir: -1 | 1) => {
    const ids = items.map((i) => i.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(index + dir, 0, moved);
    op.mutate(() => adminApi.reorderTitles(kind, ids));
  };

  return (
    <Card className="space-y-3 p-4" data-testid={`titles-${kind}`}>
      <div>
        <h3 className="text-base font-semibold text-gray-900">{META[kind].title}</h3>
        <p className="text-xs text-gray-500">{META[kind].note}</p>
      </div>
      {isLoading ? (
        <Spinner />
      ) : error ? (
        <p className="text-sm text-red-600">{toUserMessage(error, 'تعذر التحميل')}</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {items.map((item, i) => (
            <Row
              key={`${item.id}:${item.name}`}
              kind={kind}
              item={item}
              first={i === 0}
              last={i === items.length - 1}
              canEdit={canEdit}
              busy={op.isPending}
              onMove={(dir) => move(i, dir)}
              onRename={(n) => op.mutate(() => adminApi.renameTitle(kind, item.id, n))}
              onDelete={() => op.mutate(() => adminApi.deleteTitle(kind, item.id))}
              unset={data?.unset ?? 0}
              onFill={() =>
                op.mutate(() =>
                  adminApi.fillUnset(kind, item.id).then((r) => {
                    setNotice(`أُعطي «${item.name}» لـ${r.count} موظف.`);
                    return r;
                  }),
                )
              }
            />
          ))}
        </ul>
      )}
      {canEdit && (
        <form
          className="flex items-center gap-2 border-t border-gray-100 pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            const n = name.trim();
            if (!n) return;
            op.mutate(() => adminApi.addTitle(kind, n).then((r) => { setName(''); return r; }));
          }}
        >
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={META[kind].placeholder}
            className="h-9"
            aria-label={`إضافة إلى ${META[kind].title}`}
            data-testid={`title-add-${kind}`}
          />
          <Button type="submit" size="sm" disabled={!name.trim()} loading={op.isPending}>
            <Plus className="h-4 w-4" />
            إضافة
          </Button>
        </form>
      )}
      {data && !canEdit && <p className="text-xs text-gray-500">تعديل القائمة لمدير الحسابات المركزي فقط.</p>}
      {data && data.unset > 0 && (
        <p className="text-xs text-amber-700">
          {data.unset} موظف بلا {kind === 'honorifics' ? 'لقب' : 'منصب'} بعد — زر «لكل من بلا …» يعطيهم الاختيار بضغطة، ومن له واحد يبقى كما هو.
        </p>
      )}
      {notice && <p className="text-sm text-emerald-700" data-testid={`title-notice-${kind}`}>{notice}</p>}
      {message && <p className="text-sm text-red-600">{message}</p>}
    </Card>
  );
}

/** الألقاب والمناصب: قائمتان يديرهما مدير النظام، ويختار منهما في شاشة الموظف. */
export function TitlesPage() {
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-gray-900">الألقاب والمناصب</h2>
        <p className="text-xs text-gray-500">
          يظهر الاسم هكذا: <strong className="text-gray-800">د. خالد الدوسري — المدير التنفيذي · فرع الرياض</strong>. تختار
          لقب كل موظف ومنصبه من شاشته في «الموظفون» أو من عمودي «اللقب» و«المنصب» في ملف الاستيراد.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <TitleListCard kind="honorifics" />
        <TitleListCard kind="positions" />
      </div>
    </div>
  );
}
