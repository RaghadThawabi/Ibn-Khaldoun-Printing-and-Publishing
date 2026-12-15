export const designStatusLabels: Record<string, string> = {
  waiting: 'لم يبدأ',
  in_progress: 'قيد التصميم',
  awaiting_customer_approval: 'بانتظار موافقة العميل',
  under_review: 'بانتظار موافقة الإدارة',
  requires_revision: 'يحتاج تعديلات',
  approved: 'تمت الموافقة',
  not_required: 'لا يتطلب تصميم',
};

export const designerDesignStatusKeys = [
  'waiting',
  'in_progress',
  'awaiting_customer_approval',
  'under_review',
] as const;

export const selectableDesignStatusKeys = [
  'waiting',
  'in_progress',
  'awaiting_customer_approval',
  'under_review',
  'requires_revision',
  'approved',
] as const;

export const productionStatusLabels: Record<string, string> = {
  not_started: 'لم يبدأ',
  in_progress: 'قيد الإنتاج',
  on_hold: 'معلّق',
  ready: 'مكتمل',
};

export const productStatusLabels: Record<string, string> = {
  new: 'جديد',
  in_progress: 'قيد العمل',
  ready: 'جاهز',
  delivered: 'تم التسليم',
  on_hold: 'معلّق',
  cancelled: 'ملغي',
};

export const displayStageStatus = (
  labels: Record<string, string>,
  status: string,
) => labels[status] || status;
