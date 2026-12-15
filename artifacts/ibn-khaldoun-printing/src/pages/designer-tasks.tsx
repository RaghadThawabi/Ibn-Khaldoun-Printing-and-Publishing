import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ClipboardCheck, Search } from 'lucide-react';
import { Link } from 'wouter';
import {
  getGetDashboardSummaryQueryKey,
  getGetOrderQueryKey,
  getListDesignerTasksQueryKey,
  getListOrderActivityQueryKey,
  getListDesignerTaskEventsQueryKey,
  useListDesignerTaskEvents,
  getListOrdersQueryKey,
  getGetMyAppProfileQueryKey,
  useGetMyAppProfile,
  useEnsureDesignerTask,
  useTransitionDesignerTask,
  useListDesignerTasks,
  useUpdateOrderItem,
} from '@workspace/api-client-react';
import { designStatusLabels, displayStageStatus, selectableDesignStatusKeys } from '@/lib/status-labels';
import { DesignerWorkflowPanel } from '@/components/designer-workflow-panel';

const statusOptions = [...selectableDesignStatusKeys];
const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'تعذّر تحديث الحالة. حاول مرة أخرى.';

const taskStatusNames: Record<string, string> = {
  newly_assigned: 'مُسندة حديثاً',
  in_design: 'قيد التصميم',
  waiting_for_customer_approval: 'بانتظار موافقة العميل',
  requires_revisions: 'تتطلب تعديلات',
  paused: 'متوقفة مؤقتاً',
  completed: 'مكتملة',
  cancelled: 'ملغاة',
};

function TaskLifecycleControls({
  task,
  itemId,
  refresh,
}: {
  task: { taskId: number | null; taskStatus: string | null; pausedFromStatus: string | null };
  itemId: number;
  refresh: () => Promise<void>;
}) {
  const ensure = useEnsureDesignerTask();
  const transition = useTransitionDesignerTask();
  const events = useListDesignerTaskEvents(task.taskId || 0, {
    query: { queryKey: getListDesignerTaskEventsQueryKey(task.taskId || 0), enabled: Boolean(task.taskId) },
  });
  const [target, setTarget] = useState('');
  const [reason, setReason] = useState('');
  const [interruptionSourceNote, setInterruptionSourceNote] = useState('');
  const [pauseFormOpen, setPauseFormOpen] = useState(false);
  const [error, setError] = useState('');
  const status = task.taskStatus;
  const terminal = status === 'completed' || status === 'cancelled';
  const options = terminal || status === 'paused' || !status
    ? []
    : [
        ...(status === 'newly_assigned' ? ['in_design'] : []),
        ...(status === 'in_design' ? ['waiting_for_customer_approval', 'requires_revisions', 'completed'] : []),
        ...(status === 'waiting_for_customer_approval' ? ['in_design', 'requires_revisions', 'completed'] : []),
        ...(status === 'requires_revisions' ? ['in_design'] : []),
        'cancelled',
      ];
  const transitionTask = async (nextStatus: string, transitionReason?: string, sourceNote?: string) => {
    if (!task.taskId) return;
    setError('');
    try {
      await transition.mutateAsync({
        taskId: task.taskId,
        data: {
          status: nextStatus as never,
          ...(transitionReason?.trim() ? { reason: transitionReason.trim() } : {}),
          ...(nextStatus === 'paused' && sourceNote?.trim() ? { interruptionSourceNote: sourceNote.trim() } : {}),
        },
      });
      setTarget('');
      setReason('');
      setInterruptionSourceNote('');
      setPauseFormOpen(false);
      await refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const save = async () => {
    setError('');
    try {
      if (!task.taskId) {
        await ensure.mutateAsync({ itemId });
        await refresh();
      } else if (target) {
        await transitionTask(target, reason);
      }
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return <div className="designer-task-lifecycle">
    <div className="inline" style={{ justifyContent: 'space-between' }}>
      <strong>حالة المهمة</strong>
      <span className="badge">{status ? taskStatusNames[status] || status : 'لم يُنشأ سجل بعد'}</span>
    </div>
    {!task.taskId
      ? <button type="button" className="btn btn-outline" data-testid={`button-create-task-${itemId}`} disabled={ensure.isPending} onClick={() => void save()}>{ensure.isPending ? 'جارٍ إعداد المهمة...' : 'بدء سجل المهمة'}</button>
      : status === 'paused'
        ? <button type="button" className="btn btn-primary" data-testid={`button-resume-task-${task.taskId}`} disabled={!task.pausedFromStatus || transition.isPending} onClick={() => task.pausedFromStatus && void transitionTask(task.pausedFromStatus)}>
            {transition.isPending ? 'جارٍ الاستئناف...' : 'استئناف المهمة'}
          </button>
        : <>
            {options.length > 0 && <div className="workflow-transition-controls">
              <select className="select" aria-label="حالة المهمة الجديدة" value={target} onChange={(event) => setTarget(event.target.value)} data-testid={`select-task-next-status-${task.taskId}`}>
                <option value="">تحديث حالة المهمة</option>
                {options.map((value) => <option key={value} value={value}>{taskStatusNames[value] || value}</option>)}
              </select>
              {target === 'cancelled' && <input className="input" aria-label="سبب إلغاء المهمة" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="سبب الإلغاء مطلوب" data-testid={`input-task-cancel-reason-${task.taskId}`} />}
              <button type="button" className="btn btn-outline" data-testid={`button-save-task-status-${task.taskId}`} disabled={!target || (target === 'cancelled' && !reason.trim()) || transition.isPending} onClick={() => void save()}>
                {transition.isPending ? 'جارٍ الحفظ...' : 'تحديث الحالة'}
              </button>
            </div>}
            {!terminal && status && <div className="pause-task-control">
              {!pauseFormOpen
                ? <button type="button" className="btn btn-outline" data-testid={`button-pause-task-${task.taskId}`} onClick={() => setPauseFormOpen(true)}>إيقاف المهمة مؤقتاً</button>
                : <div className="pause-task-form">
                    <label htmlFor={`pause-task-reason-${task.taskId}`}>سبب الإيقاف المؤقت</label>
                    <input id={`pause-task-reason-${task.taskId}`} className="input" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="اكتب سبب الإيقاف (مثال: طلب عاجل من المدير)" maxLength={1000} data-testid={`input-pause-task-reason-${task.taskId}`} />
                    <label htmlFor={`pause-task-source-${task.taskId}`} style={{ marginTop: 6 }}>مصدر المقاطعة / المدير الطالب (اختياري)</label>
                    <input id={`pause-task-source-${task.taskId}`} className="input" value={interruptionSourceNote} onChange={(event) => setInterruptionSourceNote(event.target.value)} placeholder="مثال: المدير أحمد - طلب عميل عاجل" maxLength={300} data-testid={`input-pause-task-source-${task.taskId}`} />
                    <div className="inline">
                      <button type="button" className="btn btn-primary" data-testid={`button-confirm-pause-task-${task.taskId}`} disabled={!reason.trim() || transition.isPending} onClick={() => void transitionTask('paused', reason, interruptionSourceNote)}>
                        {transition.isPending ? 'جارٍ الإيقاف...' : 'تأكيد الإيقاف'}
                      </button>
                      <button type="button" className="btn btn-quiet" data-testid={`button-cancel-pause-task-${task.taskId}`} onClick={() => { setPauseFormOpen(false); setReason(''); setInterruptionSourceNote(''); }}>إلغاء</button>
                    </div>
                  </div>}
            </div>}
          </>}
    {events.data?.length ? <details className="task-event-history">
      <summary>سجل الإيقاف والاستئناف والحالة</summary>
      {events.data.map((event) => <div className="task-event-row" key={event.id}>
        <span>{event.previousStatus || '—'} ← {event.nextStatus || '—'} · {event.action}</span>
        <small>{new Intl.DateTimeFormat('ar', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(event.occurredAt))} · بواسطة {event.actorUserId}{event.reason ? ` · السبب: ${event.reason}` : ''}{event.interruptionSourceNote ? ` · مصدر المقاطعة: ${event.interruptionSourceNote}` : ''}</small>
      </div>)}
    </details> : null}
    {error && <p role="alert" className="designer-task-feedback error">{error}</p>}
  </div>;
}

export default function DesignerTasksPage() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [lifecycleFilter, setLifecycleFilter] = useState<'all' | 'paused' | 'not_paused'>('all');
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
  const profile = useGetMyAppProfile({ query: { queryKey: getGetMyAppProfileQueryKey() } });
  const visibleTasks = useMemo(() => (tasks.data || []).filter(task => {
    if (lifecycleFilter === 'paused' && task.taskStatus !== 'paused') return false;
    if (lifecycleFilter === 'not_paused' && task.taskStatus === 'paused') return false;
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
  }), [tasks.data, lifecycleFilter, priority, dueFilter]);
  const pausedTaskCount = (tasks.data || []).filter(task => task.taskStatus === 'paused').length;
  useEffect(() => {
    const requestedItemId = Number(new URLSearchParams(window.location.search).get('itemId'));
    if (!Number.isInteger(requestedItemId) || requestedItemId <= 0 || !tasks.data) return;
    const targetCard = document.getElementById(`designer-task-${requestedItemId}`);
    targetCard?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    targetCard?.focus({ preventScroll: true });
  }, [tasks.data]);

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
      <div className="inline" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div className="designer-task-count" data-testid="text-designer-task-count">
          <ClipboardCheck size={19} />
          <span>{visibleTasks.length} مهمة</span>
          {pausedTaskCount > 0 && <span className="paused-task-count" data-testid="text-paused-task-count">{pausedTaskCount} متوقفة</span>}
        </div>
        <Link href="/designer-tasks/archive" className="btn btn-outline" data-testid="link-designer-tasks-archive">
          أرشيف المهام المنجزة
        </Link>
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
      <select className="select designer-task-status-filter" value={lifecycleFilter}
        onChange={event => setLifecycleFilter(event.target.value as typeof lifecycleFilter)}
        data-testid="select-task-lifecycle-filter" aria-label="تصفية حسب حالة المهمة">
        <option value="all">كل المهام</option>
        <option value="paused">المهام المتوقفة مؤقتاً</option>
        <option value="not_paused">المهام غير المتوقفة</option>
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
      <h3>{search || status || priority || dueFilter || lifecycleFilter !== 'all' ? 'لا توجد مهام مطابقة' : 'لا توجد مهام تصميم مسندة'}</h3>
      <p>{lifecycleFilter === 'paused' ? 'لا توجد مهام متوقفة مؤقتاً حالياً.' : lifecycleFilter !== 'all' ? 'لا توجد مهام مطابقة لهذا المرشح.' : search || status || priority || dueFilter ? 'جرّب تغيير البحث أو حالة التصميم أو الأولوية أو الموعد.' : 'ستظهر هنا المنتجات التي تم إسناد تصميمها إليك.'}</p>
    </section> : <div className="designer-task-list">
      {visibleTasks.map(task => <article id={`designer-task-${task.itemId}`} tabIndex={-1} className="designer-task-card" key={task.itemId} data-testid={`card-designer-task-${task.itemId}`}>
        <div className="designer-task-card-head">
          <div>
            <div className="designer-task-order-label">الطلب</div>
            <span className="designer-task-order" data-testid={`text-task-order-${task.itemId}`}>
              {task.orderNumber}
            </span>
          </div>
          <div className="inline">
            {task.taskStatus === 'paused' && <span className="paused-task-badge" data-testid={`status-lifecycle-task-${task.itemId}`}>المهمة متوقفة مؤقتاً</span>}
            <span className="badge" data-testid={`status-task-${task.itemId}`}>{displayStageStatus(designStatusLabels, task.designStatus)}</span>
          </div>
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
            {statusOptions.map(value => (
              <option
                key={value}
                value={value}
                disabled={
                  (value === 'approved' && task.designStatus !== 'approved') ||
                  (value === 'under_review' && task.designStatus !== 'under_review')
                }
              >
                {designStatusLabels[value]}
                {value === 'approved'
                  ? ' (بقرار الإدارة فقط)'
                  : value === 'under_review' && task.designStatus !== 'under_review'
                    ? ' (بعد موافقة العميل من قسم النسخ)'
                    : ''}
              </option>
            ))}
          </select>
        </div>
        <TaskLifecycleControls
          task={{ taskId: task.taskId, taskStatus: task.taskStatus, pausedFromStatus: task.pausedFromStatus }}
          itemId={task.itemId}
          refresh={async () => {
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: getListDesignerTasksQueryKey(params) }),
              queryClient.invalidateQueries({ queryKey: getGetOrderQueryKey(task.orderId) }),
            ]);
          }}
        />
        <DesignerWorkflowPanel
          orderId={task.orderId}
          itemId={task.itemId}
          productName={task.productName}
          designType={task.designType}
          designStatus={task.designStatus}
          designerUserId={profile.data?.user?.id || null}
          currentUserId={profile.data?.user?.id || ''}
          role="designer"
        />
        {feedback?.itemId === task.itemId && <p className={`designer-task-feedback ${feedback.kind}`} role={feedback.kind === 'error' ? 'alert' : 'status'} data-testid={`feedback-task-${task.itemId}`}>
          {updateItem.isPending ? 'جارٍ حفظ الحالة...' : feedback.text}
        </p>}
      </article>)}
    </div>}
  </div>;
}
