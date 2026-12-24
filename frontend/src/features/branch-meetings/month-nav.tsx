import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '../../shared/ui';
import { thisMonth } from './time';
import { monthLabel, shiftMonth } from './wka';

export function MonthNav({ month, onMonth }: { month: string; onMonth: (m: string) => void }) {
  return (
    <div className="flex items-center gap-1 print:hidden">
      <Button size="sm" variant="ghost" aria-label="الشهر السابق" onClick={() => onMonth(shiftMonth(month, -1))}>
        <ChevronRight className="h-4 w-4" />
      </Button>
      <span className="min-w-[6.5rem] text-center text-sm font-medium text-gray-800">{monthLabel(month)}</span>
      <Button size="sm" variant="ghost" aria-label="الشهر التالي" disabled={month >= thisMonth()} onClick={() => onMonth(shiftMonth(month, 1))}>
        <ChevronLeft className="h-4 w-4" />
      </Button>
    </div>
  );
}
