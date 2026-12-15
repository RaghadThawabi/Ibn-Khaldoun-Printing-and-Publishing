import assert from "node:assert/strict";
import fs from "node:fs";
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

test("designer task page removes the separate task status UI while preserving pause/resume controls", () => {
  const source = fs.readFileSync(
    new URL("../pages/designer-tasks.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(!source.includes("<strong>حالة المهمة</strong>"));
  assert.ok(!source.includes("select-task-next-status-"));
  assert.ok(!source.includes("button-save-task-status-"));
  assert.ok(!source.includes("workflow-transition-controls"));
  assert.ok(source.includes("button-pause-task-"));
  assert.ok(source.includes("button-resume-task-"));
  assert.ok(source.includes("input-pause-task-reason-"));
  assert.ok(source.includes("input-pause-task-source-"));
  assert.ok(source.includes("task-event-history"));
});
