type DesignerUser = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  role: string;
  status: string;
  branchIds: number[];
};

export function eligibleDesignersForBranch(
  users: DesignerUser[],
  branchId: number,
): DesignerUser[] {
  return users.filter(
    (user) =>
      user.status === "active" &&
      user.role === "designer" &&
      user.branchIds.includes(branchId),
  );
}

export function designerSelectOptionLabel(
  user: Pick<DesignerUser, "firstName" | "lastName" | "email">,
  compatibilityPercent: number | null | undefined,
  isRecommended: boolean,
): string {
  const name =
    [user.firstName, user.lastName].filter(Boolean).join(" ") || user.email;
  const compatibility =
    compatibilityPercent == null ? "غير محدد" : `${compatibilityPercent}%`;
  return `${name} · التوافق ${compatibility}${isRecommended ? " · موصى به" : ""}`;
}
