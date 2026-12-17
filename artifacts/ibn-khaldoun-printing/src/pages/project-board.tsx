import { useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import {
  AlertTriangle,
  ArrowLeft,
  FilterX,
  LayoutGrid,
  Search,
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
  ProjectBoardOrder,
} from "@workspace/api-client-react";
import {
  PROJECT_BOARD_STAGES,
  formatOrderDesigners,
  formatOrderProductsBrief,
  groupOrdersByBoardStage,
} from "@/lib/project-board-stages";

const dateLabel = (value?: string | null) =>
  value
    ? new Intl.DateTimeFormat("ar", {
        day: "numeric",
        month: "short",
        year: "numeric",
      }).format(new Date(value))
    : "—";

function StageOrderTable({
  orders,
  showExceptionBadge = false,
  emptyMessage,
}: {
  orders: ProjectBoardOrder[];
  showExceptionBadge?: boolean;
  emptyMessage: string;
}) {
  const [, setLocation] = useLocation();

  if (!orders.length) {
    return <p className="board-stage-empty">{emptyMessage}</p>;
  }

  return (
    <div className="table-wrap board-stage-table-wrap">
      <table className="board-stage-table">
        <thead>
          <tr>
            <th>رقم الطلب</th>
            <th>العميل</th>
            <th>المنتج / الوصف</th>
            <th>المصمم</th>
            <th>تاريخ الإنشاء</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((order) => (
            <tr
              key={order.id}
              data-clickable="true"
              tabIndex={0}
              data-testid={`board-order-${order.id}`}
              onClick={() => setLocation(`/orders/${order.id}`)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  setLocation(`/orders/${order.id}`);
                }
              }}
            >
              <td className="board-col-number">
                <span>{order.orderNumber}</span>
                {showExceptionBadge && order.orderExceptionStatus !== "none" && (
                  <span
                    className={`badge ${order.orderExceptionStatus === "cancelled" ? "badge-red" : "badge-warn"}`}
                    data-testid={`exception-order-${order.id}`}
                  >
                    {order.orderExceptionStatus === "cancelled" ? "ملغي" : "معلّق"}
                  </span>
                )}
              </td>
              <td className="board-col-customer" data-testid={`customer-order-${order.id}`}>
                {order.customerName}
              </td>
              <td className="board-col-product">
                {formatOrderProductsBrief(order.workflowItems)}
              </td>
              <td className="board-col-designer">
                {formatOrderDesigners(order.workflowItems)}
              </td>
              <td className="board-col-date">{dateLabel(order.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function ProjectBoardPage() {
  const profile = useGetMyAppProfile({
    query: { queryKey: getGetMyAppProfileQueryKey() },
  });
  const role = profile.data?.user?.role;
  const branchIds = profile.data?.user?.branchIds ?? [];
  const isAdmin = role === "admin";
  const canUseBoard = isAdmin;

  const branches = useListBranches(
    { includeInactive: true },
    { query: { queryKey: getListBranchesQueryKey({ includeInactive: true }) } },
  );
  const users = useListAppUsers({
    query: { queryKey: getListAppUsersQueryKey() },
  });

  const [branchId, setBranchId] = useState("");
  const [responsibleUserId, setResponsibleUserId] = useState("");
  const [createdFrom, setCreatedFrom] = useState("");
  const [createdTo, setCreatedTo] = useState("");
  const [customerSearch, setCustomerSearch] = useState("");
  const [orderNumberSearch, setOrderNumberSearch] = useState("");
  const [inactiveOpen, setInactiveOpen] = useState(false);

  const invalidDateRange = Boolean(createdFrom && createdTo && createdFrom > createdTo);

  const params = useMemo<GetProjectBoardParams>(
    () => ({
      branchId: branchId ? Number(branchId) : undefined,
      responsibleUserId: responsibleUserId || undefined,
      createdFrom: createdFrom || undefined,
      createdTo: createdTo || undefined,
      customerSearch: customerSearch.trim() || undefined,
      orderNumberSearch: orderNumberSearch.trim() || undefined,
    }),
    [branchId, responsibleUserId, createdFrom, createdTo, customerSearch, orderNumberSearch],
  );

  const board = useGetProjectBoard(params, {
    query: {
      queryKey: getGetProjectBoardQueryKey(params),
      enabled: canUseBoard && !invalidDateRange,
    },
  });

  const visibleBranches = useMemo(
    () => (branches.data ?? []).filter((branch) => isAdmin || branchIds.includes(branch.id)),
    [branches.data, isAdmin, branchIds],
  );

  const visibleUsers = useMemo(
    () =>
      (users.data ?? []).filter(
        (user) =>
          user.status === "active" &&
          (isAdmin
            ? !branchId || user.branchIds.includes(Number(branchId))
            : user.branchIds.some(
                (id) => branchIds.includes(id) && (!branchId || id === Number(branchId)),
              )),
      ),
    [users.data, isAdmin, branchIds, branchId],
  );

  const orders = board.data?.orders ?? [];
  const { stages, inactiveOrders } = useMemo(() => groupOrdersByBoardStage(orders), [orders]);

  const resetFilters = () => {
    setBranchId("");
    setResponsibleUserId("");
    setCreatedFrom("");
    setCreatedTo("");
    setCustomerSearch("");
    setOrderNumberSearch("");
  };

  const hasFilters = Boolean(
    branchId || responsibleUserId || createdFrom || createdTo || customerSearch || orderNumberSearch,
  );

  if (!profile.isLoading && !canUseBoard) {
    return (
      <section className="panel board-denied" data-testid="board-access-denied">
        <div className="board-empty-symbol">
          <LayoutGrid size={25} />
        </div>
        <h2>هذه اللوحة مخصصة للإدارة</h2>
        <p>يمكن للإدارة متابعة مراحل سير الطلبات من هنا.</p>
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
          <div className="board-eyebrow">
            <span />
            نظرة عامة على سير العمل
            <span className="board-eyebrow-line" />
          </div>
          <h1>لوحة متابعة الطلبات</h1>
          <p>عرض مبسّط للطلبات النشطة موزّعة على المراحل الأربع الرئيسية؛ اضغط على أي طلب لفتح تفاصيله.</p>
        </div>
        <div className="board-heading-actions">
          <Link href="/orders" className="btn btn-outline" data-testid="link-orders-list">
            <ArrowLeft size={17} />
            عرض القائمة
          </Link>
          <span className="board-scope">{isAdmin ? "جميع الفروع" : "فروعك المسندة"}</span>
        </div>
      </div>

      {board.isLoading || profile.isLoading ? (
        <div className="board-summary-skeleton" aria-label="جارٍ تحميل اللوحة">
          {[1, 2, 3, 4].map((n) => (
            <div className="skeleton" key={n} />
          ))}
        </div>
      ) : invalidDateRange ? (
        <div className="panel board-error" role="alert" data-testid="board-date-range-error">
          <div className="board-empty-symbol">
            <AlertTriangle />
          </div>
          <h2>تحقق من نطاق التاريخ</h2>
          <p>يجب ألا يتجاوز تاريخ البداية تاريخ النهاية.</p>
        </div>
      ) : board.isError ? (
        <div className="panel board-error" role="alert" data-testid="board-error">
          <div className="board-empty-symbol">
            <AlertTriangle />
          </div>
          <h2>تعذّر تحميل لوحة الطلبات</h2>
          <p>تحقق من الاتصال ثم أعد المحاولة.</p>
          <button
            className="btn btn-primary"
            onClick={() => void board.refetch()}
            data-testid="button-retry-board"
          >
            إعادة المحاولة
          </button>
        </div>
      ) : (
        board.data && (
          <>
            <div className="board-stage-summary" data-testid="board-summary">
              {PROJECT_BOARD_STAGES.map((stage, index) => (
                <a
                  key={stage.key}
                  href={`#board-stage-${stage.key}`}
                  className="board-stage-summary-card"
                  data-testid={`summary-stage-${stage.key}`}
                >
                  <span className="board-stage-step">{index + 1}</span>
                  <div>
                    <small>{stage.title}</small>
                    <strong>{stages[stage.key].length}</strong>
                  </div>
                </a>
              ))}
            </div>

            <section className="board-filters" aria-label="تصفية الطلبات">
              <div className="board-filter-heading">
                <div>
                  <span className="filter-kicker">تصفية العرض</span>
                  <strong>اعثر على طلب بسرعة</strong>
                </div>
                <button
                  type="button"
                  className="btn btn-quiet board-reset"
                  onClick={resetFilters}
                  disabled={!hasFilters}
                  data-testid="button-reset-board-filters"
                >
                  <FilterX size={16} />
                  إعادة ضبط
                </button>
              </div>
              <div className="board-filter-grid">
                <label className="board-filter search-filter">
                  <span>اسم العميل</span>
                  <span className="filter-input-wrap">
                    <Search size={16} />
                    <input
                      className="input"
                      value={customerSearch}
                      onChange={(e) => setCustomerSearch(e.target.value)}
                      placeholder="ابحث باسم العميل"
                      data-testid="input-board-customer"
                    />
                  </span>
                </label>
                <label className="board-filter search-filter">
                  <span>رقم الطلب</span>
                  <span className="filter-input-wrap">
                    <Search size={16} />
                    <input
                      className="input"
                      value={orderNumberSearch}
                      onChange={(e) => setOrderNumberSearch(e.target.value)}
                      placeholder="مثال: IK-2026-000001"
                      data-testid="input-board-order-number"
                    />
                  </span>
                </label>
                <label className="board-filter">
                  <span>الفرع</span>
                  <select
                    className="select"
                    value={branchId}
                    onChange={(e) => setBranchId(e.target.value)}
                    data-testid="select-board-branch"
                  >
                    <option value="">كل الفروع المتاحة</option>
                    {visibleBranches.map((branch) => (
                      <option key={branch.id} value={branch.id}>
                        {branch.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="board-filter">
                  <span>المسؤول</span>
                  <select
                    className="select"
                    value={responsibleUserId}
                    onChange={(e) => setResponsibleUserId(e.target.value)}
                    data-testid="select-board-assignee"
                  >
                    <option value="">كل المسؤولين</option>
                    <option value="unassigned">غير معيّن</option>
                    {visibleUsers.map((user) => (
                      <option key={user.id} value={user.id}>
                        {[user.firstName, user.lastName].filter(Boolean).join(" ") || user.email}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="board-filter">
                  <span>من تاريخ الإنشاء</span>
                  <input
                    type="date"
                    className="input"
                    value={createdFrom}
                    onChange={(e) => setCreatedFrom(e.target.value)}
                    data-testid="input-board-created-from"
                  />
                </label>
                <label className="board-filter">
                  <span>إلى تاريخ الإنشاء</span>
                  <input
                    type="date"
                    className="input"
                    value={createdTo}
                    onChange={(e) => setCreatedTo(e.target.value)}
                    data-testid="input-board-created-to"
                  />
                </label>
              </div>
              {(branches.isError || users.isError) && (
                <p className="board-filter-error" role="alert">
                  تعذّر تحميل خيارات الفروع أو المسؤولين؛ يمكنك استخدام بقية عوامل التصفية.
                </p>
              )}
            </section>

            <div className="board-stages-stack" data-testid="board-stages">
              {PROJECT_BOARD_STAGES.map((stage, index) => {
                const stageOrders = stages[stage.key];
                return (
                  <section
                    key={stage.key}
                    id={`board-stage-${stage.key}`}
                    className="panel board-stage-section"
                    data-testid={`board-stage-${stage.key}`}
                  >
                    <header className="board-stage-header">
                      <div className="board-stage-title-group">
                        <span className="board-stage-badge-index">{index + 1}</span>
                        <div>
                          <h2>{stage.title}</h2>
                          <p>{stage.subtitle}</p>
                        </div>
                      </div>
                      <span
                        className="board-count"
                        data-testid={`board-stage-count-${stage.key}`}
                      >
                        {stageOrders.length} طلب
                      </span>
                    </header>
                    <StageOrderTable
                      orders={stageOrders}
                      emptyMessage="لا توجد طلبات في هذه المرحلة حالياً."
                    />
                  </section>
                );
              })}
            </div>

            <section
              className={`board-exceptions ${inactiveOpen ? "is-open" : ""}`}
              data-testid="board-exceptions"
            >
              <button
                className="board-exception-toggle"
                type="button"
                aria-expanded={inactiveOpen}
                onClick={() => setInactiveOpen((value) => !value)}
                data-testid="button-toggle-exceptions"
              >
                <span className="exception-title">
                  <span className="exception-icon">
                    <AlertTriangle size={17} />
                  </span>
                  <span>
                    <strong>الطلبات المعلّقة والملغاة</strong>
                    <small>لا تظهر هذه الطلبات ضمن المراحل النشطة الأربع وتبقى متاحة هنا للمراجعة.</small>
                  </span>
                </span>
                <span className="exception-count" data-testid="board-inactive-count">
                  {inactiveOrders.length}
                </span>
                <span className="exception-expand">{inactiveOpen ? "إخفاء" : "عرض الطلبات"}</span>
              </button>
              {inactiveOpen && (
                <div className="board-exception-list">
                  <StageOrderTable
                    orders={inactiveOrders}
                    showExceptionBadge
                    emptyMessage="لا توجد طلبات معلّقة أو ملغاة تطابق عوامل التصفية."
                  />
                </div>
              )}
            </section>
          </>
        )
      )}
    </div>
  );
}
