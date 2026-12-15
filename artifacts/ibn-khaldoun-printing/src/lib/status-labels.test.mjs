import assert from "node:assert/strict";
import test from "node:test";
import { designerDesignStatusKeys, designStatusLabels } from "./status-labels.ts";

test("designer Design Status dropdown contains exactly the four confirmed options in exact order", () => {
  assert.deepEqual(
    designerDesignStatusKeys.map((key) => designStatusLabels[key]),
    [
      "لم يبدأ",
      "قيد التصميم",
      "بانتظار موافقة العميل",
      "بانتظار موافقة الإدارة",
    ],
  );
  assert.equal(designerDesignStatusKeys.length, 4);
  assert.ok(!designerDesignStatusKeys.includes("approved"));
  assert.ok(!designerDesignStatusKeys.includes("requires_revision"));
});
