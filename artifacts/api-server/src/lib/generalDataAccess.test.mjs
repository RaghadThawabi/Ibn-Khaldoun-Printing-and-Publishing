import assert from "node:assert/strict";
import { mock, test } from "node:test";

mock.module("@clerk/express", {
  exports: {
    getAuth: () => ({ userId: null }),
    clerkClient: { users: { getUser: async () => null } },
  },
});
mock.module("@workspace/db", {
  exports: {
    appUsers: {},
    branches: {},
    db: {},
    invitationBranches: {},
    userBranches: {},
    userInvitations: {},
  },
});

const { normalizeAppRole, requireGeneralDataReadAccess } = await import("./auth.ts");

function runAccessGuard(role) {
  let statusCode = 200;
  let responseBody;
  let nextCalled = false;
  const req = { appUser: { role } };
  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(body) {
      responseBody = body;
      return this;
    },
  };

  requireGeneralDataReadAccess(req, res, () => {
    nextCalled = true;
  });

  return { statusCode, responseBody, nextCalled };
}

test("designers are denied general order and customer read APIs", () => {
  const result = runAccessGuard("designer");
  assert.equal(result.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test("legacy manager role normalizes to unified admin", () => {
  assert.equal(normalizeAppRole("manager"), "admin");
  assert.equal(normalizeAppRole("admin"), "admin");
  assert.equal(normalizeAppRole("accountant"), "accountant");
  assert.equal(normalizeAppRole("unknown_role"), null);
});

test("all non-designer roles retain general order and customer read access", () => {
  for (const role of [
    "admin",
    "order_reception",
    "production_employee",
    "accountant",
    "delivery_coordinator",
  ]) {
    const result = runAccessGuard(role);
    assert.equal(result.nextCalled, true, `${role} should retain access`);
    assert.equal(result.statusCode, 200);
  }
});
