import { createBrowserRouter, Navigate, useLocation } from 'react-router-dom';
import { AppShell } from './AppShell';
import { RequireAuth } from '../features/auth/RequireAuth';
import LoginPage from '../features/auth/LoginPage';
import SupportPage from '../features/auth/SupportPage';
import { MailLayout } from '../features/mail/MailLayout';
import { ChatWorkspace } from '../features/chat/ChatWorkspace';
import { ApprovalsPages } from '../features/approvals/pages';
import { BranchAuditsPages } from '../features/branch-audits/pages';
import { TaskOrdersPages } from '../features/task-orders/pages';
import { BranchMeetingsPages } from '../features/branch-meetings/pages';
import { AnnouncementsPages } from '../features/announcements/pages';
import { EmployeesPages } from '../features/employees/pages';
import { OrgPages } from '../features/org/pages';
import { TitlesPage } from '../features/employees/TitlesPage';
import { RolesPages } from '../features/roles/pages';
import { ReportsPages } from '../features/reports/pages';
import { RequestCyclePage } from '../features/reports/RequestCyclePage';
import { NotificationsPages } from '../features/notifications/pages';
import { ArchivePage } from '../features/archive/pages';
import { SecurityPages } from '../features/security/pages';
import { LoginApprovalsPage } from '../features/security/LoginApprovalsPage';
import { AuditPages } from '../features/audit/pages';
import { SearchPage } from '../features/search/pages';
import { AdminHub, MoreHub, SettingsHub } from '../features/hub/pages';
import { ProfilePage } from '../features/profile/ProfilePage';
import { RequestTypesPage } from '../features/approvals/RequestTypesPage';
import { VerifySignaturePage } from '../features/approvals/VerifySignaturePage';
import { HomePage } from '../features/home/HomePage';
import { RemindersPage, ReminderDetailPage } from '../features/reminders/pages';
import { AppointmentsPage, AppointmentDetailPage } from '../features/appointments/pages';

/** تحويل يحافظ على ?query (روابط المسودات/الإحالة/البحث القديمة). */
function Redirect({ to }: { to: string }) {
  const { search } = useLocation();
  return <Navigate to={`${to}${search}`} replace />;
}

export const router = createBrowserRouter([
  { path: '/login', element: <LoginPage /> },
  { path: '/support', element: <SupportPage /> },
  {
    path: '/',
    element: (
      <RequireAuth>
        <AppShell />
      </RequireAuth>
    ),
    children: [
      { index: true, element: <Navigate to="/home" replace /> },
      { path: 'home', element: <HomePage /> },

      // البريد (Outlook): ثلاث لوحات
      { path: 'mail', element: <Navigate to="/mail/inbox" replace /> },
      { path: 'mail/compose', element: <MailLayout mode="compose" /> },
      { path: 'mail/:folder', element: <MailLayout /> },
      { path: 'mail/:folder/compose', element: <MailLayout mode="compose" /> },
      { path: 'mail/:folder/:id', element: <MailLayout /> },
      { path: 'correspondence/:id', element: <MailLayout mode="legacy" /> },
      { path: 'compose', element: <Redirect to="/mail/compose" /> },
      { path: 'inbox', element: <Redirect to="/mail/inbox" /> },
      { path: 'sent', element: <Redirect to="/mail/sent" /> },
      { path: 'drafts', element: <Redirect to="/mail/drafts" /> },
      { path: 'archived', element: <Redirect to="/mail/archived" /> },
      { path: 'important', element: <Redirect to="/mail/important" /> },
      { path: 'pending-replies', element: <Redirect to="/mail/pending" /> },

      // المحادثات (Slack)
      { path: 'chat', element: <ChatWorkspace /> },
      { path: 'chat/:conversationId', element: <ChatWorkspace /> },
      { path: 'direct-messages', element: <Redirect to="/chat" /> },
      { path: 'group-chats', element: <Redirect to="/chat" /> },
      { path: 'channels', element: <Redirect to="/chat" /> },

      { path: 'approvals', element: <ApprovalsPages.Approvals /> },
      { path: 'approvals/:id', element: <ApprovalsPages.Detail /> },
      { path: 'branch-audits', element: <BranchAuditsPages.List /> },
      { path: 'branch-audits/:id', element: <BranchAuditsPages.Detail /> },
      { path: 'task-orders', element: <TaskOrdersPages.List /> },
      { path: 'task-orders/:id', element: <TaskOrdersPages.Detail /> },
      { path: 'branch-meetings', element: <BranchMeetingsPages.List /> },
      { path: 'branch-meetings/weekly/:id', element: <BranchMeetingsPages.Weekly /> },
      { path: 'branch-meetings/wka/analysis', element: <BranchMeetingsPages.WkaAnalysis /> },
      { path: 'branch-meetings/wka/:id', element: <BranchMeetingsPages.Wka /> },
      { path: 'branch-meetings/branch/:id', element: <BranchMeetingsPages.BranchCard /> },
      { path: 'branch-meetings/compare', element: <BranchMeetingsPages.Compare /> },
      { path: 'branch-meetings/month/:id', element: <BranchMeetingsPages.MonthDetail /> },
      { path: 'branch-meetings/:id', element: <BranchMeetingsPages.Detail /> },
      { path: 'announcements', element: <AnnouncementsPages.Announcements /> },
      { path: 'announcements/new', element: <AnnouncementsPages.Compose /> },
      { path: 'announcements/:id', element: <AnnouncementsPages.Detail /> },
      { path: 'search', element: <SearchPage /> },
      { path: 'reminders', element: <RemindersPage /> },
      { path: 'reminders/:id', element: <ReminderDetailPage /> },
      { path: 'appointments', element: <AppointmentsPage /> },
      { path: 'appointments/:id', element: <AppointmentDetailPage /> },

      { path: 'admin', element: <AdminHub /> },
      { path: 'employees', element: <EmployeesPages.Employees /> },
      { path: 'titles', element: <TitlesPage /> },
      { path: 'institutes', element: <OrgPages.Institutes /> },
      { path: 'branches', element: <OrgPages.Branches /> },
      { path: 'departments', element: <OrgPages.Departments /> },
      { path: 'roles', element: <RolesPages.Roles /> },
      { path: 'request-types', element: <RequestTypesPage /> },
      { path: 'verify-signature', element: <VerifySignaturePage /> },
      { path: 'reports', element: <ReportsPages.Reports /> },
      { path: 'reports/request-cycle', element: <RequestCyclePage /> },
      { path: 'audit-logs', element: <AuditPages.AuditLogs /> },

      { path: 'settings', element: <SettingsHub /> },
      { path: 'profile', element: <ProfilePage /> },
      { path: 'more', element: <MoreHub /> },
      { path: 'notifications', element: <NotificationsPages.Notifications /> },
      { path: 'devices', element: <Redirect to="/security" /> },
      { path: 'recovery', element: <Redirect to="/security" /> },
      { path: 'archive', element: <ArchivePage /> },
      { path: 'security', element: <SecurityPages.Security /> },
      { path: 'login-approvals', element: <LoginApprovalsPage /> },
    ],
  },
  { path: '*', element: <Navigate to="/" replace /> },
]);
