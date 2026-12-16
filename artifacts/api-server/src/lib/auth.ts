import { clerkClient, getAuth } from "@clerk/express";
import type { NextFunction, Request, Response } from "express";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  appUsers,
  branches,
  db,
  invitationBranches,
  userBranches,
  userInvitations,
} from "@workspace/db";
import {
  resolveAuthenticatedStaffIdentity,
  type ClerkIdentityProfile,
} from "./authIdentityLinking";

export type AppRole =
  | "admin"
  | "order_reception"
  | "designer"
  | "production_employee"
  | "delivery_coordinator";

export type LegacyAppRole = "accountant";
export type AppUserRole = AppRole | LegacyAppRole;
export type AppRoleInput = AppRole | "manager";

export function normalizeAppRole(role: string): AppUserRole | null {
  if (role === "manager") return "admin";
  if (
    role === "admin" ||
    role === "order_reception" ||
    role === "designer" ||
    role === "production_employee" ||
    role === "delivery_coordinator" ||
    role === "accountant"
  ) {
    return role;
  }
  return null;
}

export type ActiveAppUser = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  role: AppUserRole;
  status: "pending" | "active" | "suspended";
  branchIds: number[];
  createdAt: Date;
};

export type AppProfileState =
  | "active"
  | "pending_invitation"
  | "setup_required"
  | "suspended";

declare global {
  namespace Express {
    interface Request {
      appUser?: ActiveAppUser;
    }
  }
}

async function getBranchIds(userId: string): Promise<number[]> {
  const rows = await db
    .select({ branchId: userBranches.branchId })
    .from(userBranches)
    .where(eq(userBranches.userId, userId));
  return rows.map((row) => row.branchId);
}

async function readAppUser(userId: string): Promise<ActiveAppUser | null> {
  const [profile] = await db.select().from(appUsers).where(eq(appUsers.id, userId)).limit(1);
  if (!profile) return null;
  const role = normalizeAppRole(profile.role);
  if (!role) return null;
  return {
    id: profile.id,
    email: profile.email,
    firstName: profile.firstName,
    lastName: profile.lastName,
    role,
    status: profile.status as ActiveAppUser["status"],
    branchIds: await getBranchIds(userId),
    createdAt: profile.createdAt,
  };
}

async function hasAdministrator(): Promise<boolean> {
  const [admin] = await db
    .select({ id: appUsers.id })
    .from(appUsers)
    .where(
      and(
        inArray(appUsers.role, ["admin", "manager"]),
        eq(appUsers.status, "active"),
      ),
    )
    .limit(1);
  return Boolean(admin);
}

async function clerkIdentity(userId: string) {
  const user = await clerkClient.users.getUser(userId);
  return {
    emailAddresses: user.emailAddresses.map((entry) => ({
      emailAddress: entry.emailAddress,
      verification: { status: entry.verification?.status ?? "unverified" },
    })),
    firstName: user.firstName,
    lastName: user.lastName,
  };
}

async function provisionFromInvitation(
  clerkUserId: string,
  verifiedEmails: string[],
  identity: ClerkIdentityProfile,
): Promise<typeof appUsers.$inferSelect | null> {
  const invitationRows = (
    await Promise.all(
      verifiedEmails.map((email) =>
        db
          .select()
          .from(userInvitations)
          .where(sql`lower(${userInvitations.email}) = ${email}`)
          .limit(1),
      ),
    )
  ).flat();
  const invitationsById = new Map(invitationRows.map((invite) => [invite.id, invite]));
  if (invitationsById.size !== 1) return null;

  const invite = invitationsById.values().next().value;
  if (!invite) return null;
  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(appUsers)
      .values({
        id: clerkUserId,
        clerkUserId,
        email: invite.email,
        firstName: identity.firstName,
        lastName: identity.lastName,
        role: invite.role,
        status: "active",
      })
      .onConflictDoNothing()
      .returning();

    if (!created) return null;
    const assignedBranches = await tx
      .select({ branchId: invitationBranches.branchId })
      .from(invitationBranches)
      .where(eq(invitationBranches.invitationId, invite.id));
    if (assignedBranches.length) {
      await tx
        .insert(userBranches)
        .values(assignedBranches.map(({ branchId }) => ({ userId: clerkUserId, branchId })))
        .onConflictDoNothing();
    }
    await tx.delete(userInvitations).where(eq(userInvitations.id, invite.id));
    return created;
  });
}

async function claimClerkUserId(
  staffUserId: string,
  clerkUserId: string,
): Promise<typeof appUsers.$inferSelect | null> {
  try {
    const [claimed] = await db
      .update(appUsers)
      .set({ clerkUserId, updatedAt: new Date() })
      .where(and(eq(appUsers.id, staffUserId), isNull(appUsers.clerkUserId)))
      .returning();
    if (claimed) return claimed;

    const [current] = await db
      .select()
      .from(appUsers)
      .where(eq(appUsers.id, staffUserId))
      .limit(1);
    return current?.clerkUserId === clerkUserId ? current : null;
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return null;
    throw error;
  }
}

export async function loadAppProfile(
  req: Request,
): Promise<{ state: AppProfileState; hasAdministrator: boolean; user: ActiveAppUser | null }> {
  const userId = getAuth(req).userId;
  if (!userId) throw new Error("AUTH_REQUIRED");

  const resolution = await resolveAuthenticatedStaffIdentity(
    userId,
    () => clerkIdentity(userId),
    {
      findByClerkUserId: async (clerkUserId) => {
        const [user] = await db
          .select()
          .from(appUsers)
          .where(eq(appUsers.clerkUserId, clerkUserId))
          .limit(1);
        return user ?? null;
      },
      findByLegacyId: async (clerkUserId) => {
        const [user] = await db
          .select()
          .from(appUsers)
          .where(eq(appUsers.id, clerkUserId))
          .limit(1);
        return user ?? null;
      },
      findByEmail: async (email) =>
        db
          .select()
          .from(appUsers)
          .where(sql`lower(${appUsers.email}) = ${email}`),
      claimClerkUserId,
      provisionFromInvitation,
    },
  );
  if (
    resolution.kind !== "matched" &&
    resolution.kind !== "not_found"
  ) {
    req.log.warn(
      { identityResolution: resolution.kind },
      "Could not safely link the signed-in identity to a staff record",
    );
  }

  const profile =
    resolution.kind === "matched" ? await readAppUser(resolution.user.id) : null;
  const administratorExists = await hasAdministrator();
  if (!profile) {
    return {
      state: administratorExists ? "pending_invitation" : "setup_required",
      hasAdministrator: administratorExists,
      user: null,
    };
  }

  return {
    state: profile.status === "active" ? "active" : profile.status === "suspended" ? "suspended" : "pending_invitation",
    hasAdministrator: administratorExists,
    user: profile,
  };
}

export async function requireAppUser(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const profile = await loadAppProfile(req);
    if (profile.state !== "active" || !profile.user) {
      res.status(403).json({
        error: "This account is not active for the printing app.",
        code: profile.state,
      });
      return;
    }
    req.appUser = profile.user;
    next();
  } catch (error) {
    if (error instanceof Error && error.message === "AUTH_REQUIRED") {
      res.status(401).json({ error: "Sign-in required.", code: "unauthenticated" });
      return;
    }
    req.log.error({ err: error }, "Could not load the signed-in app profile");
    res.status(503).json({ error: "App access could not be checked. Please try again." });
  }
}

export function requireRoles(...roles: AppUserRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.appUser) {
      res.status(401).json({ error: "Sign-in required.", code: "unauthenticated" });
      return;
    }
    if (!roles.includes(req.appUser.role)) {
      res.status(403).json({ error: "This action is not available for your role." });
      return;
    }
    next();
  };
}

export const requireGeneralDataReadAccess = requireRoles(
  "admin",
  "order_reception",
  "production_employee",
  // Legacy stored accounts remain readable; they are not assignable target roles.
  "accountant",
  "delivery_coordinator",
);

export function canAccessBranch(user: ActiveAppUser, branchId: number): boolean {
  return user.role === "admin" || user.branchIds.includes(branchId);
}

export async function branchExists(branchId: number, activeOnly = true): Promise<boolean> {
  const [branch] = await db
    .select({ id: branches.id })
    .from(branches)
    .where(
      activeOnly
        ? and(eq(branches.id, branchId), eq(branches.isActive, true))
        : eq(branches.id, branchId),
    )
    .limit(1);
  return Boolean(branch);
}

export async function replaceUserBranches(
  userId: string,
  branchIds: number[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(userBranches).where(eq(userBranches.userId, userId));
    if (branchIds.length) {
      await tx.insert(userBranches).values(
        branchIds.map((branchId) => ({ userId, branchId })),
      );
    }
  });
}
