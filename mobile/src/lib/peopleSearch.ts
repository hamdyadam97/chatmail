/**
 * بحث الأسماء بالعربي: نفس توحيد الخادم (`apps/textsearch.py`) — الهمزات
 * (أ إ آ ٱ = ا)، ى = ي، ة = ه، ؤ = و، ئ = ي، من غير تشكيل ولا تطويل، والأرقام
 * الهندية = العربية. كل كلمة في البحث لازم تكون في أي خانة (الاسم أو اسم
 * المستخدم أو الفرع/القسم)، والأقرب أولًا: الاسم اللي يبدأ بالبحث، ثم كلمة في
 * الاسم تبدأ بأول كلمة، ثم الباقي.
 */
const DIACRITICS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g;
const MAP: Record<string, string> = { 'آ': 'ا', 'أ': 'ا', 'إ': 'ا', 'ٱ': 'ا', 'ى': 'ي', 'ة': 'ه', 'ؤ': 'و', 'ئ': 'ي', 'ـ': '' };

export function normalizeArabic(text: string | null | undefined): string {
  return (text ?? '')
    .normalize('NFKC')
    .replace(DIACRITICS, '')
    .replace(/[آأإٱىةؤئـ]/g, (c) => MAP[c])
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .toLowerCase();
}

function hasWord(haystack: string, word: string): boolean {
  if (haystack.includes(word)) return true;
  // «الجوده» تلاقي «جوده» زي الخادم.
  return word.length > 4 && word.startsWith('ال') && haystack.includes(word.slice(2));
}

/**
 * يرجّع اللي يطابق البحث مرتّبين (الأقرب أولًا). البحث الفاضي = الكل بنفس ترتيبهم.
 * `name` = الاسم المعروض، و`extra` = خانات تانية يتدوّر فيها (اسم المستخدم، الفرع...).
 */
export function searchPeople<T>(items: readonly T[], query: string, name: (t: T) => string | null | undefined, extra: (t: T) => (string | null | undefined)[] = () => []): T[] {
  const q = normalizeArabic(query).trim();
  if (!q) return [...items];
  const words = q.split(/\s+/);
  const scored: { item: T; score: number; index: number }[] = [];
  items.forEach((item, index) => {
    const n = normalizeArabic(name(item));
    const haystack = [n, ...extra(item).map(normalizeArabic)].join('\n');
    if (!words.every((w) => hasWord(haystack, w))) return;
    const score = n.startsWith(q) ? 0 : n.split(/\s+/).some((part) => part.startsWith(words[0])) ? 1 : 2;
    scored.push({ item, score, index });
  });
  scored.sort((a, b) => a.score - b.score || a.index - b.index);
  return scored.map((s) => s.item);
}

/** أقصى عدد بيتعرض تحت خانة البحث (والصفحة نفسها بتتسكرل). */
export const MAX_SHOWN = 50;

/** «12 نتيجة» فوق الاقتراحات، ولو أكتر من MAX_SHOWN يقول ضيّق. */
export function countLabel(n: number): string {
  if (n > MAX_SHOWN) return `${n} نتيجة — أول ${MAX_SHOWN}، اكتب كلمة كمان (أو الفرع) عشان تضيّق`;
  return n === 1 ? 'نتيجة واحدة' : `${n} نتيجة`;
}
