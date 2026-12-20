import { useEffect, useRef, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ClerkProvider, SignIn, SignUp, Show, useClerk } from '@clerk/react';
import { publishableKeyFromHost } from '@clerk/react/internal';
import { shadcn } from '@clerk/themes';
import { arSA } from '@clerk/localizations';
import {
  useGetMyAppProfile, getGetMyAppProfileQueryKey, useGetDashboardSummary, getGetDashboardSummaryQueryKey,
  useListBranches, getListBranchesQueryKey, useCreateBranch, useUpdateBranch,
  useListAppUsers, getListAppUsersQueryKey, useUpdateAppUser,
  useListStaffDepartments, getListStaffDepartmentsQueryKey, useCreateStaffDepartment, useUpdateStaffDepartment,
  useListDesignerCapabilities, getListDesignerCapabilitiesQueryKey, useCreateDesignerCapability, useUpdateDesignerCapability,
  useListUserInvitations, getListUserInvitationsQueryKey, useCreateUserInvitation, useRevokeUserInvitation,
  useListCustomers, getListCustomersQueryKey, useCreateCustomer, useGetCustomer, getGetCustomerQueryKey, useUpdateCustomer,
  useListOrders, getListOrdersQueryKey, useCreateOrder, useFindPossibleDuplicateOrders, getFindPossibleDuplicateOrdersQueryKey,
  useGetOrder, getGetOrderQueryKey, useUpdateOrder, useLinkIncomingReference, useAddOrderAttachment, useUpdateOrderItem,
  getGetDesignerRecommendationsQueryOptions, getGetDesignerRecommendationsQueryKey,
  getListDesignerTasksQueryKey,
  getListNotificationsQueryKey, useListNotifications, useMarkNotificationRead, useMarkAllNotificationsRead,
  getGetNotificationQueryKey, useGetNotification,
  useListOrderActivity, getListOrderActivityQueryKey, useRequestUploadUrl, useGetPrivateStorageObject, getGetPrivateStorageObjectQueryKey,
} from '@workspace/api-client-react';
import type { AppUser, GetDesignerRecommendationsQueryResult } from '@workspace/api-client-react';
import { Link, Route, Switch, Redirect, Router as WouterRouter, useLocation, useParams } from 'wouter';
import {
  Activity, ArrowDownToLine, ArrowLeft, ArrowUpRight, Bell, Building2, Check, CircleAlert, ClipboardCheck,
  ClipboardList, FileText, Layers, LayoutDashboard, LayoutGrid, Library, LoaderCircle, LogOut, PackageCheck, Plus, Search,
  Menu, MoreHorizontal, Settings2, ShieldCheck, Store, Upload, UsersRound, X,
} from 'lucide-react';
import NotFound from '@/pages/not-found';
import DesignerTasksPage from '@/pages/designer-tasks';
import DesignerTaskDetailsPage from '@/pages/designer-task-details';
import DesignerTasksArchivePage from '@/pages/designer-tasks-archive';
import ProjectBoardPage from '@/pages/project-board';
import PrepressApprovalsPage from '@/pages/prepress-approvals';
import PrepressLibraryPage from '@/pages/prepress-library';
import PrepressPlatesPage from '@/pages/prepress-plates';
import { OrderItemAddToPlate } from '@/components/order-item-add-to-plate';
import { DesignerDashboard } from '@/components/designer-dashboard';
import { prepressFetch, type MaterialEntry, type OrderItemPrepressStatus } from '@/lib/prepress-api';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import { StaffMultiSelect, type StaffMultiSelectOption } from '@/components/team/staff-multi-select';
import { EmployeeLifecycleDialog } from '@/components/team/employee-lifecycle-dialog';
import { DesignerWorkflowPanel } from '@/components/designer-workflow-panel';
import { productWorkflowLabels, ProductWorkflowBadge } from '@/lib/product-workflow';
import { designerSelectOptionLabel, eligibleDesignersForBranch } from '@/lib/designer-assignment';
import {
  createNotificationSoundState,
  ingestNotificationSnapshot,
  playPendingNotificationSounds,
  suppressNotificationSoundId,
  trackNotificationArrivals,
  type NotificationSoundState,
} from '@/lib/notification-arrivals';
import { consumeSystemAlertIds } from '@/lib/browser-push';
import { notificationTitleForUnreadState, updateNotificationFavicon } from '@/lib/notification-visuals';
import { BrowserPushControl } from '@/components/browser-push-control';
import { designerDesignStatusKeys, designStatusLabels, productionStatusLabels, productStatusLabels, displayStageStatus } from '@/lib/status-labels';
import '@/index.css';

const queryClient = new QueryClient();
const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');
const clerkPubKey = publishableKeyFromHost(window.location.hostname, import.meta.env.VITE_CLERK_PUBLISHABLE_KEY);
const clerkProxyUrl = import.meta.env.VITE_CLERK_PROXY_URL;
const stripBase = (path: string) => basePath && path.startsWith(basePath) ? path.slice(basePath.length) || '/' : path;
let sharedNotificationAudioContext: AudioContext | null = null;
const notificationSoundStateByUser = new Map<string, NotificationSoundState>();
function getNotificationSoundState(userId: string): NotificationSoundState {
  let state = notificationSoundStateByUser.get(userId);
  if (!state) {
    state = createNotificationSoundState();
    notificationSoundStateByUser.set(userId, state);
  }
  return state;
}
function resetNotificationClientState() {
  notificationSoundStateByUser.clear();
  const context = sharedNotificationAudioContext;
  sharedNotificationAudioContext = null;
  if (context && context.state !== 'closed') {
    void context.close().catch(() => {});
  }
}

const copy: Record<string, string> = {
  new: 'جديد', in_progress: 'قيد العمل', partially_ready: 'جاهز جزئياً', ready: 'جاهز',
  partially_delivered: 'تم التسليم جزئياً', completed: 'مكتمل', on_hold: 'معلّق', cancelled: 'ملغي',
  whatsapp: 'واتساب', messenger: 'ماسنجر', phone: 'اتصال هاتفي', manager_phone: 'هاتف المدير',
  in_person: 'حضوري', internal: 'داخلي', other: 'أخرى',
};
const roleNames: Record<string, string> = {
  admin: 'Admin', order_reception: 'استقبال الطلبات', designer: 'مصمم',
  production_employee: 'موظف إنتاج', delivery_coordinator: 'منسق تسليم',
};
type StaffField = 'role' | 'departmentIds' | 'skillIds' | 'specializationIds' | 'branchIds';
type StaffDraftValue = string | string[];
const statusClass = (s: string) => ['on_hold', 'cancelled'].includes(s) ? 'badge badge-red' :
  ['new', 'in_progress', 'partially_ready'].includes(s) ? 'badge badge-warn' : 'badge';
const displayStatus = (s?: string | null) => s ? copy[s] || s : '—';
const niceDate = (d?: string | null) => d ? new Intl.DateTimeFormat('ar', { dateStyle: 'medium' }).format(new Date(d)) : 'غير محدد';
const niceDateTime = (d?: string | null) => d ? new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(d)) : 'غير محدد';
const errText = (e: unknown) => e instanceof Error ? e.message : 'تعذّر إتمام العملية. حاول مرة أخرى.';

function Busy({ label = 'جارٍ تحميل البيانات' }: { label?: string }) {
  return <div className="panel" aria-live="polite"><div className="skeleton" /><p style={{ textAlign: 'center', color: '#718080' }}>{label}</p></div>;
}
function ErrorBox({ retry }: { retry?: () => void }) {
  return <div className="panel empty-state"><div className="empty-mark"><CircleAlert /></div><h3>تعذّر تحميل البيانات</h3><p>تحقق من الاتصال ثم أعد المحاولة.</p>{retry && <button className="btn btn-outline" onClick={retry} data-testid="button-retry">إعادة المحاولة</button>}</div>;
}
function Empty({ title, detail, action }: { title: string; detail: string; action?: ReactNode }) {
  return <div className="empty-state"><div className="empty-mark"><FileText size={25} /></div><h3>{title}</h3><p>{detail}</p>{action}</div>;
}
function PageTitle({ title, subtitle, action }: { title: string; subtitle: string; action?: ReactNode }) {
  return <div className="page-heading"><div><h1>{title}</h1><p>{subtitle}</p></div>{action}</div>;
}
function ClerkCacheReset() {
  const clerk = useClerk();
  const qc = useQueryClient();
  const previous = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const stop = clerk.addListener(({ user }: { user?: { id?: string } | null }) => {
      const id = user?.id ?? null;
      if (previous.current !== undefined && previous.current !== id) {
        resetNotificationClientState();
        qc.clear();
      }
      previous.current = id;
    });
    return stop;
  }, [clerk, qc]);
  return null;
}
function Home() {
  return <div className="welcome" dir="rtl">
    <section className="welcome-aside">
      <div className="brand-row" style={{ border: 0, padding: 0 }}><BrandLogo /><div><strong>مطبعة ابن خلدون</strong><div style={{ fontSize: 12, color: '#bfd0cb' }}>نظام متابعة الطلبات</div></div></div>
      <div className="welcome-copy"><div className="badge" style={{ background: '#31535a', color: '#d3e4dc' }}>للاستخدام الداخلي</div><h1>من استلام الطلب<br />إلى جاهزية التسليم.</h1><p>مساحة عمل فريق مطبعة ابن خلدون. سجّل الطلبات، تابع تقدم كل منتج، وابقَ على اطلاع بآخر المستجدات.</p></div>
      <div style={{ color: '#b9cbc5', fontSize: 13, position: 'relative', zIndex: 1 }}>إدارة موحّدة لفروع وفريق المطبعة</div>
    </section>
    <section className="welcome-main"><div className="welcome-card"><BrandLogo size={104} className="brand-logo-card" /><h2>مرحباً بكم</h2><p>سجّل الدخول بحساب العمل للانتقال إلى مساحة الفريق. الوصول إلى النظام مخصص لموظفي المطبعة.</p><Link href="/sign-in" className="btn btn-primary" style={{ width: '100%', minHeight: 52 }} data-testid="link-signin">تسجيل الدخول <ArrowLeft size={18} /></Link><p style={{ margin: '14px 0 0', textAlign: 'center', fontSize: 13 }}><Link href="/sign-up" style={{ color: '#286d64' }} data-testid="link-signup">إنشاء حساب</Link></p><div style={{ marginTop: 15, padding: 15, borderRadius: 11, background: '#ecefe8', color: '#61716f', fontSize: 13, lineHeight: 1.8 }}><ShieldCheck size={17} style={{ verticalAlign: 'middle', marginLeft: 7 }} />لا يكتمل الوصول إلا بحساب تمت دعوته أو تعيينه مسؤولاً للنظام.</div></div></section>
  </div>;
}
function BrandLogo({ size = 54, className = '' }: { size?: number; className?: string }) {
  return <img className={`brand-logo ${className}`} src={`${basePath}/ibn-khaldoun-logo.png`} alt="شعار شركة ابن خلدون للطباعة والنشر" width={size} height={size} />;
}
function AuthStatus() {
  const clerk = useClerk();
  const { data, isLoading, isError, refetch } = useGetMyAppProfile();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState('');
  const signOutAndOpenSignUp = async () => {
    setSigningOut(true);
    setSignOutError('');
    try {
      await clerk.signOut({ redirectUrl: `${basePath}/sign-up` });
    } catch (error) {
      setSigningOut(false);
      setSignOutError(errText(error));
    }
  };
  if (isLoading) return <main className="page-content"><Busy label="جارٍ التحقق من صلاحية الوصول" /></main>;
  if (isError) return <main className="page-content"><ErrorBox retry={() => void refetch()} /></main>;
  const pending = data?.state === 'pending_invitation';
  const needsSetup = data?.state === 'setup_required';
  const suspended = data?.state === 'suspended';
  return (
    <div className="welcome" dir="rtl">
      <section className="welcome-aside">
        <div className="brand-row" style={{ border: 0 }}>
          <BrandLogo />
          <strong>مطبعة ابن خلدون</strong>
        </div>
        <div className="welcome-copy">
          <h1>{pending ? 'حسابك بانتظار التفعيل.' : suspended ? 'تم إيقاف هذا الحساب.' : 'نجهّز مساحة العمل.'}</h1>
          <p>
            {pending
              ? 'لم يُفعّل مدير النظام هذا الحساب بعد.'
              : suspended
                ? 'تواصل مع مدير النظام إذا كنت تعتقد أن هذا الإيقاف غير مقصود.'
                : needsSetup
                  ? 'لم يُجهّز المسؤول الأول بعد. يحتاج مالك النظام إلى إعداد حساب مسؤول موثوق قبل تسجيل الدخول.'
                  : 'لم يكتمل إعداد وصول الشركة بعد. يرجى التواصل مع مدير النظام.'}
          </p>
        </div>
        <div>بوابة فريق العمل</div>
      </section>
      <section className="welcome-main">
        <div className="panel" style={{ maxWidth: 420 }}>
          <div className="empty-mark"><ShieldCheck /></div>
          <h2 style={{ marginTop: 0 }}>
            {pending ? 'دعوة قيد الانتظار' : suspended ? 'الوصول موقوف' : needsSetup ? 'الإعداد مطلوب' : 'تعذّر التحقق من الوصول'}
          </h2>
          <p style={{ color: '#718080', lineHeight: 1.8 }}>
            لا يمكن عرض بيانات العمل قبل تفعيل الوصول. إذا كنت تتوقع صلاحية نشطة، تواصل مع مسؤول النظام.
          </p>
          <div className="stack">
            <button className="btn btn-outline" onClick={() => void refetch()} data-testid="button-check-access">
              التحقق مجدداً
            </button>
            {pending && (
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => void signOutAndOpenSignUp()}
                disabled={signingOut}
                data-testid="button-signout-pending"
              >
                <LogOut size={17} />
                {signingOut ? 'جارٍ تسجيل الخروج...' : 'تسجيل الخروج ثم إنشاء حساب'}
              </button>
            )}
          </div>
          {signOutError && <p role="alert" style={{ color: '#a64434' }}>{signOutError}</p>}
        </div>
      </section>
    </div>
  );
}
function SignInPage() {
  return (
    <main className="sign-in-page" dir="rtl">
      <aside className="sign-in-brand-panel">
        <div className="sign-in-brand-lockup">
          <BrandLogo size={52} />
          <div>
            <strong>مطبعة ابن خلدون</strong>
            <span>إدارة الطلبات</span>
          </div>
        </div>
        <div className="sign-in-brand-copy">
          <span className="sign-in-brand-label">بوابة الموظفين</span>
          <h1>مساحة عمل واحدة لفريق المطبعة.</h1>
          <p>سجّل الدخول لمتابعة الطلبات وسير العمل.</p>
        </div>
        <span className="sign-in-brand-foot">تسجيل الدخول بحساب العمل</span>
      </aside>
      <section className="sign-in-main">
        <div className="sign-in-form-shell">
          <div className="sign-in-mobile-brand">
            <BrandLogo size={44} />
            <div>
              <strong>مطبعة ابن خلدون</strong>
              <span>بوابة الموظفين</span>
            </div>
          </div>
          <p className="sign-in-context">دخول آمن إلى مساحة العمل</p>
          <SignIn routing="path" path={`${basePath}/sign-in`} signUpUrl={`${basePath}/sign-up`} />
        </div>
      </section>
    </main>
  );
}
function SignUpPage() { return <div className="welcome-main" style={{ minHeight: '100dvh' }}><SignUp routing="path" path={`${basePath}/sign-up`} signInUrl={`${basePath}/sign-in`} /></div>; }

const navigation = [
  ['/dashboard', 'الرئيسية', LayoutDashboard], ['/orders', 'الطلبات', ClipboardList],
  ['/orders/board', 'لوحة متابعة الطلبات', LayoutGrid],
  ['/prepress/approvals', 'موافقات التصاميم', ClipboardCheck],
  ['/prepress/library', 'مكتبة الفرز', Library],
  ['/prepress/plates', 'البليتات والفرز', Layers],
  ['/customers', 'العملاء', UsersRound], ['/branches', 'الفروع', Store], ['/team', 'الفريق والصلاحيات', Building2],
] as const;
const designerSidebarNavigation = [
  ['/dashboard', 'الرئيسية', LayoutDashboard, 'link-nav-dashboard'],
  ['/designer-tasks', 'مهامي التصميمية', ClipboardCheck, 'link-nav-designer-tasks'],
  ['/prepress/library', 'مكتبة الفرز', Library, 'link-nav-prepress/library'],
  ['/prepress/plates', 'البليتات والفرز', Layers, 'link-nav-prepress/plates'],
  ['/designer-tasks/archive', 'أرشيف المهام المنجزة', ClipboardCheck, 'link-nav-designer-tasks-archive'],
] as const;
function Shell({ children }: { children: ReactNode }) {
  const [path] = useLocation();
  const clerk = useClerk();
  const queryClient = useQueryClient();
  const profile = useGetMyAppProfile();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const mobileNavigationRef = useRef<HTMLDivElement | null>(null);
  const mobileMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!mobileMenuOpen) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Node && !mobileNavigationRef.current?.contains(event.target)) {
        setMobileMenuOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileMenuOpen(false);
        mobileMenuButtonRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', closeOnOutsideClick);
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick);
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [mobileMenuOpen]);
  if (profile.isLoading) return <div className="page-content"><Busy label="جارٍ فتح مساحة العمل" /></div>;
  if (profile.isError || profile.data?.state !== 'active') return <AuthStatus />;
  const user = profile.data.user;
  const role = user?.role || '';
  const visibleNavigation = navigation.filter(([href]) =>
    href === '/orders' || href === '/customers' ? role !== 'designer' :
    href === '/branches' ? role === 'admin' :
    href === '/team' ? role === 'admin' :
    href === '/orders/board' ? role === 'admin' :
    href === '/prepress/approvals' ? role === 'admin' :
    href === '/prepress/library' ? ['admin', 'designer'].includes(role) :
    href === '/prepress/plates' ? ['admin', 'designer', 'production_employee'].includes(role) :
    true,
  );
  const canSeeDesignerTasks = role === 'designer';
  const canSeeProjectBoard = role === 'admin';
  const designerGeneralDataPage = role === 'designer' && (
    path === '/orders' || path.startsWith('/orders/') ||
    path === '/customers' || path.startsWith('/customers/')
  );
  const restrictedPage = designerGeneralDataPage ||
    (path === '/branches' && role !== 'admin') ||
    (path === '/team' && role !== 'admin') ||
    (path === '/orders/new' && !['admin', 'order_reception'].includes(role)) ||
    (path === '/orders/board' && !canSeeProjectBoard) ||
    (path === '/prepress/approvals' && role !== 'admin') ||
    (path === '/prepress/library' && !['admin', 'designer'].includes(role)) ||
    (path === '/prepress/plates' && !['admin', 'designer', 'production_employee'].includes(role)) ||
    ((path === '/designer-tasks' || /^\/designer-tasks\/\d+$/.test(path)) && !canSeeDesignerTasks) ||
    (path === '/designer-tasks/archive' && !['designer', 'admin'].includes(role));
  const fullName = [user?.firstName, user?.lastName].filter(Boolean).join(' ') || user?.email || '';
  const restrictedTitle = designerGeneralDataPage
    ? 'الطلبات والعملاء غير متاحين للمصممين'
    : path === '/designer-tasks' || /^\/designer-tasks\/\d+$/.test(path)
      ? 'هذه الصفحة مخصصة للمصممين'
      : path === '/orders/board'
        ? 'هذه اللوحة مخصصة للإدارة'
        : 'هذه الصفحة مخصصة للإدارة';
  const restrictedDetail = designerGeneralDataPage
    ? 'يمكنك الاطلاع على معلومات الطلب والعميل المرتبطة بمهامك من صفحة مهامي التصميمية.'
    : path === '/designer-tasks' || /^\/designer-tasks\/\d+$/.test(path)
      ? 'يمكن للمصمم عرض مهامه المسندة فقط.'
      : path === '/orders/board'
        ? 'يمكن لـ Admin متابعة الطلبات من هنا.'
        : 'لا يملك حسابك صلاحية إدارة الفروع أو الفريق.';
  const mobileNavigation = role === 'designer'
    ? designerSidebarNavigation.map(([href, label, Icon]) => [href, label, Icon] as const)
    : [
        ...visibleNavigation.map(([href, label, Icon]) => [href, label, Icon] as const),
        ...(role === 'admin' ? [['/designer-tasks/archive', 'أرشيف المهام المنجزة', ClipboardCheck] as const] : []),
      ];
  const signOut = async () => {
    setMobileMenuOpen(false);
    resetNotificationClientState();
    await queryClient.cancelQueries();
    queryClient.clear();
    await clerk.signOut({ redirectUrl: basePath || '/' });
  };
  return <div className="app-shell" dir="rtl">
    <aside className="sidebar">
      <div className="brand-row"><BrandLogo size={50} /><div><strong>ابن خلدون</strong><div style={{ fontSize: 11, color: '#b9cbc5' }}>إدارة الطلبات</div></div></div>
      <nav className="nav-links">
        {role === 'designer' ? (
          designerSidebarNavigation.map(([href, label, Icon, testId]) => (
            <Link href={href} key={href} className={`nav-link ${path === href || (href === '/designer-tasks' && path.startsWith('/designer-tasks/')) ? 'active' : ''}`} data-testid={testId}>
              <Icon size={19} />{label}
            </Link>
          ))
        ) : (
          <>
            {visibleNavigation.map(([href, label, Icon]) => <Link href={href} key={href} className={`nav-link ${path === href || (href === '/orders' && path.startsWith('/orders') && path !== '/orders/board') ? 'active' : ''}`} data-testid={`link-nav-${href.slice(1)}`}><Icon size={19} />{label}</Link>)}
            {role === 'admin' && <Link href="/designer-tasks/archive" className={`nav-link ${path === '/designer-tasks/archive' ? 'active' : ''}`} data-testid="link-nav-designer-tasks-archive"><ClipboardCheck size={19} />أرشيف المهام المنجزة</Link>}
          </>
        )}
      </nav>
      <div className="sidebar-foot">
        <div style={{ fontWeight: 700, color: '#f5f1e7' }}>{fullName}</div>
        <div>{roleNames[user?.role || ''] || user?.role}</div>
        <button className="nav-link" style={{ marginTop: 16, width: '100%', background: 'transparent', border: 0, cursor: 'pointer' }} onClick={() => void signOut()} data-testid="button-signout"><LogOut size={17} />تسجيل الخروج</button>
      </div>
    </aside>
    <div className="workspace">
      <header className="topbar">
        <div className="inline" style={{ color: '#60716f', fontSize: 14 }}><span style={{ width: 8, height: 8, borderRadius: 50, background: '#60a08b' }} />مساحة عمل مطبعة ابن خلدون</div>
        <div className="inline topbar-user-actions">
          <div className="mobile-navigation" ref={mobileNavigationRef}>
            <div className="mobile-navigation-panel" id="mobile-primary-navigation" hidden={!mobileMenuOpen}>
              <div className="mobile-navigation-heading">
                <strong>التنقل</strong>
                <span>{roleNames[user?.role || ''] || user?.role}</span>
              </div>
              <nav className="mobile-navigation-links" aria-label="التنقل الرئيسي">
                {mobileNavigation.map(([href, label, Icon]) => {
                  const isActive = path === href
                    || (href === '/orders' && path.startsWith('/orders/') && path !== '/orders/board')
                    || (href === '/customers' && path.startsWith('/customers/'))
                    || (href === '/designer-tasks' && /^\/designer-tasks\/\d+$/.test(path));
                  return <Link
                    href={href}
                    key={href}
                    className={`mobile-navigation-link${isActive ? ' active' : ''}`}
                    aria-current={isActive ? 'page' : undefined}
                    data-testid={`mobile-nav-${href.slice(1)}`}
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    <Icon size={19} aria-hidden="true" />
                    <span>{label}</span>
                    {isActive && <span className="mobile-navigation-current">الحالية</span>}
                  </Link>;
                })}
              </nav>
              <div className="mobile-navigation-footer">
                <button
                  type="button"
                  className="mobile-navigation-logout"
                  onClick={() => void signOut()}
                  data-testid="mobile-button-signout"
                >
                  <LogOut size={18} aria-hidden="true" />
                  <span>تسجيل الخروج</span>
                </button>
              </div>
            </div>
            <button
              ref={mobileMenuButtonRef}
              type="button"
              className="mobile-navigation-trigger"
              aria-label={mobileMenuOpen ? 'إغلاق قائمة التنقل' : 'فتح قائمة التنقل'}
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-primary-navigation"
              onClick={() => setMobileMenuOpen(open => !open)}
              data-testid="button-mobile-navigation"
            >
              {mobileMenuOpen ? <X size={22} aria-hidden="true" /> : <Menu size={22} aria-hidden="true" />}
            </button>
          </div>
          <NotificationsInbox key={user?.id || 'no-user'} userId={user?.id || ''} role={role} />
          <span className="topbar-user-name" title={fullName}>{fullName}</span>
          <span className="badge topbar-user-role">{roleNames[user?.role || ''] || user?.role}</span>
        </div>
      </header>
      <main className="page-content">{restrictedPage ? <div className="panel"><Empty title={restrictedTitle} detail={restrictedDetail} /></div> : children}</main>
    </div>
  </div>;
}
function NotificationsInbox({ role, userId }: { role: string; userId: string }) {
  const queryClient = useQueryClient();
  const [, setLocation] = useLocation();
  const inboxRef = useRef<HTMLDivElement | null>(null);
  const systemAlertIds = useRef<Set<number>>(new Set());
  const handledPushNotificationId = useRef<number | null>(null);
  const visualDetectedIds = useRef<Set<number> | null>(null);
  const arrivalTimer = useRef<number | null>(null);
  const crossTabChannel = useRef<BroadcastChannel | null>(null);
  const unreadRef = useRef(0);
  const notificationQueryKey = useMemo(
    () => [...getListNotificationsQueryKey(), userId],
    [userId],
  );
  const pushNotificationId = useMemo(() => {
    const rawId = new URLSearchParams(window.location.search).get('pushNotificationId');
    const id = Number(rawId);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }, []);
  const pushedNotification = useGetNotification(pushNotificationId ?? 0, {
    query: {
      queryKey: getGetNotificationQueryKey(pushNotificationId ?? 0),
      enabled: pushNotificationId !== null,
    },
  });
  const notifications = useListNotifications({
    query: {
      queryKey: notificationQueryKey,
      refetchOnMount: true,
      refetchOnWindowFocus: true,
      refetchInterval: (query) =>
        query.state.fetchStatus === 'fetching' ? false : 3_000,
      refetchIntervalInBackground: false,
      staleTime: 3_000,
    },
  });
  const markRead = useMarkNotificationRead();
  const markAllRead = useMarkAllNotificationsRead();
  const [open, setOpen] = useState(false);
  const [newNotificationArrived, setNewNotificationArrived] = useState(false);
  const unread = notifications.data?.filter(notification => !notification.readAt).length || 0;
  unreadRef.current = unread;
  useEffect(() => {
    const syncNotifications = () => {
      void queryClient.invalidateQueries({ queryKey: notificationQueryKey });
    };
    const channelName = `ibn-khaldoun-notifications-${userId}`;
    const channel = userId && typeof BroadcastChannel !== 'undefined'
      ? new BroadcastChannel(channelName)
      : null;
    crossTabChannel.current = channel;
    if (channel) {
      channel.onmessage = event => {
        if (event.data?.type === 'notification-read-state-changed') syncNotifications();
      };
    } else if (userId) {
      const storageKey = `${channelName}-changed`;
      const onStorage = (event: StorageEvent) => {
        if (event.key === storageKey) syncNotifications();
      };
      window.addEventListener('storage', onStorage);
      return () => {
        window.removeEventListener('storage', onStorage);
        crossTabChannel.current = null;
      };
    }
    return () => {
      channel?.close();
      if (crossTabChannel.current === channel) crossTabChannel.current = null;
    };
  }, [queryClient, notificationQueryKey, userId]);
  useEffect(() => {
    const titleElement = document.querySelector('title');
    if (!titleElement) return;
    const syncTitle = () => {
      const currentTitle = document.title;
      const nextTitle = notificationTitleForUnreadState(currentTitle, unreadRef.current > 0);
      if (currentTitle !== nextTitle) document.title = nextTitle;
    };
    const observer = new MutationObserver(syncTitle);
    observer.observe(titleElement, { childList: true, characterData: true, subtree: true });
    syncTitle();
    return () => {
      observer.disconnect();
      const currentTitle = document.title;
      const restoredTitle = notificationTitleForUnreadState(currentTitle, false);
      if (currentTitle !== restoredTitle) document.title = restoredTitle;
    };
  }, []);
  useEffect(() => {
    updateNotificationFavicon(unread > 0);
    const currentTitle = document.title;
    const nextTitle = notificationTitleForUnreadState(currentTitle, unread > 0);
    if (currentTitle !== nextTitle) document.title = nextTitle;
  }, [unread]);
  useEffect(() => {
    if (!notifications.data || !notifications.isFetchedAfterMount) return;
    const arrivals = trackNotificationArrivals(visualDetectedIds.current, notifications.data);
    visualDetectedIds.current = arrivals.seenIds;
    const hasNewUnread = arrivals.newIds.some(id =>
      notifications.data?.some(notification => notification.id === id && !notification.readAt),
    );
    if (!hasNewUnread) return;
    setNewNotificationArrived(true);
    if (arrivalTimer.current !== null) window.clearTimeout(arrivalTimer.current);
    arrivalTimer.current = window.setTimeout(() => {
      setNewNotificationArrived(false);
      arrivalTimer.current = null;
    }, 900);
  }, [notifications.data, notifications.isFetchedAfterMount]);
  useEffect(() => () => {
    if (arrivalTimer.current !== null) window.clearTimeout(arrivalTimer.current);
    updateNotificationFavicon(false);
  }, []);
  const getOrCreateAudioContext = (): AudioContext | null => {
    if (typeof window === 'undefined' || !window.AudioContext) {
      return null;
    }
    try {
      if (!sharedNotificationAudioContext || sharedNotificationAudioContext.state === 'closed') {
        sharedNotificationAudioContext = new window.AudioContext();
      }
      return sharedNotificationAudioContext;
    } catch {
      return null;
    }
  };
  const playQueuedSounds = (context: AudioContext) => {
    const soundState = getNotificationSoundState(userId);
    playPendingNotificationSounds(soundState, context);
  };
  const flushPendingSounds = () => {
    const soundState = getNotificationSoundState(userId);
    if (soundState.pendingIds.length === 0) return;
    const context = getOrCreateAudioContext();
    if (!context) return;
    if (context.state === 'running') {
      playQueuedSounds(context);
      return;
    }
    void context.resume().then(() => {
      if (context.state === 'running') {
        playQueuedSounds(context);
      }
    }).catch(() => {
      // Audio remains optional; a blocked browser must not affect notifications.
    });
  };
  const unlockAudio = () => {
    const context = getOrCreateAudioContext();
    if (!context) return;
    if (context.state === 'running') {
      playQueuedSounds(context);
      return;
    }
    void context.resume().then(() => {
      if (context.state === 'running') {
        playQueuedSounds(context);
      }
    }).catch(() => {
      // Audio remains optional; a blocked browser must not affect notifications.
    });
  };
  useEffect(() => {
    if (!notifications.data || !notifications.isFetchedAfterMount) return;
    let active = true;
    void consumeSystemAlertIds().then((storedSystemAlertIds) => {
      if (!active) {
        storedSystemAlertIds.forEach((id) => systemAlertIds.current.add(id));
        return;
      }
      const suppressedIds = new Set([
        ...storedSystemAlertIds,
        ...systemAlertIds.current,
      ]);
      systemAlertIds.current.clear();
      const soundState = getNotificationSoundState(userId);
      ingestNotificationSnapshot(soundState, notifications.data, suppressedIds);
      if (
        soundState.pendingIds.length > 0 &&
        typeof window !== 'undefined' &&
        window.AudioContext
      ) {
        flushPendingSounds();
      }
    });
    return () => {
      active = false;
    };
  }, [notifications.data, notifications.isFetchedAfterMount, userId]);
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onWorkerMessage = (event: MessageEvent) => {
      const data = event.data;
      if (
        !data ||
        data.type !== 'push-notification-arrived' ||
        !Number.isSafeInteger(data.notificationId)
      ) return;
      if (data.systemNotificationShown) {
        systemAlertIds.current.add(data.notificationId);
        suppressNotificationSoundId(getNotificationSoundState(userId), data.notificationId);
        void queryClient.invalidateQueries({ queryKey: notificationQueryKey });
        return;
      }
      if (data.foreground) {
        void queryClient.invalidateQueries({ queryKey: notificationQueryKey });
      }
    };
    navigator.serviceWorker.addEventListener('message', onWorkerMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onWorkerMessage);
  }, [queryClient, notificationQueryKey, userId]);
  useEffect(() => {
    const onUserInteraction = () => unlockAudio();
    document.addEventListener('pointerdown', onUserInteraction, { capture: true });
    document.addEventListener('keydown', onUserInteraction, { capture: true });
    document.addEventListener('click', onUserInteraction, { capture: true });
    return () => {
      document.removeEventListener('pointerdown', onUserInteraction, { capture: true });
      document.removeEventListener('keydown', onUserInteraction, { capture: true });
      document.removeEventListener('click', onUserInteraction, { capture: true });
    };
  }, [userId]);
  useEffect(() => {
    if (!open) return;
    const onDocumentPointerDown = (event: PointerEvent) => {
      if (!inboxRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDocumentPointerDown);
    document.addEventListener('keydown', onDocumentKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onDocumentPointerDown);
      document.removeEventListener('keydown', onDocumentKeyDown);
    };
  }, [open]);
  const broadcastReadStateChanged = () => {
    if (crossTabChannel.current) {
      crossTabChannel.current.postMessage({ type: 'notification-read-state-changed' });
      return;
    }
    try {
      localStorage.setItem(
        `ibn-khaldoun-notifications-${userId}-changed`,
        `${Date.now()}-${Math.random()}`,
      );
    } catch {
      // The current tab still refreshes its own notifications.
    }
  };
  const read = async (id: number) => {
    try {
      await markRead.mutateAsync({ notificationId: id });
      await queryClient.invalidateQueries({ queryKey: notificationQueryKey });
      broadcastReadStateChanged();
    } catch {
      await notifications.refetch();
    }
  };
  const markAllAsRead = async () => {
    if (!unread) return;
    try {
      await markAllRead.mutateAsync();
      await queryClient.invalidateQueries({ queryKey: notificationQueryKey });
      broadcastReadStateChanged();
    } catch {
      await notifications.refetch();
    }
  };
  const openNotification = async (notification: NonNullable<typeof notifications.data>[number]) => {
    if (!notification.readAt) await read(notification.id);
    setOpen(false);
    if (notification.kind === 'order_cancelled') {
      if (role === 'designer') {
        setLocation('/designer-tasks');
      } else if (notification.orderId) {
        setLocation(`/orders/${notification.orderId}`);
      }
    } else if (
      role === 'designer' &&
      notification.taskId &&
      notification.itemId &&
      notification.kind !== 'task_reassigned' &&
      notification.kind !== 'task_unassigned'
    ) {
      setLocation(`/designer-tasks/${notification.itemId}`);
    } else if (notification.orderId) {
      setLocation(`/orders/${notification.orderId}`);
    } else if (role === 'designer' && notification.taskId) {
      setLocation('/designer-tasks');
    }
  };
  useEffect(() => {
    if (
      pushNotificationId === null ||
      handledPushNotificationId.current === pushNotificationId
    ) return;
    if (pushedNotification.data) {
      handledPushNotificationId.current = pushNotificationId;
      void openNotification(pushedNotification.data);
    } else if (pushedNotification.isError) {
      handledPushNotificationId.current = pushNotificationId;
      setLocation('/dashboard');
    }
  }, [pushNotificationId, pushedNotification.data, pushedNotification.isError]);
  return <div ref={inboxRef} className="notification-inbox">
    <button className={`btn btn-outline notification-trigger ${unread > 0 ? 'has-unread' : ''}`} type="button" title="الإشعارات" aria-label={`الإشعارات، ${unread} غير مقروءة`} aria-expanded={open} aria-controls="notification-center" onClick={() => setOpen(value => !value)} data-testid="button-notification-center">
      <Bell className={`notification-bell ${unread > 0 ? 'has-unread' : ''} ${newNotificationArrived ? 'is-arriving' : ''}`} size={18} aria-hidden="true" />
      <span className={`notification-count ${unread > 0 ? 'has-unread' : 'is-zero'}`} aria-live="polite" data-testid="text-unread-notification-count">{unread}</span>
    </button>
    {open && <div id="notification-center" className="notification-popover" role="dialog" aria-label="مركز الإشعارات" dir="rtl">
      <div className="notification-popover-heading"><div><strong>مركز الإشعارات</strong><span>{unread} غير مقروءة</span></div>{unread > 0 && <button className="btn btn-quiet" type="button" onClick={() => void markAllAsRead()} disabled={markAllRead.isPending} data-testid="button-mark-all-notifications-read">قراءة الكل</button>}</div>
      <BrowserPushControl />
      {notifications.isLoading ? <p>جارٍ التحميل...</p> : notifications.isError ? <p role="alert">تعذّر تحميل الإشعارات.</p> : !notifications.data?.length ? <p>لا توجد إشعارات.</p> :
        notifications.data.map(notification => <button className={`notification-row ${notification.readAt ? 'is-read' : 'is-unread'}`} type="button" key={notification.id} onClick={() => void openNotification(notification)} data-testid={`button-notification-${notification.id}`}>
          {notification.kind === 'order_cancelled' && <span className="badge badge-red" style={{ alignSelf: 'flex-start', marginBottom: 4 }}>إلغاء طلب</span>}
          <span className="notification-message">{notification.message}</span>
          <small>{new Intl.DateTimeFormat('ar', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(notification.createdAt))}</small>
          <span className="notification-state">{notification.readAt ? 'مقروءة' : 'جديدة · اضغط لفتحها'}</span>
        </button>)}
    </div>}
  </div>;
}
function Protected({ children }: { children: ReactNode }) {
  return <Show when="signed-in"><Shell>{children}</Shell></Show>;
}
function Dashboard() {
  const profile = useGetMyAppProfile();
  const role = profile.data?.user?.role || '';
  const isDesigner = role === 'designer';
  if (isDesigner) return <DesignerDashboard />;
  return <GeneralDashboard role={role} />;
}
function GeneralDashboard({ role }: { role: string }) {
  const q = useGetDashboardSummary();
  const canCreateOrder = ['admin', 'order_reception'].includes(role);
  const data = q.data;
  const metrics = [
    ['إجمالي الطلبات', data?.totalOrders, ClipboardList], ['طلبات قيد التنفيذ', data?.activeOrders, Activity],
    ['بانتظار مسؤول', data?.ordersAwaitingAssignment, UsersRound], ['منتجات جاهزة للطباعة', data?.productWorkflowCounts.ready_for_printing, PackageCheck],
  ] as const;
  const visibleMetrics = role === 'admin'
    ? metrics.filter(([label]) => label !== 'بانتظار مسؤول')
    : metrics;
  const workflowCounts = data
    ? (Object.entries(data.productWorkflowCounts) as Array<[keyof typeof data.productWorkflowCounts, number]>)
        .filter(([, count]) => count > 0)
    : [];
  return <><PageTitle title="الرئيسية" subtitle="ملخص الطلبات وسير العمل في الفروع." action={canCreateOrder ? <Link href="/orders/new" className="btn btn-primary" data-testid="button-new-order"><Plus size={18} />طلب جديد</Link> : undefined} />
    {q.isLoading ? <div className="metric-grid">{visibleMetrics.map(([label]) => <div className="skeleton" key={label} />)}</div> : q.isError ? <ErrorBox retry={() => void q.refetch()} /> : <div className="metric-grid">{visibleMetrics.map(([label, value, Icon]) => <div className="metric" key={label}><div className="metric-label">{label}<span className="metric-icon"><Icon size={18} /></span></div><div className="metric-value" data-testid={`metric-${label}`}>{value ?? 0}</div></div>)}</div>}
    {!q.isLoading && !q.isError && data && data.totalOrders === 0 && <div className="panel"><Empty title="لا توجد طلبات مسجلة" detail="ستظهر مؤشرات الطلبات هنا بعد تسجيل أول طلب للشركة." action={canCreateOrder ? <Link href="/orders/new" className="btn btn-primary">تسجيل أول طلب</Link> : undefined} /></div>}
    {!q.isLoading && !q.isError && data && <div className="panel" style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}><div style={{ flex: 1, minWidth: 170 }}><div className="metric-label">العملاء المسجلون</div><strong style={{ fontSize: 24 }}>{data.totalCustomers}</strong></div><div style={{ flex: 1, minWidth: 170 }}><div className="metric-label">الفروع النشطة</div><strong style={{ fontSize: 24 }}>{data.totalBranches}</strong></div><Link href="/orders" className="btn btn-quiet">عرض الطلبات <ArrowUpRight size={17} /></Link></div>}
    {!q.isLoading && !q.isError && data && <section className="panel workflow-count-panel" aria-label="أعداد المنتجات حسب الحالة"><div className="board-section-caption"><div><span className="board-section-mark"><Activity size={16} /></span><div><h2>حالات المنتجات</h2><p>الأعداد تخص المنتجات في الطلبات غير المعلّقة أو الملغاة.</p></div></div></div><div className="workflow-count-grid">{workflowCounts.map(([status, count]) => <div className="workflow-count-item" key={status}><ProductWorkflowBadge status={status as keyof typeof productWorkflowLabels} /><strong>{count}</strong></div>)}{!workflowCounts.length && <span className="board-no-products">لا توجد منتجات في الطلبات النشطة.</span>}</div></section>}
    {!q.isLoading && !q.isError && data && data.workflowOrders.length > 0 && <section className="panel workflow-order-panel"><div className="board-section-caption"><div><span className="board-section-mark"><ClipboardList size={16} /></span><div><h2>حالة كل منتج حسب الطلب</h2><p>تظهر المنتجات بحالاتها الفردية دون دمجها في حالة واحدة للطلب.</p></div></div><span className="board-count">{data.workflowOrders.length} طلب</span></div><div className="workflow-order-list">{data.workflowOrders.map(order => <div className="workflow-order-row" key={order.id}><div className="workflow-order-head"><Link href={`/orders/${order.id}`} className="workflow-order-number">{order.orderNumber}</Link><strong>{order.customerName}</strong>{order.orderExceptionStatus !== 'none' && <span className={`badge ${order.orderExceptionStatus === 'cancelled' ? 'badge-red' : 'badge-warn'}`}>{order.orderExceptionStatus === 'cancelled' ? 'الطلب ملغي' : 'الطلب معلّق'}</span>}</div><div className="workflow-product-list">{order.workflowItems.map(item => <div className="workflow-product-row" key={item.id}><span>{item.productName}</span><ProductWorkflowBadge status={item.workflowStatus} /></div>)}{!order.workflowItems.length && <span className="board-no-products">لا توجد منتجات مسجلة.</span>}</div></div>)}</div></section>}
  </>;
}
function Orders() {
  const [search, setSearch] = useState('');
  const [, setLocation] = useLocation();
  const [workflowStatus, setWorkflowStatus] = useState('');
  const [showCancelled, setShowCancelled] = useState(false);
  const profile = useGetMyAppProfile();
  const canCreateOrder = ['admin', 'order_reception'].includes(profile.data?.user?.role || '');
  const canUseBoard = profile.data?.user?.role === 'admin';
  const params = useMemo(() => ({
    search: search || undefined,
    workflowStatus: workflowStatus ? workflowStatus as never : undefined,
    orderExceptionStatus: showCancelled ? 'cancelled' as const : undefined,
    limit: 100,
  }), [search, workflowStatus, showCancelled]);
  const q = useListOrders(params);
  return <><PageTitle title={showCancelled ? 'الطلبات الملغاة' : 'الطلبات'} subtitle={showCancelled ? 'سجل الطلبات الملغاة متاح للمراجعة دون تعديل سير العمل.' : 'تابع حالة كل منتج داخل الطلب، مع بقاء تعليق الطلب كاستثناء منفصل.'} action={<div className="inline">{canUseBoard && <Link href="/orders/board" className="btn btn-outline" data-testid="link-orders-board">لوحة متابعة الطلبات</Link>}{canCreateOrder && !showCancelled ? <Link href="/orders/new" className="btn btn-primary" data-testid="button-new-order"><Plus size={18} />طلب جديد</Link> : undefined}</div>} />
    <div className="toolbar" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
      <div className="inline" role="tablist" aria-label="تصفية الطلبات">
        <button type="button" role="tab" aria-selected={!showCancelled} className={showCancelled ? 'btn btn-outline' : 'btn btn-primary'} onClick={() => setShowCancelled(false)} data-testid="tab-active-orders">الطلبات</button>
        <button type="button" role="tab" aria-selected={showCancelled} className={showCancelled ? 'btn btn-primary' : 'btn btn-outline'} onClick={() => setShowCancelled(true)} data-testid="tab-cancelled-orders">الطلبات الملغاة</button>
      </div>
      <div style={{ position: 'relative', flex: 1, minWidth: 220 }}><Search size={18} style={{ position: 'absolute', right: 13, top: 14, color: '#758480' }} /><input className="input" style={{ paddingRight: 40 }} placeholder="رقم الطلب أو العميل" value={search} onChange={e => setSearch(e.target.value)} data-testid="input-search-orders" /></div><select className="select" style={{ maxWidth: 280 }} value={workflowStatus} onChange={e => setWorkflowStatus(e.target.value)} data-testid="select-order-status"><option value="">كل حالات المنتجات</option>{Object.entries(productWorkflowLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select>
    </div>
     {q.isLoading ? <Busy /> : q.isError ? <ErrorBox retry={() => void q.refetch()} /> : !q.data?.length ? <div className="panel"><Empty title={showCancelled ? 'لا توجد طلبات ملغاة' : search || workflowStatus ? 'لا توجد نتائج مطابقة' : 'لا توجد طلبات حتى الآن'} detail={showCancelled ? 'ستظهر هنا الطلبات الملغاة للمراجعة التاريخية.' : search || workflowStatus ? 'جرّب تغيير كلمات البحث أو حالة المنتج.' : 'سيظهر هنا كل طلب جديد يتم تسجيله في النظام.'} action={canCreateOrder && !showCancelled && !search && !workflowStatus ? <Link href="/orders/new" className="btn btn-primary">إنشاء طلب</Link> : undefined} /></div> : <>
       {!showCancelled && <div className="orders-mobile-list" aria-label="الطلبات">
         {q.data.map(o => <Link key={o.id} href={`/orders/${o.id}`} className="orders-mobile-card" data-testid={`mobile-order-${o.id}`}>
           <dl className="orders-mobile-field orders-mobile-order-field">
             <dt>الطلب / العميل</dt>
             <dd>
               <strong>{o.orderNumber}</strong>
               <span>{o.customer.name}</span>
               {o.orderExceptionStatus !== 'none' && <span className={`badge ${o.orderExceptionStatus === 'cancelled' ? 'badge-red' : 'badge-warn'}`}>{o.orderExceptionStatus === 'cancelled' ? 'الطلب ملغي' : 'الطلب معلّق'}</span>}
             </dd>
           </dl>
           <dl className="orders-mobile-field">
             <dt>الفرع / المنتجات</dt>
             <dd>
               <strong>{o.branch.name}</strong>
               <ul>{o.workflowItems.map(item => <li key={item.id}>{item.productName}</li>)}</ul>
               {!o.workflowItems.length && <span className="board-no-products">لا توجد منتجات.</span>}
             </dd>
           </dl>
           <dl className="orders-mobile-field">
             <dt>حالة المنتجات</dt>
             <dd className="orders-mobile-statuses">
               {o.workflowItems.map(item => <ProductWorkflowBadge key={item.id} status={item.workflowStatus} />)}
               {!o.workflowItems.length && <span className="board-no-products">—</span>}
             </dd>
           </dl>
         </Link>)}
       </div>}
       {showCancelled && <div className="orders-mobile-list cancelled-orders-mobile-list" aria-label="الطلبات الملغاة">
         {q.data.map(o => <Link key={o.id} href={`/orders/${o.id}`} className="orders-mobile-card cancelled-orders-mobile-card" data-testid={`mobile-cancelled-order-${o.id}`}>
           <dl className="orders-mobile-field orders-mobile-order-field">
             <dt>الطلب / العميل</dt>
             <dd>
               <strong>{o.orderNumber}</strong>
               <span>{o.customer.name}</span>
               <span className="badge badge-red">الطلب ملغي</span>
             </dd>
           </dl>
           <dl className="orders-mobile-field">
             <dt>الفرع / المنتجات</dt>
             <dd>
               <strong>{o.branch.name}</strong>
               <ul>{o.workflowItems.map(item => <li key={item.id}>{item.productName}</li>)}</ul>
               {!o.workflowItems.length && <span className="board-no-products">لا توجد منتجات.</span>}
             </dd>
           </dl>
           <dl className="orders-mobile-field">
             <dt>حالة المنتجات</dt>
             <dd className="orders-mobile-statuses">
               {o.workflowItems.map(item => <ProductWorkflowBadge key={item.id} status={item.workflowStatus} />)}
               {!o.workflowItems.length && <span className="board-no-products">—</span>}
             </dd>
           </dl>
           <dl className="orders-mobile-field orders-mobile-cancellation-field">
             <dt>بيانات الإلغاء</dt>
             <dd>
               <span><small>تاريخ الإلغاء</small>{o.cancelledAt ? niceDate(o.cancelledAt) : '—'}</span>
               <span><small>سبب الإلغاء</small>{o.cancellationReason || '—'}</span>
             </dd>
           </dl>
         </Link>)}
       </div>}
       <div className={`table-wrap orders-desktop-table-wrap ${showCancelled ? 'orders-cancelled-table-wrap' : 'orders-active-table-wrap'}`}><table><thead><tr><th>رقم الطلب</th><th>العميل</th><th>الفرع</th><th>حالة المنتجات</th><th>المصمم</th><th>المسؤول</th><th>الموعد المطلوب</th>{showCancelled && <><th>تاريخ الإلغاء</th><th>سبب الإلغاء</th></>}</tr></thead><tbody>{q.data.map(o => {
         const assignedDesigners = [...new Set(o.workflowItems.map(item => item.designerName?.trim()).filter(Boolean))];
         return <tr key={o.id} data-clickable="true" onClick={() => setLocation(`/orders/${o.id}`)} data-testid={`row-order-${o.id}`}><td style={{ fontWeight: 700, color: '#286d64' }}>{o.orderNumber}{o.orderExceptionStatus !== 'none' && <div><span className={`badge ${o.orderExceptionStatus === 'cancelled' ? 'badge-red' : 'badge-warn'}`}>{o.orderExceptionStatus === 'cancelled' ? 'الطلب ملغي' : 'الطلب معلّق'}</span></div>}</td><td>{o.customer.name}</td><td>{o.branch.name}</td><td><div className="workflow-product-list">{o.workflowItems.map(item => <div className="workflow-product-row" key={item.id}><span>{item.productName}</span><ProductWorkflowBadge status={item.workflowStatus} /></div>)}{!o.workflowItems.length && <span className="board-no-products">لا توجد منتجات.</span>}</div></td><td>{assignedDesigners.length ? assignedDesigners.join('، ') : 'غير معيّن'}</td><td>{o.responsibleUser ? [o.responsibleUser.firstName, o.responsibleUser.lastName].filter(Boolean).join(' ') || o.responsibleUser.email : 'غير معيّن'}</td><td>{niceDate(o.requestedDeliveryDate)}</td>{showCancelled && <><td>{o.cancelledAt ? niceDate(o.cancelledAt) : '—'}</td><td>{o.cancellationReason || '—'}</td></>}</tr>;
       })}</tbody></table></div>
     </>}
  </>;
}
type ItemDraft = { productName: string; quantity: string; unit: string; specifications: string; dimensions: string; material: string; requiresSorting: boolean; printerType: string; templateType: string; designType: 'new_design' | 'modification' | 'ready_to_print' | ''; designBrief: string; customerRequirements: string; designInternalNotes: string; requiredCapabilityIds: number[]; designerUserId: string; files: File[] };
const blankItem = (): ItemDraft => ({ productName: '', quantity: '1', unit: '', specifications: '', dimensions: '', material: '', requiresSorting: false, printerType: '', templateType: '', designType: '', designBrief: '', customerRequirements: '', designInternalNotes: '', requiredCapabilityIds: [], designerUserId: '', files: [] });
function NewOrder() {
  const qc = useQueryClient(); const [, setLoc] = useLocation();
  const [customerId, setCustomerId] = useState(''); const [isNewCustomer, setIsNewCustomer] = useState(false);
  const [customerName, setCustomerName] = useState(''); const [phone, setPhone] = useState('');
  const [branchId, setBranchId] = useState(''); const [source, setSource] = useState('whatsapp'); const [sourceDetails, setSourceDetails] = useState('');
  const [delivery, setDelivery] = useState(''); const [notes, setNotes] = useState(''); const [items, setItems] = useState<ItemDraft[]>([blankItem()]);
  const [files, setFiles] = useState<File[]>([]); const [formError, setFormError] = useState(''); const [createdOrderId, setCreatedOrderId] = useState<number | null>(null);
  const customers = useListCustomers({ limit: 100 }); const branches = useListBranches({ includeInactive: false });
  const team = useListAppUsers({ query: { queryKey: getListAppUsersQueryKey() } });
  const branchDesigners = useMemo(
    () => (branchId ? eligibleDesignersForBranch(team.data || [], Number(branchId)) : []),
    [team.data, branchId],
  );
  const capabilities = useListDesignerCapabilities({ query: { queryKey: getListDesignerCapabilitiesQueryKey() } });
  const materialsList = useQuery({ queryKey: ['prepress-materials'], queryFn: () => prepressFetch<MaterialEntry[]>('/materials') });
  const createCustomer = useCreateCustomer(); const createOrder = useCreateOrder(); const requestUpload = useRequestUploadUrl(); const attach = useAddOrderAttachment();
  const duplicates = useFindPossibleDuplicateOrders({ phone }, { query: { enabled: phone.replace(/\D/g, '').length >= 7, queryKey: getFindPossibleDuplicateOrdersQueryKey({ phone }) } });
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setFormError('');
    let savedOrderId: number | null = null;
    try {
      if (!items.length || items.some(i => !i.productName.trim() || Number(i.quantity) <= 0)) { setFormError('أضف منتجاً واحداً على الأقل وتأكد من صحة الكمية.'); return; }
      if ([...files, ...items.flatMap(item => item.files)].some(file => file.size > 25 * 1024 * 1024)) { setFormError('يجب ألا يتجاوز حجم كل ملف 25 ميغابايت.'); return; }
      let id = Number(customerId);
      if (isNewCustomer) {
        if (!customerName.trim()) { setFormError('اكتب اسم العميل.'); return; }
        const c = await createCustomer.mutateAsync({ data: { name: customerName.trim(), phone: phone || null } });
        id = c.id;
        setCustomerId(String(c.id));
        setIsNewCustomer(false);
        await qc.invalidateQueries({ queryKey: getListCustomersQueryKey() });
      }
      if (!id || !branchId) { setFormError('اختر العميل والفرع قبل المتابعة.'); return; }
      const order = await createOrder.mutateAsync({ data: { customerId: id, branchId: Number(branchId), source: source as never, sourceDetails: sourceDetails || null, requestedDeliveryDate: delivery || null, notes: notes || null, items: items.map(i => ({ productName: i.productName.trim(), quantity: Number(i.quantity), unit: i.unit || null, specifications: i.specifications || null, dimensions: i.dimensions || null, material: i.material || null, requiresSorting: i.requiresSorting, printerType: i.printerType || null, templateType: i.templateType || null, designType: i.designType || null, designRequired: !!i.designType, designBrief: i.designType ? i.designBrief || null : null, customerRequirements: i.designType ? i.customerRequirements || null : null, designInternalNotes: i.designType ? i.designInternalNotes || null : null, requiredCapabilityIds: i.designType ? i.requiredCapabilityIds : [], designerUserId: i.designerUserId || null })) } });
      savedOrderId = order.id;
      setCreatedOrderId(order.id);
      const failedUploads: string[] = [];
      const uploadFile = async (file: File, itemId?: number) => {
        try {
          const contentType = file.type || 'application/octet-stream';
          const uploaded = await requestUpload.mutateAsync({ data: { orderId: order.id, ...(itemId ? { itemId } : {}), name: file.name, size: file.size, contentType } });
          const response = await fetch(uploaded.uploadURL, { method: 'PUT', headers: { 'Content-Type': contentType }, body: file });
          if (!response.ok) throw new Error(`تعذّر رفع ${file.name}`);
          await attach.mutateAsync({ orderId: order.id, data: { fileName: file.name, objectPath: uploaded.objectPath, contentType, fileSize: file.size, ...(itemId ? { itemId } : {}) } });
        } catch { failedUploads.push(`${file.name}${itemId ? ` (المنتج ${items.findIndex((_, idx) => order.items?.[idx]?.id === itemId) + 1})` : ' (ملف الطلب)'}`); }
      };
      for (const file of files) await uploadFile(file);
      for (const [index, item] of items.entries()) {
        const createdItem = order.items?.[index];
        if (!createdItem && item.files.length) { failedUploads.push(...item.files.map(file => `${file.name} (تعذّر تحديد المنتج)`)); continue; }
        for (const file of item.files) await uploadFile(file, createdItem?.id);
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: getListOrdersQueryKey() }),
        qc.invalidateQueries({ queryKey: ['/api/orders/project-board'] }),
        qc.invalidateQueries({ queryKey: getGetDashboardSummaryQueryKey() }),
        qc.invalidateQueries({ queryKey: getGetOrderQueryKey(order.id) }),
        qc.invalidateQueries({ queryKey: getListDesignerTasksQueryKey() }),
      ]);
      if (failedUploads.length) {
        setFormError(`تم حفظ الطلب ${order.id}، لكن تعذّر إرفاق الملفات التالية: ${failedUploads.join('، ')}. افتح الطلب لمتابعة الملفات؛ لا تُعد إنشاء الطلب.`);
        return;
      }
      setLoc(`/orders/${order.id}`);
    } catch (err) {
      setFormError(savedOrderId
        ? `تم حفظ الطلب ${savedOrderId}، لكن تعذّر إكمال رفع أو ربط المرفقات. افتح الطلب وتابع الملفات دون إنشاء طلب جديد. ${errText(err)}`
        : errText(err));
    }
  };
  const busy = createOrder.isPending || createCustomer.isPending || requestUpload.isPending || attach.isPending;
  return <><PageTitle title="طلب جديد" subtitle="سجّل العميل والتفاصيل الأساسية، ثم أضف المنتجات والملفات الأصلية." action={<Link href="/orders" className="btn btn-outline"><ArrowLeft size={17} />العودة</Link>} />
    <form className="panel" onSubmit={submit}>
      <div className="form-grid">
        <div className="field"><label>العميل</label>{isNewCustomer ? <div className="inline"><input required className="input" placeholder="اسم العميل" value={customerName} onChange={e => setCustomerName(e.target.value)} data-testid="input-new-customer-name" /><button type="button" className="btn btn-quiet" onClick={() => setIsNewCustomer(false)}>اختيار مسجل</button></div> : <div className="inline"><select className="select" value={customerId} onChange={e => setCustomerId(e.target.value)} data-testid="select-order-customer"><option value="">اختر العميل</option>{(customers.data || []).map(c => <option key={c.id} value={c.id}>{c.name}{c.phone ? ` · ${c.phone}` : ''}</option>)}</select><button type="button" className="btn btn-quiet" onClick={() => setIsNewCustomer(true)}><Plus size={16} />عميل جديد</button></div>}</div>
        <div className="field"><label>رقم الهاتف <span style={{ color: '#758480', fontWeight: 400 }}>للتواصل والتحقق من طلبات سابقة</span></label><input className="input" value={phone} onChange={e => setPhone(e.target.value)} placeholder="رقم الهاتف" data-testid="input-order-phone" /></div>
        <div className="field"><label>الفرع</label><select required className="select" value={branchId} onChange={e => {
          const nextBranchId = e.target.value;
          setBranchId(nextBranchId);
          const nextEligible = nextBranchId ? eligibleDesignersForBranch(team.data || [], Number(nextBranchId)) : [];
          setItems(current => current.map(item => (
            item.designerUserId && !nextEligible.some(u => u.id === item.designerUserId)
              ? { ...item, designerUserId: '' }
              : item
          )));
        }} data-testid="select-order-branch"><option value="">اختر الفرع</option>{(branches.data || []).filter(b => b.isActive).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
        <div className="field"><label>مصدر الطلب</label><select className="select" value={source} onChange={e => setSource(e.target.value)} data-testid="select-order-source">{['whatsapp','messenger','phone','manager_phone','in_person','internal','other'].map(s => <option key={s} value={s}>{displayStatus(s)}</option>)}</select></div>
        <div className="field"><label>تفاصيل المصدر</label><input className="input" value={sourceDetails} onChange={e => setSourceDetails(e.target.value)} placeholder="مثال: اسم جهة التواصل" data-testid="input-source-details" /></div>
        <div className="field"><label>موعد التسليم المطلوب</label><input type="date" className="input" value={delivery} onChange={e => setDelivery(e.target.value)} data-testid="input-requested-date" /></div>
      </div>
      {!!duplicates.data?.length && <div style={{ background: '#f8f0e2', border: '1px solid #ead9b8', borderRadius: 12, padding: 14, marginBottom: 16 }}><strong>طلبات محتملة مرتبطة بهذا الرقم</strong><p style={{ margin: '5px 0 9px', color: '#74634b' }}>هذه اقتراحات للمراجعة فقط. لن يتم دمج أي سجل تلقائياً.</p>{duplicates.data.map(d => <div key={d.order.id} style={{ marginTop: 6 }}>{d.order.orderNumber} · {d.order.customer.name} · {displayStatus(d.order.status)} <small>({d.matchReason})</small></div>)}</div>}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '8px 0' }}><h2 style={{ fontSize: 20, margin: 0 }}>المنتجات المطلوبة</h2><button type="button" className="btn btn-quiet" onClick={() => setItems([...items, blankItem()])} data-testid="button-add-item"><Plus size={17} />إضافة منتج</button></div>
      {items.map((it, i) => <div className="item-form" key={i}><div className="item-head"><strong>المنتج {i + 1}</strong>{items.length > 1 && <button type="button" className="btn btn-danger" onClick={() => setItems(items.filter((_, idx) => idx !== i))} aria-label="حذف المنتج" data-testid={`button-remove-item-${i}`}><X size={17} />حذف</button>}</div><div className="form-grid">
        <div className="field"><label>اسم المنتج</label><input required className="input" value={it.productName} onChange={e => setItems(items.map((x, n) => n === i ? { ...x, productName: e.target.value } : x))} data-testid={`input-item-name-${i}`} /></div>
        <div className="field"><label>الكمية</label><div className="inline"><input type="number" min="1" required className="input" value={it.quantity} onChange={e => setItems(items.map((x, n) => n === i ? { ...x, quantity: e.target.value } : x))} /><input className="input" placeholder="الوحدة (اختياري)" value={it.unit} onChange={e => setItems(items.map((x, n) => n === i ? { ...x, unit: e.target.value } : x))} /></div></div>
        <div className="field"><label>المقاس</label><input className="input" value={it.dimensions} onChange={e => setItems(items.map((x, n) => n === i ? { ...x, dimensions: e.target.value } : x))} /></div>
        <div className="field"><label>نوع الخامة</label><input className="input" list="order-materials-datalist" placeholder="اختر خامة مسجلة أو اكتب خامة جديدة" value={it.material} onChange={e => setItems(items.map((x, n) => n === i ? { ...x, material: e.target.value } : x))} data-testid={`input-item-material-${i}`} /><datalist id="order-materials-datalist">{(materialsList.data || []).map(m => <option key={m.id} value={m.name} />)}</datalist></div>
        <div className="field"><label htmlFor={`select-requires-sorting-${i}`}>يتطلب فرز (بليت)؟</label><select id={`select-requires-sorting-${i}`} className="select" value={it.requiresSorting ? 'yes' : 'no'} onChange={e => setItems(items.map((x, n) => n === i ? { ...x, requiresSorting: e.target.value === 'yes' } : x))} data-testid={`select-item-requires-sorting-${i}`}><option value="no">لا — ينتقل للطباعة مباشرة بعد الموافقة</option><option value="yes">نعم — يدخل مكتبة الفرز والتجميع على بليت</option></select></div>
        <div className="field"><label>نوع الطابعة (اختياري)</label><input className="input" placeholder="مثال: أوفست 100×70، ديجيتال..." value={it.printerType} onChange={e => setItems(items.map((x, n) => n === i ? { ...x, printerType: e.target.value } : x))} data-testid={`input-item-printer-type-${i}`} /></div>
        <div className="field"><label>نوع القالب (اختياري)</label><input className="input" placeholder="مثال: قالب كرتون، سكين قطع..." value={it.templateType} onChange={e => setItems(items.map((x, n) => n === i ? { ...x, templateType: e.target.value } : x))} data-testid={`input-item-template-type-${i}`} /></div>
        <div className="field" style={{ gridColumn: '1 / -1' }}><label>المواصفات</label><textarea className="textarea" value={it.specifications} onChange={e => setItems(items.map((x, n) => n === i ? { ...x, specifications: e.target.value } : x))} /></div>
        <div className="field"><label htmlFor={`select-design-type-${i}`}>نوع التصميم</label><select id={`select-design-type-${i}`} className="select" value={it.designType} onChange={e => setItems(items.map((x, n) => {
          if (n !== i) return x;
          const designType = e.target.value as ItemDraft['designType'];
          const changedDesignRequirement = Boolean(x.designType) !== Boolean(designType);
          return {
            ...x,
            designType,
            requiredCapabilityIds: designType ? x.requiredCapabilityIds : [],
            ...(changedDesignRequirement ? { files: [] } : {}),
          };
        }))} data-testid={`select-item-design-type-${i}`}><option value="">لا يتطلب تصميماً</option><option value="new_design">تصميم جديد</option><option value="modification">تعديل تصميم</option><option value="ready_to_print">جاهز للطباعة</option></select></div>
        <div className="field"><label htmlFor={`select-item-designer-new-${i}`}>المصمم المعيّن (اختياري)</label><select id={`select-item-designer-new-${i}`} className="select" value={it.designerUserId} disabled={!branchId || team.isLoading} onChange={e => setItems(items.map((x, n) => n === i ? { ...x, designerUserId: e.target.value } : x))} data-testid={`select-new-item-designer-${i}`}><option value="">{!branchId ? 'اختر الفرع أولاً' : 'بدون مصمم'}</option>{branchDesigners.map(user => <option key={user.id} value={user.id}>{[user.firstName, user.lastName].filter(Boolean).join(' ') || user.email}</option>)}</select>{branchId && !team.isLoading && branchDesigners.length === 0 && <small>لا يوجد مصممون نشطون في هذا الفرع.</small>}</div>
        {it.designType && <div className="field"><label htmlFor={`select-item-capabilities-${i}`}>المهارات المطلوبة (اختياري)</label><select id={`select-item-capabilities-${i}`} multiple className="select capability-select" value={it.requiredCapabilityIds.map(String)} onChange={e => setItems(items.map((x, n) => n === i ? { ...x, requiredCapabilityIds: Array.from(e.target.selectedOptions, option => Number(option.value)) } : x))} data-testid={`select-item-capabilities-${i}`}>{(capabilities.data || []).filter(capability => capability.isActive).map(capability => <option value={capability.id} key={capability.id}>{capability.name} · {capability.category === 'skill' ? 'مهارة' : 'تخصص'}</option>)}</select><small>يمكن اختيار أكثر من مهارة بالضغط المطوّل أو باستخدام Ctrl/⌘.</small></div>}
        {it.designType && <>
          <div className="field" style={{ gridColumn: '1 / -1' }}><label htmlFor={`input-item-design-brief-${i}`}>ملخص التصميم والتعليمات</label><textarea id={`input-item-design-brief-${i}`} className="textarea" value={it.designBrief} onChange={e => setItems(items.map((x, n) => n === i ? { ...x, designBrief: e.target.value } : x))} data-testid={`input-item-design-brief-${i}`} /></div>
          <div className="field" style={{ gridColumn: '1 / -1' }}><label htmlFor={`input-item-customer-requirements-${i}`}>متطلبات العميل</label><textarea id={`input-item-customer-requirements-${i}`} className="textarea" value={it.customerRequirements} onChange={e => setItems(items.map((x, n) => n === i ? { ...x, customerRequirements: e.target.value } : x))} data-testid={`input-item-customer-requirements-${i}`} /></div>
          <div className="field" style={{ gridColumn: '1 / -1' }}><label htmlFor={`input-item-internal-notes-${i}`}>ملاحظات داخلية للتصميم</label><textarea id={`input-item-internal-notes-${i}`} className="textarea" value={it.designInternalNotes} onChange={e => setItems(items.map((x, n) => n === i ? { ...x, designInternalNotes: e.target.value } : x))} data-testid={`input-item-internal-notes-${i}`} /></div>
        </>}
        <div className="field" style={{ gridColumn: '1 / -1' }}><label htmlFor={`input-item-reference-files-${i}`}>{it.designType ? 'مراجع هذا المنتج' : it.requiresSorting ? 'ملف جاهز للفرز والطباعة' : 'ملف جاهز للطباعة المباشرة'}</label><input id={`input-item-reference-files-${i}`} type="file" multiple className="input" onChange={e => setItems(items.map((x, n) => n === i ? { ...x, files: Array.from(e.target.files || []) } : x))} data-testid={`input-item-reference-files-${i}`} /><small>{it.designType ? 'تُربط الملفات بهذا المنتج بعد حفظ الطلب.' : 'أرفق الملف النهائي الخاص بهذا المنتج؛ لا تُستخدم ملفات الطلب العامة لإثبات جاهزيته للطباعة.'}</small>{it.files.length > 0 && <div className="item-file-list">{it.files.map((file, index) => <span key={`${file.name}-${index}`}>{file.name}</span>)}</div>}</div>
      </div></div>)}
      <div className="field"><label>ملاحظات عامة</label><textarea className="textarea" value={notes} onChange={e => setNotes(e.target.value)} /></div>
      <div className="field"><label>الملفات الأصلية</label><input type="file" multiple className="input" onChange={e => setFiles(Array.from(e.target.files || []))} data-testid="input-order-files" /><small style={{ color: '#718080' }}>تُرفع الملفات إلى التخزين الخاص ثم تُربط بالطلب بعد حفظه.</small></div>
      {formError && <p role="alert" style={{ color: '#a64434' }}>{formError}</p>}
       <div className="inline">{createdOrderId ? <Link href={`/orders/${createdOrderId}`} className="btn btn-primary" data-testid="button-open-saved-order"><ArrowUpRight size={18} />فتح الطلب المحفوظ</Link> : <button className="btn btn-primary" disabled={busy} data-testid="button-save-order">{busy ? <LoaderCircle className="animate-spin" size={18} /> : <Check size={18} />}حفظ الطلب</button>}<Link href="/orders" className="btn btn-outline">إلغاء</Link></div>
    </form>
  </>;
}
function AttachmentLink({ attachment }: { attachment: { objectPath: string; fileName: string } }) {
  const [enabled, setEnabled] = useState(false);
  const q = useGetPrivateStorageObject(attachment.objectPath.replace(/^\/objects\//, ''), { query: { enabled, queryKey: getGetPrivateStorageObjectQueryKey(attachment.objectPath.replace(/^\/objects\//, '')) } });
  useEffect(() => {
    if (!enabled || !q.data) return;
    const url = URL.createObjectURL(q.data);
    const a = document.createElement('a');
    a.href = url;
    a.download = attachment.fileName;
    a.click();
    URL.revokeObjectURL(url);
    setEnabled(false);
  }, [enabled, q.data, attachment.fileName]);
  const download = () => {
    setEnabled(true);
  };
  return <button className="btn btn-outline" onClick={download} disabled={q.isLoading} data-testid={`button-file-${attachment.fileName}`}>{q.isLoading ? <LoaderCircle size={16} /> : <ArrowDownToLine size={16} />}{attachment.fileName}</button>;
}
function AttachmentUploader({ orderId, itemId, itemName, label, helperText, onUploaded }: { orderId: number; itemId?: number; itemName?: string; label?: string; helperText?: string; onUploaded: () => Promise<void> }) {
  const attachmentKey = itemId ? `item-${itemId}` : `order-${orderId}`;
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const requestUpload = useRequestUploadUrl();
  const attach = useAddOrderAttachment();
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setError('');
    setUploading(true);
    try {
      if (file.size > 25 * 1024 * 1024) {
        setError('يجب ألا يتجاوز حجم الملف 25 ميغابايت.');
        return;
      }
      const contentType = file.type || 'application/octet-stream';
      const uploaded = await requestUpload.mutateAsync({ data: { orderId, ...(itemId ? { itemId } : {}), name: file.name, size: file.size, contentType } });
      const response = await fetch(uploaded.uploadURL, { method: 'PUT', headers: { 'Content-Type': contentType }, body: file });
      if (!response.ok) throw new Error(`تعذّر رفع الملف إلى التخزين الخاص (HTTP ${response.status}).`);
      await attach.mutateAsync({ orderId, data: { fileName: file.name, objectPath: uploaded.objectPath, contentType, fileSize: file.size, ...(itemId ? { itemId } : {}) } });
      setFile(null);
      await onUploaded();
    } catch (err) {
      setError(errText(err));
    } finally {
      setUploading(false);
    }
  };
  const busy = uploading || requestUpload.isPending || attach.isPending;
  return <form onSubmit={save} style={{ marginTop: 16 }}>
    <div className="field"><label htmlFor={`attachment-${attachmentKey}`}>{label || (itemId ? `إضافة مرجع إلى ${itemName || 'هذا المنتج'}` : 'إضافة ملف أصلي')}</label><input id={`attachment-${attachmentKey}`} type="file" className="input" onChange={e => setFile(e.target.files?.[0] || null)} data-testid={`input-attach-${attachmentKey}`} /><small style={{ color: '#718080' }}>{helperText || `ملف خاص بهذا ${itemId ? 'المنتج' : 'الطلب'}، بحد أقصى 25 ميغابايت.`}</small></div>
    {error && <p role="alert" style={{ color: '#a64434' }} data-testid={`error-attachment-${attachmentKey}`}>{error}</p>}
    <button className="btn btn-quiet" type="submit" disabled={!file || busy} data-testid={`button-attach-${attachmentKey}`}>{busy ? <LoaderCircle size={17} className="animate-spin" /> : <Upload size={17} />}رفع الملف وإرفاقه</button>
  </form>;
}
function DesignerRecommendations({ itemId, data, isLoading, isError, onChoose }: {
  itemId: number;
  data?: GetDesignerRecommendationsQueryResult;
  isLoading: boolean;
  isError: boolean;
  onChoose: (userId: string) => void;
}) {
  if (isLoading) return <div className="recommendation-note">جارٍ تحميل اقتراحات الإسناد...</div>;
  if (isError) return <div className="recommendation-note" role="status">تعذّر تحميل الاقتراحات. ما زال الاختيار اليدوي متاحاً.</div>;
  return <section className="recommendation-box" data-testid={`designer-recommendations-${itemId}`}>
    <header className="recommendation-heading">
      <strong>اقتراحات اختيارية للمصممين</strong>
      <p>اقتراحات مساعدة للاختيار، ولا يتم تعيين المصمم تلقائيًا.</p>
    </header>
    {!data?.recommendations.length ? <small>لا توجد اقتراحات حالياً؛ يمكنك الاختيار من قائمة المصممين المؤهلين للفرع.</small> : <div className="recommendation-grid">{data.recommendations.slice(0, 3).map(({ designer, workload, compatibilityPercent }) => {
      const name = [designer.firstName, designer.lastName].filter(Boolean).join(' ') || designer.email;
      const visibleSkills = designer.skills.slice(0, 3);
      const extraSkillCount = Math.max(0, designer.skills.length - visibleSkills.length);
      const workloadLabel = workload.level === 'low'
        ? 'عبء منخفض'
        : workload.level === 'moderate'
          ? 'عبء متوسط'
          : 'عبء مرتفع';
      return <article className="recommendation-card" key={designer.id}>
        <header className="recommendation-identity">
          <strong>{name}</strong>
          <span className="recommendation-department">
            {designer.departments.length > 0
              ? `القسم: ${designer.departments.map(value => value.name).join('، ')}`
              : 'القسم: غير محدد'}
          </span>
        </header>
        <div className="recommendation-badges">
          <span className={`recommendation-badge ${compatibilityPercent === null ? 'is-unknown' : 'is-match'}`}>
            {compatibilityPercent === null ? 'التوافق غير محدد' : `التوافق ${compatibilityPercent}%`}
          </span>
          <span className={`recommendation-badge workload-${workload.level}`}>{workloadLabel}</span>
          {typeof workload.priorityPoints === 'number' && (
            <span className="recommendation-badge is-score">{`الأولوية ${workload.priorityPoints}`}</span>
          )}
        </div>
        <div className="recommendation-skills">
          <span className="recommendation-field-label">المهارات:</span>
          <div className="recommendation-skill-list">
            {visibleSkills.length > 0
              ? visibleSkills.map(skill => <span className="recommendation-skill" key={skill.id}>{skill.name}</span>)
              : <span className="recommendation-empty-value">لا توجد مهارات مسجلة</span>}
            {extraSkillCount > 0 && (
              <span className="recommendation-skill recommendation-skill-overflow" aria-label={`${extraSkillCount} مهارات إضافية`}>
                +{extraSkillCount}
              </span>
            )}
          </div>
        </div>
        <div className="recommendation-metrics" aria-label="ملخص عبء العمل">
          <span className="recommendation-metric"><strong>{workload.activeTaskCount}</strong> نشطة</span>
          <span className="recommendation-metric is-urgent"><strong>{workload.urgentTaskCount}</strong> عاجلة</span>
          <span className="recommendation-metric is-overdue"><strong>{workload.overdueTaskCount}</strong> متأخرة</span>
        </div>
        <button type="button" className="btn btn-quiet recommendation-action" onClick={() => onChoose(designer.id)} data-testid={`button-select-recommendation-${itemId}-${designer.id}`}>اختيار للمراجعة اليدوية</button>
      </article>;
    })}</div>}
  </section>;
}
function OrderDetail() {
  const { orderId = '' } = useParams<{ orderId: string }>();
  const id = Number(orderId);
  const qc = useQueryClient();
  const q = useGetOrder(id);
  const activity = useListOrderActivity(id, { query: { queryKey: getListOrderActivityQueryKey(id) } });
  const profile = useGetMyAppProfile();
  const role = profile.data?.user?.role || '';
  const isOrderCancelled = q.data?.orderExceptionStatus === 'cancelled';
  const activeProductCount = (q.data?.items ?? []).filter(entry => !['cancelled', 'delivered'].includes(entry.status)).length;
  const canChangeOrderException = ['admin', 'order_reception'].includes(role);
  const canEditOrder = canChangeOrderException && !isOrderCancelled;
  const canAssignDesigner = canEditOrder;
  const canEditDesign = role === 'designer' && !isOrderCancelled;
  const canEditProduction = role === 'production_employee' && !isOrderCancelled;
  const canAssignOrder = canEditOrder;
  const team = useListAppUsers({ query: { enabled: canAssignOrder, queryKey: getListAppUsersQueryKey() } });
  const recommendationItemIds = (q.data?.items ?? [])
    .filter(item => item.designRequired)
    .map(item => item.id);
  const recommendationQueries = useQueries({
    queries: recommendationItemIds.map(itemId =>
      getGetDesignerRecommendationsQueryOptions(itemId, {
        query: { enabled: canAssignDesigner },
      }),
    ),
  });
  const updateOrder = useUpdateOrder();
  const linkRef = useLinkIncomingReference();
  const updateItem = useUpdateOrderItem();
  const [referenceSource, setReferenceSource] = useState('whatsapp');
  const [referenceDetails, setReferenceDetails] = useState('');
  const [error, setError] = useState('');
  const [assignmentSuccess, setAssignmentSuccess] = useState<number | null>(null);
  const [assignmentDrafts, setAssignmentDrafts] = useState<Record<number, string>>({});
  const [assignmentErrors, setAssignmentErrors] = useState<Record<number, string>>({});
  const [assignmentMeta, setAssignmentMeta] = useState<Record<number, { priority: string; dueDate: string; notes: string; reason: string }>>({});
  const [assignmentSavingId, setAssignmentSavingId] = useState<number | null>(null);
  const assignmentSavingRef = useRef<number | null>(null);
  const [responsibleUserDraft, setResponsibleUserDraft] = useState<string | undefined>(undefined);
  const [responsibleUserSaving, setResponsibleUserSaving] = useState(false);
  const responsibleUserSavingRef = useRef(false);
  const [responsibleUserError, setResponsibleUserError] = useState('');
  const [activityDrawerOpen, setActivityDrawerOpen] = useState(false);
  const [exceptionStatusDraft, setExceptionStatusDraft] = useState<string>('none');
  const activityToggleButtonRef = useRef<HTMLButtonElement | null>(null);
  const activityCloseButtonRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (q.data?.orderExceptionStatus) {
      setExceptionStatusDraft(q.data.orderExceptionStatus);
    }
  }, [q.data?.orderExceptionStatus]);
  useEffect(() => {
    if (!activityDrawerOpen) return;
    const previousBodyOverflow = document.body.style.overflow;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setActivityDrawerOpen(false);
      if (event.key === 'Tab') {
        event.preventDefault();
        activityCloseButtonRef.current?.focus();
      }
    };
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKeyDown);
    activityCloseButtonRef.current?.focus();
    return () => {
      document.body.style.overflow = previousBodyOverflow;
      document.removeEventListener('keydown', onKeyDown);
      activityToggleButtonRef.current?.focus();
    };
  }, [activityDrawerOpen]);
  const prepressItemStatuses = useQuery({
    queryKey: ['prepress-order-items-status', id],
    queryFn: () => prepressFetch<OrderItemPrepressStatus[]>(`/prepress/orders/${id}/items-status`),
    enabled: Number.isInteger(id) && id > 0,
  });
  const invalidate = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: getGetOrderQueryKey(id) }),
      qc.invalidateQueries({ queryKey: getListOrderActivityQueryKey(id) }),
      qc.invalidateQueries({ queryKey: getListOrdersQueryKey() }),
      qc.invalidateQueries({ queryKey: ['/api/designer-tasks'] }),
      qc.invalidateQueries({ queryKey: ['/api/orders/project-board'] }),
      qc.invalidateQueries({ queryKey: getGetDashboardSummaryQueryKey() }),
      qc.invalidateQueries({ queryKey: ['prepress-order-items-status', id] }),
      qc.invalidateQueries({ queryKey: ['prepress-approval-queue'] }),
      qc.invalidateQueries({ queryKey: ['prepress-library'] }),
    ]);
  };
  if (q.isLoading) return <Busy />;
  if (q.isError || !q.data) return <ErrorBox retry={() => void q.refetch()} />;
  const o = q.data;
  const recommendationQueryByItem = new Map(
    recommendationItemIds.map((itemId, index) => [itemId, recommendationQueries[index]]),
  );
  const onReference = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await linkRef.mutateAsync({
        orderId: id,
        data: { source: referenceSource as never, referenceDetails: referenceDetails || null },
      });
      setReferenceDetails('');
      await invalidate();
    } catch (err) {
      setError(errText(err));
    }
  };
  const updateItemValue = async (itemId: number, field: 'designStatus' | 'productionStatus' | 'status', value: string) => {
    setError('');
    try {
      const cancellationReason = field === 'status' && value === 'cancelled'
        ? window.prompt('اكتب سبب إلغاء المنتج')
        : null;
      if (field === 'status' && value === 'cancelled' && !cancellationReason?.trim()) {
        setError('يجب إدخال سبب لإلغاء المنتج.');
        return;
      }
      await updateItem.mutateAsync({ itemId, data: { [field]: value, ...(cancellationReason ? { cancellationReason: cancellationReason.trim() } : {}) } as never });
      await invalidate();
    } catch (err) {
      setError(errText(err));
    }
  };
  const updateDesignerAssignment = async (itemId: number, designerUserId: string, meta: { priority: string; dueDate: string; notes: string; reason: string }) => {
    if (assignmentSavingRef.current !== null) return;
    const existing = o.items.find(item => item.id === itemId);
    const isReassignment = !!existing?.designerUserId && existing.designerUserId !== (designerUserId || null);
    if (isReassignment && !meta.reason.trim()) {
      setAssignmentErrors(current => ({ ...current, [itemId]: 'اكتب سبب إعادة الإسناد قبل التأكيد.' }));
      return;
    }
    assignmentSavingRef.current = itemId;
    setAssignmentSavingId(itemId);
    setAssignmentSuccess(null);
    setAssignmentErrors(current => ({ ...current, [itemId]: '' }));
    try {
      const saved = await updateItem.mutateAsync({ itemId, data: { designerUserId: designerUserId || null, assignmentPriority: meta.priority as never, assignmentDueDate: meta.dueDate || null, assignmentNotes: meta.notes || null, ...(isReassignment ? { reassignmentReason: meta.reason.trim() } : {}) } });
      qc.setQueryData<typeof q.data>(getGetOrderQueryKey(id), current => current
        ? { ...current, items: current.items.map(item => item.id === itemId ? saved : item) }
        : current);
      setAssignmentDrafts(current => {
        const next = { ...current };
        delete next[itemId];
        return next;
      });
      setAssignmentMeta(current => { const next = { ...current }; delete next[itemId]; return next; });
      setAssignmentSuccess(itemId);
      try {
        await Promise.all([
          invalidate(),
          qc.invalidateQueries({ queryKey: getListDesignerTasksQueryKey() }),
          qc.invalidateQueries({ queryKey: getGetDesignerRecommendationsQueryKey(itemId) }),
        ]);
      } catch {
        setAssignmentErrors(current => ({ ...current, [itemId]: 'تم حفظ الإسناد، لكن تعذّر تحديث سجل النشاط. أعد تحميل الصفحة.' }));
      }
    } catch {
      setAssignmentDrafts(current => {
        const next = { ...current };
        delete next[itemId];
        return next;
      });
      setAssignmentErrors(current => ({ ...current, [itemId]: 'تعذّر حفظ الإسناد. بقي المصمم الحالي كما هو؛ حاول مرة أخرى.' }));
    } finally {
      assignmentSavingRef.current = null;
      setAssignmentSavingId(null);
    }
  };
  const updateResponsibleAssignment = async () => {
    if (responsibleUserSavingRef.current || responsibleUserDraft === undefined) return;
    responsibleUserSavingRef.current = true;
    setResponsibleUserSaving(true);
    setResponsibleUserError('');
    try {
      const saved = await updateOrder.mutateAsync({
        orderId: id,
        data: { responsibleUserId: responsibleUserDraft || null },
      });
      qc.setQueryData(getGetOrderQueryKey(id), saved);
      setResponsibleUserDraft(undefined);
      try {
        await invalidate();
      } catch {
        setResponsibleUserError('تم حفظ التعيين، لكن تعذّر تحديث بقية بيانات الطلب. أعد تحميل الصفحة.');
      }
    } catch {
      setResponsibleUserDraft(undefined);
      setResponsibleUserError('تعذّر حفظ المسؤول عن الطلب. بقي التعيين الحالي كما هو؛ حاول مرة أخرى.');
    } finally {
      responsibleUserSavingRef.current = false;
      setResponsibleUserSaving(false);
    }
  };
  const currentResponsibleUserId = o.responsibleUser?.id || '';
  const selectedResponsibleUserId = responsibleUserDraft ?? currentResponsibleUserId;
  return <>
    <PageTitle title={`طلب ${o.orderNumber}`} subtitle={`${o.customer.name} · ${o.branch.name}`} action={<div className="order-page-actions">
      <button type="button" className="btn btn-outline" ref={activityToggleButtonRef} aria-expanded={activityDrawerOpen} aria-controls={`activity-drawer-${id}`} onClick={() => setActivityDrawerOpen(true)} data-testid="button-open-order-activity"><Activity size={17} />سجل النشاط</button>
      <Link href="/orders" className="btn btn-outline"><ArrowLeft size={17} />كل الطلبات</Link>
    </div>} />
    <div className="order-layout">
      <div className="stack order-main-stack">
        {isOrderCancelled && <div className="panel" role="status" data-testid="cancelled-order-readonly">
          <strong>الطلب ملغي · {niceDateTime(o.cancelledAt || o.updatedAt)}</strong>
          <p style={{ marginBottom: 0 }}>سبب الإلغاء: {o.cancellationReason || 'لم يُسجل سبب.'} — التفاصيل التاريخية للعرض فقط.</p>
        </div>}
        <section className="panel">
          <div className="inline" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
            <h2 style={{ margin: 0, fontSize: 20 }}>ملخص الطلب</h2>
            {o.orderExceptionStatus !== 'none' && <span className={`badge ${o.orderExceptionStatus === 'cancelled' ? 'badge-red' : 'badge-warn'}`}>{o.orderExceptionStatus === 'cancelled' ? 'الطلب ملغي' : 'الطلب معلّق'}</span>}
          </div>
          <div className="order-summary-facts">
            <div className="meta-row"><span>العميل</span><strong>{o.customer.name}</strong></div>
            <div className="meta-row"><span>الفرع</span><strong>{o.branch.name}</strong></div>
            <div className="meta-row"><span>مصدر الطلب</span><strong>{displayStatus(o.source)} {o.sourceDetails || ''}</strong></div>
          </div>
          <div className="workflow-count-grid order-workflow-counts">{Object.entries(o.items.reduce((counts, item) => { const status = item.workflowStatus || 'new'; counts[status] = (counts[status] || 0) + 1; return counts; }, {} as Record<string, number>)).map(([status, count]) => <div className="workflow-count-item" key={status}><ProductWorkflowBadge status={status as keyof typeof productWorkflowLabels} /><strong>{count}</strong></div>)}</div>
          <div className="form-grid order-summary-fields" style={{ marginTop: 12 }}>
            {canAssignOrder ? <div className="field">
              <label htmlFor="select-order-owner">المسؤول عن الطلب</label>
              <div className="stack">
                <select id="select-order-owner" className="select" value={selectedResponsibleUserId} disabled={responsibleUserSaving} onChange={e => {
                  const value = e.target.value;
                  setResponsibleUserError('');
                  setResponsibleUserDraft(value === currentResponsibleUserId ? undefined : value);
                }} data-testid="select-order-owner">
                  <option value="">غير معيّن</option>
                  {(team.data || []).filter(u => u.status === 'active').map(u => <option value={u.id} key={u.id}>{[u.firstName, u.lastName].filter(Boolean).join(' ') || u.email}</option>)}
                </select>
                {responsibleUserDraft !== undefined && responsibleUserDraft !== currentResponsibleUserId && <div className="inline">
                  <button type="button" className="btn btn-primary" disabled={responsibleUserSaving} onClick={() => void updateResponsibleAssignment()} data-testid="button-confirm-order-owner">
                    {responsibleUserSaving && <LoaderCircle size={16} className="animate-spin" />}{responsibleUserSaving ? 'جارٍ الحفظ...' : 'تأكيد التعيين'}
                  </button>
                  <button type="button" className="btn btn-outline" disabled={responsibleUserSaving} onClick={() => { setResponsibleUserDraft(undefined); setResponsibleUserError(''); }} data-testid="button-cancel-order-owner">إلغاء</button>
                </div>}
                {responsibleUserError && <small role="alert" style={{ color: '#a64434' }} data-testid="error-order-owner">{responsibleUserError}</small>}
              </div>
            </div> : <div className="field">
              <label>المسؤول عن الطلب</label>
              <div className="input" style={{ display: 'flex', alignItems: 'center' }}>
                {o.responsibleUser ? [o.responsibleUser.firstName, o.responsibleUser.lastName].filter(Boolean).join(' ') || o.responsibleUser.email : 'غير معيّن'}
              </div>
            </div>}
            <div className="field">
              <label htmlFor={`input-order-delivery-date-${id}`}>موعد التسليم المطلوب</label>
              <input id={`input-order-delivery-date-${id}`} type="date" className="input" disabled={!canEditOrder} defaultValue={o.requestedDeliveryDate?.slice(0, 10) || ''} onBlur={async e => {
                const value = e.target.value || null;
                if (!canEditOrder || value === (o.requestedDeliveryDate?.slice(0, 10) || null)) return;
                try {
                  await updateOrder.mutateAsync({ orderId: id, data: { requestedDeliveryDate: value } });
                  await invalidate();
                } catch (err) { setError(errText(err)); }
              }} data-testid="input-order-delivery-date" />
            </div>
          </div>
          <div className="meta-row order-created-at"><span>تاريخ التسجيل</span><strong>{niceDate(o.createdAt)}</strong></div>
          {o.notes && <p className="order-summary-notes">{o.notes}</p>}
          {canChangeOrderException && <div className="field" style={{ marginTop: 16 }}>
            <label htmlFor={`override-status-${id}`}>حالة الطلب بالكامل (تعليق أو إلغاء الطلب)</label>
            <div className="inline">
              <select id={`override-status-${id}`} className="select" style={{ maxWidth: 250 }} value={exceptionStatusDraft} onChange={e => setExceptionStatusDraft(e.target.value)} data-testid="select-order-exception">
                <option value="none">نشط (لا توجد حالة استثنائية)</option>
                <option value="on_hold">تعليق الطلب بالكامل</option>
                <option value="cancelled">إلغاء الطلب بالكامل</option>
              </select>
              <button className={exceptionStatusDraft === 'cancelled' && !isOrderCancelled ? 'btn btn-danger' : 'btn btn-quiet'} onClick={async () => {
                setError('');
                const statusReason = exceptionStatusDraft === 'cancelled' ? window.prompt('اكتب سبب إلغاء الطلب بالكامل') : null;
                if (exceptionStatusDraft === 'cancelled' && !statusReason?.trim()) {
                  setError('يجب إدخال سبب لإلغاء الطلب.');
                  return;
                }
                try {
                  await updateOrder.mutateAsync({ orderId: id, data: { statusOverride: exceptionStatusDraft as never, ...(statusReason ? { statusReason: statusReason.trim() } : {}) } });
                  await invalidate();
                } catch (err) { setError(errText(err)); }
              }} disabled={updateOrder.isPending || exceptionStatusDraft === o.orderExceptionStatus} data-testid="button-apply-order-exception">تطبيق على الطلب بالكامل</button>
            </div>
          </div>}
        </section>
        <section className="panel">
          <h2 style={{ fontSize: 20, marginTop: 0 }}>المنتجات والتقدم</h2>
          {o.items.map(item => {
            const canUpdateThisDesign = role === 'designer' && item.designerUserId === profile.data?.user?.id;
            const canEditThisDesignStatus = canUpdateThisDesign && designerDesignStatusKeys.includes(item.designStatus as (typeof designerDesignStatusKeys)[number]);
            const currentDesigner = item.designer
              ? [item.designer.firstName, item.designer.lastName].filter(Boolean).join(' ') || item.designer.email
              : 'غير معيّن';
            const branchDesigners = eligibleDesignersForBranch(team.data || [], o.branch.id);
            const recommendationQuery = recommendationQueryByItem.get(item.id);
            const currentDesignerIsSelectable = branchDesigners.some(user => user.id === item.designerUserId);
            const currentDesignerDisplay = !canAssignDesigner
              ? currentDesigner
              : !item.designerUserId
                ? 'غير معيّن'
                : team.isLoading
                  ? 'جارٍ التحقق من أهلية المصمم'
                  : team.isError
                    ? 'تعذّر التحقق من أهلية المصمم'
                    : currentDesignerIsSelectable
                      ? currentDesigner
                      : 'المصمم الحالي غير مؤهل لهذا الفرع';
            const selectedDesignerUserId = assignmentDrafts[item.id] ?? (item.designerUserId || '');
            const hasDesignerDraft = selectedDesignerUserId !== (item.designerUserId || '');
            const meta = assignmentMeta[item.id] || { priority: item.assignmentPriority || 'normal', dueDate: item.assignmentDueDate?.slice(0, 10) || '', notes: item.assignmentNotes || '', reason: '' };
            const hasMetadataDraft = meta.priority !== item.assignmentPriority || meta.dueDate !== (item.assignmentDueDate?.slice(0, 10) || '') || meta.notes !== (item.assignmentNotes || '');
            const itemAttachments = o.attachments.filter(attachment => attachment.itemId === item.id);
            return <div className="item-form" key={item.id}>
              <div className="inline" style={{ justifyContent: 'space-between' }}>
                <strong>{item.productName}</strong><ProductWorkflowBadge status={item.workflowStatus || 'new'} testId={`workflow-status-item-${item.id}`} />
              </div>
              <div className="meta-row"><span>الكمية</span><strong>{item.quantity} {item.unit || ''}</strong></div>
              {item.dimensions && <div className="meta-row"><span>المقاس</span><strong>{item.dimensions}</strong></div>}
              {item.material && <div className="meta-row"><span>نوع الخامة</span><strong>{item.material}</strong></div>}
              <div className="meta-row"><span>مسار الفرز</span><strong>{item.requiresSorting ? 'يتطلب فرز (يدخل مكتبة الفرز والبليتات بعد الموافقة)' : 'لا يتطلب فرز (ينتقل للطباعة مباشرة بعد الموافقة)'}</strong></div>
              {item.printerType && <div className="meta-row"><span>نوع الطابعة</span><strong>{item.printerType}</strong></div>}
              {item.templateType && <div className="meta-row"><span>نوع القالب</span><strong>{item.templateType}</strong></div>}
              {item.specifications && <p>{item.specifications}</p>}
              <div className="design-intake-display">
                <div className="meta-row"><span>نوع التصميم</span><strong>{item.designType === 'new_design' ? 'تصميم جديد' : item.designType === 'modification' ? 'تعديل تصميم' : item.designType === 'ready_to_print' ? 'جاهز للطباعة' : item.designRequired ? 'تصميم مطلوب · النوع غير محدد' : 'لا يتطلب تصميماً'}</strong></div>
                {item.designType && <>
                {item.designBrief && <div className="design-copy"><span>ملخص التصميم والتعليمات</span><p>{item.designBrief}</p></div>}
                {item.customerRequirements && <div className="design-copy"><span>متطلبات العميل</span><p>{item.customerRequirements}</p></div>}
                {item.designInternalNotes && (canEditOrder || role === 'designer') && <div className="design-copy"><span>ملاحظات داخلية للتصميم</span><p>{item.designInternalNotes}</p></div>}
                {!!item.requiredCapabilities?.length && <div className="design-copy"><span>المهارات المطلوبة</span><div className="inline">{item.requiredCapabilities.map(capability => <span className="badge" key={capability.id}>{capability.name}</span>)}</div></div>}
                <div className="design-copy"><span>مراجع مرتبطة بهذا المنتج</span>{itemAttachments.length ? <div className="inline">{itemAttachments.map(attachment => <AttachmentLink key={attachment.id} attachment={attachment} />)}</div> : <small>لا توجد مراجع خاصة بهذا المنتج.</small>}</div>
                {!isOrderCancelled && item.status !== 'cancelled' && <AttachmentUploader orderId={id} itemId={item.id} itemName={item.productName} onUploaded={invalidate} />}
                </>}
                {!item.designType && itemAttachments.length > 0 && <div className="design-copy"><span>{item.requiresSorting ? 'ملف المصدر المرتبط بالفرز' : 'ملفات مرتبطة بهذا المنتج'}</span><div className="inline">{itemAttachments.map(attachment => <AttachmentLink key={attachment.id} attachment={attachment} />)}</div></div>}
                {!item.designType && !isOrderCancelled && item.status !== 'cancelled' && <AttachmentUploader orderId={id} itemId={item.id} itemName={item.productName} label={item.requiresSorting ? 'إرفاق ملف جاهز للفرز والطباعة' : 'إرفاق ملف جاهز للطباعة المباشرة'} helperText="يجب أن يكون الملف خاصاً بهذا المنتج؛ لا تستخدم مرفقاً عاماً للطلب." onUploaded={invalidate} />}
              </div>
              <div className="meta-row"><span>أولوية الإسناد</span><strong>{({ low: 'منخفضة', normal: 'عادية', high: 'عالية', urgent: 'عاجلة' } as Record<string, string>)[item.assignmentPriority] || item.assignmentPriority}</strong></div>
              <div className="meta-row"><span>موعد إنجاز التصميم</span><strong>{niceDate(item.assignmentDueDate)}</strong></div>
              {item.assignmentNotes && <div className="design-copy"><span>ملاحظات الإسناد</span><p>{item.assignmentNotes}</p></div>}
              <div className="designer-assignment-row">
                <div className="designer-assignment-current">
                  <span>مصمم المنتج</span>
                  <strong data-testid={`text-item-designer-${item.id}`}>{currentDesignerDisplay}</strong>
                </div>
                {canAssignDesigner && item.status !== 'cancelled' && <div className="field designer-assignment-control">
                  <label htmlFor={`select-item-designer-${item.id}`}>إسناد التصميم</label>
                  <select id={`select-item-designer-${item.id}`} className="select"
                    value={selectedDesignerUserId}
                    disabled={assignmentSavingId !== null || team.isLoading}
                    onChange={event => {
                      const value = event.target.value;
                      setAssignmentSuccess(null);
                      setAssignmentErrors(current => ({ ...current, [item.id]: '' }));
                      setAssignmentDrafts(current => {
                        const next = { ...current };
                        if (value === (item.designerUserId || '')) delete next[item.id];
                        else next[item.id] = value;
                        return next;
                      });
                    }}
                    data-testid={`select-item-designer-${item.id}`}>
                    <option value="">بدون مصمم</option>
                    {item.designerUserId && !currentDesignerIsSelectable && <option value={item.designerUserId} disabled>المصمم الحالي غير مؤهل لهذا الفرع</option>}
                    {branchDesigners.map(user => {
                      const compatibilityPercent = recommendationQuery?.data?.eligibleDesigners
                        .find(candidate => candidate.designerId === user.id)?.compatibilityPercent ?? null;
                      const isRecommended = recommendationQuery?.data?.recommendations
                        .some(candidate => candidate.designer.id === user.id) ?? false;
                      return <option value={user.id} key={user.id}>
                        {designerSelectOptionLabel(user, compatibilityPercent, isRecommended)}
                      </option>;
                    })}
                  </select>
                  {(hasDesignerDraft || hasMetadataDraft) && <div className="inline">
                    <button type="button" className="btn btn-primary" disabled={assignmentSavingId !== null} onClick={() => void updateDesignerAssignment(item.id, selectedDesignerUserId, meta)} data-testid={`button-confirm-item-designer-${item.id}`}>
                      {assignmentSavingId === item.id && <LoaderCircle size={16} className="animate-spin" />}{assignmentSavingId === item.id ? 'جارٍ الحفظ...' : 'تأكيد الإسناد'}
                    </button>
                    <button type="button" className="btn btn-outline" disabled={assignmentSavingId !== null} onClick={() => {
                      setAssignmentDrafts(current => {
                        const next = { ...current };
                        delete next[item.id];
                        return next;
                      });
                      setAssignmentErrors(current => ({ ...current, [item.id]: '' }));
                      setAssignmentMeta(current => { const next = { ...current }; delete next[item.id]; return next; });
                    }} data-testid={`button-cancel-item-designer-${item.id}`}>إلغاء</button>
                  </div>}
                  {team.isLoading && <small role="status" data-testid={`text-item-designers-loading-${item.id}`}>جارٍ تحميل المصممين...</small>}
                  {assignmentSavingId === item.id && <small role="status" data-testid={`text-item-assignment-loading-${item.id}`}>جارٍ حفظ الإسناد...</small>}
                  {team.isError && <small role="alert" style={{ color: '#a64434' }}>تعذّر تحميل قائمة المصممين.</small>}
                  {!team.isLoading && !team.isError && branchDesigners.length === 0 && <small>لا يوجد مصممون نشطون في هذا الفرع.</small>}
                  <div className="assignment-fields">
                    <div className="field"><label htmlFor={`select-assignment-priority-${item.id}`}>الأولوية</label><select id={`select-assignment-priority-${item.id}`} className="select" value={meta.priority} onChange={event => setAssignmentMeta(current => ({ ...current, [item.id]: { ...meta, priority: event.target.value } }))} data-testid={`select-assignment-priority-${item.id}`}><option value="low">منخفضة</option><option value="normal">عادية</option><option value="high">عالية</option><option value="urgent">عاجلة</option></select></div>
                    <div className="field"><label htmlFor={`input-assignment-due-${item.id}`}>موعد الإنجاز المتوقع</label><input id={`input-assignment-due-${item.id}`} type="date" className="input" value={meta.dueDate} onChange={event => setAssignmentMeta(current => ({ ...current, [item.id]: { ...meta, dueDate: event.target.value } }))} data-testid={`input-assignment-due-${item.id}`} /></div>
                    <div className="field assignment-field-wide"><label htmlFor={`input-assignment-notes-${item.id}`}>ملاحظات الإسناد</label><textarea id={`input-assignment-notes-${item.id}`} className="textarea" value={meta.notes} onChange={event => setAssignmentMeta(current => ({ ...current, [item.id]: { ...meta, notes: event.target.value } }))} data-testid={`input-assignment-notes-${item.id}`} /></div>
                    {item.designerUserId && hasDesignerDraft && <div className="field assignment-field-wide"><label htmlFor={`input-reassignment-reason-${item.id}`}>سبب إعادة الإسناد <span>مطلوب</span></label><textarea id={`input-reassignment-reason-${item.id}`} className="textarea" value={meta.reason} onChange={event => setAssignmentMeta(current => ({ ...current, [item.id]: { ...meta, reason: event.target.value } }))} data-testid={`input-reassignment-reason-${item.id}`} /></div>}
                  </div>
                  <small className="assignment-compatibility-note">التوافق = نسبة المتطلبات المهارية النشطة التي تطابق مهارات المصمم النشطة؛ لا تشمل عبء العمل أو التوفر. «غير محدد» تعني عدم وجود متطلبات موثوقة لحساب النسبة.</small>
                  {assignmentSuccess === item.id && <small role="status" style={{ color: '#286d64' }} data-testid={`text-item-assignment-success-${item.id}`}>تم تحديث الإسناد.</small>}
                  {assignmentErrors[item.id] && <small role="alert" style={{ color: '#a64434' }} data-testid={`error-item-assignment-${item.id}`}>{assignmentErrors[item.id]}</small>}
                </div>}
              </div>
              {canAssignDesigner && item.status !== 'cancelled' && item.designRequired && <DesignerRecommendations itemId={item.id} data={recommendationQuery?.data} isLoading={recommendationQuery?.isLoading ?? false} isError={recommendationQuery?.isError ?? false} onChoose={userId => {
                setAssignmentDrafts(current => ({ ...current, [item.id]: userId }));
                setAssignmentErrors(current => ({ ...current, [item.id]: '' }));
              }} />}
              {item.designType && <DesignerWorkflowPanel
                orderId={id}
                itemId={item.id}
                productName={item.productName}
                designType={item.designType ?? null}
                designStatus={item.designStatus}
                designerUserId={item.designerUserId ?? null}
                currentUserId={profile.data?.user?.id || ''}
                role={role}
                readOnly={isOrderCancelled || item.status === 'cancelled'}
                existingFiles={itemAttachments.map(attachment => ({ id: attachment.id, fileName: attachment.fileName }))}
              />}
              <div className="form-grid">
                {canEditDesign && canEditThisDesignStatus && item.status !== 'cancelled' ? <div className="field">
                  <label htmlFor={`select-design-status-${item.id}`}>حالة التصميم</label>
                  <select id={`select-design-status-${item.id}`} className="select" value={item.designStatus} onChange={e => void updateItemValue(item.id, 'designStatus', e.target.value)} data-testid={`select-design-status-${item.id}`}>
                    {designerDesignStatusKeys.map(value => (
                      <option
                        key={value}
                        value={value}
                        disabled={value === 'under_review'}
                      >
                        {designStatusLabels[value]}
                      </option>
                    ))}
                  </select>
                </div> : <div className="meta-row" data-testid={`readonly-design-status-${item.id}`}><span>حالة التصميم</span><strong>{displayStageStatus(designStatusLabels, item.designStatus)}</strong></div>}
                {canEditProduction && item.status !== 'cancelled' ? <div className="field">
                  <label htmlFor={`select-production-status-${item.id}`}>حالة الإنتاج</label>
                  <select id={`select-production-status-${item.id}`} className="select" value={item.productionStatus} onChange={e => void updateItemValue(item.id, 'productionStatus', e.target.value)} data-testid={`select-production-status-${item.id}`}>
                    {Object.entries(productionStatusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </div> : <div className="meta-row" data-testid={`readonly-production-status-${item.id}`}><span>حالة الإنتاج</span><strong>{displayStageStatus(productionStatusLabels, item.productionStatus)}</strong></div>}
                {canEditProduction && item.status !== 'cancelled' ? <div className="field">
                  <label htmlFor={`select-item-status-${item.id}`}>حالة المنتج</label>
                  <select id={`select-item-status-${item.id}`} className="select" value={item.status} onChange={e => void updateItemValue(item.id, 'status', e.target.value)} data-testid={`select-item-status-${item.id}`}>
                    {Object.entries(productStatusLabels).filter(([value]) => value !== 'cancelled').map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </div> : <div className="meta-row" data-testid={`readonly-product-status-${item.id}`}><span>حالة المنتج</span><strong>{displayStageStatus(productStatusLabels, item.status)}</strong></div>}
                {role === 'admin' && !isOrderCancelled && !['cancelled', 'delivered'].includes(item.status) && <div className="field">
                  <label>إجراء المنتج</label>
                  <button type="button" className="btn btn-danger" onClick={() => void updateItemValue(item.id, 'status', 'cancelled')} disabled={updateItem.isPending} data-testid={`button-cancel-product-${item.id}`}>إلغاء المنتج</button>
                  <small>{activeProductCount <= 1 ? 'إلغاء آخر منتج نشط سيؤدي تلقائياً إلى إلغاء الطلب بالكامل (يتطلب إدخال السبب).' : 'يلغي هذا المنتج فقط ويبقي الطلب نشطاً طالما توجد منتجات نشطة أخرى (يتطلب إدخال السبب).'}</small>
                </div>}
              </div>
              <OrderItemAddToPlate
                status={prepressItemStatuses.data?.find(entry => entry.itemId === item.id)}
                productName={item.productName}
                canManagePlates={!isOrderCancelled && item.status !== 'cancelled' && ['admin', 'designer'].includes(role)}
                onChanged={invalidate}
              />
            </div>;
          })}
        </section>
        <div className="order-secondary-grid">
          <section className="panel">
            <h2 style={{ fontSize: 20, marginTop: 0 }}>الملفات المرفقة</h2>
            {o.attachments.some(attachment => !attachment.itemId) ? <><h3 className="attachment-subtitle">ملفات الطلب</h3><div className="inline">{o.attachments.filter(attachment => !attachment.itemId).map(a => <AttachmentLink key={a.id} attachment={a} />)}</div></> : <p style={{ color: '#718080' }}>لا توجد ملفات عامة للطلب.</p>}
            {o.attachments.some(attachment => attachment.itemId) && <div className="attachment-item-index"><h3 className="attachment-subtitle">ملفات المنتجات</h3>{o.items.filter(item => o.attachments.some(attachment => attachment.itemId === item.id)).map(item => <div className="attachment-item-row" key={item.id}><strong>{item.productName}</strong><div className="inline">{o.attachments.filter(attachment => attachment.itemId === item.id).map(a => <AttachmentLink key={a.id} attachment={a} />)}</div></div>)}</div>}
            {!isOrderCancelled && <AttachmentUploader orderId={id} onUploaded={invalidate} />}
          </section>
          <section className="panel">
            <h2 style={{ fontSize: 20, marginTop: 0 }}>المراجع الواردة</h2>
            {o.references.length ? o.references.map(r => <div className="meta-row" key={r.id}><span>{displayStatus(r.source)} · {niceDate(r.receivedAt)}</span><strong>{r.referenceDetails || 'بدون تفاصيل'}</strong></div>) : <p style={{ color: '#718080' }}>لا توجد مراجع مرتبطة.</p>}
            {canEditOrder && <form onSubmit={onReference} className="form-grid" style={{ marginTop: 18 }}>
              <div className="field"><label htmlFor="select-reference-source">المصدر</label><select id="select-reference-source" className="select" value={referenceSource} onChange={e => setReferenceSource(e.target.value)} data-testid="select-reference-source">{['whatsapp', 'messenger', 'phone', 'manager_phone', 'in_person', 'internal', 'other'].map(s => <option key={s} value={s}>{displayStatus(s)}</option>)}</select></div>
              <div className="field"><label htmlFor="input-reference-details">تفاصيل المرجع</label><input id="input-reference-details" className="input" value={referenceDetails} onChange={e => setReferenceDetails(e.target.value)} placeholder="رابط أو وصف مختصر" data-testid="input-reference-details" /></div>
              <div><button className="btn btn-quiet" disabled={linkRef.isPending} data-testid="button-link-reference"><Plus size={16} />ربط مرجع وارد</button></div>
            </form>}
          </section>
        </div>
      </div>
    </div>
    {activityDrawerOpen && <div className="activity-drawer-layer" data-testid="order-activity-drawer-layer">
      <button type="button" className="activity-drawer-backdrop" aria-label="إغلاق سجل النشاط" onClick={() => setActivityDrawerOpen(false)} />
      <aside id={`activity-drawer-${id}`} className="activity-drawer" role="dialog" aria-modal="true" aria-labelledby={`activity-drawer-title-${id}`} data-testid="order-activity-drawer">
        <header className="activity-drawer-header">
          <h2 id={`activity-drawer-title-${id}`}>سجل النشاط</h2>
          <button type="button" className="btn btn-outline activity-drawer-close" ref={activityCloseButtonRef} aria-label="إغلاق سجل النشاط" onClick={() => setActivityDrawerOpen(false)} data-testid="button-close-order-activity"><X size={18} /></button>
        </header>
        <div className="activity-drawer-content">
          {activity.isLoading ? <div className="skeleton" /> : activity.isError ? <p>تعذّر تحميل سجل النشاط.</p> : (activity.data || o.activity).length ? (activity.data || o.activity).map(a => <div className="activity-row" key={a.id}><span className="activity-dot" /><div><strong>{a.summary}</strong><div style={{ color: '#718080', fontSize: 12, marginTop: 4 }}>{a.actorName} · {niceDateTime(a.occurredAt)}</div></div></div>) : <p style={{ color: '#718080' }}>لا يوجد نشاط مسجل بعد.</p>}
        </div>
      </aside>
    </div>}
    {error && <p role="alert" style={{ color: '#a64434', marginTop: 16 }} data-testid="error-order-update">{error}</p>}
  </>;
}
function Customers() {
  const qc = useQueryClient(); const [search, setSearch] = useState(''); const [showForm, setShowForm] = useState(false); const [name, setName] = useState(''); const [phone, setPhone] = useState(''); const [notes, setNotes] = useState(''); const [error, setError] = useState('');
  const profile = useGetMyAppProfile(); const canWrite = ['admin', 'order_reception'].includes(profile.data?.user?.role || '');
  const q = useListCustomers({ search: search || undefined, limit: 100 }); const create = useCreateCustomer();
  const save = async (e: FormEvent) => { e.preventDefault(); setError(''); try { await create.mutateAsync({ data: { name: name.trim(), phone: phone || null, notes: notes || null } }); await qc.invalidateQueries({ queryKey: getListCustomersQueryKey() }); setName(''); setPhone(''); setNotes(''); setShowForm(false); } catch (err) { setError(errText(err)); } };
  return <><PageTitle title="العملاء" subtitle="سجّل العملاء وابحث في بيانات التواصل." action={canWrite ? <button className="btn btn-primary" onClick={() => setShowForm(!showForm)} data-testid="button-add-customer"><Plus size={18} />تسجيل عميل</button> : undefined} />
    {showForm && canWrite && <form className="panel" onSubmit={save} style={{ marginBottom: 18 }}><div className="form-grid"><div className="field"><label>اسم العميل</label><input required className="input" value={name} onChange={e => setName(e.target.value)} data-testid="input-customer-name" /></div><div className="field"><label>الهاتف</label><input className="input" value={phone} onChange={e => setPhone(e.target.value)} data-testid="input-customer-phone" /></div><div className="field" style={{ gridColumn: '1/-1' }}><label>ملاحظات</label><textarea className="textarea" value={notes} onChange={e => setNotes(e.target.value)} /></div></div>{error && <p role="alert">{error}</p>}<div className="inline"><button className="btn btn-primary" disabled={create.isPending}>حفظ العميل</button><button type="button" className="btn btn-outline" onClick={() => setShowForm(false)}>إلغاء</button></div></form>}
    <div className="toolbar"><div style={{ position: 'relative', flex: 1 }}><Search size={18} style={{ position: 'absolute', right: 13, top: 14, color: '#758480' }} /><input className="input" style={{ paddingRight: 40 }} placeholder="ابحث بالاسم أو الهاتف" value={search} onChange={e => setSearch(e.target.value)} data-testid="input-search-customers" /></div></div>
    {q.isLoading ? <Busy /> : q.isError ? <ErrorBox retry={() => void q.refetch()} /> : !q.data?.length ? <div className="panel"><Empty title={search ? 'لا يوجد عميل مطابق' : 'لا يوجد عملاء مسجلون'} detail={search ? 'جرّب البحث بكلمة أخرى.' : 'أضف سجلات العملاء التي تستخدمها الشركة.'} action={canWrite && !search ? <button className="btn btn-primary" onClick={() => setShowForm(true)}>تسجيل أول عميل</button> : undefined} /></div> : <div className="table-wrap"><table><thead><tr><th>اسم العميل</th><th>الهاتف</th><th>ملاحظات</th><th>تاريخ التسجيل</th></tr></thead><tbody>{q.data.map(c => <tr key={c.id}><td style={{ fontWeight: 700 }}><Link href={`/customers/${c.id}`} style={{ color: '#286d64', textDecoration: 'none' }} data-testid={`link-customer-${c.id}`}>{c.name}</Link></td><td>{c.phone || '—'}</td><td>{c.notes || '—'}</td><td>{niceDate(c.createdAt)}</td></tr>)}</tbody></table></div>}
  </>;
}
function Branches() {
  const qc = useQueryClient(); const [name, setName] = useState(''); const [error, setError] = useState('');
  const q = useListBranches({ includeInactive: true }); const create = useCreateBranch(); const update = useUpdateBranch();
  const save = async (e: FormEvent) => { e.preventDefault(); setError(''); try { await create.mutateAsync({ data: { name: name.trim() } }); setName(''); await qc.invalidateQueries({ queryKey: getListBranchesQueryKey({ includeInactive: true }) }); } catch (err) { setError(errText(err)); } };
  const edit = async (id: number, current: string) => { const next = window.prompt('اسم الفرع', current); if (next === null || !next.trim()) return; try { await update.mutateAsync({ branchId: id, data: { name: next.trim() } }); await qc.invalidateQueries({ queryKey: getListBranchesQueryKey({ includeInactive: true }) }); } catch (err) { setError(errText(err)); } };
  const toggle = async (id: number, isActive: boolean) => { try { await update.mutateAsync({ branchId: id, data: { isActive: !isActive } }); await qc.invalidateQueries({ queryKey: getListBranchesQueryKey({ includeInactive: true }) }); await qc.invalidateQueries({ queryKey: getGetDashboardSummaryQueryKey() }); } catch (err) { setError(errText(err)); } };
  return <><PageTitle title="الفروع" subtitle="أضف فروع الشركة وعدّل بياناتها أو أوقفها عند الحاجة." /><form onSubmit={save} className="panel inline" style={{ marginBottom: 18 }}><input required className="input" style={{ maxWidth: 440 }} placeholder="اسم الفرع الجديد" value={name} onChange={e => setName(e.target.value)} data-testid="input-branch-name" /><button className="btn btn-primary" disabled={create.isPending}><Plus size={17} />إضافة فرع</button></form>{error && <p role="alert" style={{ color: '#a64434' }}>{error}</p>}
    {q.isLoading ? <Busy /> : q.isError ? <ErrorBox retry={() => void q.refetch()} /> : !q.data?.length ? <div className="panel"><Empty title="لم تتم إضافة فروع" detail="تظهر الفروع التي تسجلها الإدارة هنا." /></div> : <div className="table-wrap"><table><thead><tr><th>الفرع</th><th>الحالة</th><th>الإجراءات</th></tr></thead><tbody>{q.data.map(b => <tr key={b.id}><td style={{ fontWeight: 700 }}>{b.name}</td><td><span className={b.isActive ? 'badge' : 'badge badge-muted'}>{b.isActive ? 'نشط' : 'غير نشط'}</span></td><td><div className="inline"><button className="btn btn-outline" onClick={() => void edit(b.id, b.name)} data-testid={`button-edit-branch-${b.id}`}><Settings2 size={16} />تعديل الاسم</button><button className={b.isActive ? 'btn btn-danger' : 'btn btn-quiet'} onClick={() => void toggle(b.id, b.isActive)} data-testid={`button-toggle-branch-${b.id}`}>{b.isActive ? 'إيقاف الفرع' : 'تفعيل الفرع'}</button></div></td></tr>)}</tbody></table></div>}
  </>;
}
function Team() {
  const qc = useQueryClient();
  const branches = useListBranches({ includeInactive: true });
  const users = useListAppUsers();
  const invites = useListUserInvitations();
  const profile = useGetMyAppProfile();
  const canGrantAdmin = profile.data?.user?.role === 'admin';
  const create = useCreateUserInvitation();
  const revoke = useRevokeUserInvitation();
  const update = useUpdateAppUser();
  const departments = useListStaffDepartments();
  const capabilities = useListDesignerCapabilities();
  const createDepartment = useCreateStaffDepartment();
  const updateDepartment = useUpdateStaffDepartment();
  const createCapability = useCreateDesignerCapability();
  const updateCapability = useUpdateDesignerCapability();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('order_reception');
  const [branchIds, setBranchIds] = useState<number[]>([]);
  const [departmentName, setDepartmentName] = useState('');
  const [capabilityName, setCapabilityName] = useState('');
  const [capabilityCategory, setCapabilityCategory] = useState<'skill' | 'specialization'>('skill');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [staffDrafts, setStaffDrafts] = useState<Record<string, StaffDraftValue>>({});
  const [staffErrors, setStaffErrors] = useState<Record<string, string>>({});
  const [staffSavingUserId, setStaffSavingUserId] = useState<string | null>(null);
  const [editingStaffUserId, setEditingStaffUserId] = useState<string | null>(null);
  const [lifecycleTarget, setLifecycleTarget] = useState<{
    user: AppUser;
    mode: 'deactivate' | 'reactivate';
  } | null>(null);
  const [lifecycleSuccess, setLifecycleSuccess] = useState('');
  const staffSavingUserRef = useRef<string | null>(null);
  const [compactStaffLayout, setCompactStaffLayout] = useState(() =>
    typeof window !== 'undefined' && !window.matchMedia('(min-width: 1320px)').matches,
  );
  const activeDepartments = departments.data?.filter(item => item.isActive) || [];
  const activeSkills = capabilities.data?.filter(item => item.isActive && item.category === 'skill') || [];
  const activeSpecializations = capabilities.data?.filter(item => item.isActive && item.category === 'specialization') || [];

  useEffect(() => {
    const desktopLayout = window.matchMedia('(min-width: 1320px)');
    const updateLayout = () => setCompactStaffLayout(!desktopLayout.matches);
    updateLayout();
    desktopLayout.addEventListener('change', updateLayout);
    return () => desktopLayout.removeEventListener('change', updateLayout);
  }, []);

  const refresh = async () => Promise.all([
    qc.invalidateQueries({ queryKey: getListAppUsersQueryKey() }),
    qc.invalidateQueries({ queryKey: getListUserInvitationsQueryKey() }),
    qc.invalidateQueries({ queryKey: getListStaffDepartmentsQueryKey() }),
    qc.invalidateQueries({ queryKey: getListDesignerCapabilitiesQueryKey() }),
  ]);
  const invite = async (e: FormEvent) => {
    e.preventDefault(); setError(''); setSuccess('');
    try {
      await create.mutateAsync({ data: { email: email.trim(), role: role as never, branchIds } });
      setEmail('');
      setSuccess('سُجلت صلاحية الموظف. لم يُرسل النظام بريداً إلكترونياً.');
      await qc.invalidateQueries({ queryKey: getListUserInvitationsQueryKey() });
    } catch (err) { setError(errText(err)); }
  };
  const revokeInvite = async (id: number) => {
    if (!window.confirm('هل تريد إلغاء هذه الدعوة؟')) return;
    try { await revoke.mutateAsync({ invitationId: id } as never); await refresh(); }
    catch (err) { setError(errText(err)); }
  };
  const saveDepartment = async (e: FormEvent) => {
    e.preventDefault(); setError('');
    try {
      await createDepartment.mutateAsync({ data: { name: departmentName.trim() } });
      setDepartmentName('');
      await refresh();
    } catch (err) { setError(errText(err)); }
  };
  const saveCapability = async (e: FormEvent) => {
    e.preventDefault(); setError('');
    try {
      await createCapability.mutateAsync({ data: { name: capabilityName.trim(), category: capabilityCategory } });
      setCapabilityName('');
      await refresh();
    } catch (err) { setError(errText(err)); }
  };
  const renameDepartment = async (item: { id: number; name: string }) => {
    const name = window.prompt('اسم القسم', item.name);
    if (name === null || !name.trim()) return;
    try { await updateDepartment.mutateAsync({ departmentId: item.id, data: { name: name.trim() } }); await refresh(); }
    catch (err) { setError(errText(err)); }
  };
  const renameCapability = async (item: { id: number; name: string }) => {
    const name = window.prompt('اسم المهارة أو التخصص', item.name);
    if (name === null || !name.trim()) return;
    try { await updateCapability.mutateAsync({ capabilityId: item.id, data: { name: name.trim() } }); await refresh(); }
    catch (err) { setError(errText(err)); }
  };
  const toggleDepartment = async (item: { id: number; isActive: boolean }) => {
    try { await updateDepartment.mutateAsync({ departmentId: item.id, data: { isActive: !item.isActive } }); await refresh(); }
    catch (err) { setError(errText(err)); }
  };
  const toggleCapability = async (item: { id: number; isActive: boolean }) => {
    try { await updateCapability.mutateAsync({ capabilityId: item.id, data: { isActive: !item.isActive } }); await refresh(); }
    catch (err) { setError(errText(err)); }
  };
  const staffKey = (userId: string, field: StaffField) => `${userId}:${field}`;
  const sameStaffValue = (left: StaffDraftValue, right: StaffDraftValue) =>
    Array.isArray(left) && Array.isArray(right)
      ? [...left].sort().join('\u0000') === [...right].sort().join('\u0000')
      : left === right;
  const getStaffValue = (userId: string, field: StaffField, saved: StaffDraftValue): StaffDraftValue =>
    staffDrafts[staffKey(userId, field)] ?? saved;
  const setStaffValue = (userId: string, field: StaffField, value: StaffDraftValue, saved: StaffDraftValue) => {
    setStaffDrafts(current => {
      const next = { ...current };
      const key = staffKey(userId, field);
      if (sameStaffValue(value, saved)) delete next[key];
      else next[key] = value;
      return next;
    });
    setStaffErrors(current => ({ ...current, [userId]: '' }));
  };
  const hasStaffChanges = (userId: string) =>
    Object.keys(staffDrafts).some(key => key.startsWith(`${userId}:`));
  const startStaffEdit = (userId: string) => {
    if (editingStaffUserId && editingStaffUserId !== userId && hasStaffChanges(editingStaffUserId)) {
      setStaffErrors(current => ({
        ...current,
        [editingStaffUserId]: 'احفظ تعديلات الموظف الحالي أو ألغها قبل تحرير موظف آخر.',
      }));
      return;
    }
    setStaffErrors(current => ({ ...current, [userId]: '' }));
    setEditingStaffUserId(userId);
  };
  const clearStaffChanges = (userId: string) => {
    setStaffDrafts(current => {
      const next = { ...current };
      for (const key of Object.keys(next)) {
        if (key.startsWith(`${userId}:`)) delete next[key];
      }
      return next;
    });
    setStaffErrors(current => ({ ...current, [userId]: '' }));
  };
  const saveStaffChanges = async (userId: string) => {
    if (!hasStaffChanges(userId) || staffSavingUserRef.current !== null) return;
    const data: Parameters<typeof update.mutateAsync>[0]['data'] = {};
    const roleValue = staffDrafts[staffKey(userId, 'role')];
    const departmentIds = staffDrafts[staffKey(userId, 'departmentIds')];
    const skillIds = staffDrafts[staffKey(userId, 'skillIds')];
    const specializationIds = staffDrafts[staffKey(userId, 'specializationIds')];
    const branchIds = staffDrafts[staffKey(userId, 'branchIds')];
    if (roleValue !== undefined) data.role = roleValue as never;
    if (departmentIds !== undefined) data.departmentIds = (departmentIds as string[]).map(Number);
    if (skillIds !== undefined) data.skillIds = (skillIds as string[]).map(Number);
    if (specializationIds !== undefined) data.specializationIds = (specializationIds as string[]).map(Number);
    if (branchIds !== undefined) data.branchIds = (branchIds as string[]).map(Number);
    if (!Object.keys(data).length) return;
    staffSavingUserRef.current = userId;
    setStaffSavingUserId(userId);
    setStaffErrors(current => ({ ...current, [userId]: '' }));
    try {
      const saved = await update.mutateAsync({ userId, data });
      qc.setQueryData<typeof users.data>(getListAppUsersQueryKey(), current => current?.map(user => user.id === saved.id ? saved : user));
      clearStaffChanges(userId);
      setEditingStaffUserId(current => current === userId ? null : current);
      try {
        await refresh();
      } catch {
        setStaffErrors(current => ({ ...current, [userId]: 'تم حفظ التعديلات، لكن تعذّر تحديث قائمة الموظفين. أعد تحميل الصفحة.' }));
      }
    } catch {
      setStaffErrors(current => ({ ...current, [userId]: 'تعذّر حفظ التعديلات. لم تُطبّق تغييرات هذا الموظف؛ راجع القيم وحاول مرة أخرى.' }));
    } finally {
      staffSavingUserRef.current = null;
      setStaffSavingUserId(null);
    }
  };
  const staffRowActions = (user: AppUser) => {
    const userId = user.id;
    const hasChanges = hasStaffChanges(userId);
    const isEditing = editingStaffUserId === userId;
    return <div className="stack team-staff-actions">
      {canGrantAdmin && <details className="team-staff-menu">
        <summary aria-label={`إجراءات ${[user.firstName, user.lastName].filter(Boolean).join(' ') || user.email}`} title="إجراءات الموظف"><MoreHorizontal size={19} /></summary>
        <div className="team-staff-menu-items">
          <button type="button" onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); startStaffEdit(userId); }} disabled={isEditing || staffSavingUserId !== null}>تحرير بيانات الموظف</button>
          {user.status === 'active' && <button type="button" className="is-danger" onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); setLifecycleSuccess(''); setLifecycleTarget({ user, mode: 'deactivate' }); }} disabled={hasChanges || isEditing}>إيقاف الموظف</button>}
          {user.status === 'suspended' && <button type="button" onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); setLifecycleSuccess(''); setLifecycleTarget({ user, mode: 'reactivate' }); }} disabled={hasChanges || isEditing}>إعادة تفعيل الموظف</button>}
        </div>
      </details>}
      {isEditing && <div className="inline team-staff-action-buttons">
          <button type="button" className="btn btn-primary" disabled={!hasChanges || staffSavingUserId !== null} onClick={() => void saveStaffChanges(userId)} data-testid={`button-save-staff-${userId}`}>
            {staffSavingUserId === userId && <LoaderCircle size={16} className="animate-spin" />}{staffSavingUserId === userId ? 'جارٍ الحفظ...' : 'حفظ التعديلات'}
          </button>
          <button type="button" className="btn btn-outline" disabled={staffSavingUserId !== null} onClick={() => { clearStaffChanges(userId); setEditingStaffUserId(null); }} data-testid={`button-cancel-staff-${userId}`}>إلغاء</button>
        </div>}
      {staffErrors[userId] && <small role="alert" style={{ color: '#a64434' }} data-testid={`error-staff-${userId}`}>{staffErrors[userId]}</small>}
    </div>;
  };
  const mergedOptions = (
    active: Array<{ id: number; name: string; isActive: boolean }>,
    current: Array<{ id: number; name: string; isActive: boolean }>,
  ): StaffMultiSelectOption[] => {
    const activeIds = new Set(active.map(item => item.id));
    return [
      ...active.map(item => ({ value: String(item.id), label: item.name })),
      ...current
        .filter(item => !item.isActive && !activeIds.has(item.id))
        .map(item => ({ value: String(item.id), label: `${item.name} · غير نشط`, disabled: true })),
    ];
  };
  const staffRows = (users.data || []).map(u => {
    const savedDepartmentIds = u.departments.map(item => String(item.id));
    const savedSkillIds = u.skills.map(item => String(item.id));
    const savedSpecializationIds = u.specializations.map(item => String(item.id));
    const savedBranchIds = u.branchIds.map(String);
    const roleValue = getStaffValue(u.id, 'role', u.role) as string;
    const departmentValues = getStaffValue(u.id, 'departmentIds', savedDepartmentIds) as string[];
    const skillValues = getStaffValue(u.id, 'skillIds', savedSkillIds) as string[];
    const specializationValues = getStaffValue(u.id, 'specializationIds', savedSpecializationIds) as string[];
    const branchValues = getStaffValue(u.id, 'branchIds', savedBranchIds) as string[];
    const isEditing = editingStaffUserId === u.id;
    const showDesignerFields = roleValue === 'designer' || u.role === 'designer' ||
      staffDrafts[staffKey(u.id, 'skillIds')] !== undefined ||
      staffDrafts[staffKey(u.id, 'specializationIds')] !== undefined;
    const departmentOptions = mergedOptions(activeDepartments, u.departments);
    const skillOptions = mergedOptions(activeSkills, u.skills);
    const specializationOptions = mergedOptions(activeSpecializations, u.specializations);
    const branchOptions = (branches.data || [])
      .filter(branch => branch.isActive || savedBranchIds.includes(String(branch.id)))
      .map(branch => ({
        value: String(branch.id),
        label: branch.isActive ? branch.name : `${branch.name} · غير نشط`,
        disabled: !branch.isActive,
      }));
    const roleControl = <select className="select" value={roleValue} disabled={!isEditing || staffSavingUserId !== null} onChange={e => setStaffValue(u.id, 'role', e.target.value, u.role)} data-testid={`select-user-role-${u.id}`}>{u.role === 'accountant' && roleValue === 'accountant' && <option value="accountant" disabled>دور تاريخي محفوظ وغير متاح للتعيين</option>}{Object.entries(roleNames).filter(([v]) => canGrantAdmin || v !== 'admin').map(([v, label]) => <option value={v} key={v}>{label}</option>)}</select>;
    const departmentControl = <StaffMultiSelect ariaLabel={`أقسام ${u.email}`} placeholder="اختر الأقسام" value={departmentValues} options={departmentOptions} onChange={value => setStaffValue(u.id, 'departmentIds', value, savedDepartmentIds)} disabled={!isEditing || departments.isLoading || departments.isError || staffSavingUserId !== null} testId={`select-user-departments-${u.id}`} />;
    const designerControl = showDesignerFields ? <div className="team-designer-fields">
      <div className="field"><label>المهارات</label><StaffMultiSelect ariaLabel={`مهارات ${u.email}`} placeholder="اختر المهارات" value={skillValues} options={skillOptions} onChange={value => setStaffValue(u.id, 'skillIds', value, savedSkillIds)} disabled={!isEditing || capabilities.isLoading || capabilities.isError || staffSavingUserId !== null} testId={`select-user-skills-${u.id}`} /></div>
      <div className="field"><label>التخصصات</label><StaffMultiSelect ariaLabel={`تخصصات ${u.email}`} placeholder="اختر التخصصات" value={specializationValues} options={specializationOptions} onChange={value => setStaffValue(u.id, 'specializationIds', value, savedSpecializationIds)} disabled={!isEditing || capabilities.isLoading || capabilities.isError || staffSavingUserId !== null} testId={`select-user-specializations-${u.id}`} /></div>
    </div> : <span className="team-not-applicable">—</span>;
    const branchControl = <StaffMultiSelect ariaLabel={`فروع ${u.email}`} placeholder="اختر الفروع" value={branchValues} options={branchOptions} onChange={value => setStaffValue(u.id, 'branchIds', value, savedBranchIds)} disabled={!isEditing || branches.isLoading || branches.isError || staffSavingUserId !== null} testId={`select-user-branches-${u.id}`} />;
    const statusControl = <span className={`badge ${u.status === 'suspended' ? 'badge-muted' : u.status === 'pending' ? 'badge-warn' : ''}`} data-testid={`badge-user-status-${u.id}`}>{u.status === 'suspended' ? 'موقوف' : u.status === 'pending' ? 'بانتظار التفعيل' : 'نشط'}</span>;
    return {
      user: u,
      name: [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email,
      roleValue,
      roleControl,
      departmentControl,
      designerControl,
      branchControl,
      statusControl,
      actions: staffRowActions(u),
    };
  });

  return <>
    <PageTitle title="الفريق والصلاحيات" subtitle="إدارة الحسابات والأدوار والفروع وأقسام الموظفين ومهارات المصممين." />
    <form className="panel" onSubmit={invite} style={{ marginBottom: 20 }}>
      <h2 style={{ marginTop: 0, fontSize: 20 }}>تجهيز وصول موظف</h2>
      <p style={{ color: '#718080', lineHeight: 1.8 }}>يسجّل النظام البريد والدور والفروع فقط ولا يرسل بريداً تلقائياً. اطلب من الموظف إنشاء حساب باستخدام البريد نفسه عبر <Link href="/sign-up" style={{ color: '#286d64' }}>صفحة التسجيل</Link>.</p>
      <div className="form-grid">
        <div className="field"><label>البريد الإلكتروني</label><input type="email" required className="input" value={email} onChange={e => setEmail(e.target.value)} data-testid="input-invitation-email" /></div>
        <div className="field"><label>الدور</label><select className="select" value={role} onChange={e => setRole(e.target.value)} data-testid="select-invitation-role">{Object.entries(roleNames).filter(([v]) => canGrantAdmin || v !== 'admin').map(([v, label]) => <option key={v} value={v}>{label}</option>)}</select></div>
        <div className="field"><label>فروع الوصول (اختياري للمسؤول)</label><select multiple className="select" value={branchIds.map(String)} onChange={e => setBranchIds(Array.from(e.target.selectedOptions, o => Number(o.value)))} style={{ minHeight: 80 }} data-testid="select-invitation-branches">{(branches.data || []).filter(b => b.isActive).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
      </div>
      {error && <p role="alert" style={{ color: '#a64434' }}>{error}</p>}
      {success && <p role="status" style={{ color: '#286d64' }} data-testid="text-invitation-success">{success}</p>}
      <button className="btn btn-primary" disabled={create.isPending}><Plus size={17} />حفظ صلاحية الوصول</button>
    </form>
    <div className="stack">
      <section className="panel team-staff-panel">
        <h2 style={{ fontSize: 20, marginTop: 0 }}>الموظفون</h2>
        {lifecycleSuccess && <p role="status" className="employee-lifecycle-success">{lifecycleSuccess}</p>}
        {users.isLoading ? <div className="skeleton" /> : users.isError ? <ErrorBox retry={() => void users.refetch()} /> : !users.data?.length ? <Empty title="لا يوجد موظفون مضافون" detail="تظهر الحسابات بعد تفعيل حساب الموظف." /> : compactStaffLayout ? <div className="team-staff-cards">
          {staffRows.map(row => <article className="team-staff-card" key={row.user.id} data-testid={`card-staff-${row.user.id}`}>
            <header className="team-staff-card-head">
              <div className="team-staff-identity">
                <strong>{row.name}</strong>
                <span dir="ltr">{row.user.email}</span>
              </div>
              <span className="team-staff-role-badge">{roleNames[row.roleValue] || row.roleValue}</span>
            </header>
            <div className="team-staff-fields">
              <div className="team-staff-field"><label>الدور</label>{row.roleControl}</div>
              <div className="team-staff-field"><label>الحالة</label>{row.statusControl}</div>
              <div className="team-staff-field"><label>الأقسام</label>{row.departmentControl}</div>
              <div className="team-staff-field"><label>الفروع</label>{row.branchControl}</div>
              <div className="team-staff-field team-staff-field-wide"><label>مهارات المصمم وتخصصاته</label>{row.designerControl}</div>
            </div>
            {row.actions}
          </article>)}
        </div> : <div className="table-wrap team-staff-table-wrap"><table className="team-staff-table"><colgroup><col className="staff-col-employee" /><col className="staff-col-role" /><col className="staff-col-departments" /><col className="staff-col-designer" /><col className="staff-col-branches" /><col className="staff-col-status" /><col className="staff-col-actions" /></colgroup><thead><tr><th>الموظف</th><th>الدور</th><th>الأقسام</th><th>مهارات المصمم وتخصصاته</th><th>الفروع</th><th>الحالة</th><th>الإجراءات</th></tr></thead><tbody>{staffRows.map(row => <tr key={row.user.id} data-testid={`row-staff-${row.user.id}`}>
          <td><div className="team-staff-identity"><strong>{row.name}</strong><span dir="ltr">{row.user.email}</span></div></td>
          <td>{row.roleControl}</td>
          <td>{row.departmentControl}</td>
          <td>{row.designerControl}</td>
          <td>{row.branchControl}</td>
          <td>{row.statusControl}</td>
          <td>{row.actions}</td>
        </tr>)}</tbody></table></div>}
      </section>
      {canGrantAdmin && <section className="panel">
        <h2 style={{ fontSize: 20, marginTop: 0 }}>إعداد قيم الأقسام والمهارات</h2>
        <p style={{ color: '#718080', lineHeight: 1.8 }}>أضف القيم المعتمدة من الشركة. لا توجد أقسام أو مهارات مضافة مسبقاً. إيقاف قيمة لا يحذف ارتباطها بالموظفين.</p>
        <div className="form-grid">
          <form onSubmit={saveDepartment} className="field"><label htmlFor="input-staff-department">قسم جديد</label><div className="inline"><input id="input-staff-department" required maxLength={120} className="input" value={departmentName} onChange={e => setDepartmentName(e.target.value)} data-testid="input-staff-department" /><button className="btn btn-primary" disabled={createDepartment.isPending}><Plus size={16} />إضافة</button></div></form>
          <form onSubmit={saveCapability} className="field"><label htmlFor="input-designer-capability">مهارة أو تخصص جديد</label><div className="inline"><input id="input-designer-capability" required maxLength={120} className="input" value={capabilityName} onChange={e => setCapabilityName(e.target.value)} data-testid="input-designer-capability" /><select className="select" value={capabilityCategory} onChange={e => setCapabilityCategory(e.target.value as 'skill' | 'specialization')} aria-label="نوع قيمة المصمم"><option value="skill">مهارة</option><option value="specialization">تخصص</option></select><button className="btn btn-primary" disabled={createCapability.isPending}><Plus size={16} />إضافة</button></div></form>
        </div>
        <div className="form-grid" style={{ marginTop: 18 }}>
          <div><h3>الأقسام</h3>{departments.isLoading ? <div className="skeleton" /> : departments.isError ? <ErrorBox retry={() => void departments.refetch()} /> : !departments.data?.length ? <p style={{ color: '#718080' }}>لم تُضف قيم أقسام بعد.</p> : departments.data.map(item => <div key={item.id} className="inline" style={{ justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid #ece9df' }}><span>{item.name}{!item.isActive && <small> · غير نشط</small>}</span><div className="inline"><button type="button" className="btn btn-outline" onClick={() => void renameDepartment(item)}>تعديل</button><button type="button" className={item.isActive ? 'btn btn-quiet' : 'btn btn-outline'} onClick={() => void toggleDepartment(item)}>{item.isActive ? 'إيقاف' : 'تفعيل'}</button></div></div>)}</div>
          <div><h3>مهارات المصممين وتخصصاتهم</h3>{capabilities.isLoading ? <div className="skeleton" /> : capabilities.isError ? <ErrorBox retry={() => void capabilities.refetch()} /> : !capabilities.data?.length ? <p style={{ color: '#718080' }}>لم تُضف قيم مهارات أو تخصصات بعد.</p> : capabilities.data.map(item => <div key={item.id} className="inline" style={{ justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid #ece9df' }}><span>{item.name}<small> · {item.category === 'skill' ? 'مهارة' : 'تخصص'}{!item.isActive ? ' · غير نشط' : ''}</small></span><div className="inline"><button type="button" className="btn btn-outline" onClick={() => void renameCapability(item)}>تعديل</button><button type="button" className={item.isActive ? 'btn btn-quiet' : 'btn btn-outline'} onClick={() => void toggleCapability(item)}>{item.isActive ? 'إيقاف' : 'تفعيل'}</button></div></div>)}</div>
        </div>
      </section>}
      {error && <p role="alert" style={{ color: '#a64434' }}>{error}</p>}
      <section className="panel"><h2 style={{ fontSize: 20, marginTop: 0 }}>دعوات الوصول غير المفعلة</h2>{invites.isLoading ? <div className="skeleton" /> : invites.isError ? <ErrorBox retry={() => void invites.refetch()} /> : !invites.data?.length ? <Empty title="لا توجد صلاحيات بانتظار التسجيل" detail="تظهر هنا صلاحيات الوصول التي حفظتها الإدارة ولم يقبلها الموظف بعد. لم يُرسل بريد تلقائي." /> : <div className="table-wrap"><table><thead><tr><th>البريد</th><th>الدور</th><th>تاريخ التسجيل</th><th></th></tr></thead><tbody>{invites.data.map(i => <tr key={i.id}><td>{i.email}</td><td>{roleNames[i.role] || i.role}</td><td>{niceDate(i.createdAt)}</td><td><button className="btn btn-danger" onClick={() => void revokeInvite(i.id)} data-testid={`button-revoke-invitation-${i.id}`}>إلغاء الصلاحية</button></td></tr>)}</tbody></table></div>}</section>
    </div>
    {lifecycleTarget && canGrantAdmin && <EmployeeLifecycleDialog
      employee={lifecycleTarget.user}
      activeUsers={users.data || []}
      mode={lifecycleTarget.mode}
      onClose={() => setLifecycleTarget(null)}
      onComplete={() => {
        setLifecycleSuccess(
          lifecycleTarget.mode === 'deactivate'
            ? 'أُعيد إسناد المهام النشطة وأُوقف الحساب مع الاحتفاظ بالسجل.'
            : 'أُعيد تفعيل الحساب دون استعادة أي إسناد سابق.',
        );
        setLifecycleTarget(null);
        void refresh();
      }}
    />}
  </>;
}
function CustomerRecord() {
  const { customerId = '' } = useParams<{ customerId: string }>(); const id = Number(customerId); const qc = useQueryClient();
  const q = useGetCustomer(id, { query: { queryKey: getGetCustomerQueryKey(id) } }); const update = useUpdateCustomer();
  const profile = useGetMyAppProfile(); const canWrite = ['admin', 'order_reception'].includes(profile.data?.user?.role || '');
  const [name, setName] = useState<string | null>(null); const [phone, setPhone] = useState<string | null>(null); const [notes, setNotes] = useState<string | null>(null); const [error, setError] = useState(''); const [success, setSuccess] = useState('');
  if (q.isLoading) return <Busy />; if (q.isError || !q.data) return <ErrorBox retry={() => void q.refetch()} />;
  const c = q.data;
  const save = async (e: FormEvent) => {
    e.preventDefault(); setError(''); setSuccess('');
    try {
      await update.mutateAsync({ customerId: id, data: { name: (name ?? c.name).trim(), phone: (phone ?? c.phone) || null, notes: (notes ?? c.notes) || null } });
      await qc.invalidateQueries({ queryKey: getGetCustomerQueryKey(id) }); await qc.invalidateQueries({ queryKey: getListCustomersQueryKey() });
      setName(null); setPhone(null); setNotes(null); setSuccess('تم حفظ التعديلات.');
    } catch (err) { setError(errText(err)); }
  };
  return <><PageTitle title={c.name} subtitle="بيانات العميل المسجلة." action={<Link href="/customers" className="btn btn-outline"><ArrowLeft size={17} />العملاء</Link>} /><form className="panel" onSubmit={save}><div className="form-grid"><div className="field"><label>الاسم</label><input className="input" value={name ?? c.name} onChange={e => setName(e.target.value)} disabled={!canWrite} /></div><div className="field"><label>الهاتف</label><input className="input" value={phone ?? c.phone ?? ''} onChange={e => setPhone(e.target.value)} disabled={!canWrite} /></div><div className="field" style={{ gridColumn: '1/-1' }}><label>ملاحظات</label><textarea className="textarea" value={notes ?? c.notes ?? ''} onChange={e => setNotes(e.target.value)} disabled={!canWrite} /></div></div>{error && <p role="alert" style={{ color: '#a64434' }}>{error}</p>}{success && <p role="status" style={{ color: '#286d64' }}>{success}</p>}{canWrite && <button className="btn btn-primary" disabled={update.isPending} data-testid="button-save-customer">حفظ التعديلات</button>}</form></>;
}
function RoutedErrorBoundary({ children }: { children: ReactNode }) { const [location] = useLocation(); return <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>; }
function Router() {
  return <RoutedErrorBoundary><Switch>
    <Route path="/"><Show when="signed-in"><Redirect to="/dashboard" /></Show><Show when="signed-out"><Home /></Show></Route>
    <Route path="/sign-in/*?" component={SignInPage} /><Route path="/sign-up/*?" component={SignUpPage} />
    <Route path="/dashboard"><Protected><Dashboard /></Protected></Route>
    <Route path="/orders/board"><Protected><ProjectBoardPage /></Protected></Route>
    <Route path="/orders"><Protected><Orders /></Protected></Route>
    <Route path="/orders/new"><Protected><NewOrder /></Protected></Route>
    <Route path="/orders/:orderId"><Protected><OrderDetail /></Protected></Route>
    <Route path="/prepress/approvals"><Protected><PrepressApprovalsPage /></Protected></Route>
    <Route path="/prepress/library"><Protected><PrepressLibraryPage /></Protected></Route>
    <Route path="/prepress/plates"><Protected><PrepressPlatesPage /></Protected></Route>
    <Route path="/designer-tasks"><Protected><DesignerTasksPage /></Protected></Route>
    <Route path="/designer-tasks/archive"><Protected><DesignerTasksArchivePage /></Protected></Route>
    <Route path="/designer-tasks/:itemId"><Protected><DesignerTaskDetailsPage /></Protected></Route>
    <Route path="/customers"><Protected><Customers /></Protected></Route>
    <Route path="/customers/:customerId"><Protected><CustomerRecord /></Protected></Route>
    <Route path="/branches"><Protected><Branches /></Protected></Route>
    <Route path="/team"><Protected><Team /></Protected></Route>
    <Route component={NotFound} />
  </Switch></RoutedErrorBoundary>;
}
function ClerkRoutesAndProvider() {
  const [, setLocation] = useLocation();
  return <ClerkProvider publishableKey={clerkPubKey} proxyUrl={clerkProxyUrl} appearance={{
    theme: shadcn, cssLayerName: 'clerk', options: { logoPlacement: 'inside', logoLinkUrl: basePath || '/', logoImageUrl: `${window.location.origin}${basePath}/ibn-khaldoun-logo.png` },
    variables: { colorPrimary: '#286d64', colorForeground: '#203b45', colorMutedForeground: '#718080', colorDanger: '#a64434', colorBackground: '#fbfaf5', colorInput: '#fffdf8', colorInputForeground: '#203b45', colorNeutral: '#203b45', fontFamily: "'IBM Plex Sans Arabic', sans-serif", borderRadius: '0.8rem' },
    elements: { rootBox: 'w-full flex justify-center', cardBox: 'bg-[#fbfaf5] rounded-2xl w-[440px] max-w-full overflow-hidden', card: '!shadow-none !border-0 !bg-transparent !rounded-none', footer: '!shadow-none !border-0 !bg-transparent !rounded-none', headerTitle: 'text-[#203b45]', headerSubtitle: 'text-[#718080]', socialButtonsBlockButtonText: 'text-[#203b45]', formFieldLabel: 'text-[#203b45]', footerActionLink: 'text-[#286d64]', footerActionText: 'text-[#718080]', dividerText: 'text-[#718080]', identityPreviewEditButton: 'text-[#286d64]', formFieldSuccessText: 'text-[#286d64]', alertText: 'text-[#a64434]', logoBox: 'rounded-xl', logoImage: 'rounded-lg', socialButtonsBlockButton: 'border-[#d8d7cc]', formButtonPrimary: 'bg-[#286d64] hover:bg-[#205b54]', formFieldInput: 'border-[#d8d7cc] text-[#203b45]', footerAction: 'text-[#718080]', dividerLine: 'bg-[#e1ddd1]', alert: 'border-[#e8c8bd]', otpCodeFieldInput: 'border-[#d8d7cc]', formFieldRow: 'text-[#203b45]', main: 'text-[#203b45]' },
  }} signInUrl={`${basePath}/sign-in`} signUpUrl={`${basePath}/sign-up`} localization={{ ...arSA, signIn: { ...(arSA.signIn ?? {}), start: { ...(arSA.signIn?.start ?? {}), title: 'مرحباً بعودتك', subtitle: 'سجّل الدخول إلى حساب العمل' } }, signUp: { ...(arSA.signUp ?? {}), start: { ...(arSA.signUp?.start ?? {}), title: 'إنشاء حساب الموظف', subtitle: 'استخدم الدعوة المرسلة إليك' } } }} routerPush={(to: string) => setLocation(stripBase(to))} routerReplace={(to: string) => setLocation(stripBase(to), { replace: true })}>
    <ClerkCacheReset /><Router />
  </ClerkProvider>;
}
function App() {
  if (!clerkPubKey) throw new Error('Missing VITE_CLERK_PUBLISHABLE_KEY in .env file');
  return <QueryClientProvider client={queryClient}><TooltipProvider><WouterRouter base={basePath}><ClerkRoutesAndProvider /></WouterRouter><Toaster /></TooltipProvider></QueryClientProvider>;
}
export default App;
