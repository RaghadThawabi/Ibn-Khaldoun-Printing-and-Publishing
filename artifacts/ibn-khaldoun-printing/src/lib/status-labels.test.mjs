import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { designerDesignStatusKeys, designStatusLabels, orderSourceLabels } from "./status-labels.ts";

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

test("designer sidebar navigation has the exact five items in order for designer role only", () => {
  const source = fs.readFileSync(
    new URL("../App.tsx", import.meta.url),
    "utf8",
  );
  const blockMatch = source.match(/const designerSidebarNavigation = \[([\s\S]*?)\] as const;/);
  assert.ok(blockMatch, "designerSidebarNavigation must be defined");
  const labels = [...blockMatch[1].matchAll(/\['[^']+',\s*'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(labels, [
    "الرئيسية",
    "مهامي التصميمية",
    "مكتبة الفرز",
    "البليتات والفرز",
    "أرشيف المهام المنجزة",
  ]);
  assert.ok(source.includes("role === 'designer' ? ("));
});

test("designer dashboard places معادة للتعديل before بانتظار موافقة الإدارة", () => {
  const source = fs.readFileSync(
    new URL("../components/designer-dashboard.tsx", import.meta.url),
    "utf8",
  );
  const returnedIdx = source.indexOf('"معادة للتعديل"');
  const awaitingIdx = source.indexOf('"بانتظار موافقة الإدارة"');
  assert.ok(returnedIdx !== -1 && awaitingIdx !== -1);
  assert.ok(returnedIdx < awaitingIdx);
});

test("designer task details show a clickable customer phone and handle missing numbers", () => {
  const source = fs.readFileSync(
    new URL("../pages/designer-tasks.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(source.includes("رقم التواصل غير متوفر"));
  assert.ok(source.includes("href={`tel:${phone}`}"));
  assert.ok(source.includes("navigator.clipboard.writeText(phone)"));
  assert.ok(source.includes("<CustomerContactDetails phone={task.customerPhone} />"));
});

test("productWorkflowLabels uses plate-neutral Arabic label for ready_for_printing", () => {
  const source = fs.readFileSync(
    new URL("./product-workflow.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(source.includes('ready_for_printing: "جاهز للطباعة"'));
  assert.ok(!source.includes("البليت جاهز للطباعة"));
});

test("orderSourceLabels maps all seven confirmed order sources to Arabic labels", () => {
  assert.deepEqual(orderSourceLabels, {
    whatsapp: "واتساب",
    messenger: "ماسنجر",
    phone: "اتصال هاتفي",
    manager_phone: "هاتف المدير",
    in_person: "حضوري",
    internal: "داخلي",
    other: "أخرى",
  });
});

test("designer task page displays order communication source, reference files, and passes existingFiles to DesignerWorkflowPanel", () => {
  const source = fs.readFileSync(
    new URL("../pages/designer-tasks.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(source.includes("task.orderSource"));
  assert.ok(source.includes("task.orderSourceDetails"));
  assert.ok(source.includes("displayStageStatus(orderSourceLabels, task.orderSource)"));
  assert.ok(source.includes("designer-task-reference-files-"));
  assert.ok(source.includes("task.referenceFiles"));
  assert.ok(source.includes("existingFiles={task.referenceFiles.map"));
});
