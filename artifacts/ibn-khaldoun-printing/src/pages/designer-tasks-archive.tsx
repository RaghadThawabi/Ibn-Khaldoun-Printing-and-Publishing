import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Archive, ArrowDownToLine, ArrowUpRight, ChevronDown, ChevronUp, Search } from "lucide-react";
import { Link } from "wouter";
import { getGetMyAppProfileQueryKey, useGetMyAppProfile } from "@workspace/api-client-react";
import { prepressFetch, storageDownloadUrl } from "@/lib/prepress-api";
import { DesignerWorkflowPanel } from "@/components/designer-workflow-panel";

type ArchivedDesignerTask = {
  itemId: number;
  orderId: number;
  orderNumber: string;
  customerName: string;
  branchId: number;
  branchName: string;
  productName: string;
  quantity: number;
  unit: string | null;
  designStatus: string;
  designType: string | null;
  designerUserId: string | null;
  designerName: string;
  completedAt: string;
  taskId: number | null;
  taskStatus: string | null;
  latestRevision: {
    id: number;
    revisionNumber: number;
    fileName: string;
    objectPath: string;
    createdAt: string;
  } | null;
};

export default function DesignerTasksArchivePage() {
  const [search, setSearch] = useState("");
  const [expandedItemId, setExpandedItemId] = useState<number | null>(null);
  const profile = useGetMyAppProfile({ query: { queryKey: getGetMyAppProfileQueryKey() } });
  const role = profile.data?.user?.role || "";
  const currentUserId = profile.data?.user?.id || "";

  const queryStr = useMemo(() => {
    const params = new URLSearchParams();
    if (search.trim()) params.set("search", search.trim());
    return params.toString();
  }, [search]);

  const archive = useQuery({
    queryKey: ["designer-tasks-archive", queryStr],
    queryFn: () =>
      prepressFetch<ArchivedDesignerTask[]>(
        `/designer-tasks/archive${queryStr ? `?${queryStr}` : ""}`,
      ),
  });

  const items = archive.data ?? [];

  return (
    <div dir="rtl">
      <div className="page-heading">
        <div>
          <h1>أرشيف المهام المنجزة</h1>
          <p>
            مهام التصميم التي حصلت على موافقة الإدارة النهائية. تبقى جميع النسخ والملفات وسجل المراجعات محفوظة وقابلة للرجوع إليها.
          </p>
        </div>
        <div className="inline" style={{ gap: 10, flexWrap: "wrap" }}>
          <div className="designer-task-count" data-testid="text-archive-task-count">
            <Archive size={18} />
            <span>{items.length} مهمة منجزة</span>
          </div>
          {role === "designer" && (
            <Link href="/designer-tasks" className="btn btn-outline">
              المهام النشطة
            </Link>
          )}
        </div>
      </div>

      <div className="toolbar" style={{ marginBottom: 18 }}>
        <div className="designer-task-search" style={{ flex: 1 }}>
          <Search size={18} aria-hidden="true" />
          <input
            className="input"
            placeholder="ابحث برقم الطلب أو اسم العميل أو المنتج..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            data-testid="input-search-designer-archive"
            aria-label="البحث في أرشيف المهام المنجزة"
          />
        </div>
      </div>

      {archive.isLoading ? (
        <div className="panel"><div className="skeleton" /></div>
      ) : archive.isError ? (
        <section className="panel empty-state" role="alert">
          <div className="empty-mark"><Archive size={24} /></div>
          <h3>تعذّر تحميل أرشيف المهام المنجزة</h3>
          <button type="button" className="btn btn-outline" onClick={() => void archive.refetch()}>
            إعادة المحاولة
          </button>
        </section>
      ) : !items.length ? (
        <section className="panel empty-state" data-testid="empty-designer-archive">
          <div className="empty-mark"><Archive size={24} /></div>
          <h3>{search.trim() ? "لا توجد مهام منجزة مطابقة للبحث" : "لا توجد مهام منجزة في الأرشيف بعد"}</h3>
          <p>تنتقل مهام التصميم تلقائياً إلى هذا الأرشيف فور موافقة الإدارة على النسخة الأخيرة.</p>
        </section>
      ) : (
        <div style={{ display: "grid", gap: 14 }}>
          {items.map((task) => {
            const expanded = expandedItemId === task.itemId;
            return (
              <article
                key={task.itemId}
                className="panel"
                data-testid={`archive-task-card-${task.itemId}`}
              >
                <div className="inline" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
                  <div>
                    <div style={{ fontSize: 12, color: "#758480" }}>الطلب</div>
                    {role === "designer" ? (
                      <span className="designer-task-order" data-testid={`text-archive-order-${task.itemId}`}>
                        {task.orderNumber}
                      </span>
                    ) : (
                      <Link
                        href={`/orders/${task.orderId}`}
                        className="designer-task-order"
                        data-testid={`link-archive-order-${task.itemId}`}
                      >
                        {task.orderNumber}
                        <ArrowUpRight size={15} />
                      </Link>
                    )}
                  </div>
                  <div className="inline" style={{ gap: 8, flexWrap: "wrap" }}>
                    <span className="badge" data-testid={`badge-archive-status-${task.itemId}`}>
                      تمت الموافقة
                    </span>
                    {task.latestRevision && (
                      <a
                        href={storageDownloadUrl(task.latestRevision.objectPath)}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn-outline"
                        data-testid={`link-archive-file-${task.itemId}`}
                      >
                        <ArrowDownToLine size={15} />
                        النسخة #{task.latestRevision.revisionNumber} ({task.latestRevision.fileName})
                      </a>
                    )}
                  </div>
                </div>

                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
                    gap: 10,
                    marginTop: 12,
                    paddingTop: 12,
                    borderTop: "1px solid #e6eae2",
                    fontSize: 13,
                  }}
                >
                  <div><span style={{ color: "#758480" }}>المنتج: </span><strong>{task.productName}</strong></div>
                  <div><span style={{ color: "#758480" }}>العميل: </span><strong>{task.customerName}</strong></div>
                  <div><span style={{ color: "#758480" }}>الفرع: </span><strong>{task.branchName}</strong></div>
                  <div><span style={{ color: "#758480" }}>المصمم: </span><strong>{task.designerName}</strong></div>
                  <div><span style={{ color: "#758480" }}>الكمية: </span><strong>{task.quantity} {task.unit || ""}</strong></div>
                  <div>
                    <span style={{ color: "#758480" }}>تاريخ الإنجاز والموافقة: </span>
                    <strong>
                      {new Intl.DateTimeFormat("ar", { dateStyle: "medium", timeStyle: "short" }).format(
                        new Date(task.completedAt),
                      )}
                    </strong>
                  </div>
                </div>

                <div className="inline" style={{ marginTop: 12, gap: 10 }}>
                  <button
                    type="button"
                    className="btn btn-quiet"
                    onClick={() => setExpandedItemId(expanded ? null : task.itemId)}
                    data-testid={`button-toggle-archive-details-${task.itemId}`}
                  >
                    {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                    {expanded ? "إخفاء سجل النسخ والمراجعات" : "عرض تفاصيل النسخ والمراجعات"}
                  </button>
                  {role === "designer" && (
                    <Link
                      href={`/designer-tasks/${task.itemId}`}
                      className="btn btn-outline"
                      data-testid={`link-archive-task-details-${task.itemId}`}
                    >
                      فتح تفاصيل المهمة
                    </Link>
                  )}
                  {role !== "designer" && (
                    <Link href={`/orders/${task.orderId}`} className="btn btn-outline">
                      فتح تفاصيل الطلب
                    </Link>
                  )}
                </div>

                {expanded && task.designType && (
                  <div style={{ marginTop: 12 }}>
                    <DesignerWorkflowPanel
                      orderId={task.orderId}
                      itemId={task.itemId}
                      productName={task.productName}
                      designType={task.designType}
                      designerUserId={task.designerUserId}
                      currentUserId={currentUserId}
                      role={role}
                    />
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
