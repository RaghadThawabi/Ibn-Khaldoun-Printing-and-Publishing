import { useEffect, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowDownToLine,
  CheckCircle2,
  Layers,
  Plus,
  Printer,
  Save,
  Trash2,
} from "lucide-react";
import { Link } from "wouter";
import {
  getGetDashboardSummaryQueryKey,
  getGetOrderQueryKey,
  getListOrdersQueryKey,
  useGetMyAppProfile,
  useListBranches,
} from "@workspace/api-client-react";
import { DESIGNER_DASHBOARD_QUERY_KEY } from "@/components/designer-dashboard";
import {
  plateStatusBadgeClass,
  plateStatusLabels,
  prepressFetch,
  storageDownloadUrl,
  type MaterialEntry,
  type PlateDetail,
  type PlateSummary,
} from "@/lib/prepress-api";

const machineSizeOptions = ["100x70", "50x70", "50x35"];
const cmykList = ["C", "M", "Y", "K"];

export default function PrepressPlatesPage() {
  const qc = useQueryClient();
  const profile = useGetMyAppProfile();
  const branches = useListBranches({ includeInactive: false });
  const user = profile.data?.user;
  const role = user?.role || "";
  const isManagement = role === "admin";
  const canCreatePlate = ["admin", "designer"].includes(role);

  const initialPlateId = (() => {
    const param = new URLSearchParams(window.location.search).get("plateId");
    return param && /^\d+$/.test(param) ? Number(param) : null;
  })();

  const [statusFilter, setStatusFilter] = useState("");
  const [selectedPlateId, setSelectedPlateId] = useState<number | null>(initialPlateId);
  const [createOpen, setCreateOpen] = useState(false);
  const [newBranchId, setNewBranchId] = useState("");
  const [newMaterialName, setNewMaterialName] = useState("");
  const [newPrinterType, setNewPrinterType] = useState("");
  const [newDimensions, setNewDimensions] = useState("70 × 100 سم");

  const [urgentOpen, setUrgentOpen] = useState(false);
  const [urgentReason, setUrgentReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  // Digital Sorting Form state
  const [formState, setFormState] = useState({
    sortingFileName: "",
    sortingDate: "",
    workType: "",
    finishingInfo: "",
    colorCount: "",
    cmykColors: [] as string[],
    pullsCount: "",
    paperSize: "",
    machineSize: "",
    recipientName: "",
    printerType: "",
    notes: "",
  });

  const platesQuery = useQuery({
    queryKey: ["prepress-plates", statusFilter],
    queryFn: () =>
      prepressFetch<PlateSummary[]>(`/prepress/plates${statusFilter ? `?status=${statusFilter}` : ""}`),
  });

  const materialsQuery = useQuery({
    queryKey: ["prepress-materials"],
    queryFn: () => prepressFetch<MaterialEntry[]>("/materials"),
  });

  const detailQuery = useQuery({
    queryKey: ["prepress-plate-detail", selectedPlateId],
    queryFn: () => prepressFetch<PlateDetail>(`/prepress/plates/${selectedPlateId}`),
    enabled: Boolean(selectedPlateId),
  });

  useEffect(() => {
    if (!selectedPlateId && platesQuery.data?.length) {
      setSelectedPlateId(platesQuery.data[0].id);
    }
  }, [platesQuery.data, selectedPlateId]);

  useEffect(() => {
    if (!newBranchId && branches.data?.length) {
      setNewBranchId(String(branches.data[0].id));
    }
  }, [branches.data, newBranchId]);

  const plate = detailQuery.data;

  useEffect(() => {
    if (!plate) return;
    setFormState({
      sortingFileName: plate.sortingFileName || "",
      sortingDate: plate.sortingDate || "",
      workType: plate.workType || "",
      finishingInfo: plate.finishingInfo || "",
      colorCount: plate.colorCount ? String(plate.colorCount) : "",
      cmykColors: plate.cmykColors ? plate.cmykColors.split(",").filter(Boolean) : [],
      pullsCount: plate.pullsCount != null ? String(plate.pullsCount) : "",
      paperSize: plate.paperSize || "",
      machineSize: plate.machineSize || "",
      recipientName: plate.recipientName || "",
      printerType: plate.printerType || "",
      notes: plate.notes || "",
    });
  }, [plate]);

  const refreshAll = async () => {
    const affectedOrderIds = [...new Set((plate?.items ?? []).map((item) => item.orderId))];
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["prepress-plates"] }),
      qc.invalidateQueries({ queryKey: ["prepress-plate-detail", selectedPlateId] }),
      qc.invalidateQueries({ queryKey: ["prepress-library"] }),
      qc.invalidateQueries({ queryKey: ["prepress-materials"] }),
      qc.invalidateQueries({ queryKey: getListOrdersQueryKey() }),
      qc.invalidateQueries({ queryKey: ["/api/orders/project-board"] }),
      qc.invalidateQueries({ queryKey: getGetDashboardSummaryQueryKey() }),
      qc.invalidateQueries({ queryKey: DESIGNER_DASHBOARD_QUERY_KEY }),
      ...affectedOrderIds.flatMap((orderId) => [
        qc.invalidateQueries({ queryKey: getGetOrderQueryKey(orderId) }),
        qc.invalidateQueries({ queryKey: ["prepress-order-items-status", orderId] }),
      ]),
    ]);
  };

  const handleCreatePlate = async (e: FormEvent) => {
    e.preventDefault();
    if (!newBranchId || !newMaterialName.trim()) {
      setFeedback({ kind: "error", text: "اختر الفرع ونوع الخامة لإنشاء البليت." });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const created = await prepressFetch<PlateDetail>("/prepress/plates", {
        method: "POST",
        body: JSON.stringify({
          branchId: Number(newBranchId),
          materialName: newMaterialName.trim(),
          printerType: newPrinterType.trim() || null,
          dimensions: newDimensions.trim() || "70 × 100 سم",
        }),
      });
      setCreateOpen(false);
      setNewMaterialName("");
      setNewPrinterType("");
      setSelectedPlateId(created.id);
      await refreshAll();
      setFeedback({ kind: "success", text: `تم إنشاء البليت ${created.plateCode} بنجاح.` });
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : "تعذّر إنشاء البليت." });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSortingForm = async (e: FormEvent) => {
    e.preventDefault();
    if (!plate) return;
    setBusy(true);
    setFeedback(null);
    try {
      await prepressFetch(`/prepress/plates/${plate.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          sortingFileName: formState.sortingFileName || null,
          sortingDate: formState.sortingDate || null,
          workType: formState.workType || null,
          finishingInfo: formState.finishingInfo || null,
          colorCount: formState.colorCount ? Number(formState.colorCount) : null,
          cmykColors: formState.cmykColors.length ? formState.cmykColors.join(",") : null,
          pullsCount: formState.pullsCount !== "" ? Number(formState.pullsCount) : null,
          paperSize: formState.paperSize || null,
          machineSize: formState.machineSize || null,
          recipientName: formState.recipientName || null,
          printerType: formState.printerType || null,
          notes: formState.notes || null,
        }),
      });
      await refreshAll();
      setFeedback({ kind: "success", text: "تم حفظ بيانات نموذج الفرز الرقمي." });
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : "تعذّر حفظ بيانات الفرز." });
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveItem = async (orderItemId: number) => {
    if (!plate) return;
    setBusy(true);
    setFeedback(null);
    try {
      await prepressFetch(`/prepress/plates/${plate.id}/items/${orderItemId}`, {
        method: "DELETE",
      });
      await refreshAll();
      setFeedback({ kind: "success", text: "تمت إزالة التصميم من البليت وإعادته إلى مكتبة الفرز." });
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : "تعذّرت إزالة التصميم." });
    } finally {
      setBusy(false);
    }
  };

  const handleMarkReady = async () => {
    if (!plate) return;
    setBusy(true);
    setFeedback(null);
    try {
      await prepressFetch(`/prepress/plates/${plate.id}/mark-ready`, { method: "POST" });
      await refreshAll();
      setFeedback({ kind: "success", text: `تم اعتماد جاهزية البليت ${plate.plateCode} للطباعة.` });
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : "تعذّر اعتماد جاهزية البليت." });
    } finally {
      setBusy(false);
    }
  };

  const handleUrgentException = async (e: FormEvent) => {
    e.preventDefault();
    if (!plate || !urgentReason.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      await prepressFetch(`/prepress/plates/${plate.id}/urgent-exception`, {
        method: "POST",
        body: JSON.stringify({ reason: urgentReason.trim() }),
      });
      setUrgentOpen(false);
      setUrgentReason("");
      await refreshAll();
      setFeedback({ kind: "success", text: `تم تفويض الطباعة العاجلة للبليت ${plate.plateCode} وتسجيل الاستثناء.` });
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : "تعذّر تسجيل الاستثناء العاجل." });
    } finally {
      setBusy(false);
    }
  };

  const handleStatusTransition = async (status: "printing_in_progress" | "printing_completed") => {
    if (!plate) return;
    setBusy(true);
    setFeedback(null);
    try {
      await prepressFetch(`/prepress/plates/${plate.id}/status`, {
        method: "POST",
        body: JSON.stringify({ status }),
      });
      await refreshAll();
      setFeedback({ kind: "success", text: `تم تحديث حالة البليت إلى: ${plateStatusLabels[status]}.` });
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : "تعذّر تحديث حالة الطباعة." });
    } finally {
      setBusy(false);
    }
  };

  const canEditCurrentPlate =
    Boolean(plate) &&
    (isManagement || (role === "designer" && plate?.responsibleDesignerId === user?.id));

  return (
    <div dir="rtl">
      <div className="page-heading">
        <div>
          <h1>إدارة البليتات ونموذج الفرز الرقمي</h1>
          <p>
            تجميع التصاميم المتوافقة على بليتات بمقاس 70 × 100 سم، تعبئة نموذج الفرز الرقمي، واعتماد الجاهزية للطباعة يدوياً أو عبر تفويض إداري عاجل.
          </p>
        </div>
        <div className="inline" style={{ gap: 8 }}>
          {canCreatePlate && (
            <Link href="/prepress/library" className="btn btn-outline" data-testid="link-open-library">
              مكتبة التصاميم الجاهزة للفرز
            </Link>
          )}
          {canCreatePlate && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setCreateOpen((v) => !v)}
              data-testid="button-toggle-create-plate"
            >
              <Plus size={18} />
              بليت جديد
            </button>
          )}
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

      {createOpen && (
        <form className="panel" onSubmit={(e) => void handleCreatePlate(e)} style={{ marginBottom: 18 }}>
          <h3 style={{ marginTop: 0 }}>إنشاء بليت جديد</h3>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
            <div>
              <label>الفرع</label>
              <select className="select" value={newBranchId} onChange={(e) => setNewBranchId(e.target.value)} data-testid="select-new-plate-branch">
                {(branches.data ?? []).map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label>نوع الخامة (اختر أو أضف خامة جديدة)</label>
              <input
                className="input"
                list="prepress-materials-list"
                value={newMaterialName}
                onChange={(e) => setNewMaterialName(e.target.value)}
                placeholder="مثال: كوشيه 300 غرام"
                required
                data-testid="input-new-plate-material"
              />
              <datalist id="prepress-materials-list">
                {(materialsQuery.data ?? []).map((m) => (
                  <option key={m.id} value={m.name} />
                ))}
              </datalist>
            </div>
            <div>
              <label>نوع الطابعة (اختياري)</label>
              <input
                className="input"
                value={newPrinterType}
                onChange={(e) => setNewPrinterType(e.target.value)}
                placeholder="مثال: أوفست 100×70"
                data-testid="input-new-plate-printer"
              />
            </div>
            <div>
              <label>أبعاد البليت</label>
              <input
                className="input"
                value={newDimensions}
                onChange={(e) => setNewDimensions(e.target.value)}
                data-testid="input-new-plate-dimensions"
              />
            </div>
          </div>
          <div className="inline" style={{ marginTop: 14, gap: 10 }}>
            <button type="submit" className="btn btn-primary" disabled={busy} data-testid="button-submit-create-plate">
              إنشاء البليت
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setCreateOpen(false)}>
              إلغاء
            </button>
          </div>
        </form>
      )}

      {/* Status Filter */}
      <div className="inline" style={{ gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
        {(["", "preparing", "ready_for_printing", "printing_in_progress", "printing_completed"] as const).map((st) => (
          <button
            type="button"
            key={st || "all"}
            className={`btn ${statusFilter === st ? "btn-primary" : "btn-outline"}`}
            onClick={() => setStatusFilter(st)}
          >
            {st ? plateStatusLabels[st] : "كل البليتات"}
          </button>
        ))}
      </div>

      <div className="prepress-plate-layout">
        {/* Left sidebar: Plates list */}
        <div className="panel" style={{ padding: 12 }}>
          <strong style={{ display: "block", marginBottom: 10 }}>قائمة البليتات ({platesQuery.data?.length ?? 0})</strong>
          {platesQuery.isLoading ? (
            <div className="skeleton" />
          ) : !platesQuery.data?.length ? (
            <p style={{ color: "#718080", fontSize: 13 }}>لا توجد بليتات مطابقة حالياً.</p>
          ) : (
            <div style={{ display: "grid", gap: 8 }}>
              {platesQuery.data.map((p) => (
                <button
                  type="button"
                  key={p.id}
                  onClick={() => setSelectedPlateId(p.id)}
                  data-testid={`plate-list-item-${p.id}`}
                  style={{
                    textAlign: "right",
                    padding: 12,
                    borderRadius: 10,
                    border: selectedPlateId === p.id ? "2px solid #286d64" : "1px solid #e1e6dd",
                    background: selectedPlateId === p.id ? "#f2f9f6" : "#fff",
                    cursor: "pointer",
                  }}
                >
                  <div className="inline" style={{ justifyContent: "space-between", marginBottom: 4 }}>
                    <strong style={{ color: "#203b45" }}>{p.plateCode}</strong>
                    <span className={plateStatusBadgeClass(p.status)}>{plateStatusLabels[p.status] || p.status}</span>
                  </div>
                  <div style={{ fontSize: 13, color: "#526360" }}>
                    {p.materialName} · {p.itemCount} منتجات
                  </div>
                  <div style={{ fontSize: 12, color: "#7a8986", marginTop: 2 }}>
                    المسؤول: {p.responsibleDesignerName}
                  </div>
                  {p.isUrgentException && (
                    <span className="badge badge-red" style={{ marginTop: 6 }}>
                      طباعة عاجلة قبل الاكتمال
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Right pane: Plate detail + Digital Sorting Form */}
        <div>
          {!selectedPlateId || !plate ? (
            <div className="panel empty-state">
              <div className="empty-mark"><Layers size={25} /></div>
              <h3>اختر بليتاً لعرض تفاصيله</h3>
              <p>أو أنشئ بليتاً جديداً وأضف إليه منتجات متوافقة من مكتبة المنتجات والملفات الجاهزة للفرز.</p>
            </div>
          ) : (
            <div style={{ display: "grid", gap: 16 }}>
              {/* Header & Status Actions */}
              <div className="panel">
                <div className="inline" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
                  <div>
                    <h2 style={{ margin: 0, color: "#203b45" }}>
                      {plate.plateCode} — {plate.materialName}
                    </h2>
                    <div style={{ fontSize: 13, color: "#687a77", marginTop: 4 }}>
                      الأبعاد: {plate.dimensions} · الفرع: {plate.branchName} · المصمم المسؤول: {plate.responsibleDesignerName}
                    </div>
                  </div>
                  <div className="inline" style={{ gap: 8, flexWrap: "wrap" }}>
                    <span className={plateStatusBadgeClass(plate.status)}>
                      {plateStatusLabels[plate.status] || plate.status}
                    </span>
                    {plate.isUrgentException && (
                      <span className="badge badge-red">استثناء طباعة عاجلة</span>
                    )}
                  </div>
                </div>

                {plate.isUrgentException && (
                  <div
                    style={{
                      marginTop: 12,
                      padding: 12,
                      borderRadius: 10,
                      background: "#fdf4f2",
                      border: "1px solid #e4b4ac",
                      color: "#8c2f22",
                      fontSize: 13,
                    }}
                  >
                    <strong><AlertTriangle size={15} style={{ verticalAlign: "middle", marginLeft: 6 }} />طباعة عاجلة قبل اكتمال البليت:</strong>{" "}
                    {plate.urgentExceptionReason} — فُوّض بواسطة {plate.urgentApprovedByName} بتاريخ{" "}
                    {plate.urgentApprovedAt
                      ? new Intl.DateTimeFormat("ar", { dateStyle: "medium", timeStyle: "short" }).format(new Date(plate.urgentApprovedAt))
                      : ""}
                  </div>
                )}

                <div className="inline" style={{ marginTop: 14, gap: 10, flexWrap: "wrap" }}>
                  {plate.status === "preparing" && canEditCurrentPlate && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy || !plate.items.length}
                      onClick={() => void handleMarkReady()}
                      data-testid="button-mark-plate-ready"
                    >
                      <CheckCircle2 size={17} />
                      تأكيد جاهزية البليت للطباعة
                    </button>
                  )}
                  {plate.status === "preparing" && isManagement && (
                    <button
                      type="button"
                      className="btn btn-outline"
                      style={{ borderColor: "#c86d5f", color: "#9e3324" }}
                      disabled={busy || !plate.items.length}
                      onClick={() => setUrgentOpen((v) => !v)}
                      data-testid="button-open-urgent-exception"
                    >
                      <AlertTriangle size={17} />
                      تفويض طباعة عاجلة (بليت غير مكتمل)
                    </button>
                  )}
                  {plate.status === "ready_for_printing" && role === "admin" && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() => void handleStatusTransition("printing_in_progress")}
                      data-testid="button-start-printing"
                    >
                      <Printer size={17} />
                      بدء الطباعة
                    </button>
                  )}
                  {plate.status === "printing_in_progress" && role === "admin" && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() => void handleStatusTransition("printing_completed")}
                      data-testid="button-complete-printing"
                    >
                      <CheckCircle2 size={17} />
                      إكمال الطباعة
                    </button>
                  )}
                </div>

                {urgentOpen && isManagement && plate.status === "preparing" && (
                  <form
                    onSubmit={(e) => void handleUrgentException(e)}
                    style={{
                      marginTop: 14,
                      padding: 14,
                      borderRadius: 10,
                      background: "#fff7f5",
                      border: "1px solid #dfb1a8",
                    }}
                  >
                    <p style={{ marginTop: 0, color: "#8c2f22", fontSize: 13, lineHeight: 1.7 }}>
                      <strong>تنبيه مهم:</strong> طباعة البليت قبل امتلائه بالكامل قد تؤدي إلى هدر في الخامات أو خسارة مالية. هذا القرار استثناء إداري لعملية تعبئة البليت وسيُحفظ في سجل البليت مع اسم المدير والتاريخ.
                    </p>
                    <label>سبب الطباعة العاجلة (مطلوب)</label>
                    <textarea
                      className="input"
                      rows={2}
                      required
                      value={urgentReason}
                      onChange={(e) => setUrgentReason(e.target.value)}
                      placeholder="اذكر سبب الاستعجال في طباعة البليت قبل اكتماله..."
                      data-testid="input-urgent-reason"
                    />
                    <div className="inline" style={{ marginTop: 10, gap: 8 }}>
                      <button type="submit" className="btn btn-primary" disabled={busy || !urgentReason.trim()} data-testid="button-confirm-urgent-exception">
                        تأكيد التفويض والانتقال للطباعة
                      </button>
                      <button type="button" className="btn btn-quiet" onClick={() => setUrgentOpen(false)}>
                        إلغاء
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Included Designs with Full Traceability */}
              <div className="panel">
                <div className="inline" style={{ justifyContent: "space-between", marginBottom: 12 }}>
                  <h3 style={{ margin: 0 }}>المنتجات المجمّعة في البليت ({plate.items.length})</h3>
                  {plate.status === "preparing" && canEditCurrentPlate && (
                    <Link href="/prepress/library" className="btn btn-outline">
                      + إضافة منتجات من المكتبة
                    </Link>
                  )}
                </div>
                {!plate.items.length ? (
                  <p style={{ color: "#718080", fontSize: 13 }}>
                    لم تُضف أي منتجات بعد. انتقل إلى مكتبة المنتجات والملفات الجاهزة للفرز لاختيار منتجات متوافقة بنفس الخامة ({plate.materialName}).
                  </p>
                ) : (
                  <div className="table-wrap plate-items-table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>المنتج</th>
                          <th>الطلب / العميل</th>
                          <th>المصمم الأصلي</th>
                          <th>الكمية والخامة</th>
                          <th>ملف المصدر</th>
                          {plate.status === "preparing" && canEditCurrentPlate && <th>إجراء</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {plate.items.map((item) => (
                          <tr key={item.plateItemId} data-testid={`plate-item-row-${item.orderItemId}`}>
                            <td><strong>{item.productName}</strong></td>
                            <td>
                              <Link href={`/orders/${item.orderId}`} style={{ color: "#286d64", fontWeight: 700 }}>
                                {item.orderNumber}
                              </Link>
                              <div style={{ fontSize: 12, color: "#687a77" }}>{item.customerName}</div>
                            </td>
                            <td>{item.originalDesignerName}</td>
                            <td>
                              {item.quantity} {item.unit || ""}
                              <div style={{ fontSize: 12, color: "#687a77" }}>{item.material || "—"}</div>
                            </td>
                            <td>
                              <a
                                href={storageDownloadUrl(item.objectPath)}
                                target="_blank"
                                rel="noreferrer"
                                className="btn btn-outline"
                                style={{ padding: "5px 10px", fontSize: 12 }}
                              >
                                <ArrowDownToLine size={14} />
                                {item.fileName}
                              </a>
                            </td>
                            {plate.status === "preparing" && canEditCurrentPlate && (
                              <td>
                                <button
                                  type="button"
                                  className="btn btn-quiet"
                                  disabled={busy}
                                  onClick={() => void handleRemoveItem(item.orderItemId)}
                                  data-testid={`button-remove-plate-item-${item.orderItemId}`}
                                >
                                  <Trash2 size={15} />
                                  إزالة
                                </button>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {!!plate.items.length && (
                  <div className="plate-items-mobile" data-testid="plate-items-mobile-list">
                    {plate.items.map((item) => (
                      <article
                        className="plate-item-card"
                        key={item.plateItemId}
                        data-testid={`plate-item-card-${item.orderItemId}`}
                      >
                        <h4 className="plate-item-title">{item.productName}</h4>
                        <dl className="plate-item-fields">
                          <div className="plate-item-field">
                            <dt>الطلب / العميل</dt>
                            <dd>
                              <Link href={`/orders/${item.orderId}`} className="plate-item-order-link">
                                {item.orderNumber}
                              </Link>
                              <span>{item.customerName}</span>
                            </dd>
                          </div>
                          <div className="plate-item-field">
                            <dt>المصمم الأصلي</dt>
                            <dd>{item.originalDesignerName}</dd>
                          </div>
                          <div className="plate-item-field">
                            <dt>الكمية</dt>
                            <dd>{item.quantity} {item.unit || ""}</dd>
                          </div>
                          <div className="plate-item-field">
                            <dt>الخامة</dt>
                            <dd>{item.material || "—"}</dd>
                          </div>
                          <div className="plate-item-field plate-item-source">
                            <dt>ملف المصدر</dt>
                            <dd>
                              <a
                                href={storageDownloadUrl(item.objectPath)}
                                target="_blank"
                                rel="noreferrer"
                                className="btn btn-outline plate-item-download"
                                aria-label={`تنزيل ملف المصدر ${item.fileName}`}
                                title={item.fileName}
                              >
                                <ArrowDownToLine size={15} aria-hidden="true" />
                                <span>{item.fileName}</span>
                              </a>
                            </dd>
                          </div>
                        </dl>
                        {plate.status === "preparing" && canEditCurrentPlate && (
                          <div className="plate-item-actions">
                            <button
                              type="button"
                              className="btn btn-quiet"
                              disabled={busy}
                              onClick={() => void handleRemoveItem(item.orderItemId)}
                              data-testid={`button-remove-plate-item-mobile-${item.orderItemId}`}
                            >
                              <Trash2 size={15} aria-hidden="true" />
                              إزالة
                            </button>
                          </div>
                        )}
                      </article>
                    ))}
                  </div>
                )}
              </div>

              {/* Digital Sorting Form */}
              <form className="panel" onSubmit={(e) => void handleSaveSortingForm(e)}>
                <h3 style={{ marginTop: 0 }}>نموذج الفرز الرقمي</h3>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 12 }}>
                  <div>
                    <label>اسم ملف الفرز</label>
                    <input
                      className="input"
                      value={formState.sortingFileName}
                      onChange={(e) => setFormState((s) => ({ ...s, sortingFileName: e.target.value }))}
                      disabled={!canEditCurrentPlate}
                      data-testid="input-sorting-file-name"
                    />
                  </div>
                  <div>
                    <label>التاريخ</label>
                    <input
                      type="date"
                      className="input"
                      value={formState.sortingDate}
                      onChange={(e) => setFormState((s) => ({ ...s, sortingDate: e.target.value }))}
                      disabled={!canEditCurrentPlate}
                    />
                  </div>
                  <div>
                    <label>نوع العمل</label>
                    <input
                      className="input"
                      value={formState.workType}
                      onChange={(e) => setFormState((s) => ({ ...s, workType: e.target.value }))}
                      disabled={!canEditCurrentPlate}
                    />
                  </div>
                  <div>
                    <label>المستلم</label>
                    <input
                      className="input"
                      value={formState.recipientName}
                      onChange={(e) => setFormState((s) => ({ ...s, recipientName: e.target.value }))}
                      disabled={!canEditCurrentPlate}
                    />
                  </div>
                  <div>
                    <label>عدد الألوان (1–5)</label>
                    <select
                      className="select"
                      value={formState.colorCount}
                      onChange={(e) => setFormState((s) => ({ ...s, colorCount: e.target.value }))}
                      disabled={!canEditCurrentPlate}
                    >
                      <option value="">غير محدد</option>
                      {[1, 2, 3, 4, 5].map((n) => (
                        <option key={n} value={n}>{n} لون</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label>ألوان الفرز (CMYK)</label>
                    <div className="inline" style={{ gap: 10, paddingTop: 8 }}>
                      {cmykList.map((color) => (
                        <label key={color} className="inline" style={{ gap: 4, cursor: "pointer" }}>
                          <input
                            type="checkbox"
                            checked={formState.cmykColors.includes(color)}
                            disabled={!canEditCurrentPlate}
                            onChange={(e) =>
                              setFormState((s) => ({
                                ...s,
                                cmykColors: e.target.checked
                                  ? [...s.cmykColors, color]
                                  : s.cmykColors.filter((c) => c !== color),
                              }))
                            }
                          />
                          {color}
                        </label>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label>الماكنة</label>
                    <select
                      className="select"
                      value={formState.machineSize}
                      onChange={(e) => setFormState((s) => ({ ...s, machineSize: e.target.value }))}
                      disabled={!canEditCurrentPlate}
                    >
                      <option value="">غير محددة</option>
                      {machineSizeOptions.map((size) => (
                        <option key={size} value={size}>{size}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label>البلاستك / التشطيب (لاكة، شتانص، بلاستك)</label>
                    <input
                      className="input"
                      value={formState.finishingInfo}
                      onChange={(e) => setFormState((s) => ({ ...s, finishingInfo: e.target.value }))}
                      placeholder="مثال: سلوفان مطفي + شتانص"
                      disabled={!canEditCurrentPlate}
                    />
                  </div>
                  <div>
                    <label>السحبات</label>
                    <input
                      type="number"
                      min={0}
                      className="input"
                      value={formState.pullsCount}
                      onChange={(e) => setFormState((s) => ({ ...s, pullsCount: e.target.value }))}
                      disabled={!canEditCurrentPlate}
                    />
                  </div>
                  <div>
                    <label>حجم الورق</label>
                    <input
                      className="input"
                      value={formState.paperSize}
                      onChange={(e) => setFormState((s) => ({ ...s, paperSize: e.target.value }))}
                      disabled={!canEditCurrentPlate}
                    />
                  </div>
                  <div>
                    <label>نوع الطابعة</label>
                    <input
                      className="input"
                      value={formState.printerType}
                      onChange={(e) => setFormState((s) => ({ ...s, printerType: e.target.value }))}
                      disabled={!canEditCurrentPlate}
                    />
                  </div>
                </div>
                <div style={{ marginTop: 12 }}>
                  <label>ملاحظات الفرز</label>
                  <textarea
                    className="input"
                    rows={2}
                    value={formState.notes}
                    onChange={(e) => setFormState((s) => ({ ...s, notes: e.target.value }))}
                    disabled={!canEditCurrentPlate}
                  />
                </div>
                {canEditCurrentPlate && !["printing_completed", "cancelled"].includes(plate.status) && (
                  <div style={{ marginTop: 12 }}>
                    <button type="submit" className="btn btn-outline" disabled={busy} data-testid="button-save-sorting-form">
                      <Save size={16} />
                      حفظ نموذج الفرز
                    </button>
                  </div>
                )}
              </form>

              {/* Plate Activity History */}
              <div className="panel">
                <h3 style={{ marginTop: 0 }}>سجل أحداث البليت</h3>
                {!plate.events.length ? (
                  <p style={{ color: "#718080", fontSize: 13 }}>لا توجد أحداث مسجلة بعد.</p>
                ) : (
                  <div style={{ display: "grid", gap: 8 }}>
                    {plate.events.map((ev) => (
                      <div key={ev.id} style={{ padding: 10, borderRadius: 8, background: "#f7f8f4", fontSize: 13 }}>
                        <div>{ev.summary}</div>
                        <small style={{ color: "#718080" }}>
                          {ev.actorName} · {new Intl.DateTimeFormat("ar", { dateStyle: "short", timeStyle: "short" }).format(new Date(ev.occurredAt))}
                        </small>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
