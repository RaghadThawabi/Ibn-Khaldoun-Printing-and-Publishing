export type ClerkEmailAddress = {
  emailAddress: string;
  verification?: { status: string } | null;
};

export type ClerkIdentityProfile = {
  firstName: string | null;
  lastName: string | null;
  emailAddresses: ClerkEmailAddress[];
};

export type StaffIdentityRecord = {
  id: string;
  email: string;
  role: string;
  status: string;
  clerkUserId: string | null;
};

export type ExistingStaffIdentityStore<User extends StaffIdentityRecord> = {
  findByClerkUserId(clerkUserId: string): Promise<User | null>;
  findByLegacyId(clerkUserId: string): Promise<User | null>;
  findByEmail(email: string): Promise<User[]>;
  claimClerkUserId(staffUserId: string, clerkUserId: string): Promise<User | null>;
  provisionFromInvitation(
    clerkUserId: string,
    verifiedEmails: string[],
    identity: ClerkIdentityProfile,
  ): Promise<User | null>;
};

export type StaffIdentityResolution<User extends StaffIdentityRecord> =
  | { kind: "matched"; user: User }
  | { kind: "not_found" | "unverified" | "ambiguous" | "conflict"; user: null };

const normalizeEmail = (email: string) => email.trim().toLowerCase();

export async function resolveAuthenticatedStaffIdentity<
  User extends StaffIdentityRecord,
>(
  clerkUserId: string,
  getIdentity: () => Promise<ClerkIdentityProfile>,
  store: ExistingStaffIdentityStore<User>,
): Promise<StaffIdentityResolution<User>> {
  const linkedUser = await store.findByClerkUserId(clerkUserId);
  if (linkedUser) return { kind: "matched", user: linkedUser };

  const legacyUser = await store.findByLegacyId(clerkUserId);
  if (legacyUser) {
    if (legacyUser.clerkUserId && legacyUser.clerkUserId !== clerkUserId) {
      return { kind: "conflict", user: null };
    }
    if (legacyUser.clerkUserId === clerkUserId) {
      return { kind: "matched", user: legacyUser };
    }
    const claimedUser = await store.claimClerkUserId(legacyUser.id, clerkUserId);
    return claimedUser
      ? { kind: "matched", user: claimedUser }
      : { kind: "conflict", user: null };
  }

  const identity = await getIdentity();
  const verifiedEmails = [
    ...new Set(
      identity.emailAddresses
        .filter((address) => address.verification?.status === "verified")
        .map((address) => normalizeEmail(address.emailAddress))
        .filter(Boolean),
    ),
  ];
  if (!verifiedEmails.length) return { kind: "unverified", user: null };

  const matchingUsers = new Map<string, User>();
  for (const email of verifiedEmails) {
    const users = await store.findByEmail(email);
    for (const user of users) {
      if (normalizeEmail(user.email) === email) matchingUsers.set(user.id, user);
    }
  }
  if (matchingUsers.size > 1) return { kind: "ambiguous", user: null };

  const existingUser = matchingUsers.values().next().value as User | undefined;
  if (existingUser) {
    if (existingUser.clerkUserId && existingUser.clerkUserId !== clerkUserId) {
      return { kind: "conflict", user: null };
    }
    const claimedUser = await store.claimClerkUserId(existingUser.id, clerkUserId);
    return claimedUser
      ? { kind: "matched", user: claimedUser }
      : { kind: "conflict", user: null };
  }

  const invitedUser = await store.provisionFromInvitation(
    clerkUserId,
    verifiedEmails,
    identity,
  );
  return invitedUser
    ? { kind: "matched", user: invitedUser }
    : { kind: "not_found", user: null };
}
