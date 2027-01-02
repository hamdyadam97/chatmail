/**
 * البريد بأسلوب Outlook: ثلاث لوحات — المجلدات | قائمة الرسائل | لوحة القراءة.
 *
 *   /mail/:folder            قائمة المجلد، لوحة القراءة فارغة
 *   /mail/:folder/:id        الرسالة مفتوحة في لوحة القراءة
 *   /mail/compose[?draft|?forward]   رسالة جديدة في لوحة القراءة
 *   /correspondence/:id      (روابط قديمة/إشعارات) = الوارد + الرسالة
 *
 * الخادم يعيد العنوان وأول سطر مع كل صف، والمحتوى كاملًا في لوحة القراءة
 * (مخزّن مشفّرًا عنده ويُفتح للمشاركين فقط).
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  Archive,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  Forward,
  Inbox,
  Lock,
  Mail,
  PanelRightClose,
  PanelRightOpen,
  PenSquare,
  Globe,
  Reply,
  Search,
  Send,
  Star,
  Flag,
} from 'lucide-react';
import { Avatar, LoadError, RowsSkeleton } from '../../shared/ui';
import { cn } from '../../shared/lib/cn';
import { correspondenceApi, FOLDER_LABELS, type CorrespondenceSummary, type Folder } from '../correspondence/api';
import { ComposeForm } from '../correspondence/ComposePage';
import { ExternalMail, useMailbox } from '../external/ExternalMail';
import { Details } from '../correspondence/DetailsPage';
import { MailPanesProvider, PaneSplitter, useListWidthRef, useMailPanes } from './panes';

const FOLDERS: Array<{ key: Folder; slug: string; icon: typeof Inbox }> = [
  { key: 'inbox', slug: 'inbox', icon: Inbox },
  { key: 'sent', slug: 'sent', icon: Send },
  { key: 'drafts', slug: 'drafts', icon: FileText },
  { key: 'important', slug: 'important', icon: Star },
  { key: 'review', slug: 'review', icon: Flag },
  { key: 'pending_replies', slug: 'pending', icon: Clock },
  { key: 'archived', slug: 'archived', icon: Archive },
];

const slugToFolder = (slug?: string): Folder => FOLDERS.find((f) => f.slug === slug)?.key ?? 'inbox';
const folderToSlug = (folder: Folder) => FOLDERS.find((f) => f.key === folder)?.slug ?? 'inbox';

/** الموبايل: المجلدات (ومنها البريد الخارجي) في قائمة منسدلة. */
function FolderSelect({ value }: { value: string }) {
  const navigate = useNavigate();
  const { data: mailbox } = useMailbox();
  return (
    <select
      value={value}
      onChange={(e) => navigate(`/mail/${e.target.value}`)}
      aria-label="المجلد"
      className="h-9 rounded-md border border-gray-200 bg-white px-2 text-sm font-semibold text-gray-900"
    >
      {FOLDERS.map(({ key, slug }) => (
        <option key={key} value={slug}>
          {FOLDER_LABELS[key]}
        </option>
      ))}
      {mailbox?.receiving_configured && <option value="external">البريد الخارجي</option>}
    </select>
  );
}

// ---------------------------------------------------------------------------
// لوحة المجلدات
// ---------------------------------------------------------------------------

function FolderPane({ folder, hidden = false }: { folder: Folder | 'external'; hidden?: boolean }) {
  const { data: mailbox } = useMailbox();
  const navigate = useNavigate();
  const { foldersCollapsed: mini, toggleFolders } = useMailPanes();
  const { data: counts } = useQuery({
    queryKey: ['correspondence-counts'],
    queryFn: correspondenceApi.counts,
    refetchInterval: 30_000,
  });
  const badge: Partial<Record<Folder, number>> = {
    inbox: counts?.inbox_unread,
    pending_replies: counts?.pending_replies,
  };
  // مصغّرة (شريط أيقونات): الاسم في التلميح، والعدد شارة صغيرة على الأيقونة.
  const count = (n: number | undefined, strong: boolean) =>
    n ? (
      mini ? (
        <span
          className={cn(
            'absolute -top-1 end-0.5 min-w-[1.1rem] rounded-full px-1 text-center text-[10px] font-bold leading-4 text-white',
            strong ? 'bg-primary-600' : 'bg-gray-400',
          )}
        >
          {n > 99 ? '99+' : n}
        </span>
      ) : (
        <span className={cn('text-xs font-semibold', strong ? 'text-primary-700' : 'text-gray-500')}>{n}</span>
      )
    ) : null;
  const item = (active: boolean) =>
    cn(
      'relative flex items-center rounded-md text-sm',
      mini ? 'justify-center px-0 py-2' : 'gap-3 px-3 py-1.5',
      active ? 'bg-primary-100 font-semibold text-primary-900' : 'text-gray-700 hover:bg-gray-200/60',
    );
  return (
    <aside
      className={cn(
        'hidden shrink-0 flex-col border-e border-gray-200 bg-gray-50',
        hidden ? 'md:hidden' : 'md:flex',
        mini ? 'w-14' : 'w-56',
      )}
      data-testid="mail-folders"
      data-collapsed={mini ? '1' : '0'}
    >
      <div className={cn('flex gap-1.5 p-3', mini ? 'flex-col items-center px-2' : 'items-center')}>
        <button
          type="button"
          // كما في Outlook: الرسالة الجديدة تُفتح في لوحة القراءة والمجلد والقائمة باقيان.
          onClick={() => navigate(`/mail/${folder === 'external' ? 'inbox' : folderToSlug(folder)}/compose`)}
          title="رسالة جديدة"
          aria-label={mini ? 'رسالة جديدة' : undefined}
          className={cn(
            'flex items-center justify-center gap-2 rounded-md bg-primary-600 text-sm font-medium text-white shadow-sm hover:bg-primary-700',
            mini ? 'h-9 w-9' : 'flex-1 px-3 py-2',
          )}
        >
          <PenSquare className="h-4 w-4" />
          {!mini && 'رسالة جديدة'}
        </button>
        <button
          type="button"
          onClick={toggleFolders}
          title={mini ? 'إظهار أسماء المجلدات' : 'تصغير قائمة المجلدات'}
          aria-label={mini ? 'إظهار أسماء المجلدات' : 'تصغير قائمة المجلدات'}
          aria-expanded={!mini}
          className={cn('rounded-md p-2 text-gray-500 hover:bg-gray-200/70', mini && 'order-first')}
          data-testid="mail-folders-toggle"
        >
          {mini ? <PanelRightOpen className="h-4 w-4" /> : <PanelRightClose className="h-4 w-4" />}
        </button>
      </div>
      <nav className={cn('flex-1 space-y-0.5', mini ? 'px-1.5' : 'px-2')} aria-label="المجلدات">
        {FOLDERS.map(({ key, slug, icon: Icon }) => {
          const active = key === folder;
          return (
            <Link key={key} to={`/mail/${slug}`} className={item(active)} title={mini ? FOLDER_LABELS[key] : undefined} aria-label={mini ? FOLDER_LABELS[key] : undefined}>
              <Icon className={cn(mini ? 'h-5 w-5' : 'h-4 w-4', active ? 'text-primary-700' : 'text-gray-500')} />
              {!mini && <span className="flex-1">{FOLDER_LABELS[key]}</span>}
              {count(badge[key], key === 'inbox')}
            </Link>
          );
        })}
        {mailbox?.receiving_configured && (
          <Link
            to="/mail/external"
            title={mini ? 'البريد الخارجي' : undefined}
            aria-label={mini ? 'البريد الخارجي' : undefined}
            className={cn(item(folder === 'external'), 'mt-3 border-t border-gray-200', mini ? 'pt-3' : 'pb-1.5 pt-3')}
          >
            <Globe className={cn(mini ? 'h-5 w-5' : 'h-4 w-4', folder === 'external' ? 'text-primary-700' : 'text-gray-500')} />
            {!mini && <span className="flex-1">البريد الخارجي</span>}
            {count(mailbox.unread, true)}
          </Link>
        )}
      </nav>
      {mini ? (
        <span className="flex justify-center p-3" title="الرسائل محفوظة مشفّرة على الخادم ولا تُعرض إلا لأطرافها.">
          <Lock className="h-3.5 w-3.5 text-emerald-600" />
        </span>
      ) : (
        <p className="flex items-start gap-1.5 p-3 text-[11px] leading-5 text-gray-500">
          <Lock className="mt-0.5 h-3 w-3 shrink-0 text-emerald-600" />
          الرسائل محفوظة مشفّرة على الخادم ولا تُعرض إلا لأطرافها.
        </p>
      )}
    </aside>
  );
}

// ---------------------------------------------------------------------------
// قائمة الرسائل
// ---------------------------------------------------------------------------

const NO_ITEMS: CorrespondenceSummary[] = [];

function timeLabel(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit' });
  }
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString('ar', sameYear ? { day: 'numeric', month: 'short' } : { dateStyle: 'short' });
}

interface ConversationGroup {
  latest: CorrespondenceSummary;
  ids: string[];
  unread: boolean;
}

/** رسائل الخيط الواحد في صف واحد (أسلوب Outlook «عرض كمحادثات»)، بترتيب الأحدث. */
function groupByConversation(items: CorrespondenceSummary[], folder: Folder): ConversationGroup[] {
  const groups = new Map<string, ConversationGroup>();
  for (const item of items) {
    const key = item.status === 'draft' ? `draft:${item.id}` : item.thread_id;
    const unread = folder !== 'sent' && item.my_kind !== 'from' && !item.read_at;
    const g = groups.get(key);
    if (g) {
      g.ids.push(item.id);
      g.unread ||= unread;
    } else {
      groups.set(key, { latest: item, ids: [item.id], unread });
    }
  }
  // مثل Outlook: المحادثة ترتفع بآخر نشاط فيها (ولو كان ردّي أنا).
  const lastAt = (g: ConversationGroup) => g.latest.thread_last_at ?? g.latest.sent_at ?? g.latest.created_at;
  return [...groups.values()].sort((a, b) => lastAt(b).localeCompare(lastAt(a)));
}

function MessageRow({
  item,
  folder,
  selected,
  count,
  unread,
  onOpen,
}: {
  item: CorrespondenceSummary;
  folder: Folder;
  selected: boolean;
  count: number;
  unread: boolean;
  onOpen: () => void;
}) {
  const outgoing = folder === 'sent' || item.my_kind === 'from';
  const counterpart = outgoing
    ? item.participants.filter((p) => p.kind === 'to').map((p) => p.user.full_name).join('، ') || '—'
    : item.sender.full_name;
  const overdue = item.due_date && item.status === 'sent' && new Date(item.due_date) < new Date();
  return (
    <button
      type="button"
      onClick={onOpen}
      data-follow-up={item.follow_up ? '1' : undefined}
      className={cn(
        'relative flex w-full gap-3 border-b border-gray-100 px-3 py-2.5 text-start transition-colors',
        selected ? 'bg-primary-50' : item.follow_up ? 'bg-amber-50/80 hover:bg-amber-100/70' : 'hover:bg-gray-50',
      )}
    >
      {unread && <span className="absolute inset-y-0 start-0 w-1 bg-primary-600" aria-label="غير مقروءة" />}
      <Avatar name={counterpart} size="md" />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className={cn('truncate text-sm', unread ? 'font-bold text-gray-900' : 'text-gray-800')}>
            {outgoing ? `إلى: ${counterpart}` : counterpart}
          </span>
          {count > 1 && (
            <span className="shrink-0 rounded-full bg-gray-100 px-1.5 text-xs text-gray-600" title="رسائل في هذه المحادثة">
              {count}
            </span>
          )}
          <span className={cn('shrink-0 text-xs', unread ? 'font-semibold text-primary-700' : 'text-gray-500')}>
            {timeLabel(item.thread_last_at ?? item.sent_at ?? item.created_at)}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {item.reply_to_id && <Reply className="h-3.5 w-3.5 shrink-0 text-gray-400" />}
          {item.is_forward && <Forward className="h-3.5 w-3.5 shrink-0 text-gray-400" />}
          <span className={cn('truncate text-sm', unread ? 'font-semibold text-primary-800' : 'text-gray-700')}>
            {item.status === 'draft' && <span className="me-1 text-red-600">[مسودة]</span>}
            {item.subject || '(بلا عنوان)'}
          </span>
          <span className="ms-auto flex shrink-0 items-center gap-1">
            {item.has_attachments && <span className="text-xs text-gray-400" title="مرفقات">📎</span>}
            {item.priority === 'urgent' && <span className="text-xs font-bold text-red-600" title="عاجلة">!</span>}
            {item.priority === 'high' && <span className="text-xs font-bold text-amber-600" title="عالية">!</span>}
            {item.is_important && <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />}
            {item.follow_up && <Flag className="h-3.5 w-3.5 text-amber-500" aria-label="للمراجعة" />}
          </span>
        </div>
        <p className="truncate text-xs text-gray-500">
          {item.preview}
          {overdue && <span className="ms-1 text-red-600">· متأخرة</span>}
        </p>
      </div>
    </button>
  );
}

function MessageList({
  folder,
  selectedId,
  mobileHidden,
  hidden = false,
}: {
  folder: Folder;
  selectedId?: string;
  mobileHidden: boolean;
  hidden?: boolean;
}) {
  const navigate = useNavigate();
  const widthRef = useListWidthRef();
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  useEffect(() => setPage(1), [folder, query, unreadOnly]);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['correspondences', folder, page, query, unreadOnly],
    queryFn: () => correspondenceApi.list({ folder, page, q: query, unread: unreadOnly }),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });
  const items = data?.results ?? NO_ITEMS;
  const groups = useMemo(() => groupByConversation(items, folder), [items, folder]);

  return (
    <section
      ref={widthRef}
      className={cn(
        'w-full shrink-0 flex-col bg-white md:w-[var(--mail-list-w,380px)]',
        mobileHidden ? 'hidden' : 'flex',
        hidden ? 'md:hidden' : 'md:flex',
      )}
      data-testid="mail-list"
    >
      <div className="space-y-2 border-b border-gray-200 p-3">
        <div className="flex items-center justify-between">
          <h2 className="hidden text-base font-semibold text-gray-900 md:block">{FOLDER_LABELS[folder]}</h2>
          {/* الموبايل: المجلدات قائمة منسدلة + زر رسالة جديدة (لوحة المجلدات مخفية) */}
          <div className="flex items-center gap-2 md:hidden">
            <FolderSelect value={folderToSlug(folder)} />
            <button
              type="button"
              onClick={() => navigate(`/mail/${folderToSlug(folder)}/compose`)}
              aria-label="رسالة جديدة"
              className="rounded-md bg-primary-600 p-2 text-white"
            >
              <PenSquare className="h-4 w-4" />
            </button>
          </div>
          {folder !== 'sent' && (
            <div className="flex rounded-md bg-gray-100 p-0.5 text-xs">
              {(['الكل', 'غير المقروءة'] as const).map((label, i) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => setUnreadOnly(i === 1)}
                  className={cn('rounded px-2 py-0.5', unreadOnly === (i === 1) ? 'bg-white font-medium text-gray-900 shadow-sm' : 'text-gray-500')}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setQuery(q.trim());
          }}
          className="relative"
        >
          <Search className="pointer-events-none absolute start-2.5 top-2 h-4 w-4 text-gray-400" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="بحث في العنوان والنص والرقم…"
            aria-label="بحث في المجلد"
            className="h-8 w-full rounded-md border border-gray-200 bg-gray-50 ps-8 text-sm focus:border-primary-500 focus:bg-white focus:outline-none"
          />
        </form>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {isLoading ? (
          <RowsSkeleton label="الرسائل" rows={8} />
        ) : error && !data ? (
          <LoadError className="m-3" error={error} fallback="تعذر تحميل الرسائل" onRetry={() => void refetch()} />
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-16 text-center text-sm text-gray-400">
            <Mail className="h-10 w-10 text-gray-300" />
            {query ? 'لا نتائج' : 'لا رسائل في هذا المجلد'}
          </div>
        ) : (
          <div className="ui-fade">
          {groups.map(({ latest, ids, unread }) => (
            <MessageRow
              key={latest.id}
              item={latest}
              folder={folder}
              selected={selectedId !== undefined && ids.includes(selectedId)}
              count={Math.max(ids.length, latest.thread_count ?? 1)}
              unread={unread}
              onOpen={() => navigate(`/mail/${folderToSlug(folder)}/${latest.id}`)}
            />
          ))}
          </div>
        )}
      </div>
      {data && (data.next || data.previous) && (
        <div className="flex items-center justify-between border-t border-gray-200 px-3 py-2 text-xs text-gray-500">
          <span>
            {(page - 1) * 25 + 1}–{(page - 1) * 25 + items.length} من {data.count}
          </span>
          <span className="flex gap-1">
            <button type="button" disabled={!data.previous} onClick={() => setPage((p) => p - 1)} className="rounded p-1 hover:bg-gray-100 disabled:opacity-30" aria-label="السابق">
              <ChevronRight className="h-4 w-4" />
            </button>
            <button type="button" disabled={!data.next} onClick={() => setPage((p) => p + 1)} className="rounded p-1 hover:bg-gray-100 disabled:opacity-30" aria-label="التالي">
              <ChevronLeft className="h-4 w-4" />
            </button>
          </span>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// التخطيط
// ---------------------------------------------------------------------------

function ReadingPlaceholder() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-gray-400">
      <Mail className="h-16 w-16 text-gray-200" />
      <p className="text-sm">اختر رسالة لقراءتها</p>
    </div>
  );
}

export function MailLayout({ mode }: { mode?: 'compose' | 'legacy' }) {
  const params = useParams<{ folder?: string; id?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const folder = mode === 'legacy' ? 'inbox' : slugToFolder(params.folder);
  const composeKey = useMemo(() => location.search, [location.search]);
  const composing = mode === 'compose';

  return (
    <MailPanesProvider>
      <MailPanes folder={params.folder === 'external' ? 'external' : folder} id={params.id} composing={composing} composeKey={composeKey}
        onCancelCompose={() => navigate(`/mail/${folderToSlug(folder)}`)} />
    </MailPanesProvider>
  );
}

function MailPanes({
  folder,
  id: selectedId,
  composing,
  composeKey,
  onCancelCompose,
}: {
  folder: Folder | 'external';
  id?: string;
  composing: boolean;
  composeKey: string;
  onCancelCompose: () => void;
}) {
  const { focus, setFocus } = useMailPanes();
  // «توسيع» للرسالة المفتوحة فقط؛ بلا رسالة يعود التقسيم العادي.
  const focused = focus && Boolean(selectedId || composing);
  useEffect(() => {
    if (!selectedId && !composing) setFocus(false);
  }, [selectedId, composing, setFocus]);

  if (folder === 'external') {
    return (
      <div className="flex h-full">
        <FolderPane folder="external" hidden={focused} />
        <ExternalMail id={selectedId} composing={composing} folderSelect={<FolderSelect value="external" />} focused={focused} />
      </div>
    );
  }

  return (
    <div className="flex h-full">
      <FolderPane folder={folder} hidden={focused} />
      <MessageList folder={folder} selectedId={selectedId} mobileHidden={Boolean(selectedId) || composing} hidden={focused} />
      {!focused && <PaneSplitter />}
      <section className={cn('min-w-0 flex-1 overflow-y-auto bg-gray-50', !selectedId && !composing && 'hidden md:block')}>
        {composing ? (
          <ComposeForm key={composeKey} embedded onCancel={onCancelCompose} />
        ) : selectedId ? (
          <Details key={selectedId} id={selectedId} embedded />
        ) : (
          <ReadingPlaceholder />
        )}
      </section>
    </div>
  );
}
