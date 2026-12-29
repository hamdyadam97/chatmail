/** «إرفاق ملف» في خانة تقرير القسم (2026-12-29): الملف يترفع مختوم على `/attachments/` وبيتربط بالخانة لما التقرير يتحفظ. */
import { useState } from 'react';
import { Download, Paperclip, X } from 'lucide-react';
import { Spinner } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { correspondenceApi, type AttachmentMeta } from '../correspondence/api';
import { downloadAttachment } from '../correspondence/content';
import { ATTACH_LABEL, MAX_BOX_FILES, type AttachMode } from './api';

/** ملف بينزل بالضغط (لأعضاء الاجتماع بس — الخادم بيتحقق). */
export function BoxFileChip({ meta, onRemove }: { meta: AttachmentMeta & { date?: string }; onRemove?: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-lg border border-gray-200 bg-white text-xs text-gray-700">
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await downloadAttachment(meta);
          } finally {
            setBusy(false);
          }
        }}
        className="inline-flex min-w-0 items-center gap-1.5 px-2 py-1 hover:bg-gray-50"
        data-testid="bm-box-file"
      >
        {busy ? <Spinner size="sm" /> : <Download className="h-3.5 w-3.5 shrink-0" />}
        <span className="truncate">{meta.name}</span>
      </button>
      {onRemove && (
        <button type="button" aria-label={`شيل ${meta.name}`} onClick={onRemove} className="pe-1.5 text-gray-400 hover:text-red-600">
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </span>
  );
}

/** ملفات خانة وهي بتتكتب: المحفوظة والجديدة، وزرار «إرفاق ملف». */
export function BoxFilesEditor({
  label,
  attach,
  files,
  onChange,
  onBusy,
}: {
  label: string;
  attach: AttachMode;
  files: AttachMeta[];
  onChange: (files: AttachMeta[]) => void;
  onBusy: (busy: boolean) => void;
}) {
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const room = MAX_BOX_FILES - files.length;
  const pick = async (list: FileList | null) => {
    const chosen = Array.from(list ?? []);
    if (!chosen.length) return;
    if (chosen.length > room) {
      setError(`حتى ${MAX_BOX_FILES} ملفات في الخانة.`);
      return;
    }
    setError(null);
    setUploading(chosen.length);
    onBusy(true);
    const done: AttachMeta[] = [];
    try {
      for (const f of chosen) {
        done.push(await correspondenceApi.upload(f));
        setUploading((n) => n - 1);
      }
    } catch (err) {
      setError(toUserMessage(err, 'تعذر رفع الملف'));
    } finally {
      onChange([...files, ...done]);
      setUploading(0);
      onBusy(false);
    }
  };
  if (attach === 'none' && !files.length) return null;
  return (
    <div className="space-y-1.5" data-testid="bm-box-files" data-box={label}>
      {files.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {files.map((m) => (
            <BoxFileChip key={m.id} meta={m} onRemove={() => onChange(files.filter((x) => x.id !== m.id))} />
          ))}
        </div>
      )}
      {attach !== 'none' && room > 0 && (
        <label className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-primary-700 hover:underline">
          {uploading ? <Spinner size="sm" /> : <Paperclip className="h-3.5 w-3.5" />}
          {uploading ? `بيترفع ${uploading}…` : 'إرفاق ملف'}
          {attach === 'required' && !files.length && <span className="text-red-600">(مطلوب)</span>}
          <input
            type="file"
            multiple
            className="sr-only"
            data-testid="bm-box-file-input"
            data-box={label}
            disabled={uploading > 0}
            onChange={(e) => {
              void pick(e.target.files);
              e.target.value = '';
            }}
          />
        </label>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}

type AttachMeta = AttachmentMeta;

/** اختيار «إرفاق ملف» جنب نوع الخانة. */
export function AttachSelect({ id, value, onChange, className }: { id: string; value: AttachMode; onChange: (v: AttachMode) => void; className?: string }) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value as AttachMode)} className={className ?? 'w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm'}>
      {(Object.keys(ATTACH_LABEL) as AttachMode[]).map((k) => (
        <option key={k} value={k}>
          {ATTACH_LABEL[k]}
        </option>
      ))}
    </select>
  );
}

/** ملفات خانة في التقرير الأسبوعي/الشهري: كل ملف بيومه، وبيتطبع باسمه. */
export function BoxFilesByDay({ files, day }: { files?: Array<AttachmentMeta & { date: string }>; day: (iso: string) => string }) {
  if (!files?.length) return null;
  return (
    <dd className="mt-1 flex flex-wrap gap-1.5" data-testid="bm-report-files">
      <span className="text-xs text-gray-500">{files.length === 1 ? 'ملف واحد' : `${files.length} ملفات`}:</span>
      {files.map((m) => (
        <span key={m.id} className="inline-flex items-center gap-1">
          <span className="text-xs text-gray-500">{day(m.date)}</span>
          <BoxFileChip meta={m} />
        </span>
      ))}
    </dd>
  );
}
