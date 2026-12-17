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

export const designerTaskStatusLabels: Record<string, string> = {
  newly_assigned: 'مُسندة حديثاً',
  in_design: 'قيد التصميم',
  waiting_for_customer_approval: 'بانتظار موافقة العميل',
  requires_revisions: 'تحتاج تعديلات',
  paused: 'متوقفة مؤقتاً',
  completed: 'مكتملة',
  cancelled: 'ملغاة',
};

export const designerTaskActionLabels: Record<string, string> = {
  assigned: 'إسناد المهمة',
  task_created: 'إنشاء المهمة',
  status_changed: 'تحديث الحالة',
  paused: 'إيقاف مؤقت',
  resumed: 'استئناف المهمة',
  cancelled: 'إلغاء المهمة',
  review_requested_revisions: 'طلب تعديلات من المراجعة',
};

export const designerRequestStatusLabels: Record<string, string> = {
  pending: 'قيد المراجعة',
  approved: 'تمت الموافقة',
  rejected: 'مرفوض',
  information_requested: 'مطلوب معلومات إضافية',
};

export const orderSourceLabels: Record<string, string> = {
  whatsapp: 'واتساب',
  messenger: 'ماسنجر',
  phone: 'اتصال هاتفي',
  manager_phone: 'هاتف المدير',
  in_person: 'حضوري',
  internal: 'داخلي',
  other: 'أخرى',
};

export const displayStageStatus = (
  labels: Record<string, string>,
  status: string,
) => labels[status] || status;
