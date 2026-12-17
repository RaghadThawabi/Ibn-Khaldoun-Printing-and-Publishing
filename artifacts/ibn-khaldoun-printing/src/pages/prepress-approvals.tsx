import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownToLine, CheckCircle2, ClipboardCheck, RotateCcw } from "lucide-react";
import { Link } from "wouter";
import {
  getGetDashboardSummaryQueryKey,
  getGetOrderQueryKey,
  getListOrdersQueryKey,
} from "@workspace/api-client-react";
import { DESIGNER_DASHBOARD_QUERY_KEY } from "@/components/designer-dashboard";
import {
  prepressFetch,
  storageDownloadUrl,
  type ApprovalQueueItem,
} from "@/lib/prepress-api";

export default function PrepressApprovalsPage() {
  const qc = useQueryClient();
  const [returnItemId, setReturnItemId] = useState<number | null>(null);
  const [returnReason, setReturnReason] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const queue = useQuery({
    queryKey: ["prepress-approval-queue"],
    queryFn: () => prepressFetch<ApprovalQueueItem[]>("/prepress/approval-queue"),
  });

  const handleDecision = async (
    item: ApprovalQueueItem,
    outcome: "approved" | "returned",
    notes?: string,
  ) => {
    if (!item.latestRevision) {
      setFeedback({
        kind: "error",
        text: "لا يوجد ملف تصميم مرفوع لهذا المنتج بعد. اطلب من المصمم رفع نسخة التصميم أولاً.",
      });
      return;
    }
    if (outcome === "returned" && !notes?.trim()) {
      setFeedback({ kind: "error", text: "يرجى كتابة سبب واضح لطلب التعديلات." });
      return;
    }
    setBusyId(item.itemId);
    setFeedback(null);
    try {
      await prepressFetch(`/design-revisions/${item.latestRevision.id}/decisions`, {
        method: "POST",
        body: JSON.stringify({
          reviewerType: "management",
          outcome,
          ...(notes?.trim() ? { notes: notes.trim() } : {}),
        }),
      });
      setReturnItemId(null);
      setReturnReason("");
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["prepress-approval-queue"] }),
        qc.invalidateQueries({ queryKey: ["prepress-library"] }),
        qc.invalidateQueries({ queryKey: ["designer-tasks-archive"] }),
        qc.invalidateQueries({ queryKey: ["prepress-order-items-status", item.orderId] }),
        qc.invalidateQueries({ queryKey: getGetOrderQueryKey(item.orderId) }),
        qc.invalidateQueries({ queryKey: getListOrdersQueryKey() }),
        qc.invalidateQueries({ queryKey: ["/api/orders/project-board"] }),
        qc.invalidateQueries({ queryKey: getGetDashboardSummaryQueryKey() }),
        qc.invalidateQueries({ queryKey: DESIGNER_DASHBOARD_QUERY_KEY }),
      ]);
      setFeedback({
        kind: "success",
        text:
          outcome === "approved"
            ? item.requiresSorting
              ? `تمت الموافقة على «${item.productName}» ونُقل تلقائياً إلى مكتبة التصاميم الجاهزة للفرز.`
              : `تمت الموافقة على «${item.productName}» وأصبح جاهزاً للطباعة المباشرة.`
            : `تم إرجاع «${item.productName}» للمصمم لعمل التعديلات المطلوبة.`,
      });
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : "تعذّر تسجيل قرار الإدارة." });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div dir="rtl">
      <div className="page-heading">
        <div>
          <h1>قائمة موافقات التصاميم</h1>
          <p>
            تظهر التصاميم هنا بعد موافقة العميل الصريحة على النسخة الأخيرة وإرسال المصمم لها لموافقة الإدارة. عند اعتمادها تنتقل تلقائياً إلى مكتبة الفرز دون موافقة إدارية ثانية.
          </p>
        </div>
        <div className="inline">
          <Link href="/prepress/library" className="btn btn-outline">
            مكتبة الفرز
          </Link>
        </div>
      </div>

      {feedback && (
        <div
          className="panel"
          role="alert"
          style={{
            marginBottom: 16,
            borderColor: feedback.kind === "error" ? "#d9a29b" : "#9dc7b8",
            background: feedback.kind === "error" ? "#fdf4f2" : "#f2f9f6",
            color: feedback.kind === "error" ? "#8c2f22" : "#1f5a4f",
          }}
        >
          {feedback.text}
        </div>
      )}

      {queue.isLoading ? (
        <div className="panel"><div className="skeleton" /></div>
      ) : queue.isError ? (
        <div className="panel">تعذّر تحميل قائمة الموافقات.</div>
      ) : !queue.data?.length ? (
        <div className="panel empty-state">
          <div className="empty-mark"><ClipboardCheck size={25} /></div>
          <h3>لا توجد تصاميم بانتظار موافقة الإدارة حالياً</h3>
          <p>تظهر النسخة هنا بعد تسجيل موافقة العميل عليها وإرسال المصمم لها لموافقة الإدارة.</p>
        </div>
      ) : (
        <div style={{ display: "grid", gap: 14 }}>
          {queue.data.map((item) => (
            <div className="panel" key={item.itemId} data-testid={`approval-queue-card-${item.itemId}`}>
              <div className="inline" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
                <div>
                  <strong style={{ fontSize: 16, color: "#203b45" }}>{item.productName}</strong>
                  <div style={{ fontSize: 13, color: "#687a77", marginTop: 2 }}>
                    الطلب <Link href={`/orders/${item.orderId}`} style={{ color: "#286d64", fontWeight: 700 }}>{item.orderNumber}</Link>
                    {" · "}العميل: {item.customerName}
                    {" · "}الفرع: {item.branchName}
                    {" · "}المصمم: {item.designerName}
                  </div>
                </div>
                <div className="inline" style={{ gap: 8, flexWrap: "wrap" }}>
                  <span className={item.requiresSorting ? "badge" : "badge badge-warn"}>
                    {item.requiresSorting ? "يتطلب فرز (بليت)" : "طباعة مباشرة (بدون فرز)"}
                  </span>
                  {item.latestRevision ? (
                    <a
                      href={storageDownloadUrl(item.latestRevision.objectPath)}
                      target="_blank"
                      rel="noreferrer"
                      className="btn btn-outline"
                      data-testid={`link-approval-file-${item.itemId}`}
                    >
                      <ArrowDownToLine size={15} />
                      ملف النسخة #{item.latestRevision.revisionNumber} ({item.latestRevision.fileName})
                    </a>
                  ) : (
                    <span className="badge badge-red">لم يُرفع ملف تصميم بعد</span>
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
                <div><span style={{ color: "#758480" }}>الخامة: </span><strong>{item.material || "غير محددة"}</strong></div>
                <div><span style={{ color: "#758480" }}>الطابعة: </span><strong>{item.printerType || "غير محددة"}</strong></div>
                <div><span style={{ color: "#758480" }}>القالب: </span><strong>{item.templateType || "—"}</strong></div>
                <div><span style={{ color: "#758480" }}>الكمية: </span><strong>{item.quantity} {item.unit || ""}</strong></div>
                <div>
                  <span style={{ color: "#758480" }}>تاريخ الإرسال: </span>
                  <strong>{new Intl.DateTimeFormat("ar", { dateStyle: "medium", timeStyle: "short" }).format(new Date(item.submittedAt))}</strong>
                </div>
              </div>

              <div className="inline" style={{ marginTop: 14, gap: 10, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busyId === item.itemId || !item.latestRevision}
                  onClick={() => void handleDecision(item, "approved")}
                  data-testid={`button-approve-design-${item.itemId}`}
                >
                  <CheckCircle2 size={16} />
                  {item.requiresSorting ? "موافقة على الفرز والطباعة" : "موافقة على التصميم والطباعة المباشرة"}
                </button>
                <button
                  type="button"
                  className="btn btn-outline"
                  disabled={busyId === item.itemId || !item.latestRevision}
                  onClick={() => {
                    setReturnItemId(returnItemId === item.itemId ? null : item.itemId);
                    setReturnReason("");
                  }}
                  data-testid={`button-request-revisions-${item.itemId}`}
                >
                  <RotateCcw size={16} />
                  طلب تعديلات
                </button>
              </div>

              {returnItemId === item.itemId && (
                <div style={{ marginTop: 12, padding: 12, borderRadius: 10, background: "#fff7f5", border: "1px solid #e4b4ac" }}>
                  <label>سبب طلب التعديلات (مطلوب)</label>
                  <textarea
                    className="input"
                    rows={2}
                    value={returnReason}
                    onChange={(e) => setReturnReason(e.target.value)}
                    placeholder="اكتب ملاحظات وتعديلات الإدارة للمصمم..."
                    data-testid={`input-revision-reason-${item.itemId}`}
                  />
                  <div className="inline" style={{ marginTop: 8, gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busyId === item.itemId || !returnReason.trim()}
                      onClick={() => void handleDecision(item, "returned", returnReason)}
                      data-testid={`button-confirm-revisions-${item.itemId}`}
                    >
                      تأكيد طلب التعديلات
                    </button>
                    <button type="button" className="btn btn-quiet" onClick={() => setReturnItemId(null)}>
                      إلغاء
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
