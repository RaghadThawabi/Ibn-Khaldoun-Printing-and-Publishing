import assert from "node:assert/strict";
import test from "node:test";
import {
  designerSelectOptionLabel,
  eligibleDesignersForBranch,
} from "./designer-assignment.ts";

const designer = (id, overrides = {}) => ({
  id,
  email: `${id}@example.test`,
  firstName: id,
  lastName: null,
  role: "designer",
  status: "active",
  branchIds: [3],
  ...overrides,
});

test("the selector includes every active designer for the branch and excludes ineligible users", () => {
  const users = [
    designer("high"),
    designer("partial"),
    designer("none"),
    designer("unknown"),
    designer("inactive", { status: "suspended" }),
    designer("wrong-role", { role: "manager" }),
    designer("other-branch", { branchIds: [9] }),
  ];

  assert.deepEqual(
    eligibleDesignersForBranch(users, 3).map((user) => user.id),
    ["high", "partial", "none", "unknown"],
  );
});

test("selector labels distinguish compatibility from recommendation and show unknown honestly", () => {
  assert.equal(
    designerSelectOptionLabel(designer("high"), 100, true),
    "high · التوافق 100% · موصى به",
  );
  assert.equal(
    designerSelectOptionLabel(designer("partial"), 33, false),
    "partial · التوافق 33%",
  );
  assert.equal(
    designerSelectOptionLabel(designer("none"), 0, false),
    "none · التوافق 0%",
  );
  assert.equal(
    designerSelectOptionLabel(designer("unknown"), null, false),
    "unknown · التوافق غير محدد",
  );
});
