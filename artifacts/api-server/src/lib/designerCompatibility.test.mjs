import assert from "node:assert/strict";
import test from "node:test";
import { calculateDesignerCompatibilityPercent } from "./designerCompatibility.ts";

const required = [
  { id: 11, isActive: true },
  { id: 22, isActive: true },
];

test("compatibility is 100 percent when all recorded requirements match active capabilities", () => {
  assert.equal(
    calculateDesignerCompatibilityPercent(required, [
      { id: 11, isActive: true },
      { id: 22, isActive: true },
    ]),
    100,
  );
});

test("compatibility rounds the exact required-capability coverage percentage", () => {
  assert.equal(
    calculateDesignerCompatibilityPercent(
      [{ id: 11, isActive: true }, { id: 22, isActive: true }, { id: 33, isActive: true }],
      [{ id: 11, isActive: true }],
    ),
    33,
  );
});

test("a reliable profile with no matching active capability scores zero", () => {
  assert.equal(
    calculateDesignerCompatibilityPercent(required, [
      { id: 33, isActive: true },
      { id: 44, isActive: false },
    ]),
    0,
  );
});

test("compatibility is unknown when requirements or profile data are unreliable", () => {
  assert.equal(calculateDesignerCompatibilityPercent([], [{ id: 11, isActive: true }]), null);
  assert.equal(calculateDesignerCompatibilityPercent(required, null), null);
  assert.equal(
    calculateDesignerCompatibilityPercent(
      [{ id: 11, isActive: false }],
      [{ id: 11, isActive: true }],
    ),
    null,
  );
});
