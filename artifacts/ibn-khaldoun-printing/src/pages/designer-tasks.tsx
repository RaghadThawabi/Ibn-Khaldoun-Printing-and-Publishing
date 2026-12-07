import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, ClipboardCheck, Search } from 'lucide-react';
import { Link } from 'wouter';
import {
  getGetDashboardSummaryQueryKey,
  getGetOrderQueryKey,
  getListDesignerTasksQueryKey,
  getListOrderActivityQueryKey,
  getListOrdersQueryKey,
  useListDesignerTasks,
  useUpdateOrderItem,
} from '@workspace/api-client-react';
import { designStatusLabels, displayStageStatus } from '@/lib/status-labels';

const statusOptions = Object.keys(designStatusLabels);
const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'تعذّر تحديث الحالة. حاول مرة أخرى.';

export default function DesignerTasksPage() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');
  const [dueFilter, setDueFilter] = useState('');
  const [feedback, setFeedback] = useState<{ itemId: number; kind: 'success' | 'error'; text: string } | null>(null);
  const params = useMemo(() => ({
    search: search.trim() || undefined,
    designStatus: status ? status as never : undefined,
  }), [search, status]);
  const tasks = useListDesignerTasks(params, {
    query: { queryKey: getListDesignerTasksQueryKey(params) },
  });
  const updateItem = useUpdateOrderItem();
  const visibleTasks = useMemo(() => (tasks.data || []).filter(task => {
    if (priority && task.assignmentPriority !== priority) return false;
    if (!dueFilter) return true;
    if (!task.assignmentDueDate) return dueFilter === 'unscheduled';
    const due = new Date(`${task.assignmentDueDate.slice(0, 10)}T23:59:59`);
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const soon = new Date(today);
    soon.setDate(soon.getDate() + 3);
    soon.setHours(23, 59, 59, 999);
    if (dueFilter === 'overdue') return due < today;
    if (dueFilter === 'soon') return due >= today && due <= soon;
    if (dueFilter === 'scheduled') return due >= today;
    return true;
  }), [tasks.data, priority, dueFilter]);

  const updateStatus = async (itemId: number, orderId: number, designStatus: string) => {
    setFeedback({ itemId, kind: 'success', text: 'جارٍ حفظ الحالة...' });
    try {
      await updateItem.mutateAsync({ itemId, data: { designStatus: designStatus as never } });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getListDesignerTasksQueryKey(params) }),
        queryClient.invalidateQueries({ queryKey: getGetOrderQueryKey(orderId) }),
        queryClient.invalidateQueries({ queryKey: getListOrderActivityQueryKey(orderId) }),
        queryClient.invalidateQueries({ queryKey: getListOrdersQueryKey() }),
        queryClient.invalidateQueries({ queryKey: getGetDashboardSummaryQueryKey() }),
      ]);
      setFeedback({ itemId, kind: 'success', text: 'تم تحديث حالة التصميم.' });
    } catch (error) {
      setFeedback({ itemId, kind: 'error', text: errorMessage(error) });
    }
  };

  return <div dir="rtl">
    <div className="page-heading">
      <div>
        <h1>مهامي التصميمية</h1>
        <p>المنتجات المسندة إليك وحالة كل تصميم.</p>
      </div>
      <div className="designer-task-count" data-testid="text-designer-task-count">
        <ClipboardCheck size={19} />
        <span>{visibleTasks.length} مهمة</span>
      </div>
    </div>

    <div className="toolbar designer-task-filters">
      <div className="designer-task-search">
        <Search size={18} aria-hidden="true" />
        <input
          className="input"
          placeholder="رقم الطلب أو اسم العميل"
          value={search}
          onChange={event => setSearch(event.target.value)}
          data-testid="input-search-designer-tasks"
          aria-label="البحث برقم الطلب أو اسم العميل"
        />
      </div>
      <select className="select designer-task-status-filter" value={status}
        onChange={event => setStatus(event.target.value)}
        data-testid="select-designer-task-status" aria-label="تصفية حسب حالة التصميم">
        <option value="">كل حالات التصميم</option>
        {statusOptions.map(value => <option key={value} value={value}>{designStatusLabels[value]}</option>)}
      </select>
      <select className="select designer-task-status-filter" value={priority} onChange={event => setPriority(event.target.value)} data-testid="select-designer-task-priority" aria-label="تصفية حسب الأولوية">
        <option value="">كل الأولويات</option><option value="urgent">عاجلة</option><option value="high">عالية</option><option value="normal">عادية</option><option value="low">منخفضة</option>
      </select>
      <select className="select designer-task-status-filter" value={dueFilter} onChange={event => setDueFilter(event.target.value)} data-testid="select-designer-task-due" aria-label="تصفية حسب موعد الإنجاز">
        <option value="">كل المواعيد</option><option value="overdue">متأخرة</option><option value="soon">خلال 3 أيام</option><option value="scheduled">قادمة</option><option value="unscheduled">دون موعد</option>
      </select>
    </div>
    {feedback && <p className={`designer-task-feedback ${feedback.kind}`} role={feedback.kind === 'error' ? 'alert' : 'status'} data-testid="text-designer-task-feedback">
      {feedback.text}
    </p>}

    {tasks.isLoading ? <div className="designer-task-list" aria-label="جارٍ تحميل المهام">
      {[0, 1, 2].map(index => <div className="designer-task-skeleton" key={index} />)}
    </div> : tasks.isError ? <section className="panel designer-task-empty" role="alert">
      <div className="empty-mark"><ClipboardCheck size={24} /></div>
      <h3>تعذّر تحميل المهام</h3>
      <p>تحقق من الاتصال ثم أعد المحاولة.</p>
      <button type="button" className="btn btn-outline" onClick={() => void tasks.refetch()} data-testid="button-retry-designer-tasks">إعادة المحاولة</button>
    </section> : !visibleTasks.length ? <section className="panel designer-task-empty" data-testid="empty-designer-tasks">
      <div className="empty-mark"><ClipboardCheck size={24} /></div>
      <h3>{search || status || priority || dueFilter ? 'لا توجد مهام مطابقة' : 'لا توجد مهام تصميم مسندة'}</h3>
      <p>{search || status || priority || dueFilter ? 'جرّب تغيير البحث أو حالة التصميم أو الأولوية أو الموعد.' : 'ستظهر هنا المنتجات التي تم إسناد تصميمها إليك.'}</p>
    </section> : <div className="designer-task-list">
      {visibleTasks.map(task => <article className="designer-task-card" key={task.itemId} data-testid={`card-designer-task-${task.itemId}`}>
        <div className="designer-task-card-head">
          <div>
            <div className="designer-task-order-label">الطلب</div>
            <Link href={`/orders/${task.orderId}`} className="designer-task-order" data-testid={`link-task-order-${task.itemId}`}>
              {task.orderNumber}<ArrowUpRight size={16} />
            </Link>
          </div>
          <span className="badge" data-testid={`status-task-${task.itemId}`}>{displayStageStatus(designStatusLabels, task.designStatus)}</span>
        </div>
        <div className="designer-task-details">
          <div><span>العميل</span><strong data-testid={`text-task-customer-${task.itemId}`}>{task.customerName}</strong></div>
          <div><span>المنتج</span><strong data-testid={`text-task-product-${task.itemId}`}>{task.productName}</strong></div>
          <div><span>الكمية</span><strong data-testid={`text-task-quantity-${task.itemId}`}>{task.quantity} {task.unit || ''}</strong></div>
          <div><span>الفرع</span><strong data-testid={`text-task-branch-${task.itemId}`}>{task.branchName}</strong></div>
          <div><span>نوع التصميم</span><strong>{task.designType === 'new_design' ? 'تصميم جديد' : task.designType === 'modification' ? 'تعديل تصميم' : task.designType === 'ready_to_print' ? 'جاهز للطباعة' : task.designRequired ? 'تصميم مطلوب · النوع غير محدد' : 'لا يتطلب تصميماً'}</strong></div>
          <div><span>الأولوية</span><strong className={`task-priority task-priority-${task.assignmentPriority}`}>{({ low: 'منخفضة', normal: 'عادية', high: 'عالية', urgent: 'عاجلة' } as Record<string, string>)[task.assignmentPriority] || task.assignmentPriority}</strong></div>
          <div><span>موعد الإنجاز</span><strong>{task.assignmentDueDate ? new Intl.DateTimeFormat('ar', { dateStyle: 'medium' }).format(new Date(task.assignmentDueDate)) : 'غير محدد'}</strong></div>
        </div>
        {task.designBrief && <div className="task-intake-copy"><span>ملخص التصميم والتعليمات</span><p>{task.designBrief}</p></div>}
        {task.customerRequirements && <div className="task-intake-copy"><span>متطلبات العميل</span><p>{task.customerRequirements}</p></div>}
        {task.designInternalNotes && <div className="task-intake-copy"><span>ملاحظات داخلية للتصميم</span><p>{task.designInternalNotes}</p></div>}
        {task.assignmentNotes && <div className="task-intake-copy"><span>ملاحظات الإسناد</span><p>{task.assignmentNotes}</p></div>}
        <div className="designer-task-update">
          <label htmlFor={`task-design-status-${task.itemId}`}>حالة التصميم</label>
          <select id={`task-design-status-${task.itemId}`} className="select" value={task.designStatus}
            disabled={updateItem.isPending}
            onChange={event => void updateStatus(task.itemId, task.orderId, event.target.value)}
            data-testid={`select-task-design-status-${task.itemId}`}>
            {statusOptions.map(value => <option key={value} value={value}>{designStatusLabels[value]}</option>)}
          </select>
        </div>
        {feedback?.itemId === task.itemId && <p className={`designer-task-feedback ${feedback.kind}`} role={feedback.kind === 'error' ? 'alert' : 'status'} data-testid={`feedback-task-${task.itemId}`}>
          {updateItem.isPending ? 'جارٍ حفظ الحالة...' : feedback.text}
        </p>}
      </article>)}
    </div>}
  </div>;
}
