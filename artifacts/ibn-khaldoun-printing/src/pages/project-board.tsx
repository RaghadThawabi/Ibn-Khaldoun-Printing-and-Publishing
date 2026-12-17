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

function KanbanOrderCard({
  order,
  showExceptionBadge = false,
}: {
  order: ProjectBoardOrder;
  showExceptionBadge?: boolean;
}) {
  return (
    <Link
      href={`/orders/${order.id}`}
      className="kanban-card"
      data-testid={`board-order-${order.id}`}
    >
      <div className="kanban-card-top">
        <span className="kanban-card-key">{order.orderNumber}</span>
        {showExceptionBadge && order.orderExceptionStatus !== "none" ? (
          <span
            className={`badge ${order.orderExceptionStatus === "cancelled" ? "badge-red" : "badge-warn"}`}
            data-testid={`exception-order-${order.id}`}
          >
            {order.orderExceptionStatus === "cancelled" ? "ملغي" : "معلّق"}
          </span>
        ) : (
          <span className="kanban-card-date">
            <CalendarDays size={12} />
            {dateLabel(order.createdAt)}
          </span>
        )}
      </div>
      <strong className="kanban-card-customer" data-testid={`customer-order-${order.id}`}>
        {order.customerName}
      </strong>
      <p className="kanban-card-product">
        {formatOrderProductsBrief(order.workflowItems)}
      </p>
      <div className="kanban-card-foot">
        <span className="kanban-card-designer">
          <UserRound size={13} />
          <span>{formatOrderDesigners(order.workflowItems)}</span>
        </span>
        {showExceptionBadge && (
          <span className="kanban-card-date">
            <CalendarDays size={12} />
            {dateLabel(order.createdAt)}
          </span>
        )}
      </div>
    </Link>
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
            لوحة كانبان لسير العمل
            <span className="board-eyebrow-line" />
          </div>
          <h1>لوحة متابعة الطلبات</h1>
          <p>تتوزع الطلبات النشطة تلقائياً على أربعة أعمدة حسب مرحلتها الفعلية؛ اضغط على أي بطاقة لفتح تفاصيل الطلب.</p>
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
        <div className="kanban-board-scroll" aria-label="جارٍ تحميل اللوحة">
          <div className="kanban-board-grid">
            {[1, 2, 3, 4].map((n) => (
              <div className="skeleton" style={{ height: 320 }} key={n} />
            ))}
          </div>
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

            <div className="kanban-board-scroll" data-testid="board-stages">
              <div className="kanban-board-grid">
                {PROJECT_BOARD_STAGES.map((stage, index) => {
                  const stageOrders = stages[stage.key];
                  return (
                    <section
                      key={stage.key}
                      className={`kanban-column kanban-column-${stage.key}`}
                      data-testid={`board-stage-${stage.key}`}
                      aria-label={stage.title}
                    >
                      <header className="kanban-column-header">
                        <div className="kanban-column-title">
                          <span className="kanban-column-step">{index + 1}</span>
                          <h2>{stage.title}</h2>
                        </div>
                        <span
                          className="kanban-column-count"
                          data-testid={`board-stage-count-${stage.key}`}
                        >
                          {stageOrders.length}
                        </span>
                      </header>
                      <div className="kanban-column-list">
                        {stageOrders.length ? (
                          stageOrders.map((order) => (
                            <KanbanOrderCard key={order.id} order={order} />
                          ))
                        ) : (
                          <div className="kanban-column-empty">لا توجد طلبات حالياً</div>
                        )}
                      </div>
                    </section>
                  );
                })}
              </div>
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
                    <small>لا تظهر هذه الطلبات ضمن أعمدة اللوحة الأربع وتبقى متاحة هنا للمراجعة.</small>
                  </span>
                </span>
                <span className="exception-count" data-testid="board-inactive-count">
                  {inactiveOrders.length}
                </span>
                <span className="exception-expand">{inactiveOpen ? "إخفاء" : "عرض الطلبات"}</span>
              </button>
              {inactiveOpen && (
                <div className="board-exception-list">
                  {inactiveOrders.length ? (
                    <div className="kanban-inactive-grid">
                      {inactiveOrders.map((order) => (
                        <KanbanOrderCard key={order.id} order={order} showExceptionBadge />
                      ))}
                    </div>
                  ) : (
                    <div className="exception-empty">
                      لا توجد طلبات معلّقة أو ملغاة تطابق عوامل التصفية.
                    </div>
                  )}
                </div>
              )}
            </section>
          </>
        )
      )}
    </div>
  );
}
