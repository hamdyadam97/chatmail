/** تواريخ «متابعة الفروع»: الأسبوع من السبت، والتوقيت توقيت الرياض زي السيرفر. */
export function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function thisMonth(): string {
  return isoDay(new Date()).slice(0, 7);
}

/** السبت اللي بيبدأ به الأسبوع. */
export function saturdayOf(d: Date): string {
  return isoDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 1) % 7)));
}

/** أسبوع التقرير: من السبت للأربع الأسبوع اللي فات (آخر تقرير اتسلّم)، والخميس والجمعة الحالي لأنه وقت تسليمه (قرار 2026-12-26). */
export function reportWeek(now: Date = new Date()): string {
  const current = saturdayOf(now);
  const day = now.getDay();
  return day === 4 || day === 5 ? current : shiftWeek(current, -1);
}

export function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return isoDay(new Date(y, m - 1, d + n));
}

export function shiftWeek(iso: string, weeks: number): string {
  return addDays(iso, 7 * weeks);
}

const at = (iso: string) => new Date(`${iso}T12:00:00`);

export function dayLabel(iso: string): string {
  return new Intl.DateTimeFormat('ar', { weekday: 'long', day: 'numeric', month: 'long' }).format(at(iso));
}

export function shortDay(iso: string): string {
  return new Intl.DateTimeFormat('ar', { day: 'numeric', month: 'long' }).format(at(iso));
}

export function weekday(iso: string, style: 'long' | 'short' | 'narrow' = 'long'): string {
  return new Intl.DateTimeFormat('ar', { weekday: style }).format(at(iso));
}

export function timeLabel(iso: string | null): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('ar', { timeStyle: 'short' }).format(new Date(iso));
}

/** دقايق اليوم بتوقيت الرياض. */
export function riyadhMinutes(d: Date): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Riyadh', hour: '2-digit', minute: '2-digit' }).formatToParts(d);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return get('hour') * 60 + get('minute');
}

export function pct(v: number | null): string {
  return v === null ? '—' : `${v}%`;
}

export function monthDays(ym: string): string[] {
  const [y, m] = ym.split('-').map(Number);
  return Array.from({ length: new Date(y, m, 0).getDate() }, (_, i) => `${ym}-${String(i + 1).padStart(2, '0')}`);
}
