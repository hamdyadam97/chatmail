import { useRef, useState, type ClipboardEvent, type DragEvent, type ReactNode } from 'react';
import { Upload } from 'lucide-react';

import { cn } from '../lib/cn';

function hasFiles(e: DragEvent) {
  return Array.from(e.dataTransfer?.types ?? []).includes('Files');
}

/** Wraps a form part that takes files: drop files on it from the desktop, or
 * paste a copied file or screenshot (Ctrl+V) inside it, and they go to
 * `onFiles` — the same path as the «إرفاق» button, so its limits still apply.
 * Text pastes and drops pass through untouched. */
export function FileDrop({
  onFiles,
  disabled,
  className,
  label = 'أفلت الملفات هنا لإرفاقها',
  children,
  testId,
  accept,
}: {
  onFiles: (files: File[]) => void;
  /** Same as the input's accept ("application/pdf,image/png"): other dropped files are left out. */
  accept?: string;
  disabled?: boolean;
  className?: string;
  label?: string;
  children: ReactNode;
  testId?: string;
}) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const allowed = accept?.split(',').map((a) => a.trim()).filter(Boolean);
  const take = (files: File[]) => {
    const ok = allowed?.length
      ? files.filter((f) => allowed.some((a) => (a.endsWith('/*') ? f.type.startsWith(a.slice(0, -1)) : f.type === a)))
      : files;
    if (ok.length) onFiles(ok);
  };

  const enter = (e: DragEvent) => {
    if (disabled || !hasFiles(e)) return;
    e.preventDefault();
    depth.current += 1;
    setOver(true);
  };
  const leave = (e: DragEvent) => {
    if (disabled || !hasFiles(e)) return;
    depth.current = Math.max(0, depth.current - 1);
    if (depth.current === 0) setOver(false);
  };
  const dragOver = (e: DragEvent) => {
    if (disabled || !hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const drop = (e: DragEvent) => {
    depth.current = 0;
    setOver(false);
    if (disabled || !hasFiles(e)) return;
    e.preventDefault();
    take(Array.from(e.dataTransfer.files ?? []));
  };
  const paste = (e: ClipboardEvent) => {
    if (disabled) return;
    const files = Array.from(e.clipboardData?.files ?? []);
    if (!files.length) return;
    e.preventDefault();
    // A pasted screenshot comes as «image.png»: give it a name that says when.
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    take(files.map((f, i) =>
      /^image\.\w+$/i.test(f.name)
        ? new File([f], `لقطة-${stamp}${files.length > 1 ? `-${i + 1}` : ''}.${f.name.split('.').pop()}`, { type: f.type })
        : f));
  };

  return (
    <div
      className={cn('relative', className)}
      onDragEnter={enter}
      onDragLeave={leave}
      onDragOver={dragOver}
      onDrop={drop}
      onPaste={paste}
      data-testid={testId}
    >
      {children}
      {over && (
        <div
          className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-xl border-2 border-dashed border-primary-500 bg-primary-50/90 text-sm font-medium text-primary-800"
          data-testid="file-drop-overlay"
        >
          <Upload className="me-2 h-5 w-5" />
          {label}
        </div>
      )}
    </div>
  );
}
