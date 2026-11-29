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
  const [feedback, setFeedback] = useState<{ itemId: number; kind: 'success' | 'error'; text: string } | null>(null);
  const params = useMemo(() => ({
    search: search.trim() || undefined,
    designStatus: status ? status as never : undefined,
  }), [search, status]);
  const tasks = useListDesignerTasks(params, {
    query: { queryKey: getListDesignerTasksQueryKey(params) },
  });
  const updateItem = useUpdateOrderItem();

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
        <span>{tasks.data?.length ?? 0} مهمة</span>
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
    </section> : !tasks.data?.length ? <section className="panel designer-task-empty" data-testid="empty-designer-tasks">
      <div className="empty-mark"><ClipboardCheck size={24} /></div>
      <h3>{search || status ? 'لا توجد مهام مطابقة' : 'لا توجد مهام تصميم مسندة'}</h3>
      <p>{search || status ? 'جرّب تغيير كلمات البحث أو حالة التصميم.' : 'ستظهر هنا المنتجات التي تم إسناد تصميمها إليك.'}</p>
    </section> : <div className="designer-task-list">
      {tasks.data.map(task => <article className="designer-task-card" key={task.itemId} data-testid={`card-designer-task-${task.itemId}`}>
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
        </div>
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
