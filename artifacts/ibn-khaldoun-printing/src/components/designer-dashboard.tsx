import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  ArrowUpRight,
  CircleAlert,
  ClipboardCheck,
  Clock,
  Layers,
  Library,
  PauseCircle,
  RotateCcw,
  UserCheck,
} from "lucide-react";
import { Link } from "wouter";
import { prepressFetch, type DesignerDashboardSummary } from "@/lib/prepress-api";

export const DESIGNER_DASHBOARD_QUERY_KEY = ["dashboard", "designer-summary"] as const;

export function DesignerDashboard() {
  const query = useQuery({
    queryKey: DESIGNER_DASHBOARD_QUERY_KEY,
    queryFn: () => prepressFetch<DesignerDashboardSummary>("/dashboard/designer-summary"),
    refetchOnMount: true,
    refetchOnWindowFocus: true,
  });

  const data = query.data;

  const taskMetrics = [
    ["لم تبدأ بعد", data?.notStartedCount, Clock, "not-started"],
    ["قيد التصميم", data?.inDesignCount, Activity, "in-design"],
    ["بانتظار موافقة العميل", data?.awaitingCustomerApprovalCount, UserCheck, "awaiting-customer"],
    ["معادة للتعديل", data?.returnedForRevisionCount, RotateCcw, "returned-revision"],
    ["بانتظار موافقة الإدارة", data?.awaitingManagementApprovalCount, ClipboardCheck, "awaiting-approval"],
    ["متوقفة مؤقتاً", data?.pausedTasksCount, PauseCircle, "paused-tasks"],
  ] as const;

  const prepressMetrics = [
    ["تصاميمي المعتمدة بانتظار الفرز", data?.approvedWaitingForSortingCount, Library, "waiting-sorting"],
    ["بليتاتي قيد التجهيز", data?.platesInPreparationCount, Layers, "plates-preparing"],
  ] as const;

  const totalPersonalItems =
    (data?.notStartedCount ?? 0) +
    (data?.inDesignCount ?? 0) +
    (data?.awaitingCustomerApprovalCount ?? 0) +
    (data?.awaitingManagementApprovalCount ?? 0) +
    (data?.returnedForRevisionCount ?? 0) +
    (data?.pausedTasksCount ?? 0) +
    (data?.approvedWaitingForSortingCount ?? 0) +
    (data?.platesInPreparationCount ?? 0);

  return (
    <div dir="rtl">
      <div className="page-heading">
        <div>
          <h1>الرئيسية</h1>
          <p>ملخص مهامك التصميمية وأعمالك في الفرز والبليتات.</p>
        </div>
        <Link href="/designer-tasks" className="btn btn-primary" data-testid="button-open-designer-tasks">
          <ClipboardCheck size={18} />
          مهامي التصميمية
        </Link>
      </div>

      {query.isError ? (
        <div className="panel" role="alert">
          <div className="inline" style={{ color: "#a64434" }}>
            <CircleAlert size={19} />
            <strong>تعذّر تحميل بيانات لوحة المصمم</strong>
          </div>
          <p style={{ color: "#687a7a", margin: "8px 0 14px" }}>
            تحقّق من الاتصال وأعد المحاولة.
          </p>
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => void query.refetch()}
          >
            إعادة المحاولة
          </button>
        </div>
      ) : (
        <>
          <section aria-labelledby="designer-tasks-section-title" style={{ marginBottom: 24 }}>
            <h2
              id="designer-tasks-section-title"
              style={{ fontSize: 16, fontWeight: 700, color: "#203b45", margin: "0 0 12px" }}
            >
              مهامي التصميمية
            </h2>
            {query.isLoading ? (
              <div className="metric-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
                {taskMetrics.map(([label]) => (
                  <div className="skeleton" key={label} />
                ))}
              </div>
            ) : (
              <div className="metric-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
                {taskMetrics.map(([label, value, Icon, key]) => (
                  <div className="metric" key={key}>
                    <div className="metric-label">
                      {label}
                      <span className="metric-icon">
                        <Icon size={18} />
                      </span>
                    </div>
                    <div className="metric-value" data-testid={`designer-metric-${key}`}>
                      {value ?? 0}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section aria-labelledby="designer-prepress-section-title" style={{ marginBottom: 24 }}>
            <h2
              id="designer-prepress-section-title"
              style={{ fontSize: 16, fontWeight: 700, color: "#203b45", margin: "0 0 12px" }}
            >
              أعمالي في الفرز والبليتات
            </h2>
            {query.isLoading ? (
              <div className="metric-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))" }}>
                {prepressMetrics.map(([label]) => (
                  <div className="skeleton" key={label} />
                ))}
              </div>
            ) : (
              <div className="metric-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))" }}>
                {prepressMetrics.map(([label, value, Icon, key]) => (
                  <div className="metric" key={key}>
                    <div className="metric-label">
                      {label}
                      <span className="metric-icon">
                        <Icon size={18} />
                      </span>
                    </div>
                    <div className="metric-value" data-testid={`designer-metric-${key}`}>
                      {value ?? 0}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {!query.isLoading && data && totalPersonalItems === 0 && (
            <div className="panel" style={{ marginBottom: 18 }}>
              <div className="empty">
                <h3>لا توجد مهام تصميمية نشطة حالياً</h3>
                <p>ستظهر هنا مؤشرات التصاميم المسندة إليك وبليتاتك قيد التجهيز فور إسناد أول مهمة.</p>
              </div>
            </div>
          )}

          {!query.isLoading && data && (
            <div className="panel" style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
              <Link href="/designer-tasks" className="btn btn-quiet">
                عرض مهامي التصميمية <ArrowUpRight size={17} />
              </Link>
              <Link href="/prepress/library" className="btn btn-quiet">
                مكتبة الفرز <ArrowUpRight size={17} />
              </Link>
              <Link href="/prepress/plates" className="btn btn-quiet">
                البليتات والفرز <ArrowUpRight size={17} />
              </Link>
              <Link href="/designer-tasks/archive" className="btn btn-quiet">
                أرشيف المهام المنجزة <ArrowUpRight size={17} />
              </Link>
            </div>
          )}
        </>
      )}
    </div>
  );
}
