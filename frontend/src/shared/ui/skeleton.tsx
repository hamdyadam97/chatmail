import type { ReactNode } from 'react';
import { RotateCw } from 'lucide-react';
import { cn } from '../lib/cn';
import { toUserMessage } from '../api';
import { Button } from './button';
import { Card } from './card';

/** A grey block in the shape of what is coming. The pulse stops under «reduce motion». */
export function Skeleton({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cn('block animate-pulse rounded-md bg-gray-200/80 motion-reduce:animate-none', className)} />;
}

/** The loading area as screen readers hear it: «جارٍ تحميل …». */
export function SkeletonRegion({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div role="status" aria-busy="true" aria-label={`جارٍ تحميل ${label}`} className={className} data-testid="skeleton">
      {children}
    </div>
  );
}

/** Rows like the mail list's: an avatar, a name with a time, a subject and a preview line. */
export function RowsSkeleton({ label, rows = 6, avatar = true }: { label: string; rows?: number; avatar?: boolean }) {
  return (
    <SkeletonRegion label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex gap-3 border-b border-gray-100 px-3 py-2.5">
          {avatar && <Skeleton className="h-9 w-9 shrink-0 rounded-full" />}
          <div className="min-w-0 flex-1 space-y-1.5 py-0.5">
            <div className="flex justify-between gap-4">
              <Skeleton className={cn('h-3.5', i % 2 ? 'w-1/3' : 'w-2/5')} />
              <Skeleton className="h-3 w-10" />
            </div>
            <Skeleton className={cn('h-3.5', i % 3 ? 'w-3/4' : 'w-2/3')} />
            <Skeleton className="h-3 w-1/2" />
          </div>
        </div>
      ))}
    </SkeletonRegion>
  );
}

/** Cards like the announcements' and requests': a title, two lines and a footer. */
export function CardsSkeleton({ label, cards = 3 }: { label: string; cards?: number }) {
  return (
    <SkeletonRegion label={label} className="space-y-3">
      {Array.from({ length: cards }, (_, i) => (
        <Card key={i} className="space-y-3 p-4">
          <div className="flex items-center justify-between gap-4">
            <Skeleton className={cn('h-4', i % 2 ? 'w-2/5' : 'w-1/2')} />
            <Skeleton className="h-5 w-16 rounded-full" />
          </div>
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-4/5" />
          <div className="flex gap-3 pt-1">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-3 w-16" />
          </div>
        </Card>
      ))}
    </SkeletonRegion>
  );
}

/** A failed load: the server's message and «إعادة المحاولة» — never a skeleton left spinning. */
export function LoadError({ error, fallback, onRetry, className }: {
  error: unknown;
  fallback?: string;
  onRetry?: () => void;
  className?: string;
}) {
  return (
    <Card role="alert" className={cn('flex flex-wrap items-center justify-between gap-3 p-4 text-sm text-red-700', className)} data-testid="load-error">
      <span>{toUserMessage(error, fallback ?? 'تعذر التحميل')}</span>
      {onRetry && (
        <Button size="sm" variant="outline" onClick={onRetry} data-testid="load-retry">
          <RotateCw className="h-4 w-4" aria-hidden="true" />
          إعادة المحاولة
        </Button>
      )}
    </Card>
  );
}
