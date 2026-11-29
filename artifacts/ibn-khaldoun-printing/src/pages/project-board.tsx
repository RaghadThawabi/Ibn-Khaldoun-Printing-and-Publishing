import { useMemo, useState } from 'react';
import { Link } from 'wouter';
import {
  AlertTriangle, ArrowLeft, CalendarDays, CheckCircle2, CircleDot, Clock3, Factory,
  FilterX, LayoutGrid, PackageCheck, Search, UserRound, UsersRound,
} from 'lucide-react';
import {
  getGetMyAppProfileQueryKey, getGetProjectBoardQueryKey, getListAppUsersQueryKey,
  getListBranchesQueryKey, useGetMyAppProfile, useGetProjectBoard, useListAppUsers, useListBranches,
} from '@workspace/api-client-react';
import type { GetProjectBoardParams, ProjectBoardOrder, ProjectBoardStage } from '@workspace/api-client-react';

const stages: { id: ProjectBoardStage; title: string; note: string; tone: string }[] = [
  { id: 'new', title: 'طلبات جديدة', note: 'بانتظار بدء العمل', tone: 'new' },
  { id: 'in_design', title: 'قيد التصميم', note: 'المنتجات لدى فريق التصميم', tone: 'design' },
  { id: 'awaiting_approval', title: 'بانتظار موافقة العميل', note: 'مراجعة العميل للتصميم', tone: 'approval' },
  { id: 'in_production', title: 'قيد الإنتاج', note: 'يتم تجهيز المنتجات', tone: 'production' },
  { id: 'ready_for_delivery', title: 'جاهز للتسليم', note: 'اكتمل التجهيز', tone: 'ready' },
  { id: 'delivered', title: 'تم التسليم', note: 'اكتمل تسليم جميع المنتجات', tone: 'delivered' },
];

const stageNames: Record<ProjectBoardStage, string> = {
  new: 'طلبات جديدة', in_design: 'قيد التصميم', awaiting_approval: 'بانتظار موافقة العميل',
  in_production: 'قيد الإنتاج', ready_for_delivery: 'جاهز للتسليم', delivered: 'تم التسليم',
  on_hold: 'معلّق', cancelled: 'ملغي',
};
const orderStatusLabels: Record<ProjectBoardOrder['status'], string> = {
  new: 'جديد',
  in_progress: 'قيد العمل',
  partially_ready: 'جاهز جزئياً',
  ready: 'جاهز',
  partially_delivered: 'تم التسليم جزئياً',
  completed: 'مكتمل',
  on_hold: 'معلّق',
  cancelled: 'ملغي',
};
const dateLabel = (value?: string | null) => value
  ? new Intl.DateTimeFormat('ar', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(value))
  : 'غير محدد';

function ProgressCounts({ order }: { order: ProjectBoardOrder }) {
  const rows = [
    ['جديد', order.progress.newCount, 'p-new'],
    ['تصميم', order.progress.designCount, 'p-design'],
    ['اعتماد', order.progress.awaitingApprovalCount, 'p-approval'],
    ['إنتاج', order.progress.productionCount, 'p-production'],
    ['جاهز', order.progress.readyCount, 'p-ready'],
    ['مسلم', order.progress.deliveredCount, 'p-delivered'],
    ['معلّق', order.progress.onHoldCount, 'p-hold'],
    ['ملغي', order.progress.cancelledCount, 'p-cancelled'],
  ] as const;
  return <div className="board-card-progress" aria-label="تقدم المنتجات">
    <div className="board-progress-bar" aria-hidden="true">
      {rows.map(([label, count, tone]) => count > 0 && <span key={label} className={tone} style={{ flexGrow: count }} />)}
    </div>
    <div className="board-progress-counts">
      {rows.filter(([, count]) => count > 0).map(([label, count]) => <span key={label}>{label} <b>{count}</b></span>)}
    </div>
  </div>;
}

function BoardCard({ order }: { order: ProjectBoardOrder }) {
  const statusNeedsReview =
    (order.status === 'ready' && ['new', 'in_design', 'awaiting_approval', 'in_production'].includes(order.stage)) ||
    (order.status === 'completed' && order.stage !== 'delivered');
  return <Link href={`/orders/${order.id}`} className={`board-card ${order.isOverdue ? 'is-overdue' : ''}`} data-testid={`board-order-${order.id}`}>
    <div className="board-card-top">
      <span className="board-order-number">{order.orderNumber}</span>
      <div className="board-card-badges">
        <span className={`board-order-status status-${order.status}`} aria-label={`الحالة العامة: ${orderStatusLabels[order.status]}`} data-testid={`status-order-${order.id}`}>{orderStatusLabels[order.status]}</span>
        {statusNeedsReview && <span className="board-status-warning" title="الحالة العامة لا تتطابق مع مراحل المنتجات؛ راجع تفاصيل الطلب." aria-label="راجع الحالة العامة وتقدم المنتجات"><AlertTriangle size={12} />مراجعة</span>}
        {order.isOverdue && <span className="board-overdue" data-testid={`overdue-order-${order.id}`}><AlertTriangle size={14} />متأخر</span>}
      </div>
    </div>
    <strong className="board-customer" data-testid={`customer-order-${order.id}`}>{order.customerName}</strong>
    <div className="board-card-meta">
      <span><UsersRound size={14} />{order.branchName}</span>
      <span><UserRound size={14} />{order.responsibleName || 'غير معيّن'}</span>
    </div>
    <ProgressCounts order={order} />
    <div className="board-card-foot">
      <span className="board-created-date"><CalendarDays size={14} /><span>التسجيل: {dateLabel(order.createdAt)}</span></span>
      <span className="board-delivery-date"><CalendarDays size={14} /><span>التسليم: {dateLabel(order.requestedDeliveryDate)}</span></span>
      <span className="board-item-total">{order.itemCount} منتجات</span>
    </div>
    <span className="sr-only">فتح تفاصيل الطلب</span>
  </Link>;
}

export default function ProjectBoardPage() {
  const profile = useGetMyAppProfile({ query: { queryKey: getGetMyAppProfileQueryKey() } });
  const role = profile.data?.user?.role;
  const managerBranchIds = profile.data?.user?.branchIds ?? [];
  const isAdmin = role === 'admin';
  const canUseBoard = isAdmin || role === 'manager';
  const branches = useListBranches({ includeInactive: true }, { query: { queryKey: getListBranchesQueryKey({ includeInactive: true }) } });
  const users = useListAppUsers({ query: { queryKey: getListAppUsersQueryKey() } });
  const [branchId, setBranchId] = useState('');
  const [responsibleUserId, setResponsibleUserId] = useState('');
  const [status, setStatus] = useState('');
  const [createdFrom, setCreatedFrom] = useState('');
  const [createdTo, setCreatedTo] = useState('');
  const [deliveryFrom, setDeliveryFrom] = useState('');
  const [deliveryTo, setDeliveryTo] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [orderNumberSearch, setOrderNumberSearch] = useState('');
  const [exceptionsOpen, setExceptionsOpen] = useState(false);
  const invalidDateRange =
    (createdFrom && createdTo && createdFrom > createdTo) ||
    (deliveryFrom && deliveryTo && deliveryFrom > deliveryTo);
  const params = useMemo<GetProjectBoardParams>(() => ({
    branchId: branchId ? Number(branchId) : undefined,
    responsibleUserId: responsibleUserId || undefined,
    status: status ? status as GetProjectBoardParams['status'] : undefined,
    createdFrom: createdFrom || undefined,
    createdTo: createdTo || undefined,
    deliveryFrom: deliveryFrom || undefined,
    deliveryTo: deliveryTo || undefined,
    customerSearch: customerSearch.trim() || undefined,
    orderNumberSearch: orderNumberSearch.trim() || undefined,
  }), [branchId, responsibleUserId, status, createdFrom, createdTo, deliveryFrom, deliveryTo, customerSearch, orderNumberSearch]);
  const board = useGetProjectBoard(params, { query: { queryKey: getGetProjectBoardQueryKey(params), enabled: canUseBoard && !invalidDateRange } });
  const visibleBranches = useMemo(() => (branches.data ?? []).filter(branch => isAdmin || managerBranchIds.includes(branch.id)), [branches.data, isAdmin, managerBranchIds]);
  const visibleUsers = useMemo(() => (users.data ?? []).filter(user =>
    user.status === 'active' && (isAdmin
      ? (!branchId || user.branchIds.includes(Number(branchId)))
      : user.branchIds.some(id => managerBranchIds.includes(id) && (!branchId || id === Number(branchId)))),
  ), [users.data, isAdmin, managerBranchIds, branchId]);
  const filteredOrders = board.data?.orders ?? [];
  const exceptions = filteredOrders.filter(order => order.stage === 'on_hold' || order.stage === 'cancelled');
  const activeOrders = filteredOrders.filter(order => order.stage !== 'on_hold' && order.stage !== 'cancelled');
  const resetFilters = () => {
    setBranchId(''); setResponsibleUserId(''); setStatus('');
    setCreatedFrom(''); setCreatedTo(''); setDeliveryFrom(''); setDeliveryTo('');
    setCustomerSearch(''); setOrderNumberSearch('');
  };
  const hasFilters = Boolean(branchId || responsibleUserId || status || createdFrom || createdTo || deliveryFrom || deliveryTo || customerSearch || orderNumberSearch);

  if (!profile.isLoading && !canUseBoard) return <section className="panel board-denied" data-testid="board-access-denied">
    <div className="board-empty-symbol"><LayoutGrid size={25} /></div><h2>هذه اللوحة مخصصة للإدارة</h2>
    <p>يمكن لمدير النظام ومديري الفروع متابعة سير الطلبات من هنا.</p><Link href="/orders" className="btn btn-outline" data-testid="link-back-orders">العودة إلى قائمة الطلبات</Link>
  </section>;

  return <div className="project-board" data-testid="project-board">
    <div className="board-heading">
      <div>
        <div className="board-eyebrow"><span />متابعة سير العمل <span className="board-eyebrow-line" /></div>
        <h1>لوحة متابعة الطلبات</h1>
        <p>نظرة تشغيلية على كل طلب، من بدء التصميم حتى تسليم كامل المنتجات.</p>
      </div>
      <div className="board-heading-actions">
        <Link href="/orders" className="btn btn-outline" data-testid="link-orders-list"><ArrowLeft size={17} />عرض القائمة</Link>
        <span className="board-scope">{isAdmin ? 'جميع الفروع' : 'فروعك المسندة'}</span>
      </div>
    </div>

    {board.isLoading || profile.isLoading ? <div className="board-summary-skeleton" aria-label="جارٍ تحميل اللوحة">{[1, 2, 3, 4, 5].map(n => <div className="skeleton" key={n} />)}</div>
      : invalidDateRange ? <div className="panel board-error" role="alert" data-testid="board-date-range-error"><div className="board-empty-symbol"><AlertTriangle /></div><h2>تحقق من نطاق التاريخ</h2><p>يجب ألا يتجاوز تاريخ البداية تاريخ النهاية.</p></div>
      : board.isError ? <div className="panel board-error" role="alert" data-testid="board-error"><div className="board-empty-symbol"><AlertTriangle /></div><h2>تعذّر تحميل لوحة الطلبات</h2><p>تحقق من الاتصال ثم أعد المحاولة.</p><button className="btn btn-primary" onClick={() => void board.refetch()} data-testid="button-retry-board">إعادة المحاولة</button></div>
      : board.data && <>
        <div className="board-summary" data-testid="board-summary">
          <div className="board-summary-lead"><span className="summary-icon"><LayoutGrid size={18} /></span><div><small>طلبات نشطة</small><strong data-testid="summary-active">{board.data.summary.totalActiveOrders}</strong></div></div>
          <div className="board-summary-stat"><span><Factory size={16} />قيد الإنتاج</span><strong data-testid="summary-production">{board.data.summary.productionOrders}</strong></div>
          <div className="board-summary-stat"><span><PackageCheck size={16} />جاهز للتسليم</span><strong data-testid="summary-ready">{board.data.summary.readyForDeliveryOrders}</strong></div>
          <div className="board-summary-stat"><span><CheckCircle2 size={16} />تم التسليم</span><strong data-testid="summary-delivered">{board.data.summary.deliveredOrders}</strong></div>
          <div className={`board-summary-stat ${board.data.summary.overdueOrders ? 'stat-alert' : ''}`}><span><Clock3 size={16} />طلبات متأخرة</span><strong data-testid="summary-overdue">{board.data.summary.overdueOrders}</strong></div>
        </div>

        <section className="board-filters" aria-label="تصفية الطلبات">
          <div className="board-filter-heading"><div><span className="filter-kicker">تصفية العرض</span><strong>اعثر على طلب محدد</strong></div><button type="button" className="btn btn-quiet board-reset" onClick={resetFilters} disabled={!hasFilters} data-testid="button-reset-board-filters"><FilterX size={16} />إعادة ضبط</button></div>
          <div className="board-filter-grid">
            <label className="board-filter search-filter"><span>اسم العميل</span><span className="filter-input-wrap"><Search size={16} /><input className="input" value={customerSearch} onChange={e => setCustomerSearch(e.target.value)} placeholder="ابحث باسم العميل" data-testid="input-board-customer" /></span></label>
            <label className="board-filter search-filter"><span>رقم الطلب</span><span className="filter-input-wrap"><Search size={16} /><input className="input" value={orderNumberSearch} onChange={e => setOrderNumberSearch(e.target.value)} placeholder="مثال: IK-204" data-testid="input-board-order-number" /></span></label>
            <label className="board-filter"><span>الفرع</span><select className="select" value={branchId} onChange={e => setBranchId(e.target.value)} data-testid="select-board-branch"><option value="">كل الفروع المتاحة</option>{visibleBranches.map(branch => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label>
            <label className="board-filter"><span>المسؤول</span><select className="select" value={responsibleUserId} onChange={e => setResponsibleUserId(e.target.value)} data-testid="select-board-assignee"><option value="">كل المسؤولين</option><option value="unassigned">غير معيّن</option>{visibleUsers.map(user => <option key={user.id} value={user.id}>{[user.firstName, user.lastName].filter(Boolean).join(' ') || user.email}</option>)}</select></label>
            <label className="board-filter"><span>حالة الطلب</span><select className="select" value={status} onChange={e => setStatus(e.target.value)} data-testid="select-board-status"><option value="">كل الحالات</option><option value="new">جديد</option><option value="in_progress">قيد العمل</option><option value="partially_ready">جاهز جزئياً</option><option value="ready">جاهز</option><option value="partially_delivered">تم التسليم جزئياً</option><option value="completed">مكتمل</option><option value="on_hold">معلّق</option><option value="cancelled">ملغي</option></select></label>
            <label className="board-filter"><span>من تاريخ الإنشاء</span><input type="date" className="input" value={createdFrom} onChange={e => setCreatedFrom(e.target.value)} data-testid="input-board-created-from" /></label>
            <label className="board-filter"><span>إلى تاريخ الإنشاء</span><input type="date" className="input" value={createdTo} onChange={e => setCreatedTo(e.target.value)} data-testid="input-board-created-to" /></label>
            <label className="board-filter"><span>التسليم من</span><input type="date" className="input" value={deliveryFrom} onChange={e => setDeliveryFrom(e.target.value)} data-testid="input-board-delivery-from" /></label>
            <label className="board-filter"><span>التسليم إلى</span><input type="date" className="input" value={deliveryTo} onChange={e => setDeliveryTo(e.target.value)} data-testid="input-board-delivery-to" /></label>
          </div>
          {(branches.isError || users.isError) && <p className="board-filter-error" role="alert">تعذّر تحميل خيارات الفروع أو المسؤولين؛ يمكنك استخدام بقية عوامل التصفية.</p>}
        </section>

        <div className="board-section-caption"><div><span className="board-section-mark"><CircleDot size={16} /></span><div><h2>مسار الطلبات</h2><p>المرحلة تعكس تقدم المنتجات داخل الطلب.</p></div></div><span className="board-count">{filteredOrders.length} طلب</span></div>
        <div className="board-columns" data-testid="board-stage-columns">
          {stages.map(stage => {
            const orders = filteredOrders.filter(order => order.stage === stage.id);
            return <section className={`board-column tone-${stage.tone}`} key={stage.id} data-testid={`board-stage-${stage.id}`}>
              <header className="board-column-head"><div><span className="column-stage-dot" /><div><h3>{stage.title}</h3><p>{stage.note}</p></div></div><span className="column-count">{orders.length}</span></header>
              <div className="board-column-cards">
                {orders.length ? orders.map(order => <BoardCard key={order.id} order={order} />) : <div className="board-column-empty">لا توجد طلبات في هذه المرحلة</div>}
              </div>
            </section>;
          })}
        </div>

        <section className={`board-exceptions ${exceptionsOpen ? 'is-open' : ''}`} data-testid="board-exceptions">
          <button className="board-exception-toggle" type="button" aria-expanded={exceptionsOpen} onClick={() => setExceptionsOpen(value => !value)} data-testid="button-toggle-exceptions">
            <span className="exception-title"><span className="exception-icon"><AlertTriangle size={17} /></span><span><strong>طلبات خارج المسار</strong><small>الطلبات المعلّقة والملغاة معروضة بشكل منفصل</small></span></span>
            <span className="exception-count">{exceptions.length}</span>
            <span className="exception-expand">{exceptionsOpen ? 'إخفاء' : 'عرض الطلبات'}</span>
          </button>
          {exceptionsOpen && <div className="board-exception-list">{exceptions.length ? exceptions.map(order => <div className={`exception-row exception-${order.stage}`} key={order.id}>
            <span className="exception-row-status">{stageNames[order.stage]}</span><BoardCard order={order} />
          </div>) : <div className="exception-empty">{hasFilters ? 'لا توجد طلبات معلّقة أو ملغاة تطابق عوامل التصفية.' : 'لا توجد طلبات معلّقة أو ملغاة.'}</div>}</div>}
        </section>
        {!activeOrders.length && <div className="board-empty-result" data-testid="board-empty-result"><div className="board-empty-symbol"><Search size={23} /></div><h3>{hasFilters ? 'لا توجد نتائج ضمن مراحل العمل' : exceptions.length ? 'لا توجد طلبات ضمن المراحل الستة' : 'لا توجد طلبات على اللوحة'}</h3><p>{hasFilters ? 'عدّل عوامل التصفية أو أعد ضبطها لعرض الطلبات.' : exceptions.length ? 'توجد طلبات خارج المسار؛ افتح قسم الطلبات المعلّقة والملغاة أدناه.' : 'ستظهر الطلبات هنا عند تسجيلها في الفروع المتاحة.'}</p>{hasFilters && <button className="btn btn-outline" onClick={resetFilters} data-testid="button-clear-empty-filters">إعادة ضبط عوامل التصفية</button>}</div>}
      </>}
  </div>;
}
