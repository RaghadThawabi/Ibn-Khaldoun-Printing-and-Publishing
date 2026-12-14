const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");
const apiUrl = (path: string) => `${basePath}/api${path}`;

export async function prepressFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) {
    throw new Error(data?.error || "تعذّر إتمام الطلب. حاول مرة أخرى.");
  }
  return data as T;
}

export function storageDownloadUrl(objectPath: string): string {
  const key = objectPath.replace(/^\/objects\//, "");
  return `${basePath}/api/storage/objects/${key}`;
}

export type MaterialEntry = {
  id: number;
  name: string;
  usageCount?: number;
  reused?: boolean;
  createdAt: string;
};

export type LibraryDesignItem = {
  itemId: number;
  orderId: number;
  orderNumber: string;
  branchId: number;
  branchName: string;
  customerId: number;
  customerName: string;
  productName: string;
  quantity: number;
  unit: string | null;
  dimensions: string | null;
  specifications: string | null;
  materialId: number | null;
  material: string | null;
  printerType: string | null;
  templateType: string | null;
  designType: string | null;
  originalDesignerId: string | null;
  originalDesignerName: string;
  approvalStatus: string;
  addedToLibraryAt: string;
  latestRevision: {
    id: number;
    revisionNumber: number;
    attachmentId: number;
    fileName: string;
    objectPath: string;
    contentType: string;
    fileSize: number;
  };
};

export type LibraryResponse = {
  items: LibraryDesignItem[];
  materialCategories: Array<{ name: string; materialId: number | null; count: number }>;
  filters: {
    printerTypes: string[];
    templateTypes: string[];
    designers: Array<{ id: string; name: string }>;
  };
};

export type PlateSummary = {
  id: number;
  plateCode: string;
  branchId: number;
  branchName: string;
  materialId: number | null;
  materialName: string;
  printerType: string | null;
  dimensions: string;
  status: string;
  responsibleDesignerId: string;
  responsibleDesignerName: string;
  sortingFileName: string | null;
  sortingDate: string | null;
  isUrgentException: boolean;
  urgentExceptionReason: string | null;
  itemCount: number;
  createdAt: string;
  updatedAt: string;
};

export type PlateDetail = Omit<PlateSummary, "itemCount"> & {
  workType: string | null;
  finishingInfo: string | null;
  colorCount: number | null;
  cmykColors: string | null;
  pullsCount: number | null;
  paperSize: string | null;
  machineSize: string | null;
  recipientName: string | null;
  notes: string | null;
  urgentApprovedBy: string | null;
  urgentApprovedByName: string | null;
  urgentApprovedAt: string | null;
  markedReadyBy: string | null;
  markedReadyByName: string | null;
  markedReadyAt: string | null;
  items: Array<{
    plateItemId: number;
    orderItemId: number;
    orderId: number;
    orderNumber: string;
    customerId: number;
    customerName: string;
    productName: string;
    quantity: number;
    unit: string | null;
    dimensions: string | null;
    material: string | null;
    materialId: number | null;
    printerType: string | null;
    templateType: string | null;
    originalDesignerId: string | null;
    originalDesignerName: string;
    revisionId: number;
    revisionNumber: number;
    attachmentId: number;
    fileName: string;
    objectPath: string;
    contentType: string;
    fileSize: number;
    addedBy: string;
    addedByName: string;
    addedAt: string;
  }>;
  events: Array<{
    id: number;
    actorUserId: string;
    actorName: string;
    action: string;
    summary: string;
    occurredAt: string;
  }>;
};

export const plateStatusLabels: Record<string, string> = {
  preparing: "بليت قيد التجهيز",
  ready_for_printing: "جاهز للطباعة",
  printing_in_progress: "قيد الطباعة",
  printing_completed: "اكتملت الطباعة",
  cancelled: "ملغي",
};

export function plateStatusBadgeClass(status: string): string {
  if (status === "cancelled") return "badge badge-red";
  if (status === "preparing" || status === "printing_in_progress") return "badge badge-warn";
  return "badge";
}
