import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Globe, Lock, X } from 'lucide-react';
import { Spinner } from '../../shared/ui';
import { cn } from '../../shared/lib/cn';
import { unitLabel } from '../../shared/lib/userUnit';
import { normalizeArabic, searchPeople } from '../../shared/lib/peopleSearch';
import { useAuth } from '../auth/AuthContext';
import { chatApi } from '../chat/api';
import { externalApi, parseRecipient, type ExternalRecipient } from '../external/service';
import {
  CLASSIFICATION_LABELS,
  PRIORITY_LABELS,
  type Classification,
  type Priority,
} from './api';

export function useDirectory() {
  return useQuery({ queryKey: ['directory-users'], queryFn: chatApi.listUsers, staleTime: 60_000 });
}

/** دفتر العناوين الخارجية (المحفوظ تلقائيًا عند كل إرسال). */
export function useExternalContacts(enabled = true) {
  return useQuery({ queryKey: ['external-contacts'], queryFn: externalApi.contacts, staleTime: 60_000, enabled, retry: false });
}

interface RecipientPickerProps {
  label: string;
  value: string[];
  onChange: (ids: string[]) => void;
  /** معرّفات لا تُعرض (أنا، والمختارون في الحقل الآخر). */
  exclude?: string[];
  id: string;
  /** سطر واحد بلا إطار والعنوان في بدايته (أسلوب محرر Outlook). */
  inline?: boolean;
  /**
   * عناوين بريد خارجية في نفس الحقل: تُكتب (أو «الاسم <عنوان>») أو تُختار من دفتر
   * العناوين. `exclude` = العناوين المختارة في الحقل الآخر.
   */
  external?: { value: ExternalRecipient[]; onChange: (v: ExternalRecipient[]) => void; exclude?: string[] };
  /** ما كُتب في الخانة ولم يُختر بعد — لمن يمنع الإرسال حتى يُختار الاسم. */
  onPending?: (text: string) => void;
}

const MAX_SHOWN = 100;

export function RecipientPicker({ label, value, onChange, exclude = [], id, inline = false, external, onPending }: RecipientPickerProps) {
  const { user } = useAuth();
  const { data: users, isLoading } = useDirectory();
  const { data: contacts } = useExternalContacts(Boolean(external));
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  useEffect(() => {
    onPending?.(query);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const takenExt = useMemo(
    () => new Set([...(external?.value ?? []).map((r) => r.address.toLowerCase()), ...(external?.exclude ?? []).map((a) => a.toLowerCase())]),
    [external],
  );
  const typed = external ? parseRecipient(query) : null;
  const extMatches = useMemo(() => {
    if (!external) return [];
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const nq = normalizeArabic(q);
    return (contacts ?? [])
      .filter((c) => !takenExt.has(c.address))
      .filter((c) => c.address.includes(q) || normalizeArabic(c.name).includes(nq))
      .slice(0, 6);
  }, [external, contacts, takenExt, query]);
  const addExternal = (r: ExternalRecipient) => {
    if (!external) return;
    if (!takenExt.has(r.address.toLowerCase())) {
      const known = (contacts ?? []).find((c) => c.address === r.address.toLowerCase());
      external.onChange([...external.value, { address: r.address, name: r.name || known?.name || '' }]);
    }
    setQuery('');
  };
  /** يحوّل ما كُتب إلى مستلم خارجي إن كان عنوانًا صالحًا. */
  const commitTyped = () => {
    if (typed) addExternal(typed);
  };

  const byId = useMemo(() => new Map((users ?? []).map((u) => [String(u.id), u])), [users]);
  const hidden = useMemo(() => new Set([String(user?.id), ...exclude, ...value]), [user, exclude, value]);
  // كل المطابقين (بسكرول) والأقرب أولًا؛ من غير بحث أو لو كتير قوي بنعرض أول MAX_SHOWN ونقول كام.
  const found = useMemo(
    () => searchPeople((users ?? []).filter((u) => !hidden.has(String(u.id))), query, (u) => u.full_name ?? u.username, (u) => [u.username, unitLabel(u)]),
    [users, hidden, query],
  );
  const matches = found.slice(0, MAX_SHOWN);

  return (
    <div className={cn('relative', inline && 'flex items-center gap-2')}>
      <label
        htmlFor={id}
        className={cn(
          'text-sm',
          inline ? 'w-16 shrink-0 rounded border border-gray-300 px-2 py-0.5 text-center text-gray-700' : 'mb-1 block font-medium text-gray-700',
        )}
      >
        {label}
      </label>
      <div
        className={cn(
          'flex min-h-10 flex-1 flex-wrap items-center gap-1 bg-white px-2 py-1',
          !inline && 'rounded-lg border border-gray-300 focus-within:ring-2 focus-within:ring-primary-500',
        )}
      >
        {value.map((uid) => {
          const u = byId.get(uid);
          return (
            <span key={uid} className="flex items-center gap-1 rounded-full bg-primary-50 px-2 py-0.5 text-xs text-primary-700">
              {u?.full_name ?? u?.username ?? uid}
              {unitLabel(u) && <span className="text-primary-400">— {unitLabel(u)}</span>}
              <button
                type="button"
                aria-label="إزالة"
                onClick={() => onChange(value.filter((v) => v !== uid))}
                className="text-primary-400 hover:text-primary-700"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          );
        })}
        {external?.value.map((r) => (
          <span
            key={r.address}
            data-testid="external-chip"
            title={r.address}
            className="flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-800 ring-1 ring-amber-200"
          >
            <Globe className="h-3 w-3" />
            {r.name ? (
              <>
                {r.name} <span dir="ltr" className="text-amber-600">&lt;{r.address}&gt;</span>
              </>
            ) : (
              <span dir="ltr">{r.address}</span>
            )}
            <button
              type="button"
              aria-label="إزالة"
              onClick={() => external.onChange(external.value.filter((x) => x.address !== r.address))}
              className="text-amber-500 hover:text-amber-800"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        <input
          id={id}
          value={query}
          onChange={(e) => {
            const v = e.target.value;
            // فاصلة أو فاصلة منقوطة بعد عنوان كامل = أضفه.
            if (external && /[,;]$/.test(v) && parseRecipient(v)) {
              addExternal(parseRecipient(v)!);
              return;
            }
            setQuery(v);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && typed) {
              e.preventDefault();
              commitTyped();
            }
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            commitTyped();
            setTimeout(() => setOpen(false), 150);
          }}
          placeholder={
            value.length === 0 && !external?.value.length
              ? external
                ? 'ابحث باسم الموظف، أو اكتب بريدًا خارجيًا'
                : 'ابحث بالاسم أو اسم المستخدم'
              : ''
          }
          autoComplete="off"
          className="min-w-[8rem] flex-1 border-0 bg-transparent py-1 text-sm outline-none"
        />
      </div>
      {open && (
        <div
          role="listbox"
          aria-label={`اقتراحات ${label}`}
          data-testid="recipient-suggestions"
          className="absolute inset-x-0 top-full z-20 mt-1 max-h-80 overflow-y-auto overscroll-contain rounded-lg border border-gray-200 bg-white py-1 shadow-lg"
        >
          {!isLoading && query.trim() && found.length > 0 && (
            <p className="px-3 pb-1 pt-0.5 text-xs text-gray-500" data-testid="recipient-count">
              {found.length > MAX_SHOWN
                ? `${found.length} نتيجة — أول ${MAX_SHOWN}، اكتب كلمة كمان (أو الفرع) عشان تضيّق`
                : found.length === 1
                  ? 'نتيجة واحدة'
                  : `${found.length} نتيجة`}
            </p>
          )}
          {isLoading && (
            <div className="flex justify-center py-3">
              <Spinner size="sm" />
            </div>
          )}
          {!isLoading && matches.length === 0 && extMatches.length === 0 && !typed && (
            <p className="px-3 py-2 text-sm text-gray-400">
              لا نتائج{external ? ' — لعنوان خارجي اكتبه كاملًا (name@example.com)' : ''}
            </p>
          )}
          {matches.map((u) => (
            <button
              key={String(u.id)}
              type="button"
              role="option"
              aria-selected={false}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onChange([...value, String(u.id)]);
                setQuery('');
              }}
              data-testid="recipient-suggestion"
              className="flex w-full items-start gap-2 px-3 py-2 text-start text-sm text-gray-700 hover:bg-gray-50"
            >
              <span className="min-w-0 flex-1">
                <span className="block break-words">{u.full_name ?? u.username}</span>
                <span className="block text-xs text-gray-500">
                  {unitLabel(u) || 'بلا فرع'}
                  {u.full_name && u.username && <span className="text-gray-400"> · {u.username}</span>}
                </span>
              </span>
            </button>
          ))}
          {extMatches.map((c) => (
            <button
              key={c.address}
              type="button"
              role="option"
              aria-selected={false}
              data-testid="external-suggestion"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => addExternal({ address: c.address, name: c.name })}
              className="flex w-full items-start gap-2 px-3 py-2 text-start text-sm text-gray-700 hover:bg-gray-50"
            >
              <Globe className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <span className="min-w-0 flex-1">
                <span className="block break-words">{c.name || c.address}</span>
                <span className="block text-xs text-gray-500">
                  خارجي{c.name && <span dir="ltr"> · {c.address}</span>}
                </span>
              </span>
            </button>
          ))}
          {typed && !takenExt.has(typed.address.toLowerCase()) && !extMatches.some((c) => c.address === typed.address.toLowerCase()) && (
            <button
              type="button"
              role="option"
              aria-selected={false}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => addExternal(typed)}
              className="flex w-full items-center gap-2 px-3 py-2 text-start text-sm text-amber-800 hover:bg-amber-50"
            >
              <Globe className="h-4 w-4 shrink-0" />
              إضافة بريد خارجي: <span dir="ltr" className="font-mono text-xs">{typed.address}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const PRIORITY_STYLES: Record<Priority, string> = {
  low: 'bg-gray-100 text-gray-600',
  normal: 'bg-blue-50 text-blue-700',
  high: 'bg-amber-50 text-amber-700',
  urgent: 'bg-red-50 text-red-700',
};

export function PriorityBadge({ priority }: { priority: Priority }) {
  return (
    <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', PRIORITY_STYLES[priority])}>
      {PRIORITY_LABELS[priority]}
    </span>
  );
}

export function ClassificationBadge({ classification }: { classification: Classification }) {
  if (classification === 'normal') return null;
  return (
    <span className="rounded-full bg-purple-50 px-2 py-0.5 text-xs font-medium text-purple-700">
      {CLASSIFICATION_LABELS[classification]}
    </span>
  );
}

export function PrivacyNote({ className }: { className?: string }) {
  return (
    <p className={cn('flex items-center gap-1.5 text-xs text-gray-500', className)}>
      <Lock className="h-3.5 w-3.5 text-emerald-600" />
      تُحفظ المراسلة ومرفقاتها مشفّرة على الخادم، ولا تُعرض إلا لك وللمستلمين.
    </p>
  );
}

export function formatDate(iso: string | null): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}

export function formatDay(iso: string | null): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('ar', { dateStyle: 'medium' }).format(new Date(iso));
}

/**
 * المستلم المؤسسي المعلن: يرى المرسل قبل الإرسال أن المراسلة ستتاح للأرشيف
 * المركزي (docs/phase1/README §3 — ليس بابًا خلفيًا).
 */
export function ArchiveNotice() {
  return (
    <p className="rounded-lg bg-indigo-50 p-3 text-xs text-indigo-800" data-testid="archive-notice">
      ستُتاح هذه المراسلة وردودها <strong>للأرشيف المركزي</strong> (مستلم مؤسسي معلن): يفتحها ضباط الأرشيف المعتمدون
      فقط، وكل فتح يُسجَّل في سجل التدقيق.
    </p>
  );
}
