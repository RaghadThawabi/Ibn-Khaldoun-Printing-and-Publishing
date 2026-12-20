import { useEffect, useState } from 'react';
import { Link, useParams } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLine, ArrowRight, Clipboard, LoaderCircle, PauseCircle, Play, RotateCcw } from 'lucide-react';
import {
  getGetDashboardSummaryQueryKey, getGetMyAppProfileQueryKey, getGetOrderQueryKey, getGetPrivateStorageObjectQueryKey,
  getListDesignerTaskEventsQueryKey, getListDesignerTasksQueryKey, getListOrderActivityQueryKey, getListOrdersQueryKey,
  useEnsureDesignerTask, useGetMyAppProfile, useGetPrivateStorageObject, useListDesignerTaskEvents,
  useListDesignerTasks, useTransitionDesignerTask, useUpdateOrderItem,
} from '@workspace/api-client-react';
import { designStatusLabels, designerDesignStatusKeys, designerTaskActionLabels, designerTaskStatusLabels, displayStageStatus, orderSourceLabels } from '@/lib/status-labels';
import { DesignerWorkflowPanel } from '@/components/designer-workflow-panel';
import { prepressFetch } from '@/lib/prepress-api';

type ArchivedDesignerTask = {
  itemId: number;
  orderId: number;
  orderNumber: string;
  customerName: string;
  customerPhone: string | null;
  branchId: number;
  branchName: string;
  orderSource: string | null;
  orderSourceDetails: string | null;
  productName: string;
  quantity: number;
  unit: string | null;
  designStatus: string;
  designRequired: boolean;
  designType: string | null;
  designBrief: string | null;
  customerRequirements: string | null;
  designInternalNotes: string | null;
  assignmentPriority: string;
  assignmentDueDate: string | null;
  assignmentNotes: string | null;
  designerUserId: string | null;
  designerName: string;
  completedAt: string;
  taskId: number | null;
  taskStatus: string | null;
  pausedFromStatus: string | null;
  referenceFiles: Array<{ id: number; fileName: string; objectPath: string; contentType: string; fileSize: number; itemId: number | null; uploadedBy: string; createdAt: string }>;
};

const humanPriority: Record<string, string> = { urgent: 'عاجلة', high: 'عالية', normal: 'عادية', low: 'منخفضة' };
const errorText = (error: unknown) => error instanceof Error ? error.message : 'تعذّر حفظ التغيير. حاول مرة أخرى.';
const formatDate = (value: string) => new Intl.DateTimeFormat('ar', { dateStyle: 'medium' }).format(new Date(value));
const formatDateTime = (value: string) => new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));

function DetailValue({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="designer-detail-value"><span>{label}</span><strong>{children || 'غير محدد'}</strong></div>;
}

function PrivateReferenceDownload({ file }: { file: { id: number; fileName: string; objectPath: string } }) {
  const [requested, setRequested] = useState(false);
  const key = file.objectPath.replace(/^\/objects\//, '');
  const download = useGetPrivateStorageObject(key, { query: { enabled: requested, queryKey: getGetPrivateStorageObjectQueryKey(key) } });
  useEffect(() => {
    if (!requested || !download.data) return;
    const url = URL.createObjectURL(download.data);
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = file.fileName; anchor.click();
    URL.revokeObjectURL(url); setRequested(false);
  }, [requested, download.data, file.fileName]);
  useEffect(() => { if (requested && download.isError) setRequested(false); }, [requested, download.isError]);
  return <button className="btn btn-outline" type="button" onClick={() => setRequested(true)} disabled={download.isLoading || requested} data-testid={`button-reference-file-${file.id}`}>
    {download.isLoading ? <LoaderCircle size={16}/> : <ArrowDownToLine size={16}/>}<span>{download.isError ? `تعذّر التنزيل · ${file.fileName}` : file.fileName}</span>
  </button>;
}

export default function DesignerTaskDetailsPage() {
  const params = useParams<{ itemId: string }>();
  const itemId = Number(params.itemId);
  const validId = Number.isInteger(itemId) && itemId > 0;
  const profile = useGetMyAppProfile({ query: { queryKey: getGetMyAppProfileQueryKey() } });
  const tasks = useListDesignerTasks(undefined, { query: { queryKey: getListDesignerTasksQueryKey(), enabled: validId && profile.data?.state === 'active' && profile.data.user?.role === 'designer' } });
  const activeTask = tasks.data?.find(item => item.itemId === itemId);
  const archivedTaskQuery = useQuery({
    queryKey: ['designer-task-archive-item', itemId],
    queryFn: async () => (await prepressFetch<ArchivedDesignerTask[]>('/designer-tasks/archive')).find(item => item.itemId === itemId) ?? null,
    enabled: validId && profile.data?.state === 'active' && profile.data.user?.role === 'designer' && tasks.isSuccess && !activeTask,
  });
  const task = activeTask ?? archivedTaskQuery.data ?? undefined;
  const isArchived = Boolean(!activeTask && archivedTaskQuery.data);
  const qc = useQueryClient();
  const [copied, setCopied] = useState(false);
  const [statusFeedback, setStatusFeedback] = useState('');
  const [reason, setReason] = useState('');
  const [sourceNote, setSourceNote] = useState('');
  const [pauseOpen, setPauseOpen] = useState(false);
  const [lifecycleError, setLifecycleError] = useState('');
  const ensure = useEnsureDesignerTask();
  const transition = useTransitionDesignerTask();
  const update = useUpdateOrderItem();
  const events = useListDesignerTaskEvents(task?.taskId || 0, { query: { queryKey: getListDesignerTaskEventsQueryKey(task?.taskId || 0), enabled: Boolean(task?.taskId) } });

  if (profile.isLoading || tasks.isLoading || (tasks.isSuccess && !activeTask && archivedTaskQuery.isLoading)) return <main dir="rtl" className="designer-detail-loading"><div className="designer-detail-skeleton"/><div className="designer-detail-skeleton"/></main>;
  if (profile.isError || profile.data?.state !== 'active') return <section className="panel designer-detail-empty" role="alert"><h2>تعذّر التحقق من صلاحية الوصول</h2><p>سجّل الدخول بحساب نشط لعرض هذه المهمة.</p><Link className="btn btn-outline" href="/designer-tasks">العودة إلى مهامي</Link></section>;
  if (profile.data.user?.role !== 'designer') return <section className="panel designer-detail-empty"><h2>هذه الصفحة مخصصة للمصممين</h2><p>يمكن للمصمم عرض تفاصيل المهام المسندة إليه فقط.</p><Link className="btn btn-outline" href="/dashboard">العودة للرئيسية</Link></section>;
  if (!validId) return <section className="panel designer-detail-empty"><h2>رابط المهمة غير صالح</h2><Link className="btn btn-outline" href="/designer-tasks">العودة إلى مهامي</Link></section>;
  if (tasks.isError) return <section className="panel designer-detail-empty" role="alert"><h2>تعذّر تحميل تفاصيل المهمة</h2><p>تحقق من الاتصال ثم أعد المحاولة.</p><button className="btn btn-outline" onClick={() => void tasks.refetch()}>إعادة المحاولة</button></section>;
  if (archivedTaskQuery.isError && !activeTask) return <section className="panel designer-detail-empty" role="alert"><h2>تعذّر تحميل الأرشيف</h2><p>تحقق من الاتصال ثم أعد المحاولة.</p><button className="btn btn-outline" onClick={() => void archivedTaskQuery.refetch()}>إعادة المحاولة</button></section>;
  if (!task) return <section className="panel designer-detail-empty"><span className="detail-overline">مهمة غير متاحة</span><h2>لم نعثر على هذه المهمة ضمن مهامك المسندة</h2><p>قد تكون أُلغيت أو أُعيد إسنادها أو لم تعد متاحة لحسابك.</p><Link className="btn btn-primary" href="/designer-tasks">العودة إلى مهامي</Link></section>;

  const phoneCopy = async () => {
    if (!task.customerPhone) return;
    try { await navigator.clipboard.writeText(task.customerPhone); setCopied(true); window.setTimeout(() => setCopied(false), 1600); }
    catch { setCopied(false); }
  };
  const refresh = async () => Promise.all([
    qc.invalidateQueries({ queryKey: getListDesignerTasksQueryKey() }),
    qc.invalidateQueries({ queryKey: getGetOrderQueryKey(task.orderId) }),
    qc.invalidateQueries({ queryKey: getListDesignerTaskEventsQueryKey(task.taskId || 0) }),
  ]).then(() => undefined);
  const moveTask = async (nextStatus: string, transitionReason?: string) => {
    setLifecycleError('');
    try {
      let taskId = task.taskId;
      if (!taskId) taskId = (await ensure.mutateAsync({ itemId })).id;
      await transition.mutateAsync({ taskId, data: { status: nextStatus as never, ...(transitionReason?.trim() ? { reason: transitionReason.trim() } : {}), ...(nextStatus === 'paused' && sourceNote.trim() ? { interruptionSourceNote: sourceNote.trim() } : {}) } });
      setReason(''); setSourceNote(''); setPauseOpen(false); await refresh();
    } catch (error) { setLifecycleError(errorText(error)); }
  };
  const changeDesignStatus = async (next: string) => {
    setStatusFeedback('جارٍ حفظ الحالة...');
    try {
      await update.mutateAsync({ itemId, data: { designStatus: next as never } });
      await Promise.all([
        qc.invalidateQueries({ queryKey: getListDesignerTasksQueryKey() }),
        qc.invalidateQueries({ queryKey: getGetOrderQueryKey(task.orderId) }),
        qc.invalidateQueries({ queryKey: getListOrderActivityQueryKey(task.orderId) }),
        qc.invalidateQueries({ queryKey: getListOrdersQueryKey() }),
        qc.invalidateQueries({ queryKey: getGetDashboardSummaryQueryKey() }),
      ]);
      setStatusFeedback('تم تحديث حالة التصميم.');
    } catch (error) { setStatusFeedback(errorText(error)); }
  };
  const isPaused = task.taskStatus === 'paused';
  const terminal = task.taskStatus === 'completed' || task.taskStatus === 'cancelled';
  const designKind = task.designType === 'new_design' ? 'تصميم جديد' : task.designType === 'modification' ? 'تعديل تصميم' : task.designType === 'ready_to_print' ? 'جاهز للطباعة' : task.designRequired ? 'تصميم مطلوب · النوع غير محدد' : 'لا يتطلب تصميماً';

  return <main dir="rtl" className="designer-task-detail-page">
    <div className="detail-breadcrumb"><Link href={isArchived ? "/designer-tasks/archive" : "/designer-tasks"}>{isArchived ? "أرشيف المهام المنجزة" : "مهامي التصميمية"}</Link><span>/</span><span>{task.orderNumber}</span></div>
    <header className="designer-detail-hero">
      <div className="designer-detail-hero-copy"><span className="detail-overline">{isArchived ? "مهمة تصميم منجزة" : "تفاصيل مهمة التصميم"}</span><div className="detail-title-line"><h1>{task.productName}</h1>{isPaused && <span className="paused-task-badge"><PauseCircle size={15}/>المهمة متوقفة مؤقتاً</span>}{isArchived && <span className="badge">تمت الموافقة</span>}</div>
        <div className="detail-subline"><span className="detail-order-number" dir="ltr">{task.orderNumber}</span><span>{task.customerName}</span><span>{task.branchName}</span><span>حالة المهمة: {isArchived ? "مكتملة بعد الاعتماد" : task.taskStatus ? displayStageStatus(designerTaskStatusLabels, task.taskStatus) : "غير محددة"}</span></div></div>
      <div className="designer-detail-status"><span>حالة التصميم</span><strong>{displayStageStatus(designStatusLabels, task.designStatus)}</strong></div>
    </header>
    {isPaused && <aside className="task-paused-callout"><PauseCircle size={18}/><div><strong>هذه المهمة متوقفة مؤقتاً</strong><span>يمكنك استئنافها للمتابعة من الحالة السابقة.</span></div><span className="paused-from-label">{task.pausedFromStatus ? displayStageStatus(designerTaskStatusLabels, task.pausedFromStatus) : 'الحالة السابقة غير متاحة'}</span></aside>}
    <div className="designer-detail-grid">
      <section className="panel designer-detail-section detail-customer-section"><div className="detail-section-heading"><span className="detail-section-index">01</span><div><h2>الطلب والعميل</h2><p>بيانات التواصل والسياق الذي وصل منه الطلب.</p></div></div>
        <div className="designer-detail-values">
          <DetailValue label="رقم الطلب"><span dir="ltr">{task.orderNumber}</span></DetailValue><DetailValue label="اسم العميل">{task.customerName}</DetailValue>
          <div className="designer-detail-value"><span>رقم التواصل</span>{task.customerPhone ? <div className="detail-phone-actions"><a dir="ltr" href={`tel:${task.customerPhone}`}>{task.customerPhone}</a><button type="button" className="btn btn-quiet" onClick={() => void phoneCopy()} aria-label="نسخ رقم التواصل"><Clipboard size={14}/>{copied ? 'تم النسخ' : 'نسخ'}</button></div> : <strong>غير متوفر</strong>}</div>
          <DetailValue label="مصدر الطلب">{task.orderSource ? displayStageStatus(orderSourceLabels, task.orderSource) : 'غير محدد'}</DetailValue>
          <DetailValue label="تفاصيل التواصل">{task.orderSourceDetails || 'لا توجد تفاصيل إضافية'}</DetailValue>
          <DetailValue label="الفرع">{task.branchName}</DetailValue>
        </div>
      </section>
      <section className="panel designer-detail-section detail-product-section"><div className="detail-section-heading"><span className="detail-section-index">02</span><div><h2>مواصفات المنتج</h2><p>الكمية والمتطلبات المسجلة لهذا المنتج.</p></div></div>
        <div className="designer-detail-values detail-product-values">
          <DetailValue label="المنتج">{task.productName}</DetailValue><DetailValue label="الكمية">{task.quantity} {task.unit || 'قطعة'}</DetailValue>
          <DetailValue label="نوع التصميم">{designKind}</DetailValue><DetailValue label="الأولوية"><span className={`task-priority task-priority-${task.assignmentPriority}`}>{humanPriority[task.assignmentPriority] || task.assignmentPriority}</span></DetailValue>
          <DetailValue label="موعد الإنجاز">{task.assignmentDueDate ? formatDate(task.assignmentDueDate) : 'دون موعد'}</DetailValue>
        </div>
        <div className="designer-brief-block"><span>ملخص التصميم والتعليمات</span><p>{task.designBrief || 'لم يضف ملخص للتصميم.'}</p></div>
        <div className="designer-brief-block"><span>متطلبات العميل</span><p>{task.customerRequirements || 'لا توجد متطلبات إضافية مسجلة.'}</p></div>
        {task.designInternalNotes && <div className="designer-brief-block is-internal"><span>ملاحظات داخلية للتصميم</span><p>{task.designInternalNotes}</p></div>}
        {task.assignmentNotes && <div className="designer-brief-block"><span>ملاحظات الإسناد</span><p>{task.assignmentNotes}</p></div>}
      </section>
      <section className="panel designer-detail-section detail-files-section"><div className="detail-section-heading"><span className="detail-section-index">03</span><div><h2>الملفات المرجعية الأصلية</h2><p>ملفات العميل الأصلية منفصلة عن النسخ التي ستُرفع أثناء العمل.</p></div></div>
         {task.referenceFiles.length ? <div className="detail-file-list">{task.referenceFiles.map(file => <div className="detail-file-row" key={file.id}><div><strong>{file.fileName}</strong><small>{file.contentType || 'ملف مرفق'} · {Math.max(1, Math.ceil(file.fileSize / 1024))} كيلوبايت · {formatDate(file.createdAt)}</small></div><PrivateReferenceDownload file={file}/></div>)}
        </div> : <div className="detail-empty-inline">لا توجد ملفات مرجعية أصلية مرفقة بهذا المنتج.</div>}
      </section>
       <section className="panel designer-detail-section detail-controls-section"><div className="detail-section-heading"><span className="detail-section-index">04</span><div><h2>{isArchived ? "حالة المهمة" : "متابعة المهمة"}</h2><p>{isArchived ? "هذه المهمة معتمدة ومحفوظة في الأرشيف." : "تحديث حالة التصميم أو إيقاف العمل واستئنافه."}</p></div></div>
         {!isArchived && <div className="designer-status-control"><label htmlFor={`detail-design-status-${itemId}`}>حالة التصميم</label><select id={`detail-design-status-${itemId}`} className="select" value={designerDesignStatusKeys.includes(task.designStatus as never) ? task.designStatus : 'in_progress'} disabled={update.isPending} onChange={event => void changeDesignStatus(event.target.value)} data-testid={`select-task-design-status-${itemId}`}>{designerDesignStatusKeys.map(value => <option key={value} value={value} disabled={value === 'under_review'}>{designStatusLabels[value]}</option>)}</select></div>}
         {!isArchived && <div className="detail-lifecycle-actions">{isPaused ? <button className="btn btn-primary" type="button" disabled={!task.pausedFromStatus || transition.isPending} onClick={() => task.pausedFromStatus && void moveTask(task.pausedFromStatus)} data-testid={`button-resume-task-${task.taskId}`}><Play size={16}/>{transition.isPending ? 'جارٍ الاستئناف...' : 'استئناف المهمة'}</button>
          : !terminal && (!pauseOpen ? <button className="btn btn-outline" type="button" onClick={() => setPauseOpen(true)} data-testid={`button-pause-task-${task.taskId ?? itemId}`}><PauseCircle size={16}/>إيقاف المهمة مؤقتاً</button>
           : <div className="pause-task-form"><label htmlFor={`detail-pause-reason-${itemId}`}>سبب الإيقاف المؤقت <em>مطلوب</em></label><input id={`detail-pause-reason-${itemId}`} className="input" value={reason} onChange={event => setReason(event.target.value)} placeholder="اكتب سبب الإيقاف" maxLength={1000}/><label htmlFor={`detail-pause-source-${itemId}`}>مصدر المقاطعة / المدير الطالب <small>اختياري</small></label><input id={`detail-pause-source-${itemId}`} className="input" value={sourceNote} onChange={event => setSourceNote(event.target.value)} placeholder="مثال: طلب عاجل من الإدارة" maxLength={300}/><div className="inline"><button className="btn btn-primary" disabled={!reason.trim() || transition.isPending || ensure.isPending} onClick={() => void moveTask('paused', reason)}>{transition.isPending || ensure.isPending ? 'جارٍ الإيقاف...' : 'تأكيد الإيقاف'}</button><button className="btn btn-quiet" onClick={() => { setPauseOpen(false); setReason(''); setSourceNote(''); }}>إلغاء</button></div></div>)}</div>}
         {statusFeedback && <p className="designer-task-feedback" role="status">{statusFeedback}</p>}{lifecycleError && <p className="designer-task-feedback error" role="alert">{lifecycleError}</p>}
      </section>
      <section className="panel designer-detail-section detail-history-section"><div className="detail-section-heading"><span className="detail-section-index">05</span><div><h2>سجل دورة المهمة</h2><p>تغييرات حالة المهمة وأسباب الإيقاف والاستئناف.</p></div></div>
        {events.isLoading ? <div className="detail-history-skeleton"/> : events.isError ? <div role="alert" className="detail-empty-inline">تعذّر تحميل سجل المهمة. <button className="btn btn-quiet" onClick={() => void events.refetch()}>إعادة المحاولة</button></div> : events.data?.length ? <div className="detail-timeline">{events.data.map(event => <article className="detail-timeline-row" key={event.id}><span className="detail-timeline-mark"><RotateCcw size={14}/></span><div><strong>{displayStageStatus(designerTaskActionLabels, event.action)}</strong><p>{event.previousStatus ? displayStageStatus(designerTaskStatusLabels, event.previousStatus) : '—'} <ArrowRight size={12}/> {event.nextStatus ? displayStageStatus(designerTaskStatusLabels, event.nextStatus) : '—'}</p>{event.reason && <small>السبب: {event.reason}</small>}{event.interruptionSourceNote && <small>مصدر المقاطعة: {event.interruptionSourceNote}</small>}<small>{formatDateTime(event.occurredAt)} · بواسطة {event.actorUserId}</small></div></article>)}</div> : <div className="detail-empty-inline">لا يوجد سجل تغييرات لهذه المهمة حتى الآن.</div>}
      </section>
      <section className="designer-workflow-wrap"><DesignerWorkflowPanel orderId={task.orderId} itemId={task.itemId} productName={task.productName} designType={task.designType} designStatus={task.designStatus} designerUserId={profile.data.user?.id || null} currentUserId={profile.data.user?.id || ''} role="designer" existingFiles={task.referenceFiles.map(file => ({ id: file.id, fileName: file.fileName }))}/></section>
    </div>
  </main>;
}
