import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownToLine, Check, Layers, Plus, Search, Sparkles } from "lucide-react";
import { Link, useLocation } from "wouter";
import {
  getGetDashboardSummaryQueryKey,
  getGetOrderQueryKey,
  getListOrdersQueryKey,
  useGetMyAppProfile,
  useListBranches,
} from "@workspace/api-client-react";
import { DESIGNER_DASHBOARD_QUERY_KEY } from "@/components/designer-dashboard";
import {
  prepressFetch,
  storageDownloadUrl,
  type LibraryResponse,
  type MaterialEntry,
  type PlateSummary,
} from "@/lib/prepress-api";

export default function PrepressLibraryPage() {
  const qc = useQueryClient();
  const [, setLocation] = useLocation();
  const profile = useGetMyAppProfile();
  const branches = useListBranches({ includeInactive: false });
  const role = profile.data?.user?.role || "";

  const [search, setSearch] = useState("");
  const [selectedMaterial, setSelectedMaterial] = useState("");
  const [printerType, setPrinterType] = useState("");
  const [templateType, setTemplateType] = useState("");
  const [designerUserId, setDesignerUserId] = useState("");
  const [includeAssigned, setIncludeAssigned] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [targetPlateId, setTargetPlateId] = useState("");
  const [newMaterialName, setNewMaterialName] = useState("");
  const [addingMaterial, setAddingMaterial] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const queryParams = useMemo(() => {
    const params = new URLSearchParams();
    if (search.trim()) params.set("search", search.trim());
    if (selectedMaterial) params.set("material", selectedMaterial);
    if (printerType) params.set("printerType", printerType);
    if (templateType) params.set("templateType", templateType);
    if (designerUserId) params.set("designerUserId", designerUserId);
    if (includeAssigned) params.set("includeAssigned", "true");
    return params.toString();
  }, [search, selectedMaterial, printerType, templateType, designerUserId, includeAssigned]);

  const library = useQuery({
    queryKey: ["prepress-library", queryParams],
    queryFn: () => prepressFetch<LibraryResponse>(`/prepress/library${queryParams ? `?${queryParams}` : ""}`),
  });

  const materialsQuery = useQuery({
    queryKey: ["prepress-materials"],
    queryFn: () => prepressFetch<MaterialEntry[]>("/materials"),
  });

  const preparingPlates = useQuery({
    queryKey: ["prepress-plates", "preparing"],
    queryFn: () => prepressFetch<PlateSummary[]>("/prepress/plates?status=preparing"),
  });

  const items = library.data?.items ?? [];
  const selectedItems = items.filter((item) => selectedIds.includes(item.itemId));

  const toggleItem = (itemId: number) => {
    setSelectedIds((prev) =>
      prev.includes(itemId) ? prev.filter((id) => id !== itemId) : [...prev, itemId],
    );
  };

  const handleCreateMaterial = async () => {
    if (!newMaterialName.trim()) return;
    setAddingMaterial(true);
    setFeedback(null);
    try {
      const created = await prepressFetch<MaterialEntry>("/materials", {
        method: "POST",
        body: JSON.stringify({ name: newMaterialName.trim() }),
      });
      setNewMaterialName("");
      await qc.invalidateQueries({ queryKey: ["prepress-materials"] });
      setFeedback({
        kind: "success",
        text: created.reused
          ? `الخامة «${created.name}» موجودة مسبقاً وتم استخدامها لتفادي التكرار.`
          : `تمت إضافة الخامة «${created.name}» بنجاح.`,
      });
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : "تعذّرت إضافة الخامة." });
    } finally {
      setAddingMaterial(false);
    }
  };

  const handleAddToExistingPlate = async () => {
    if (!targetPlateId || !selectedIds.length) return;
    setBusyAction(true);
    setFeedback(null);
    try {
      await prepressFetch(`/prepress/plates/${targetPlateId}/items`, {
        method: "POST",
        body: JSON.stringify({ itemIds: selectedIds }),
      });
      const affectedOrderIds = [...new Set(selectedItems.map((entry) => entry.orderId))];
      setSelectedIds([]);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["prepress-library"] }),
        qc.invalidateQueries({ queryKey: ["prepress-plates"] }),
        qc.invalidateQueries({ queryKey: getListOrdersQueryKey() }),
        qc.invalidateQueries({ queryKey: ["/api/orders/project-board"] }),
        qc.invalidateQueries({ queryKey: getGetDashboardSummaryQueryKey() }),
        qc.invalidateQueries({ queryKey: DESIGNER_DASHBOARD_QUERY_KEY }),
        ...affectedOrderIds.flatMap((orderId) => [
          qc.invalidateQueries({ queryKey: getGetOrderQueryKey(orderId) }),
          qc.invalidateQueries({ queryKey: ["prepress-order-items-status", orderId] }),
        ]),
      ]);
      setFeedback({ kind: "success", text: "تمت إضافة المنتجات المختارة إلى البليت بنجاح." });
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : "تعذّرت إضافة المنتجات." });
    } finally {
      setBusyAction(false);
    }
  };

  const handleCreatePlateFromSelection = async () => {
    if (!selectedItems.length) return;
    const first = selectedItems[0];
    const branchId = first.branchId || branches.data?.[0]?.id;
    const materialName = first.material?.trim();
    if (!branchId || !materialName) {
      setFeedback({ kind: "error", text: "يجب أن يحتوي المنتج المختار على خامة محددة قبل إنشاء البليت." });
      return;
    }
    setBusyAction(true);
    setFeedback(null);
    try {
      const created = await prepressFetch<{ id: number; plateCode: string }>("/prepress/plates", {
        method: "POST",
        body: JSON.stringify({
          branchId,
          materialId: first.materialId,
          materialName,
          printerType: first.printerType || null,
          dimensions: "70 × 100 سم",
          itemIds: selectedIds,
        }),
      });
      const affectedOrderIds = [...new Set(selectedItems.map((entry) => entry.orderId))];
      setSelectedIds([]);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["prepress-library"] }),
        qc.invalidateQueries({ queryKey: ["prepress-plates"] }),
        qc.invalidateQueries({ queryKey: getListOrdersQueryKey() }),
        qc.invalidateQueries({ queryKey: ["/api/orders/project-board"] }),
        qc.invalidateQueries({ queryKey: getGetDashboardSummaryQueryKey() }),
        qc.invalidateQueries({ queryKey: DESIGNER_DASHBOARD_QUERY_KEY }),
        ...affectedOrderIds.flatMap((orderId) => [
          qc.invalidateQueries({ queryKey: getGetOrderQueryKey(orderId) }),
          qc.invalidateQueries({ queryKey: ["prepress-order-items-status", orderId] }),
        ]),
      ]);
      setLocation(`/prepress/plates?plateId=${created.id}`);
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : "تعذّر إنشاء البليت." });
    } finally {
      setBusyAction(false);
    }
  };

  const canManagePlates = ["admin", "designer"].includes(role);

  return (
    <div dir="rtl">
      <div className="page-heading">
        <div>
          <h1>مكتبة المنتجات والملفات الجاهزة للفرز</h1>
          <p>
            تعرض التصاميم التي استوفت الموافقات، وكذلك الملفات المباشرة للمنتجات التي لا تتطلب تصميماً. اختر الخامة لإضافة المنتجات المتوافقة إلى بليت.
          </p>
        </div>
        <div className="inline">
          <Link href="/prepress/plates" className="btn btn-outline" data-testid="link-go-plates">
            <Layers size={18} />
            إدارة البليتات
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

      {/* Material Categories + Flexible Material Entry */}
      <div className="panel" style={{ marginBottom: 18 }}>
        <div className="inline" style={{ justifyContent: "space-between", flexWrap: "wrap", marginBottom: 12 }}>
          <strong style={{ color: "#203b45" }}>تصنيفات الخامات المتاحة للفرز</strong>
          <div className="inline" style={{ flexWrap: "wrap", maxWidth: "100%" }}>
            <input
              className="input"
              style={{ flex: "1 1 180px", minWidth: 0, maxWidth: "100%" }}
              placeholder="إضافة خامة جديدة للنظام..."
              value={newMaterialName}
              onChange={(e) => setNewMaterialName(e.target.value)}
              data-testid="input-new-material"
            />
            <button
              type="button"
              className="btn btn-outline"
              disabled={addingMaterial || !newMaterialName.trim()}
              onClick={() => void handleCreateMaterial()}
              data-testid="button-add-material"
            >
              <Plus size={16} />
              حفظ خامة
            </button>
          </div>
        </div>

        <div className="inline" style={{ flexWrap: "wrap", gap: 8 }}>
          <button
            type="button"
            className={`btn ${selectedMaterial === "" ? "btn-primary" : "btn-outline"}`}
            onClick={() => setSelectedMaterial("")}
            data-testid="filter-material-all"
          >
            كل الخامات ({library.data?.materialCategories.reduce((sum, c) => sum + c.count, 0) ?? 0})
          </button>
          {(library.data?.materialCategories ?? []).map((cat) => (
            <button
              type="button"
              key={cat.name}
              className={`btn ${selectedMaterial === cat.name ? "btn-primary" : "btn-outline"}`}
              onClick={() => setSelectedMaterial(cat.name)}
              data-testid={`filter-material-${cat.name}`}
            >
              {cat.name} ({cat.count})
            </button>
          ))}
        </div>

        {(materialsQuery.data?.length ?? 0) > 0 && (
          <div style={{ marginTop: 10, fontSize: 12, color: "#687a77" }}>
            الخامات المسجلة في النظام: {materialsQuery.data?.slice(0, 12).map((m) => m.name).join(" · ")}
          </div>
        )}
      </div>

      {/* Filters Toolbar */}
      <div className="toolbar" style={{ flexWrap: "wrap" }}>
        <div style={{ position: "relative", flex: 2, minWidth: 220 }}>
          <Search size={18} style={{ position: "absolute", right: 13, top: 14, color: "#758480" }} />
          <input
            className="input"
            style={{ paddingRight: 40 }}
            placeholder="المنتج، الطلب، العميل، أو الخامة"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            data-testid="input-search-library"
          />
        </div>
        <select
          className="select"
          style={{ flex: 1, minWidth: 160 }}
          value={printerType}
          onChange={(e) => setPrinterType(e.target.value)}
          data-testid="select-library-printer"
        >
          <option value="">كل الطابعات</option>
          {(library.data?.filters.printerTypes ?? []).map((p) => (
            <option key={p} value={p}>{p}</option>
          ))}
        </select>
        <select
          className="select"
          style={{ flex: 1, minWidth: 160 }}
          value={templateType}
          onChange={(e) => setTemplateType(e.target.value)}
          data-testid="select-library-template"
        >
          <option value="">كل القوالب</option>
          {(library.data?.filters.templateTypes ?? []).map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </select>
        <select
          className="select"
          style={{ flex: 1, minWidth: 160 }}
          value={designerUserId}
          onChange={(e) => setDesignerUserId(e.target.value)}
          data-testid="select-library-designer"
        >
          <option value="">كل المصممين</option>
          {(library.data?.filters.designers ?? []).map((d) => (
            <option key={d.id} value={d.id}>{d.name}</option>
          ))}
        </select>
        <label className="inline" style={{ fontSize: 13, gap: 6, cursor: "pointer", padding: "0 6px" }}>
          <input
            type="checkbox"
            checked={includeAssigned}
            onChange={(e) => setIncludeAssigned(e.target.checked)}
            data-testid="checkbox-include-assigned"
          />
          إظهار المضافة لبليتات
        </label>
      </div>

      {/* Action bar for selected designs */}
      {canManagePlates && selectedIds.length > 0 && (
        <div
          className="panel"
          style={{
            marginBottom: 18,
            background: "#eef6f3",
            borderColor: "#8ec3b2",
            display: "flex",
            gap: 12,
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
          }}
          data-testid="library-selection-bar"
        >
          <strong>تم تحديد {selectedIds.length} منتج للفرز</strong>
          <div className="inline" style={{ flexWrap: "wrap", gap: 10 }}>
            <select
              className="select"
              style={{ flex: "1 1 200px", minWidth: 0, maxWidth: "100%" }}
              value={targetPlateId}
              onChange={(e) => setTargetPlateId(e.target.value)}
              data-testid="select-target-plate"
            >
              <option value="">اختر بليت قيد التجهيز...</option>
              {(preparingPlates.data ?? []).map((plate) => (
                <option key={plate.id} value={plate.id}>
                  {plate.plateCode} — {plate.materialName} ({plate.itemCount} تصاميم)
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-outline"
              disabled={!targetPlateId || busyAction}
              onClick={() => void handleAddToExistingPlate()}
              data-testid="button-add-to-existing-plate"
            >
              <Check size={16} />
              إضافة للبليت المختار
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busyAction}
              onClick={() => void handleCreatePlateFromSelection()}
              data-testid="button-create-plate-from-selection"
            >
              <Sparkles size={16} />
              إنشاء بليت جديد (70×100 سم)
            </button>
          </div>
        </div>
      )}

      {/* Design Entries */}
      {library.isLoading ? (
        <div className="panel"><div className="skeleton" /></div>
      ) : library.isError ? (
        <div className="panel">تعذّر تحميل مكتبة المنتجات والملفات الجاهزة للفرز.</div>
      ) : !items.length ? (
        <div className="panel empty-state">
          <div className="empty-mark"><Layers size={25} /></div>
          <h3>لا توجد تصاميم جاهزة للفرز حالياً</h3>
          <p>
            تظهر هنا المنتجات التي تتطلب فرزاً بعد اكتمال الموافقات، أو بعد إرفاق ملف مباشر خاص بالمنتج الذي لا يتطلب تصميماً.
          </p>
        </div>
      ) : (
        <div style={{ display: "grid", gap: 14 }}>
          {items.map((entry) => {
            const isAssigned = entry.sortingStatus === "assigned_to_plate" && Boolean(entry.activePlate);
            const checked = selectedIds.includes(entry.itemId);
            return (
              <div
                key={entry.itemId}
                className="panel"
                style={{
                  borderColor: checked ? "#286d64" : undefined,
                  background: checked ? "#f6fbf9" : undefined,
                }}
                data-testid={`library-card-${entry.itemId}`}
              >
                <div className="inline" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
                  <div className="inline" style={{ gap: 12 }}>
                    {canManagePlates && !isAssigned && (
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleItem(entry.itemId)}
                        aria-label={`اختيار ${entry.productName}`}
                        style={{ width: 18, height: 18, accentColor: "#286d64" }}
                        data-testid={`checkbox-library-item-${entry.itemId}`}
                      />
                    )}
                    <div>
                      <strong style={{ fontSize: 16, color: "#203b45" }}>{entry.productName}</strong>
                      <div style={{ fontSize: 13, color: "#687a77", marginTop: 2 }}>
                        الطلب <Link href={`/orders/${entry.orderId}`} style={{ color: "#286d64", fontWeight: 700 }}>{entry.orderNumber}</Link>
                        {" · "}العميل: {entry.customerName}
                        {" · "}المصمم الأصلي: {entry.originalDesignerName}
                      </div>
                    </div>
                  </div>
                  <div className="inline" style={{ gap: 8, flexWrap: "wrap" }}>
                    {isAssigned && entry.activePlate ? (
                      <Link href={`/prepress/plates?plateId=${entry.activePlate.plateId}`} className="badge badge-warn">
                        مضاف إلى البليت {entry.activePlate.plateCode}
                      </Link>
                    ) : (
                      <span className="badge">{entry.sourceKind === "direct_attachment" ? "ملف مباشر متاح للفرز" : "معتمد ومتاح للفرز"}</span>
                    )}
                    {(() => {
                      const sourceFile = entry.sourceAttachment ?? entry.latestRevision;
                      if (!sourceFile) return null;
                      return (
                    <a
                      href={storageDownloadUrl(sourceFile.objectPath)}
                      target="_blank"
                      rel="noreferrer"
                      className="btn btn-outline"
                      data-testid={`link-library-download-${entry.itemId}`}
                    >
                      <ArrowDownToLine size={15} />
                      {entry.sourceKind === "direct_attachment" ? "ملف المنتج" : "ملف التصميم"} ({sourceFile.fileName})
                    </a>
                      );
                    })()}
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
                  <div><span style={{ color: "#758480" }}>الخامة: </span><strong>{entry.material || "غير محددة"}</strong></div>
                  <div><span style={{ color: "#758480" }}>الطابعة: </span><strong>{entry.printerType || "غير محددة"}</strong></div>
                  <div><span style={{ color: "#758480" }}>القالب: </span><strong>{entry.templateType || "—"}</strong></div>
                  <div><span style={{ color: "#758480" }}>الكمية: </span><strong>{entry.quantity} {entry.unit || ""}</strong></div>
                  <div><span style={{ color: "#758480" }}>المقاس: </span><strong>{entry.dimensions || "—"}</strong></div>
                  <div>
                    <span style={{ color: "#758480" }}>تاريخ الإدراج: </span>
                    <strong>{new Intl.DateTimeFormat("ar", { dateStyle: "medium" }).format(new Date(entry.addedToLibraryAt))}</strong>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
