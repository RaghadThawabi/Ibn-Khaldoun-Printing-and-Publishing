import { useMemo, useState } from 'react';
import { ClipboardCheck, Search, ArrowLeft, PauseCircle } from 'lucide-react';
import { Link } from 'wouter';
import { getListDesignerTasksQueryKey, useListDesignerTasks } from '@workspace/api-client-react';
import { designerDesignStatusKeys, designStatusLabels, displayStageStatus } from '@/lib/status-labels';

const priorities: Record<string, string> = { urgent: 'عاجلة', high: 'عالية', normal: 'عادية', low: 'منخفضة' };

export default function DesignerTasksPage() {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [lifecycle, setLifecycle] = useState<'all' | 'paused' | 'not_paused'>('all');
  const [priority, setPriority] = useState('');
  const [due, setDue] = useState('');
  const params = useMemo(() => ({ search: search.trim() || undefined, designStatus: status ? status as never : undefined }), [search, status]);
  const tasks = useListDesignerTasks(params, { query: { queryKey: getListDesignerTasksQueryKey(params) } });
  const visible = useMemo(() => (tasks.data || []).filter(task => {
    if (lifecycle === 'paused' && task.taskStatus !== 'paused') return false;
    if (lifecycle === 'not_paused' && task.taskStatus === 'paused') return false;
    if (priority && task.assignmentPriority !== priority) return false;
    if (due) {
      if (!task.assignmentDueDate) return due === 'unscheduled';
      const date = new Date(`${task.assignmentDueDate.slice(0, 10)}T23:59:59`);
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const soon = new Date(today); soon.setDate(soon.getDate() + 3); soon.setHours(23, 59, 59, 999);
      if (due === 'overdue' && date >= today) return false;
      if (due === 'soon' && (date < today || date > soon)) return false;
      if (due === 'scheduled' && date < today) return false;
    }
    return true;
  }), [tasks.data, lifecycle, priority, due]);
  const pausedCount = (tasks.data || []).filter(task => task.taskStatus === 'paused').length;

  return <div dir="rtl" className="designer-tasks-page">
    <div className="page-heading">
      <div><span className="designer-eyebrow">مساحة التصميم / قائمة العمل</span><h1>مهامي التصميمية</h1><p>المنتجات المسندة إليك.</p></div>
      <div className="inline">
        <div className="designer-task-count"><ClipboardCheck size={18} /><span>{visible.length} مهمة ظاهرة</span>{pausedCount > 0 && <span className="paused-task-count"><PauseCircle size={14} />{pausedCount} متوقفة</span>}</div>
        <Link href="/designer-tasks/archive" className="btn btn-outline">أرشيف المهام المنجزة</Link>
      </div>
    </div>
    <div className="designer-task-filterbar">
      <div className="designer-task-search"><Search size={18} aria-hidden="true" /><input className="input" placeholder="رقم الطلب أو العميل" value={search} onChange={event => setSearch(event.target.value)} aria-label="البحث برقم الطلب أو اسم العميل" data-testid="input-search-designer-tasks" /></div>
      <select className="select" value={status} onChange={event => setStatus(event.target.value)} aria-label="تصفية حسب حالة التصميم" data-testid="select-designer-task-status"><option value="">كل حالات التصميم</option>{designerDesignStatusKeys.map(value => <option key={value} value={value}>{designStatusLabels[value]}</option>)}</select>
      <select className="select" value={lifecycle} onChange={event => setLifecycle(event.target.value as typeof lifecycle)} aria-label="تصفية حسب حالة المهمة" data-testid="select-task-lifecycle-filter"><option value="all">كل المهام</option><option value="paused">المهام المتوقفة مؤقتاً</option><option value="not_paused">المهام غير المتوقفة</option></select>
      <select className="select" value={priority} onChange={event => setPriority(event.target.value)} aria-label="تصفية حسب الأولوية" data-testid="select-designer-task-priority"><option value="">كل الأولويات</option><option value="urgent">عاجلة</option><option value="high">عالية</option><option value="normal">عادية</option><option value="low">منخفضة</option></select>
      <select className="select" value={due} onChange={event => setDue(event.target.value)} aria-label="تصفية حسب موعد الإنجاز" data-testid="select-designer-task-due"><option value="">كل المواعيد</option><option value="overdue">متأخرة</option><option value="soon">خلال 3 أيام</option><option value="scheduled">قادمة</option><option value="unscheduled">دون موعد</option></select>
    </div>
    <div className="designer-list-caption"><span>قائمة المهام</span><span>{visible.length} من {(tasks.data || []).length}</span></div>
    {tasks.isLoading ? <div className="designer-table-skeleton" aria-label="جارٍ تحميل المهام">{[0,1,2,3].map(row => <div className="designer-skeleton-row" key={row}><i/><i/><i/><i/></div>)}</div>
      : tasks.isError ? <section className="panel designer-task-empty" role="alert"><ClipboardCheck size={25}/><h3>تعذّر تحميل المهام</h3><p>تحقق من الاتصال ثم أعد المحاولة.</p><button className="btn btn-outline" onClick={() => void tasks.refetch()}>إعادة المحاولة</button></section>
      : !visible.length ? <section className="panel designer-task-empty"><ClipboardCheck size={25}/><h3>{search || status || lifecycle !== 'all' || priority || due ? 'لا توجد مهام مطابقة' : 'لا توجد مهام تصميم مسندة'}</h3><p>ستظهر هنا المنتجات التي تم إسناد تصميمها إليك.</p></section>
      : <>
        <div className="designer-task-mobile-list" aria-label="قائمة المهام على الهاتف">
          {visible.map(task => <article className={`designer-task-mobile-card${task.taskStatus === 'paused' ? ' is-paused' : ''}`} key={task.itemId} data-testid={`card-designer-task-${task.itemId}`}>
            <div className="designer-task-mobile-head">
              <div className="designer-task-mobile-order-group">
                <Link className="designer-task-mobile-order" href={`/designer-tasks/${task.itemId}`} data-testid={`mobile-link-task-details-${task.itemId}`}>
                  {task.orderNumber}<ArrowLeft size={14} aria-hidden="true"/>
                </Link>
                <span className="designer-task-mobile-customer">{task.customerName}</span>
              </div>
              {task.taskStatus === 'paused' && <span className="paused-task-badge"><PauseCircle size={13}/>متوقفة مؤقتاً</span>}
            </div>
            <div className="designer-task-mobile-product">
              <strong>{task.productName}</strong>
              <small>{task.designType === 'new_design' ? 'تصميم جديد' : task.designType === 'modification' ? 'تعديل تصميم' : task.designType === 'ready_to_print' ? 'جاهز للطباعة' : task.designRequired ? 'تصميم مطلوب' : 'لا يتطلب تصميماً'}</small>
            </div>
            <dl className="designer-task-mobile-meta">
              <div>
                <dt>الفرع والكمية</dt>
                <dd><strong>{task.branchName}</strong><span>{task.quantity} {task.unit || 'قطعة'}</span></dd>
              </div>
              <div>
                <dt>حالة التصميم</dt>
                <dd><span className={`badge ${task.taskStatus === 'paused' ? 'badge-warn' : ''}`}>{displayStageStatus(designStatusLabels, task.designStatus)}</span></dd>
              </div>
              <div>
                <dt>الأولوية</dt>
                <dd><span className={`task-priority task-priority-${task.assignmentPriority}`}>{priorities[task.assignmentPriority] || task.assignmentPriority}</span></dd>
              </div>
              <div>
                <dt>الموعد المطلوب</dt>
                <dd>{task.assignmentDueDate ? new Intl.DateTimeFormat('ar', { dateStyle: 'medium' }).format(new Date(task.assignmentDueDate)) : <span className="muted-cell">دون موعد</span>}</dd>
              </div>
            </dl>
            <Link className="designer-task-mobile-details" href={`/designer-tasks/${task.itemId}`} aria-label={`فتح تفاصيل مهمة ${task.orderNumber}`} data-testid={`mobile-task-details-action-${task.itemId}`}>
              التفاصيل<ArrowLeft size={15} aria-hidden="true"/>
            </Link>
          </article>)}
        </div>
        <div className="designer-table-frame"><table className="designer-tasks-table">
        <thead><tr><th>الطلب / العميل</th><th>المنتج</th><th>الفرع والكمية</th><th>الموعد</th><th>الأولوية</th><th>حالة التصميم</th><th><span className="sr-only">التفاصيل</span></th></tr></thead>
        <tbody>{visible.map(task => <tr key={task.itemId} className={task.taskStatus === 'paused' ? 'is-paused' : ''} data-testid={`row-designer-task-${task.itemId}`}>
          <td><Link className="designer-table-order" href={`/designer-tasks/${task.itemId}`} data-testid={`link-task-details-${task.itemId}`}>{task.orderNumber}<ArrowLeft size={14}/></Link><span className="designer-table-customer">{task.customerName}</span>{task.taskStatus === 'paused' && <span className="paused-task-badge"><PauseCircle size={13}/>متوقفة مؤقتاً</span>}</td>
          <td><strong className="designer-table-product">{task.productName}</strong><small>{task.designType === 'new_design' ? 'تصميم جديد' : task.designType === 'modification' ? 'تعديل تصميم' : task.designType === 'ready_to_print' ? 'جاهز للطباعة' : task.designRequired ? 'تصميم مطلوب' : 'لا يتطلب تصميماً'}</small></td>
          <td><strong>{task.branchName}</strong><small>{task.quantity} {task.unit || 'قطعة'}</small></td>
          <td>{task.assignmentDueDate ? new Intl.DateTimeFormat('ar', { dateStyle: 'medium' }).format(new Date(task.assignmentDueDate)) : <span className="muted-cell">دون موعد</span>}</td>
          <td><span className={`task-priority task-priority-${task.assignmentPriority}`}>{priorities[task.assignmentPriority] || task.assignmentPriority}</span></td>
          <td><span className={`badge ${task.taskStatus === 'paused' ? 'badge-warn' : ''}`}>{displayStageStatus(designStatusLabels, task.designStatus)}</span></td>
          <td><Link className="designer-open-link" href={`/designer-tasks/${task.itemId}`} aria-label={`فتح مهمة ${task.orderNumber}`}>التفاصيل<ArrowLeft size={15}/></Link></td>
        </tr>)}</tbody>
        </table></div>
      </>}
  </div>;
}
