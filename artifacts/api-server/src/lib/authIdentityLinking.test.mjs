import assert from "node:assert/strict";
import test from "node:test";
import { resolveAuthenticatedStaffIdentity } from "./authIdentityLinking.ts";

function createStore({ users = [], invitations = [] } = {}) {
  const state = {
    users: structuredClone(users),
    invitations: structuredClone(invitations),
    claimCalls: 0,
    provisionCalls: 0,
  };

  return {
    state,
    async findByClerkUserId(clerkUserId) {
      return state.users.find((user) => user.clerkUserId === clerkUserId) ?? null;
    },
    async findByLegacyId(clerkUserId) {
      return state.users.find((user) => user.id === clerkUserId) ?? null;
    },
    async findByEmail(email) {
      return state.users.filter((user) => user.email.toLowerCase() === email);
    },
    async claimClerkUserId(staffUserId, clerkUserId) {
      state.claimCalls += 1;
      const user = state.users.find((entry) => entry.id === staffUserId);
      if (!user || user.clerkUserId) return null;
      if (state.users.some((entry) => entry.clerkUserId === clerkUserId)) return null;
      user.clerkUserId = clerkUserId;
      return user;
    },
    async provisionFromInvitation(clerkUserId, verifiedEmails, identity) {
      state.provisionCalls += 1;
      const matchingInvitations = state.invitations.filter((invite) =>
        verifiedEmails.includes(invite.email.toLowerCase()),
      );
      if (matchingInvitations.length !== 1) return null;
      const [invite] = matchingInvitations;
      if (state.users.some((user) => user.email.toLowerCase() === invite.email.toLowerCase())) {
        return null;
      }
      const user = {
        id: clerkUserId,
        clerkUserId,
        email: invite.email,
        role: invite.role,
        status: "active",
        firstName: identity.firstName,
        lastName: identity.lastName,
      };
      state.users.push(user);
      state.invitations = state.invitations.filter((entry) => entry !== invite);
      return user;
    },
  };
}

const identityFor = (email, status = "verified") => async () => ({
  firstName: "Existing",
  lastName: "Staff",
  emailAddresses: [{ emailAddress: email, verification: { status } }],
});

test("links an existing active administrator without changing its app user ID or permissions", async () => {
  const original = {
    id: "legacy-admin",
    email: "admin@example.test",
    role: "admin",
    status: "active",
    clerkUserId: null,
  };
  const store = createStore({ users: [original] });
  const result = await resolveAuthenticatedStaffIdentity(
    "clerk-admin-new",
    identityFor(original.email),
    store,
  );

  assert.equal(result.kind, "matched");
  assert.equal(result.user.id, "legacy-admin");
  assert.equal(result.user.clerkUserId, "clerk-admin-new");
  assert.equal(result.user.role, "admin");
  assert.equal(result.user.status, "active");
  assert.equal(store.state.users.length, 1);
});

test("links an active non-admin account without changing its role or ID", async () => {
  const original = {
    id: "legacy-designer",
    email: "designer@example.test",
    role: "designer",
    status: "active",
    clerkUserId: null,
  };
  const store = createStore({ users: [original] });
  const result = await resolveAuthenticatedStaffIdentity(
    "clerk-designer-new",
    identityFor(original.email),
    store,
  );

  assert.equal(result.kind, "matched");
  assert.equal(result.user.id, "legacy-designer");
  assert.equal(result.user.role, "designer");
  assert.equal(result.user.status, "active");
});

test("links but does not activate a suspended existing account", async () => {
  const original = {
    id: "legacy-suspended",
    email: "suspended@example.test",
    role: "designer",
    status: "suspended",
    clerkUserId: null,
  };
  const store = createStore({ users: [original] });
  const result = await resolveAuthenticatedStaffIdentity(
    "clerk-suspended-new",
    identityFor(original.email),
    store,
  );

  assert.equal(result.kind, "matched");
  assert.equal(result.user.status, "suspended");
});

test("keeps invitation onboarding for a verified pending invite", async () => {
  const store = createStore({
    invitations: [{ email: "invited@example.test", role: "designer" }],
  });
  const result = await resolveAuthenticatedStaffIdentity(
    "clerk-invited",
    identityFor("invited@example.test"),
    store,
  );

  assert.equal(result.kind, "matched");
  assert.equal(result.user.id, "clerk-invited");
  assert.equal(result.user.clerkUserId, "clerk-invited");
  assert.equal(result.user.role, "designer");
  assert.equal(result.user.status, "active");
  assert.equal(store.state.invitations.length, 0);
});

test("does not create an account for a new user without an invitation", async () => {
  const store = createStore();
  const result = await resolveAuthenticatedStaffIdentity(
    "clerk-new-user",
    identityFor("new@example.test"),
    store,
  );

  assert.equal(result.kind, "not_found");
  assert.equal(store.state.users.length, 0);
});

test("rejects duplicate or ambiguous staff email matches without linking", async () => {
  const store = createStore({
    users: [
      { id: "staff-one", email: "same@example.test", role: "designer", status: "active", clerkUserId: null },
      { id: "staff-two", email: "SAME@example.test", role: "manager", status: "active", clerkUserId: null },
    ],
  });
  const result = await resolveAuthenticatedStaffIdentity(
    "clerk-ambiguous",
    identityFor("same@example.test"),
    store,
  );

  assert.equal(result.kind, "ambiguous");
  assert.equal(store.state.claimCalls, 0);
  assert.equal(store.state.users.every((user) => user.clerkUserId === null), true);
});

test("resolves an already-linked Clerk identity without relinking", async () => {
  const store = createStore({
    users: [{
      id: "stable-staff-id",
      email: "linked@example.test",
      role: "admin",
      status: "active",
      clerkUserId: "clerk-already-linked",
    }],
  });
  const result = await resolveAuthenticatedStaffIdentity(
    "clerk-already-linked",
    async () => {
      throw new Error("A linked identity should not need an email lookup.");
    },
    store,
  );

  assert.equal(result.kind, "matched");
  assert.equal(result.user.id, "stable-staff-id");
  assert.equal(store.state.claimCalls, 0);
  assert.equal(store.state.provisionCalls, 0);
});

test("refuses to link an unverified Clerk email", async () => {
  const store = createStore({
    users: [{
      id: "staff-unverified",
      email: "unverified@example.test",
      role: "designer",
      status: "active",
      clerkUserId: null,
    }],
  });
  const result = await resolveAuthenticatedStaffIdentity(
    "clerk-unverified",
    identityFor("unverified@example.test", "unverified"),
    store,
  );

  assert.equal(result.kind, "unverified");
  assert.equal(store.state.users[0].clerkUserId, null);
  assert.equal(store.state.provisionCalls, 0);
});

test("does not steal a staff record already linked to another Clerk identity", async () => {
  const store = createStore({
    users: [{
      id: "staff-owned",
      email: "owned@example.test",
      role: "designer",
      status: "active",
      clerkUserId: "clerk-owner",
    }],
  });
  const result = await resolveAuthenticatedStaffIdentity(
    "clerk-impostor",
    identityFor("owned@example.test"),
    store,
  );

  assert.equal(result.kind, "conflict");
  assert.equal(store.state.users[0].clerkUserId, "clerk-owner");
});
