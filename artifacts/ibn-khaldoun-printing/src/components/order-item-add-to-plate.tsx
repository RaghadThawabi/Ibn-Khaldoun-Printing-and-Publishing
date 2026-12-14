import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Layers, Plus } from "lucide-react";
import { Link } from "wouter";
import {
  normalizeMaterialClient,
  plateStatusLabels,
  prepressFetch,
  type OrderItemPrepressStatus,
  type PlateDetail,
  type PlateSummary,
} from "@/lib/prepress-api";

export function OrderItemAddToPlate({
  status,
  productName,
  canManagePlates,
  onChanged,
}: {
  status: OrderItemPrepressStatus | undefined;
  productName: string;
  canManagePlates: boolean;
  onChanged: () => Promise<void>;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [selectedPlateId, setSelectedPlateId] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const preparingPlates = useQuery({
    queryKey: ["prepress-plates", "preparing"],
    queryFn: () => prepressFetch<PlateSummary[]>("/prepress/plates?status=preparing"),
    enabled: open && Boolean(status?.eligibleForSorting),
  });

  const selectedPlateDetail = useQuery({
    queryKey: ["prepress-plate-detail", Number(selectedPlateId)],
    queryFn: () => prepressFetch<PlateDetail>(`/prepress/plates/${selectedPlateId}`),
    enabled: open && Boolean(selectedPlateId),
  });

  if (!status || !status.requiresSorting) return null;

  if (status.activePlate) {
    return (
      <div
        style={{
          marginTop: 10,
          padding: "10px 12px",
          borderRadius: 10,
          background: "#eef6f3",
          border: "1px solid #9dc7b8",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
        }}
        data-testid={`item-plate-badge-${status.itemId}`}
      >
        <span style={{ fontSize: 13, color: "#1f5a4f" }}>
          <Layers size={15} style={{ verticalAlign: "middle", marginLeft: 6 }} />
          مضاف إلى البليت <strong>{status.activePlate.plateCode}</strong> ({plateStatusLabels[status.activePlate.status] || status.activePlate.status})
        </span>
        <Link href={`/prepress/plates?plateId=${status.activePlate.id}`} className="btn btn-outline" style={{ padding: "5px 10px", fontSize: 12 }}>
          عرض البليت
        </Link>
      </div>
    );
  }

  if (!status.eligibleForSorting || !canManagePlates) {
    return null;
  }

  const itemNormMaterial = normalizeMaterialClient(status.material);
  const compatiblePlates = (preparingPlates.data ?? []).filter((plate) => {
    if (plate.branchId !== status.branchId) return false;
    if (!itemNormMaterial || normalizeMaterialClient(plate.materialName) !== itemNormMaterial) return false;
    if (
      plate.printerType?.trim() &&
      status.printerType?.trim() &&
      plate.printerType.trim().toLowerCase() !== status.printerType.trim().toLowerCase()
    ) {
      return false;
    }
    return true;
  });

  const handleAddToExisting = async () => {
    if (!selectedPlateId) return;
    setBusy(true);
    setError("");
    try {
      await prepressFetch(`/prepress/plates/${selectedPlateId}/items`, {
        method: "POST",
        body: JSON.stringify({ itemIds: [status.itemId] }),
      });
      setOpen(false);
      setSelectedPlateId("");
      setSuccess("تمت إضافة التصميم إلى البليت بنجاح.");
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["prepress-plates"] }),
        qc.invalidateQueries({ queryKey: ["prepress-library"] }),
        onChanged(),
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّرت إضافة التصميم إلى البليت.");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateNewPlate = async () => {
    if (!status.material?.trim()) {
      setError("يجب تحديد نوع الخامة لهذا المنتج قبل إنشاء بليت جديد.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const created = await prepressFetch<{ id: number; plateCode: string }>("/prepress/plates", {
        method: "POST",
        body: JSON.stringify({
          branchId: status.branchId,
          materialId: status.materialId,
          materialName: status.material.trim(),
          printerType: status.printerType || null,
          dimensions: "70 × 100 سم",
          itemIds: [status.itemId],
        }),
      });
      setOpen(false);
      setSuccess(`تم إنشاء البليت ${created.plateCode} وإضافة التصميم إليه.`);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["prepress-plates"] }),
        qc.invalidateQueries({ queryKey: ["prepress-library"] }),
        onChanged(),
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّر إنشاء البليت.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ marginTop: 10 }}>
      <div className="inline" style={{ gap: 8, flexWrap: "wrap" }}>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            setOpen((v) => !v);
            setError("");
            setSuccess("");
          }}
          data-testid={`button-order-add-to-plate-${status.itemId}`}
        >
          <Layers size={16} />
          إضافة إلى بليت
        </button>
        <span style={{ fontSize: 12, color: "#286d64" }}>معتمد ومتاح في مكتبة الفرز</span>
      </div>

      {success && <p role="status" style={{ color: "#1f5a4f", fontSize: 13, marginTop: 6 }}>{success}</p>}

      {open && (
        <div
          style={{
            marginTop: 10,
            padding: 14,
            borderRadius: 10,
            background: "#f6fbf9",
            border: "1px solid #9dc7b8",
          }}
          data-testid={`panel-add-to-plate-${status.itemId}`}
        >
          <strong style={{ display: "block", marginBottom: 8, color: "#203b45" }}>
            إضافة «{productName}» إلى بليت متوافق ({status.material || "خامة غير محددة"})
          </strong>

          {preparingPlates.isLoading ? (
            <p style={{ fontSize: 13 }}>جارٍ البحث عن البليتات المتوافقة...</p>
          ) : (
            <>
              <label>اختر بليت قيد التجهيز متوافق</label>
              <select
                className="select"
                value={selectedPlateId}
                onChange={(e) => setSelectedPlateId(e.target.value)}
                data-testid={`select-compatible-plate-${status.itemId}`}
              >
                <option value="">
                  {compatiblePlates.length
                    ? "اختر بليتاً من القائمة..."
                    : "لا توجد بليتات قيد التجهيز متوافقة بهذه الخامة حالياً"}
                </option>
                {compatiblePlates.map((plate) => (
                  <option key={plate.id} value={plate.id}>
                    {plate.plateCode} — {plate.materialName} ({plate.itemCount} تصاميم)
                  </option>
                ))}
              </select>

              {selectedPlateDetail.data && (
                <div style={{ marginTop: 8, padding: 10, borderRadius: 8, background: "#fff", border: "1px solid #e1e6dd", fontSize: 12 }}>
                  <strong>محتويات البليت {selectedPlateDetail.data.plateCode} الحالية ({selectedPlateDetail.data.items.length}):</strong>
                  {!selectedPlateDetail.data.items.length ? (
                    <div style={{ color: "#718080", marginTop: 4 }}>بليت فارغ حالياً.</div>
                  ) : (
                    <ul style={{ margin: "4px 0 0", paddingRight: 18 }}>
                      {selectedPlateDetail.data.items.map((it) => (
                        <li key={it.plateItemId}>
                          {it.productName} ({it.orderNumber} · {it.customerName})
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {error && <p role="alert" style={{ color: "#a64434", fontSize: 13, marginTop: 8 }}>{error}</p>}

              <div className="inline" style={{ marginTop: 12, gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!selectedPlateId || busy}
                  onClick={() => void handleAddToExisting()}
                  data-testid={`button-confirm-add-existing-plate-${status.itemId}`}
                >
                  <Check size={15} />
                  تأكيد الإضافة للبليت المختار
                </button>
                <button
                  type="button"
                  className="btn btn-outline"
                  disabled={busy}
                  onClick={() => void handleCreateNewPlate()}
                  data-testid={`button-create-plate-from-order-${status.itemId}`}
                >
                  <Plus size={15} />
                  إنشاء بليت جديد (70×100 سم) وإضافته
                </button>
                <button type="button" className="btn btn-quiet" onClick={() => setOpen(false)}>
                  إلغاء
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
