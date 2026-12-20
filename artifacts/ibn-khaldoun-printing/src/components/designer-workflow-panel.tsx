import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetOrderQueryKey,
  getListDesignRevisionsQueryKey,
  getListDesignerRequestsQueryKey,
  getListOrderActivityQueryKey,
  useAddOrderAttachment,
  useCreateDesignRevision,
  useCreateDesignerRequest,
  useListDesignRevisions,
  useListDesignerRequests,
  useRecordDesignRevisionDecision,
  useRequestUploadUrl,
  useRespondToDesignerRequestInformation,
  useReviewDesignerRequest,
  useUpdateOrderItem,
} from '@workspace/api-client-react';

import {
  designerRequestStatusLabels,
  displayStageStatus,
} from '@/lib/status-labels';

type WorkflowPanelProps = {
  orderId: number;
  itemId: number;
  productName: string;
  designType: string | null;
  designStatus?: string;
  designerUserId: string | null;
  currentUserId: string;
  role: string;
  readOnly?: boolean;
  existingFiles?: Array<{ id: number; fileName: string }>;
};

const feedbackText = (error: unknown) => {
  if (error && typeof error === 'object' && 'data' in error) {
    const data = (error as { data?: { error?: unknown } }).data;
    if (typeof data?.error === 'string' && data.error.trim()) return data.error;
  }
  return error instanceof Error && error.message ? error.message : 'تعذّر حفظ التغيير. حاول مرة أخرى.';
};

export function DesignerWorkflowPanel(props: WorkflowPanelProps) {
  const { orderId, itemId, productName, designType, designStatus, designerUserId, currentUserId, role, readOnly = false, existingFiles = [] } = props;
  const qc = useQueryClient();
  const revisions = useListDesignRevisions(itemId, {
    query: { queryKey: getListDesignRevisionsQueryKey(itemId), enabled: Boolean(designType) },
  });
  const requests = useListDesignerRequests(itemId, {
    query: { queryKey: getListDesignerRequestsQueryKey(itemId), enabled: Boolean(designType) },
  });
  const createRevision = useCreateDesignRevision();
  const saveDecision = useRecordDesignRevisionDecision();
  const updateItem = useUpdateOrderItem();
  const createRequest = useCreateDesignerRequest();
  const reviewRequest = useReviewDesignerRequest();
  const respondToRequest = useRespondToDesignerRequestInformation();
  const requestUpload = useRequestUploadUrl();
  const attach = useAddOrderAttachment();
  const [revisionFile, setRevisionFile] = useState<File | null>(null);
  const [revisionInputKey, setRevisionInputKey] = useState(0);
  const [revisionKind, setRevisionKind] = useState<'customer_original' | 'technical_correction' | 'appearance_change'>('appearance_change');
  const [revisionNotes, setRevisionNotes] = useState('');
  const [selectedOriginalId, setSelectedOriginalId] = useState('');
  const [revisionUploadStage, setRevisionUploadStage] = useState<'idle' | 'requesting_url' | 'uploading_file' | 'registering_attachment' | 'saving_revision'>('idle');
  const [revisionError, setRevisionError] = useState('');
  const [revisionNotice, setRevisionNotice] = useState('');
  const [requestType, setRequestType] = useState<'additional_work' | 'modification'>('additional_work');
  const [requestDetails, setRequestDetails] = useState('');
  const [requestFile, setRequestFile] = useState<File | null>(null);
  const [requestUploading, setRequestUploading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const isAssignedDesigner = !readOnly && role === 'designer' && designerUserId === currentUserId;
  const canRecordCustomer = !readOnly && (role === 'admin' || isAssignedDesigner);
  const canRecordManagement = !readOnly && role === 'admin';
  const isDesignPermanentlyLocked =
    designStatus === 'approved' ||
    Boolean(
      revisions.data?.some((revision) => {
        const customer = revision.decisions.filter((d) => d.reviewerType === 'customer').at(-1);
        const management = revision.decisions.filter((d) => d.reviewerType === 'management').at(-1);
        return customer?.outcome === 'approved' && management?.outcome === 'approved';
      }),
    );
  const availableOriginalFiles = existingFiles.filter(file =>
    !revisions.data?.some(revision => revision.attachmentId === file.id),
  );

  const refresh = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: getListDesignRevisionsQueryKey(itemId) }),
      qc.invalidateQueries({ queryKey: getListDesignerRequestsQueryKey(itemId) }),
      qc.invalidateQueries({ queryKey: getGetOrderQueryKey(orderId) }),
      qc.invalidateQueries({ queryKey: getListOrderActivityQueryKey(orderId) }),
      qc.invalidateQueries({ queryKey: ['/api/orders/project-board'] }),
      qc.invalidateQueries({ queryKey: ['/api/orders'] }),
      qc.invalidateQueries({ queryKey: ['/api/designer-tasks'] }),
      qc.invalidateQueries({ queryKey: ['prepress-order-items-status', orderId] }),
      qc.invalidateQueries({ queryKey: ['prepress-approval-queue'] }),
      qc.invalidateQueries({ queryKey: ['prepress-library'] }),
    ]);
  };

  const savePrivateFile = async (
    file: File,
    onStage?: (stage: 'requesting_url' | 'uploading_file' | 'registering_attachment') => void,
  ) => {
    if (file.size > 25 * 1024 * 1024) throw new Error('يجب ألا يتجاوز حجم الملف 25 ميغابايت.');
    const contentType = file.type || 'application/octet-stream';
    onStage?.('requesting_url');
    const upload = await requestUpload.mutateAsync({
      data: { orderId, itemId, name: file.name, size: file.size, contentType },
    });
    onStage?.('uploading_file');
    const uploaded = await fetch(upload.uploadURL, {
      method: 'PUT',
      headers: { 'Content-Type': contentType },
      body: file,
    });
    if (!uploaded.ok) {
      throw new Error(`تعذّر رفع الملف إلى التخزين الخاص (HTTP ${uploaded.status}).`);
    }
    onStage?.('registering_attachment');
    return attach.mutateAsync({
      orderId,
      data: {
        fileName: file.name,
        objectPath: upload.objectPath,
        contentType,
        fileSize: file.size,
        itemId,
      },
    });
  };

  const revisionStageLabel: Record<typeof revisionUploadStage, string> = {
    idle: 'رفع وحفظ النسخة',
    requesting_url: 'جارٍ تجهيز رابط الرفع الخاص...',
    uploading_file: 'جارٍ رفع الملف إلى التخزين الخاص...',
    registering_attachment: 'جارٍ التحقق من الملف وتسجيله...',
    saving_revision: 'جارٍ حفظ النسخة في سجل المراجعات...',
  };

  const addRevision = async (event: FormEvent) => {
    event.preventDefault();
    if (!revisionFile && !(revisionKind === 'customer_original' && selectedOriginalId)) return;
    setRevisionError('');
    setRevisionNotice('');
    setError('');
    setNotice('');
    try {
      const attachmentId = revisionKind === 'customer_original' && selectedOriginalId
        ? Number(selectedOriginalId)
        : (await savePrivateFile(revisionFile!, (stage) => setRevisionUploadStage(stage))).id;
      setRevisionUploadStage('saving_revision');
      await createRevision.mutateAsync({
        itemId,
        data: { attachmentId, revisionKind, notes: revisionNotes || null },
      });
      setRevisionFile(null);
      setRevisionInputKey((k) => k + 1);
      setSelectedOriginalId('');
      setRevisionNotes('');
      setRevisionNotice('تم رفع الملف وحفظ النسخة الجديدة بنجاح. أرسل النسخة للعميل للمراجعة، وبعد موافقته الصريحة يمكنك إرسالها لموافقة الإدارة.');
      await refresh();
    } catch (err) {
      setRevisionError(feedbackText(err));
    } finally {
      setRevisionUploadStage('idle');
    }
  };

  const submitForManagementApproval = async () => {
    setError('');
    setNotice('');
    try {
      await updateItem.mutateAsync({
        itemId,
        data: { designStatus: 'under_review' },
      });
      setNotice('تم إرسال التصميم المعتمد من العميل لموافقة الإدارة.');
      await refresh();
    } catch (err) {
      setError(feedbackText(err));
    }
  };

  const approveCustomerAndSubmit = async (revisionId: number) => {
    if (!window.confirm('هل تؤكد أن العميل وافق نهائياً على هذه النسخة وتريد تسجيل موافقته وإرسالها لموافقة الإدارة؟')) {
      return;
    }
    setError('');
    setNotice('');
    try {
      await saveDecision.mutateAsync({
        revisionId,
        data: { reviewerType: 'customer', outcome: 'approved', notes: null },
      });
      await updateItem.mutateAsync({
        itemId,
        data: { designStatus: 'under_review' },
      });
      setNotice('تم تسجيل موافقة العميل النهائية وإرسال التصميم لموافقة الإدارة.');
      await refresh();
    } catch (err) {
      setError(feedbackText(err));
    }
  };

  const submitRequest = async (event: FormEvent) => {
    event.preventDefault();
    if (!requestDetails.trim()) return;
    setError('');
    setNotice('');
    setRequestUploading(true);
    try {
      const files = requestFile ? [await savePrivateFile(requestFile)] : [];
      await createRequest.mutateAsync({
        itemId,
        data: { requestType, details: requestDetails.trim(), attachmentIds: files.map((file) => file.id) },
      });
      setRequestDetails('');
      setRequestFile(null);
      setNotice('تم إرسال طلب العمل الإضافي إلى الإدارة.');
      await refresh();
    } catch (err) {
      setError(feedbackText(err));
    } finally {
      setRequestUploading(false);
    }
  };

  const decide = async (revisionId: number, reviewerType: 'customer' | 'management', outcome: string) => {
    setError('');
    setNotice('');
    try {
      const notes = outcome === 'approved' ? null : window.prompt('أضف ملاحظة للمراجعة إن لزم') || null;
      await saveDecision.mutateAsync({
        revisionId,
        data: { reviewerType, outcome: outcome as never, notes },
      });
      setNotice('تم تسجيل القرار على هذه النسخة.');
      await refresh();
    } catch (err) {
      setError(feedbackText(err));
    }
  };

  const decideRequest = async (requestId: number, outcome: 'approved' | 'rejected' | 'information_requested') => {
    const notes = outcome === 'approved'
      ? ''
      : window.prompt(outcome === 'information_requested' ? 'ما المعلومات المطلوبة؟' : 'سبب الرفض إن وجد') || '';
    setError('');
    try {
      await reviewRequest.mutateAsync({ requestId, data: { outcome, notes: notes || null } });
      setNotice('تم تحديث قرار طلب المصمم.');
      await refresh();
    } catch (err) {
      setError(feedbackText(err));
    }
  };

  if (!designType) return null;

  return <section className="designer-workflow-panel" aria-label={`سير التصميم للمنتج ${productName}`}>
    <h3>النسخ والمراجعات</h3>
    {readOnly && <p role="status" className="designer-task-feedback">الطلب ملغي؛ سجل التصميم متاح للقراءة فقط.</p>}
    {revisions.isLoading ? <p>جارٍ تحميل سجل النسخ...</p> : revisions.isError
      ? <p role="alert">تعذّر تحميل سجل النسخ.</p>
      : !revisions.data?.length
        ? <p>لا توجد نسخ محفوظة بعد. تبقى الملفات الأصلية المرفقة محفوظة كما هي.</p>
        : <div className="designer-revision-list">{revisions.data.map((revision) => <article className="designer-revision" key={revision.id}>
          <div className="inline" style={{ justifyContent: 'space-between' }}>
            <strong>النسخة {revision.revisionNumber} · {revision.revisionKind === 'customer_original' ? 'ملف العميل' : revision.revisionKind === 'technical_correction' ? 'تصحيح فني' : 'تغيير مظهر أو محتوى'}</strong>
            {revision.id === revisions.data?.at(-1)?.id && (() => {
              const customerOutcome = revision.decisions.filter(decision => decision.reviewerType === 'customer').at(-1)?.outcome;
              const managementOutcome = revision.decisions.filter(decision => decision.reviewerType === 'management').at(-1)?.outcome;
              const currentState = designStatus === 'approved'
                ? 'معتمدة من الإدارة'
                : designStatus === 'under_review'
                  ? 'بانتظار قرار الإدارة'
                  : managementOutcome === 'returned'
                    ? 'أُعيدت من الإدارة للتعديل'
                    : customerOutcome === 'changes_requested'
                      ? 'تحتاج تعديلات العميل'
                      : customerOutcome === 'approved'
                        ? 'بانتظار إرسالها للإدارة'
                        : 'بانتظار مراجعة العميل';
              return <span className="badge" data-testid={`latest-revision-state-${revision.id}`}>النسخة الأحدث · {currentState}</span>;
            })()}
            <a className="btn btn-outline" href={`/api/storage${revision.objectPath}`} target="_blank" rel="noreferrer">{revision.fileName}</a>
          </div>
          <small>{new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(revision.createdAt))} · رفعها {revision.uploadedBy}</small>
          {revision.notes && <p>{revision.notes}</p>}
          {!!revision.decisions.length && <ul className="revision-decisions">{revision.decisions.map((decision) => {
            const reviewerLabel = decision.reviewerType === 'customer' ? 'العميل' : decision.reviewerType === 'management' ? 'الإدارة' : 'الفحص الفني';
            const outcomeLabel =
              decision.reviewerType === 'customer'
                ? decision.outcome === 'approved'
                  ? 'موافقة نهائية'
                  : 'طلب تعديلات'
                : decision.reviewerType === 'management'
                  ? decision.outcome === 'approved'
                    ? 'اعتماد الإدارة'
                    : decision.outcome === 'returned'
                      ? 'إعادة للتعديل'
                      : 'طلب معلومات إضافية'
                  : decision.outcome === 'approved'
                    ? 'اجتاز الفحص الفني'
                    : 'يحتاج تصحيحاً فنياً';
            const decidedAt = new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(decision.createdAt));
            return <li key={decision.id}>
              <strong>{reviewerLabel}: {outcomeLabel}</strong>
              {decision.notes
                ? <span> — {decision.notes}</span>
                : decision.outcome === 'changes_requested'
                  ? <span> — (لم تُضف ملاحظات)</span>
                  : null}
              <small style={{ display: 'block', opacity: 0.75 }}>{decidedAt} · سجّلها {decision.actorUserId}</small>
            </li>;
          })}</ul>}
          {revision.id === revisions.data?.at(-1)?.id && (() => {
            const customerApproved = revision.decisions.filter(decision => decision.reviewerType === 'customer').at(-1)?.outcome === 'approved';
            const submittedToManagement = designStatus === 'under_review';
            return <div className="inline revision-actions">
              {canRecordCustomer && designStatus !== 'approved' && !submittedToManagement && <>
                {!customerApproved && (
                  <button className="btn btn-outline" type="button" disabled={saveDecision.isPending} onClick={() => void decide(revision.id, 'customer', 'approved')} data-testid={`button-customer-approve-${revision.id}`}>
                    تسجيل موافقة العميل
                  </button>
                )}
                <button className="btn btn-outline" type="button" disabled={saveDecision.isPending} onClick={() => void decide(revision.id, 'customer', 'changes_requested')} data-testid={`button-customer-changes-${revision.id}`}>
                  طلب تعديلات العميل
                </button>
              </>}
              {isAssignedDesigner && !customerApproved && !submittedToManagement && designStatus !== 'approved' && (
                <button className="btn btn-primary" type="button" disabled={saveDecision.isPending || updateItem.isPending} onClick={() => void approveCustomerAndSubmit(revision.id)} data-testid={`button-approve-and-submit-management-${itemId}`}>
                  {saveDecision.isPending || updateItem.isPending ? 'جارٍ التسجيل والإرسال...' : 'اعتماد العميل وإرسال لموافقة الإدارة'}
                </button>
              )}
              {isAssignedDesigner && customerApproved && !submittedToManagement && designStatus !== 'approved' && (
                <button className="btn btn-primary" type="button" disabled={updateItem.isPending} onClick={() => void submitForManagementApproval()} data-testid={`button-submit-management-${itemId}`}>
                  {updateItem.isPending ? 'جارٍ الإرسال للإدارة...' : 'إرسال لموافقة الإدارة'}
                </button>
              )}
              {isAssignedDesigner && customerApproved && submittedToManagement && (
                <small>تم إرسال هذه النسخة لموافقة الإدارة.</small>
              )}
              {canRecordManagement && customerApproved && submittedToManagement && <><button className="btn btn-primary" type="button" onClick={() => void decide(revision.id, 'management', 'approved')}>اعتماد الإدارة</button><button className="btn btn-outline" type="button" onClick={() => void decide(revision.id, 'management', 'returned')}>إعادة للمصمم</button></>}
              {canRecordManagement && !customerApproved && designStatus !== 'approved' && <small>تظهر إجراءات الإدارة بعد موافقة العميل على هذه النسخة وإرسال المصمم لها.</small>}
              {canRecordManagement && customerApproved && !submittedToManagement && designStatus !== 'approved' && <small>وافق العميل على هذه النسخة — بانتظار إرسال المصمم لها لموافقة الإدارة.</small>}
            </div>;
          })()}
        </article>)}</div>}

    {isDesignPermanentlyLocked && (
      <p className="designer-task-feedback" role="status" data-testid={`design-locked-notice-${itemId}`}>
        تم اعتماد هذا التصميم نهائياً من الإدارة وقُفل بشكل دائم ضد أي نسخ أو تعديلات جديدة.
      </p>
    )}

    {isAssignedDesigner && !isDesignPermanentlyLocked && <form className="workflow-form" onSubmit={addRevision}>
      <h4>إضافة نسخة جديدة</h4>
      <div className="field"><label>نوع التغيير</label><select className="select" value={revisionKind} onChange={(event) => setRevisionKind(event.target.value as typeof revisionKind)}>
        {designType === 'ready_to_print' && <option value="technical_correction">تصحيح فني</option>}
        <option value="appearance_change">تغيير مظهر أو محتوى</option>
        <option value="customer_original">ملف أصلي من العميل</option>
      </select></div>
      {revisionKind === 'customer_original' && availableOriginalFiles.length > 0
        ? <div className="field"><label>الملف الأصلي المرفق</label><select className="select" value={selectedOriginalId} onChange={(event) => setSelectedOriginalId(event.target.value)}><option value="">اختر ملفاً من ملفات المنتج</option>{availableOriginalFiles.map((file) => <option value={file.id} key={file.id}>{file.fileName}</option>)}</select><small>يُربط الملف الموجود كما هو؛ لا تُستبدل النسخة الأصلية.</small></div>
        : <div className="field">
          <label>ملف النسخة</label>
          <input key={revisionInputKey} className="input" type="file" onChange={(event) => {
            setRevisionFile(event.target.files?.[0] || null);
            setRevisionError('');
            setRevisionNotice('');
          }} />
          {revisionFile && <small>الملف المحدد: {revisionFile.name} (لم يُرفع بعد — اضغط «رفع وحفظ النسخة»)</small>}
        </div>}
      <div className="field"><label>ملاحظات النسخة</label><textarea className="textarea" value={revisionNotes} onChange={(event) => setRevisionNotes(event.target.value)} maxLength={2000} /></div>
      {revisionUploadStage !== 'idle' && <p role="status" className="designer-task-feedback">{revisionStageLabel[revisionUploadStage]}</p>}
      {revisionNotice && <p role="status" className="designer-task-feedback success">{revisionNotice}</p>}
      {revisionError && <p role="alert" className="designer-task-feedback error">{revisionError}</p>}
      <button className="btn btn-primary" type="submit" disabled={(!revisionFile && !(revisionKind === 'customer_original' && availableOriginalFiles.some(file => String(file.id) === selectedOriginalId))) || revisionUploadStage !== 'idle' || createRevision.isPending || attach.isPending || requestUpload.isPending}>
        {revisionStageLabel[revisionUploadStage]}
      </button>
    </form>}

    <h3>طلبات العمل الإضافي والتوضيحات للإدارة</h3>
    <p style={{ fontSize: 13, color: '#617270', marginTop: 0, marginBottom: 10, lineHeight: 1.6 }}>
      يمكنك استخدام هذا القسم لطلب عمل إضافي أو توضيح أو مساعدة من الإدارة. لإرسال التصميم النهائي للموافقة، استخدم قسم «النسخ والمراجعات» وحالة التصميم.
    </p>
    {requests.isLoading ? <p>جارٍ تحميل الطلبات...</p> : requests.isError
      ? <p role="alert">تعذّر تحميل طلبات المصمم.</p>
      : requests.data?.length
        ? requests.data.map((request) => <article className="designer-revision" key={request.id}>
          <strong>طلب #{request.id} · {request.requestType === 'modification' ? 'تعديل' : 'عمل إضافي'} · {displayStageStatus(designerRequestStatusLabels, request.status)}</strong>
          <p>{request.details}</p>
          {request.managementNotes && <p>ملاحظة الإدارة: {request.managementNotes}</p>}
          {request.events.map((event) => <small key={event.id} className="task-event-row">
            {event.previousStatus ? displayStageStatus(designerRequestStatusLabels, event.previousStatus) : '—'} ← {displayStageStatus(designerRequestStatusLabels, event.nextStatus)} · {event.actorUserId} · {new Intl.DateTimeFormat('ar', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(event.occurredAt))}{event.notes ? ` · ${event.notes}` : ''}
          </small>)}
          {isAssignedDesigner && request.status === 'information_requested' && <form className="inline" onSubmit={async (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const input = form.elements.namedItem('reply') as HTMLInputElement;
            if (!input.value.trim()) return;
            try {
              await respondToRequest.mutateAsync({ requestId: request.id, data: { details: input.value.trim() } });
              setNotice('تم إرسال المعلومات إلى الإدارة.');
              await refresh();
            } catch (err) { setError(feedbackText(err)); }
          }}>
            <input className="input" name="reply" aria-label="المعلومات المطلوبة" placeholder="أدخل المعلومات المطلوبة" required maxLength={2000} />
            <button className="btn btn-primary" type="submit" disabled={respondToRequest.isPending}>إرسال المعلومات</button>
          </form>}
          {!!request.files.length && <div className="inline">{request.files.map((file) => <a className="btn btn-outline" key={file.attachmentId} href={`/api/storage${file.objectPath}`} target="_blank" rel="noreferrer">{file.fileName}</a>)}</div>}
          {canRecordManagement && request.status === 'pending' && <div className="inline">
            <button className="btn btn-primary" type="button" onClick={() => void decideRequest(request.id, 'approved')}>الموافقة وربط بالمهمة</button>
            <button className="btn btn-outline" type="button" onClick={() => void decideRequest(request.id, 'information_requested')}>طلب معلومات</button>
            <button className="btn btn-outline" type="button" onClick={() => void decideRequest(request.id, 'rejected')}>رفض</button>
          </div>}
        </article>)
        : <p>لا توجد طلبات عمل إضافي لهذا المنتج.</p>}

    {isAssignedDesigner && !isDesignPermanentlyLocked && <form className="workflow-form" onSubmit={submitRequest}>
      <h4>إرسال طلب عمل إضافي أو توضيح للإدارة</h4>
      <div className="field"><label>نوع الطلب</label><select className="select" value={requestType} onChange={(event) => setRequestType(event.target.value as typeof requestType)}><option value="additional_work">عمل إضافي</option><option value="modification">تعديل أو توضيح</option></select></div>
      <div className="field"><label>التفاصيل</label><textarea className="textarea" value={requestDetails} onChange={(event) => setRequestDetails(event.target.value)} required maxLength={3000} /></div>
      <div className="field"><label>ملف مرجعي اختياري</label><input className="input" type="file" onChange={(event) => setRequestFile(event.target.files?.[0] || null)} /></div>
      <button className="btn btn-outline" type="submit" disabled={!requestDetails.trim() || requestUploading || createRequest.isPending || attach.isPending || requestUpload.isPending}>{requestUploading ? 'جارٍ إرسال الطلب...' : 'إرسال الطلب للإدارة'}</button>
    </form>}
    {notice && <p role="status" className="designer-task-feedback success">{notice}</p>}
    {error && <p role="alert" className="designer-task-feedback error">{error}</p>}
  </section>;
}
