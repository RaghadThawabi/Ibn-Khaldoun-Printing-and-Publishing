import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetEmployeeDeactivationAssignmentsQueryKey,
  getListAppUsersQueryKey,
  getListDesignerTasksQueryKey,
  getListOrdersQueryKey,
  useDeactivateAppUser,
  useGetEmployeeDeactivationAssignments,
  useReactivateAppUser,
  useUpdateOrderItem,
} from "@workspace/api-client-react";
import type { AppUser } from "@workspace/api-client-react";
import { LoaderCircle, X } from "lucide-react";
import { designStatusLabels, productStatusLabels } from "@/lib/status-labels";

type LifecycleMode = "deactivate" | "reactivate";

type EmployeeLifecycleDialogProps = {
  employee: AppUser;
  activeUsers: AppUser[];
  mode: LifecycleMode;
  onClose: () => void;
  onComplete: () => void;
};

const taskStatusLabels: Record<string, string> = {
  newly_assigned: "مسندة حديثاً",
  in_design: "قيد التصميم",
  waiting_for_customer_approval: "بانتظار موافقة العميل",
  requires_revisions: "تحتاج إلى تعديلات",
  paused: "متوقفة مؤقتاً",
};

const priorityLabels: Record<string, string> = {
  low: "منخفضة",
  normal: "عادية",
  high: "عالية",
  urgent: "عاجلة",
};

const formatDate = (value: string | null) =>
  value
    ? new Intl.DateTimeFormat("ar", {
        dateStyle: "medium",
        timeZone: "UTC",
      }).format(new Date(`${value.slice(0, 10)}T00:00:00.000Z`))
    : "غير محدد";

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "تعذّر إتمام العملية. حاول مرة أخرى.";

export function EmployeeLifecycleDialog({
  employee,
  activeUsers,
  mode,
  onClose,
  onComplete,
}: EmployeeLifecycleDialogProps) {
  const queryClient = useQueryClient();
  const assignmentsQuery = useGetEmployeeDeactivationAssignments(employee.id, {
    query: { enabled: mode === "deactivate" },
  });
  const reassignItem = useUpdateOrderItem();
  const deactivate = useDeactivateAppUser();
  const reactivate = useReactivateAppUser();
  const [bulkReplacementId, setBulkReplacementId] = useState("");
  const [individualOverrides, setIndividualOverrides] = useState<
    Record<string, string>
  >({});
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    setBulkReplacementId("");
    setIndividualOverrides({});
    setReason("");
    setError("");
  }, [employee.id, mode]);

  const assignments = assignmentsQuery.data ?? [];
  const eligibleUsersFor = (assignment: (typeof assignments)[number]) => {
    const eligibleIds = new Set(
      assignment.eligibleDesigners.map((candidate) => candidate.designerId),
    );
    return activeUsers.filter(
      (user) =>
        user.id !== employee.id &&
        user.role === "designer" &&
        user.status === "active" &&
        user.branchIds.includes(assignment.branchId) &&
        eligibleIds.has(user.id),
    );
  };
  const bulkEligibleUsers = useMemo(() => {
    if (!assignments.length) return [];
    return activeUsers.filter((user) => {
      if (
        user.id === employee.id ||
        user.role !== "designer" ||
        user.status !== "active"
      ) {
        return false;
      }
      return assignments.every((assignment) => {
        const eligibleIds = new Set(
          assignment.eligibleDesigners.map((candidate) => candidate.designerId),
        );
        return (
          user.branchIds.includes(assignment.branchId) && eligibleIds.has(user.id)
        );
      });
    });
  }, [activeUsers, assignments, employee.id]);

  const replacementFor = (itemId: number) =>
    individualOverrides[String(itemId)] ?? bulkReplacementId;

  const candidateLabel = (
    user: AppUser,
    assignment: (typeof assignments)[number],
  ) => {
    const name =
      [user.firstName, user.lastName].filter(Boolean).join(" ") || user.email;
    const match = assignment.eligibleDesigners.find(
      (candidate) => candidate.designerId === user.id,
    )?.compatibilityPercent;
    return `${name} · التوافق ${match == null ? "غير محدد" : `${match}%`}`;
  };
  const bulkCandidateLabel = (user: AppUser) =>
    `${[user.firstName, user.lastName].filter(Boolean).join(" ") || user.email} · مؤهل لجميع المهام`;

  const refreshRelevantData = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: getListAppUsersQueryKey() }),
      queryClient.invalidateQueries({ queryKey: getListOrdersQueryKey() }),
      queryClient.invalidateQueries({ queryKey: getListDesignerTasksQueryKey() }),
      queryClient.invalidateQueries({
        queryKey: getGetEmployeeDeactivationAssignmentsQueryKey(employee.id),
      }),
    ]);
  };

  const submitDeactivation = async () => {
    setError("");
    if (assignmentsQuery.isLoading || assignmentsQuery.isError) return;
    if (
      assignments.some(
        (assignment) => !replacementFor(assignment.itemId).trim(),
      )
    ) {
      setError("اختر مصمماً مؤهلاً لكل مهمة قبل المتابعة.");
      return;
    }
    if (assignments.length && !reason.trim()) {
      setError("اكتب سبب إعادة الإسناد قبل المتابعة.");
      return;
    }

    setIsSubmitting(true);
    let completedReassignments = 0;
    try {
      for (const assignment of assignments) {
        await reassignItem.mutateAsync({
          itemId: assignment.itemId,
          data: {
            designerUserId: replacementFor(assignment.itemId),
            reassignmentReason: reason.trim(),
          },
        });
        completedReassignments += 1;
      }

      await deactivate.mutateAsync({ userId: employee.id });
      await refreshRelevantData();
      onComplete();
    } catch (submitError) {
      await assignmentsQuery.refetch();
      await refreshRelevantData();
      const partialMessage = completedReassignments
        ? `أُعيد إسناد ${completedReassignments} مهمة بنجاح، لكن الحساب ما يزال نشطاً. `
        : "";
      setError(`${partialMessage}${errorText(submitError)}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const submitReactivation = async () => {
    setError("");
    setIsSubmitting(true);
    try {
      await reactivate.mutateAsync({ userId: employee.id });
      await refreshRelevantData();
      onComplete();
    } catch (submitError) {
      setError(errorText(submitError));
    } finally {
      setIsSubmitting(false);
    }
  };

  const assignmentStatus = (status: string, labels: Record<string, string>) =>
    labels[status] ?? status;

  return (
    <div
      className="employee-lifecycle-overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isSubmitting) onClose();
      }}
    >
      <section
        className="employee-lifecycle-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="employee-lifecycle-title"
        dir="rtl"
      >
        <header className="employee-lifecycle-header">
          <div>
            <h2 id="employee-lifecycle-title">
              {mode === "deactivate" ? "إيقاف حساب الموظف" : "إعادة تفعيل الحساب"}
            </h2>
            <p>
              {[employee.firstName, employee.lastName].filter(Boolean).join(" ") ||
                employee.email}
            </p>
          </div>
          <button
            type="button"
            className="btn btn-outline"
            aria-label="إغلاق"
            onClick={onClose}
            disabled={isSubmitting}
          >
            <X size={18} />
          </button>
        </header>

        {mode === "deactivate" ? (
          assignmentsQuery.isLoading ? (
            <div className="employee-lifecycle-loading" role="status">
              <LoaderCircle className="animate-spin" size={20} />
              جارٍ تحميل المهام والإسنادات الحالية...
            </div>
          ) : assignmentsQuery.isError ? (
            <div className="employee-lifecycle-message employee-lifecycle-error" role="alert">
              {errorText(assignmentsQuery.error)}
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => void assignmentsQuery.refetch()}
              >
                إعادة المحاولة
              </button>
            </div>
          ) : assignments.length === 0 ? (
            <div className="employee-lifecycle-message">
              لا توجد مهام تصميم نشطة تحتاج إلى إعادة إسناد. سيُوقف الحساب بعد التأكيد،
              مع الاحتفاظ بسجل الموظف وسجلاته السابقة.
            </div>
          ) : (
            <>
              <p className="employee-lifecycle-intro">
                راجع المهام واختر بديلاً لكل واحدة. يمكن تطبيق مصمم واحد على جميع المهام
                ثم تعديل أي مهمة بشكل منفصل. سيُعاد الإسناد عبر مسار الإسناد المعتاد، ولن
                يُوقف الحساب إلا بعد نجاح جميع العمليات.
              </p>
              <div className="field">
                <label htmlFor="employee-bulk-replacement">مصمم بديل لجميع المهام</label>
                <select
                  id="employee-bulk-replacement"
                  className="select"
                  value={bulkReplacementId}
                  onChange={(event) => setBulkReplacementId(event.target.value)}
                  disabled={isSubmitting}
                >
                  <option value="">اختر بديلاً لكل مهمة على حدة</option>
                  {bulkEligibleUsers.map((user) => (
                    <option key={user.id} value={user.id}>
                      {bulkCandidateLabel(user)}
                    </option>
                  ))}
                </select>
                {!bulkEligibleUsers.length && (
                  <small className="employee-lifecycle-muted">
                    لا يوجد مصمم نشط مؤهل لجميع الفروع والمهام؛ اختر بديلاً لكل مهمة.
                  </small>
                )}
              </div>
              <div className="employee-lifecycle-assignment-list">
                {assignments.map((assignment) => {
                  const candidates = eligibleUsersFor(assignment);
                  const currentValue = replacementFor(assignment.itemId);
                  return (
                    <article
                      className="employee-assignment-card"
                      key={assignment.itemId}
                      data-testid={`deactivation-assignment-${assignment.itemId}`}
                    >
                      <div className="employee-assignment-head">
                        <div>
                          <strong>{assignment.orderNumber}</strong>
                          <span>{assignment.customerName} · {assignment.branchName}</span>
                        </div>
                        <span className="badge badge-warn">
                          {assignmentStatus(assignment.designStatus, designStatusLabels)}
                        </span>
                      </div>
                      <div className="employee-assignment-facts">
                        <span>المنتج: <strong>{assignment.productName}</strong></span>
                        <span>الكمية: <strong>{assignment.quantity}{assignment.unit ? ` ${assignment.unit}` : ""}</strong></span>
                        <span>حالة المنتج: <strong>{assignmentStatus(assignment.itemStatus, productStatusLabels)}</strong></span>
                        <span>الأولوية: <strong>{priorityLabels[assignment.assignmentPriority] ?? assignment.assignmentPriority}</strong></span>
                        <span>موعد الإسناد: <strong>{formatDate(assignment.assignmentDueDate)}</strong></span>
                        <span>موعد الطلب: <strong>{formatDate(assignment.requestedDeliveryDate)}</strong></span>
                      </div>
                      <p className="employee-assignment-task-status">
                        المهام المفتوحة:{" "}
                        <strong>
                          {assignment.activeTaskStatuses.length
                            ? assignment.activeTaskStatuses
                                .map((status) => taskStatusLabels[status] ?? status)
                                .join("، ")
                            : "لا توجد مهمة مفتوحة مسجلة"}
                        </strong>
                      </p>
                      <div className="field employee-assignment-select">
                        <label htmlFor={`replacement-${assignment.itemId}`}>
                          المصمم البديل لهذه المهمة
                        </label>
                        <select
                          id={`replacement-${assignment.itemId}`}
                          className="select"
                          value={currentValue}
                          onChange={(event) => {
                            const value = event.target.value;
                            setIndividualOverrides((current) => {
                              const next = { ...current };
                              if (value === bulkReplacementId) {
                                delete next[String(assignment.itemId)];
                              } else {
                                next[String(assignment.itemId)] = value;
                              }
                              return next;
                            });
                          }}
                          disabled={isSubmitting}
                        >
                          <option value="">اختر مصمماً مؤهلاً</option>
                          {candidates.map((user) => (
                            <option key={user.id} value={user.id}>
                              {candidateLabel(user, assignment)}
                            </option>
                          ))}
                        </select>
                        {!candidates.length && (
                          <small className="employee-lifecycle-error">
                            لا يوجد مصمم نشط مؤهل لهذا الفرع. لن يمكن إيقاف الحساب حتى يتوفر بديل.
                          </small>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
              <div className="field employee-lifecycle-reason">
                <label htmlFor="employee-reassignment-reason">
                  سبب إعادة الإسناد، ويُسجل لكل مهمة
                </label>
                <textarea
                  id="employee-reassignment-reason"
                  className="textarea"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  maxLength={1000}
                  placeholder="اكتب سبباً واضحاً لإعادة الإسناد"
                  disabled={isSubmitting}
                />
              </div>
            </>
          )
        ) : (
          <div className="employee-lifecycle-message">
            سيُستعاد دخول الموظف وفق دوره وصلاحياته الحالية. لن تُستعاد أي مهمة سابقة، ولن
            يتغير المصمم المسند إليه أي طلب.
          </div>
        )}

        {error && (
          <p className="employee-lifecycle-message employee-lifecycle-error" role="alert">
            {error}
          </p>
        )}
        <footer className="employee-lifecycle-footer">
          <button
            type="button"
            className="btn btn-outline"
            onClick={onClose}
            disabled={isSubmitting}
          >
            إلغاء
          </button>
          {mode === "deactivate" ? (
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => void submitDeactivation()}
              disabled={
                isSubmitting ||
                assignmentsQuery.isLoading ||
                assignmentsQuery.isError
              }
              data-testid={`button-confirm-deactivate-${employee.id}`}
            >
              {isSubmitting && <LoaderCircle size={16} className="animate-spin" />}
              {isSubmitting ? "جارٍ إعادة الإسناد..." : "تأكيد إيقاف الحساب"}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void submitReactivation()}
              disabled={isSubmitting}
              data-testid={`button-confirm-reactivate-${employee.id}`}
            >
              {isSubmitting && <LoaderCircle size={16} className="animate-spin" />}
              {isSubmitting ? "جارٍ التفعيل..." : "إعادة تفعيل الحساب"}
            </button>
          )}
        </footer>
      </section>
    </div>
  );
}
