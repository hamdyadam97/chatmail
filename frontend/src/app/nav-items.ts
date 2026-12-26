import type { LucideIcon } from 'lucide-react';
import { Home, BarChart3, Building2, CheckCheck, Contact, FolderTree, KeyRound, Lock, Mail, Megaphone, MessagesSquare, Network, ScrollText, Search, Settings, ShieldCheck, Bell, Archive, Menu, UserRound, FileSignature, AlarmClock, CalendarDays, Award, CalendarCheck2 } from 'lucide-react';

export interface RailItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** مسارات أخرى تُعدّ ضمن هذا القسم (لإبراز الأيقونة). */
  match: string[];
  /** يظهر فقط لمن يُعرض له قسم الإدارة (`show_admin`). */
  adminOnly?: boolean;
  /** يظهر فقط لمن له شيء في «متابعة الفروع» (`/branch-meetings/meta/`). */
  branchMeetings?: boolean;
}

/** مسارات قسم الإدارة — لا تُفتح لغير مدير النظام والمدير التنفيذي. */
export const ADMIN_PATHS = ['/admin', '/employees', '/institutes', '/branches', '/departments', '/roles', '/request-types', '/reports', '/audit-logs'];
// «/login-approvals» ليس منها: الموظف يرى فيها كود دخوله إن أرسله لنفسه.
/** الأرشيف ضمن القسم في الشريط، لكن رابطه يبقى لضابط الأرشيف (الخادم لا يعرضه إلا للضباط). */
const ADMIN_MATCH = [...ADMIN_PATHS, '/archive'];

/** شريط الأقسام الرئيسية (أسلوب Teams/Slack): أيقونة + اسم قصير. */
export const RAIL_ITEMS: RailItem[] = [
  { to: '/home', label: 'الرئيسية', icon: Home, match: ['/home'] },
  { to: '/mail/inbox', label: 'البريد', icon: Mail, match: ['/mail', '/correspondence', '/compose', '/inbox', '/sent', '/drafts'] },
  { to: '/chat', label: 'المحادثات', icon: MessagesSquare, match: ['/chat', '/direct-messages', '/group-chats', '/channels'] },
  { to: '/announcements', label: 'التعاميم', icon: Megaphone, match: ['/announcements'] },
  { to: '/approvals', label: 'الموافقات', icon: CheckCheck, match: ['/approvals', '/branch-audits', '/task-orders'] },
  { to: '/reminders', label: 'التذكيرات', icon: AlarmClock, match: ['/reminders'] },
  { to: '/appointments', label: 'المواعيد', icon: CalendarDays, match: ['/appointments'] },
  { to: '/branch-meetings', label: 'متابعة الفروع', icon: CalendarCheck2, match: ['/branch-meetings'], branchMeetings: true },
  { to: '/search', label: 'البحث', icon: Search, match: ['/search'] },
  {
    to: '/admin',
    label: 'الإدارة',
    icon: Building2,
    match: ADMIN_MATCH,
    adminOnly: true,
  },
];

export const RAIL_BOTTOM: RailItem[] = [
  { to: '/settings', label: 'الإعدادات', icon: Settings, match: ['/settings', '/profile', '/devices', '/security', '/recovery', '/notifications'] },
];

/** شريط الموبايل السفلي: أهم أربعة أقسام + «المزيد» (البحث والإدارة والإعدادات). */
const MOBILE_MAIN = ['/home', '/mail/inbox', '/approvals', '/chat'];
export const MOBILE_TABS: RailItem[] = [
  ...MOBILE_MAIN.map((to) => RAIL_ITEMS.find((i) => i.to === to)!),
  {
    to: '/more',
    label: 'المزيد',
    icon: Menu,
    match: [
      '/more',
      ...RAIL_ITEMS.filter((i) => !MOBILE_MAIN.includes(i.to)).flatMap((i) => i.match),
      ...RAIL_BOTTOM.flatMap((i) => i.match),
    ],
  },
];

export const MORE_ITEMS: HubItem[] = [
  { to: '/announcements', label: 'التعاميم', description: 'الواردة وما ينتظر إقرارك', icon: Megaphone },
  { to: '/reminders', label: 'التذكيرات', description: 'اجتماعات ومهام وتذكيرات لك ولغيرك', icon: AlarmClock },
  { to: '/appointments', label: 'المواعيد', description: 'اطلب موعدًا مع مدير، أو حدد أوقات استقبالك', icon: CalendarDays },
  { to: '/branch-meetings', label: 'متابعة الفروع', description: 'الاجتماع اليومي للفرع وتقريره', icon: CalendarCheck2, branchMeetings: true },
  { to: '/search', label: 'البحث', description: 'في بريدك ومحادثاتك وتعاميمك', icon: Search },
  { to: '/admin', label: 'الإدارة', description: 'الموظفون والهيكل والتقارير والأرشيف', icon: Building2, adminOnly: true },
  { to: '/settings', label: 'الإعدادات', description: 'الأمان والإشعارات', icon: Settings },
];

export interface HubItem {
  to: string;
  label: string;
  description: string;
  icon: LucideIcon;
  adminOnly?: boolean;
  branchMeetings?: boolean;
  /** يظهر فقط لمن يعرّف أنواع الطلبات (`can_define_types`) — مدير النظام. */
  defineTypes?: boolean;
  /** يظهر للمدير التنفيذي في «الإدارة» (الباقي لمدير النظام بس). */
  executive?: boolean;
}

export const ADMIN_ITEMS: HubItem[] = [
  { to: '/employees', label: 'الموظفون', description: 'الحسابات والعضويات والنقل', icon: Contact },
  { to: '/titles', label: 'الألقاب والمناصب', description: 'د. · م. … قبل الاسم، والمنصب بعده', icon: Award },
  { to: '/institutes', label: 'المعاهد', description: 'رموز المعاهد في الأرقام المرجعية', icon: Building2, executive: true },
  { to: '/branches', label: 'الفروع', description: 'فروع كل معهد', icon: Network, executive: true },
  { to: '/departments', label: 'الأقسام', description: 'شجرة الأقسام', icon: FolderTree, executive: true },
  { to: '/roles', label: 'الأدوار والصلاحيات', description: 'ما يمنحه كل دور والإسنادات', icon: Lock },
  { to: '/request-types', label: 'أنواع الطلبات', description: 'طلب صرف، إجازة… ومن يوقّع كل نوع', icon: FileSignature, defineTypes: true },
  { to: '/reports', label: 'التقارير', description: 'أعداد وأزمنة مجمّعة وحالة الخدمات', icon: BarChart3, executive: true },
  { to: '/login-approvals', label: 'طلبات الدخول', description: 'أكواد الدخول من الأجهزة الجديدة', icon: KeyRound },
  { to: '/audit-logs', label: 'سجل التدقيق', description: 'لمراقب الأمن المعلن', icon: ScrollText },
  { to: '/archive', label: 'الأرشيف المركزي', description: 'المراسلات المصنّفة للأرشفة — لضباط الأرشيف', icon: Archive },
];

export const SETTINGS_ITEMS: HubItem[] = [
  { to: '/profile', label: 'حسابي', description: 'بياناتي وبريدي وتغيير كلمة المرور', icon: UserRound },
  { to: '/security', label: 'الأمان', description: 'نشاط حسابي والأجهزة التي دخلت منها', icon: ShieldCheck },
  { to: '/notifications', label: 'الإشعارات', description: 'كل الإشعارات', icon: Bell },
];
