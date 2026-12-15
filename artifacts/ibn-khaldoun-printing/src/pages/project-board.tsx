import { useMemo, useState } from "react";
import { Link } from "wouter";
import {
  AlertTriangle,
  ArrowLeft,
  CalendarDays,
  FilterX,
  LayoutGrid,
  Search,
  UserRound,
  UsersRound,
} from "lucide-react";
import {
  getGetMyAppProfileQueryKey,
  getGetProjectBoardQueryKey,
  getListAppUsersQueryKey,
  getListBranchesQueryKey,
  useGetMyAppProfile,
  useGetProjectBoard,
  useListAppUsers,
  useListBranches,
} from "@workspace/api-client-react";
import type {
  GetProjectBoardParams,
  ProductWorkflowStatus,
  ProjectBoardOrder,
} from "@workspace/api-client-react";
import {
  productWorkflowLabels,
  ProductWorkflowBadge,
} from "@/lib/product-workflow";

const dateLabel = (value?: string | null) =>
  value
    ? new Intl.DateTimeFormat("ar", {
        day: "numeric",
        month: "short",
        year: "numeric",
      }).format(new Date(value))
    : "غير محدد";

const exceptionLabels = {
  none: "",
  on_hold: "الطلب معلّق",
  cancelled: "الطلب ملغي",
};

function BoardCard({ order }: { order: ProjectBoardOrder }) {
  return (
    <Link
      href={`/orders/${order.id}`}
      className={`board-card ${order.isOverdue ? "is-overdue" : ""}`}
      data-testid={`board-order-${order.id}`}
    >
      <div className="board-card-top">
        <span className="board-order-number">{order.orderNumber}</span>
        <div className="board-card-badges">
          {order.orderExceptionStatus !== "none" && (
            <span
              className={`badge ${order.orderExceptionStatus === "cancelled" ? "badge-red" : "badge-warn"}`}
              data-testid={`exception-order-${order.id}`}
            >
              {exceptionLabels[order.orderExceptionStatus]}
            </span>
          )}
          {order.isOverdue && (
            <span className="board-overdue" data-testid={`overdue-order-${order.id}`}>
              <AlertTriangle size={14} />
              تجاوز الموعد المطلوب
            </span>
          )}
        </div>
      </div>
      <strong className="board-customer" data-testid={`customer-order-${order.id}`}>
        {order.customerName}
      </strong>
      <div className="board-card-meta">
        <span><UsersRound size={14} />{order.branchName}</span>
        <span><UserRound size={14} />{order.responsibleName || "غير معيّن"}</span>
      </div>
      <div className="board-product-statuses" aria-label="حالة كل منتج">
        {order.workflowItems.length ? order.workflowItems.map((item) => (
          <div className="board-product-status-row" key={item.id}>
            <span>{item.productName}</span>
            <ProductWorkflowBadge status={item.workflowStatus} />
          </div>
        )) : <span className="board-no-products">لا توجد منتجات مسجلة</span>}
      </div>
      <div className="board-card-foot">
        <span className="board-created-date">
          <CalendarDays size={14} />
          <span>التسجيل: {dateLabel(order.createdAt)}</span>
        </span>
        <span className="board-delivery-date">
          <CalendarDays size={14} />
          <span>الموعد المطلوب: {dateLabel(order.requestedDeliveryDate)}</span>
        </span>
        <span className="board-item-total">{order.itemCount} منتجات</span>
      </div>
    </Link>
  );
}

export default function ProjectBoardPage() {
  const profile = useGetMyAppProfile({
    query: { queryKey: getGetMyAppProfileQueryKey() },
  });
  const role = profile.data?.user?.role;
  const managerBranchIds = profile.data?.user?.branchIds ?? [];
  const isAdmin = role === "admin";
  const canUseBoard = isAdmin || role === "manager";
  const branches = useListBranches(
    { includeInactive: true },
    { query: { queryKey: getListBranchesQueryKey({ includeInactive: true }) } },
  );
  const users = useListAppUsers({
    query: { queryKey: getListAppUsersQueryKey() },
  });
  const [branchId, setBranchId] = useState("");
  const [responsibleUserId, setResponsibleUserId] = useState("");
  const [workflowStatus, setWorkflowStatus] = useState<ProductWorkflowStatus | "">("");
  const [createdFrom, setCreatedFrom] = useState("");
  const [createdTo, setCreatedTo] = useState("");
  const [deliveryFrom, setDeliveryFrom] = useState("");
  const [deliveryTo, setDeliveryTo] = useState("");
  const [customerSearch, setCustomerSearch] = useState("");
  const [orderNumberSearch, setOrderNumberSearch] = useState("");
  const [exceptionsOpen, setExceptionsOpen] = useState(false);
  const invalidDateRange =
    (createdFrom && createdTo && createdFrom > createdTo) ||
    (deliveryFrom && deliveryTo && deliveryFrom > deliveryTo);
  const params = useMemo<GetProjectBoardParams>(() => ({
    branchId: branchId ? Number(branchId) : undefined,
    responsibleUserId: responsibleUserId || undefined,
    workflowStatus: workflowStatus || undefined,
    createdFrom: createdFrom || undefined,
    createdTo: createdTo || undefined,
    deliveryFrom: deliveryFrom || undefined,
    deliveryTo: deliveryTo || undefined,
    customerSearch: customerSearch.trim() || undefined,
    orderNumberSearch: orderNumberSearch.trim() || undefined,
  }), [
    branchId,
    responsibleUserId,
    workflowStatus,
    createdFrom,
    createdTo,
    deliveryFrom,
    deliveryTo,
    customerSearch,
    orderNumberSearch,
  ]);
  const board = useGetProjectBoard(params, {
    query: {
      queryKey: getGetProjectBoardQueryKey(params),
      enabled: canUseBoard && !invalidDateRange,
    },
  });
  const visibleBranches = useMemo(
    () => (branches.data ?? []).filter(
      (branch) => isAdmin || managerBranchIds.includes(branch.id),
    ),
    [branches.data, isAdmin, managerBranchIds],
  );
  const visibleUsers = useMemo(
    () => (users.data ?? []).filter(
      (user) => user.status === "active" && (isAdmin
        ? (!branchId || user.branchIds.includes(Number(branchId)))
        : user.branchIds.some(
            (id) =>
              managerBranchIds.includes(id) &&
              (!branchId || id === Number(branchId)),
          )),
    ),
    [users.data, isAdmin, managerBranchIds, branchId],
  );
  const orders = board.data?.orders ?? [];
  const exceptions = orders.filter(
    (order) => order.orderExceptionStatus !== "none",
  );
  const activeOrders = orders.filter(
    (order) => order.orderExceptionStatus === "none",
  );
  const resetFilters = () => {
    setBranchId("");
    setResponsibleUserId("");
    setWorkflowStatus("");
    setCreatedFrom("");
    setCreatedTo("");
    setDeliveryFrom("");
    setDeliveryTo("");
    setCustomerSearch("");
    setOrderNumberSearch("");
  };
  const hasFilters = Boolean(
    branchId ||
      responsibleUserId ||
      workflowStatus ||
      createdFrom ||
      createdTo ||
      deliveryFrom ||
      deliveryTo ||
      customerSearch ||
      orderNumberSearch,
  );

  if (!profile.isLoading && !canUseBoard) {
    return (
      <section className="panel board-denied" data-testid="board-access-denied">
        <div className="board-empty-symbol"><LayoutGrid size={25} /></div>
        <h2>هذه اللوحة مخصصة للإدارة</h2>
        <p>يمكن لمدير النظام ومديري الفروع متابعة سير الطلبات من هنا.</p>
        <Link href="/orders" className="btn btn-outline" data-testid="link-back-orders">
          العودة إلى قائمة الطلبات
        </Link>
      </section>
    );
  }

  return (
    <div className="project-board" data-testid="project-board">
      <div className="board-heading">
        <div>
          <div className="board-eyebrow"><span />متابعة سير العمل <span className="board-eyebrow-line" /></div>
          <h1>لوحة متابعة الطلبات</h1>
          <p>يعرض كل طلب منتجاته وحالة كل منتج على حدة حتى البليت الجاهز للطباعة.</p>
        </div>
        <div className="board-heading-actions">
          <Link href="/orders" className="btn btn-outline" data-testid="link-orders-list">
            <ArrowLeft size={17} />عرض القائمة
          </Link>
          <span className="board-scope">{isAdmin ? "جميع الفروع" : "فروعك المسندة"}</span>
        </div>
      </div>

      {board.isLoading || profile.isLoading ? (
        <div className="board-summary-skeleton" aria-label="جارٍ تحميل اللوحة">
          {[1, 2, 3, 4, 5].map((n) => <div className="skeleton" key={n} />)}
        </div>
      ) : invalidDateRange ? (
        <div className="panel board-error" role="alert" data-testid="board-date-range-error">
          <div className="board-empty-symbol"><AlertTriangle /></div>
          <h2>تحقق من نطاق التاريخ</h2>
          <p>يجب ألا يتجاوز تاريخ البداية تاريخ النهاية.</p>
        </div>
      ) : board.isError ? (
        <div className="panel board-error" role="alert" data-testid="board-error">
          <div className="board-empty-symbol"><AlertTriangle /></div>
          <h2>تعذّر تحميل لوحة الطلبات</h2>
          <p>تحقق من الاتصال ثم أعد المحاولة.</p>
          <button className="btn btn-primary" onClick={() => void board.refetch()} data-testid="button-retry-board">
            إعادة المحاولة
          </button>
        </div>
      ) : board.data && (
        <>
          <div className="board-summary" data-testid="board-summary">
            <div className="board-summary-lead">
              <span className="summary-icon"><LayoutGrid size={18} /></span>
              <div><small>طلبات نشطة</small><strong data-testid="summary-active">{board.data.summary.totalActiveOrders}</strong></div>
            </div>
            <div className="board-summary-stat"><span>طلبات معلّقة</span><strong>{board.data.summary.onHoldOrders}</strong></div>
            <div className="board-summary-stat"><span>طلبات ملغاة</span><strong>{board.data.summary.cancelledOrders}</strong></div>
            <div className="board-summary-stat"><span><CalendarDays size={16} />تجاوزت الموعد</span><strong>{board.data.summary.overdueOrders}</strong></div>
          </div>

          <section className="panel workflow-count-panel" aria-label="عدد المنتجات حسب الحالة">
            <div className="board-section-caption">
              <div><span className="board-section-mark"><LayoutGrid size={16} /></span><div><h2>حالات المنتجات</h2><p>الأعداد تخص المنتجات في الطلبات غير المعلّقة أو الملغاة.</p></div></div>
            </div>
            <div className="workflow-count-grid">
              {(Object.entries(board.data.summary.productWorkflowCounts) as Array<[ProductWorkflowStatus, number]>)
                .filter(([, count]) => count > 0)
                .map(([status, count]) => (
                  <div className="workflow-count-item" key={status}>
                    <ProductWorkflowBadge status={status} />
                    <strong>{count}</strong>
                  </div>
                ))}
              {!Object.values(board.data.summary.productWorkflowCounts).some((count) => count > 0) && (
                <span className="board-no-products">لا توجد منتجات في الطلبات النشطة.</span>
              )}
            </div>
          </section>

          <section className="board-filters" aria-label="تصفية الطلبات">
            <div className="board-filter-heading">
              <div><span className="filter-kicker">تصفية العرض</span><strong>اعثر على طلب أو منتج</strong></div>
              <button type="button" className="btn btn-quiet board-reset" onClick={resetFilters} disabled={!hasFilters} data-testid="button-reset-board-filters">
                <FilterX size={16} />إعادة ضبط
              </button>
            </div>
            <div className="board-filter-grid">
              <label className="board-filter search-filter"><span>اسم العميل</span><span className="filter-input-wrap"><Search size={16} /><input className="input" value={customerSearch} onChange={(e) => setCustomerSearch(e.target.value)} placeholder="ابحث باسم العميل" data-testid="input-board-customer" /></span></label>
              <label className="board-filter search-filter"><span>رقم الطلب</span><span className="filter-input-wrap"><Search size={16} /><input className="input" value={orderNumberSearch} onChange={(e) => setOrderNumberSearch(e.target.value)} placeholder="مثال: IK-204" data-testid="input-board-order-number" /></span></label>
              <label className="board-filter"><span>الفرع</span><select className="select" value={branchId} onChange={(e) => setBranchId(e.target.value)} data-testid="select-board-branch"><option value="">كل الفروع المتاحة</option>{visibleBranches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label>
              <label className="board-filter"><span>المسؤول</span><select className="select" value={responsibleUserId} onChange={(e) => setResponsibleUserId(e.target.value)} data-testid="select-board-assignee"><option value="">كل المسؤولين</option><option value="unassigned">غير معيّن</option>{visibleUsers.map((user) => <option key={user.id} value={user.id}>{[user.firstName, user.lastName].filter(Boolean).join(" ") || user.email}</option>)}</select></label>
              <label className="board-filter"><span>حالة المنتج</span><select className="select" value={workflowStatus} onChange={(e) => setWorkflowStatus(e.target.value as ProductWorkflowStatus | "")} data-testid="select-board-status"><option value="">كل الحالات</option>{Object.entries(productWorkflowLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
              <label className="board-filter"><span>من تاريخ الإنشاء</span><input type="date" className="input" value={createdFrom} onChange={(e) => setCreatedFrom(e.target.value)} data-testid="input-board-created-from" /></label>
              <label className="board-filter"><span>إلى تاريخ الإنشاء</span><input type="date" className="input" value={createdTo} onChange={(e) => setCreatedTo(e.target.value)} data-testid="input-board-created-to" /></label>
              <label className="board-filter"><span>الموعد المطلوب من</span><input type="date" className="input" value={deliveryFrom} onChange={(e) => setDeliveryFrom(e.target.value)} data-testid="input-board-delivery-from" /></label>
              <label className="board-filter"><span>الموعد المطلوب إلى</span><input type="date" className="input" value={deliveryTo} onChange={(e) => setDeliveryTo(e.target.value)} data-testid="input-board-delivery-to" /></label>
            </div>
            {(branches.isError || users.isError) && <p className="board-filter-error" role="alert">تعذّر تحميل خيارات الفروع أو المسؤولين؛ يمكنك استخدام بقية عوامل التصفية.</p>}
          </section>

          <div className="board-section-caption">
            <div><span className="board-section-mark"><LayoutGrid size={16} /></span><div><h2>الطلبات والمنتجات</h2><p>لا يفرض النظام حالة واحدة على الطلب ذي المنتجات المتعددة.</p></div></div>
            <span className="board-count">{activeOrders.length} طلب نشط · {activeOrders.reduce((total, order) => total + order.workflowItems.length, 0)} منتج</span>
          </div>
          <div className="board-product-order-grid" data-testid="board-product-orders">
            {activeOrders.map((order) => <BoardCard key={order.id} order={order} />)}
          </div>

          <section className={`board-exceptions ${exceptionsOpen ? "is-open" : ""}`} data-testid="board-exceptions">
            <button className="board-exception-toggle" type="button" aria-expanded={exceptionsOpen} onClick={() => setExceptionsOpen((value) => !value)} data-testid="button-toggle-exceptions">
              <span className="exception-title"><span className="exception-icon"><AlertTriangle size={17} /></span><span><strong>استثناءات الطلبات</strong><small>تُعرض حالات تعليق أو إلغاء الطلب منفصلة عن حالات المنتجات.</small></span></span>
              <span className="exception-count">{exceptions.length}</span>
              <span className="exception-expand">{exceptionsOpen ? "إخفاء" : "عرض الطلبات"}</span>
            </button>
            {exceptionsOpen && <div className="board-exception-list">{exceptions.length ? exceptions.map((order) => <BoardCard key={order.id} order={order} />) : <div className="exception-empty">لا توجد طلبات معلّقة أو ملغاة تطابق عوامل التصفية.</div>}</div>}
          </section>
          {!activeOrders.length && !exceptions.length && (
            <div className="board-empty-result" data-testid="board-empty-result">
              <div className="board-empty-symbol"><Search size={23} /></div>
              <h3>{hasFilters ? "لا توجد نتائج مطابقة" : "لا توجد طلبات على اللوحة"}</h3>
              <p>{hasFilters ? "عدّل عوامل التصفية أو أعد ضبطها لعرض الطلبات." : "ستظهر الطلبات هنا عند تسجيلها في الفروع المتاحة."}</p>
              {hasFilters && <button className="btn btn-outline" onClick={resetFilters} data-testid="button-clear-empty-filters">إعادة ضبط عوامل التصفية</button>}
            </div>
          )}
        </>
      )}
    </div>
  );
}
