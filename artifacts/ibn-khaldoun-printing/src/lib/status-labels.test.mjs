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

test("designer task list has mobile cards and preserves the desktop table and details route", () => {
  const source = fs.readFileSync(
    new URL("../pages/designer-tasks.tsx", import.meta.url),
    "utf8",
  );
  const css = fs.readFileSync(new URL("../index.css", import.meta.url), "utf8");
  assert.ok(source.includes("designer-tasks-table"));
  assert.ok(source.includes('className="designer-task-mobile-list"'));
  assert.ok(source.includes("designer-task-mobile-card"));
  assert.ok(source.includes("link-task-details-"));
  assert.ok(source.includes("mobile-link-task-details-"));
  assert.ok(source.includes("task.taskStatus === 'paused'"));
  assert.ok(source.includes("task.productName"));
  assert.ok(source.includes("task.customerName"));
  assert.ok(source.includes("task.branchName"));
  assert.ok(source.includes("task.quantity"));
  assert.ok(source.includes("task.assignmentPriority"));
  assert.ok(source.includes("task.assignmentDueDate"));
  assert.ok(source.includes("displayStageStatus(designStatusLabels, task.designStatus)"));
  assert.ok(source.includes("<th>الطلب / العميل</th><th>المنتج</th><th>الفرع والكمية</th><th>الموعد</th><th>الأولوية</th><th>حالة التصميم</th>"));
  assert.ok(css.includes("@media(max-width:700px){.designer-task-mobile-list{display:grid;gap:10px}.designer-tasks-page .designer-table-frame{display:none}}"));
  assert.ok(!source.includes("<DesignerWorkflowPanel"));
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

test("mobile navigation preserves role-allowed links and closes with selection, outside click, and Escape", () => {
  const app = fs.readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
  const css = fs.readFileSync(new URL("../index.css", import.meta.url), "utf8");
  const topbarStart = app.indexOf('<header className="topbar">');
  const topbarEnd = app.indexOf("</header>", topbarStart);
  assert.ok(app.includes("const mobileNavigation = role === 'designer'"));
  assert.ok(app.includes("visibleNavigation.map(([href, label, Icon])"));
  assert.ok(app.includes("role === 'admin' ? [['/designer-tasks/archive'"));
  assert.ok(app.slice(topbarStart, topbarEnd).includes('className="mobile-navigation"'));
  assert.ok(app.includes("aria-expanded={mobileMenuOpen}"));
  assert.ok(app.includes("event.key === 'Escape'"));
  assert.ok(app.includes("document.addEventListener('pointerdown', closeOnOutsideClick)"));
  assert.ok(app.includes("onClick={() => setMobileMenuOpen(false)}"));
  assert.ok(css.includes(".mobile-navigation-panel"));
  assert.ok(css.includes("overflow-y:auto"));
  assert.ok(css.includes(".topbar{position:sticky"));
  assert.ok(!css.includes(".mobile-navigation{display:block;position:fixed"));
});

test("mobile plate cards preserve grouped-product data, source downloads, and removal action", () => {
  const page = fs.readFileSync(
    new URL("../pages/prepress-plates.tsx", import.meta.url),
    "utf8",
  );
  const css = fs.readFileSync(new URL("../index.css", import.meta.url), "utf8");
  for (const field of [
    "item.productName",
    "item.orderNumber",
    "item.customerName",
    "item.originalDesignerName",
    "item.quantity",
    "item.material",
    "item.fileName",
  ]) assert.ok(page.includes(field), `mobile plate cards should retain ${field}`);
  assert.ok(page.includes("storageDownloadUrl(item.objectPath)"));
  assert.ok(page.includes("button-remove-plate-item-mobile-"));
  assert.ok(css.includes("@media(max-width:700px){.plate-items-table-wrap{display:none}.plate-items-mobile{display:grid"));
  assert.ok(css.includes(".prepress-plate-layout{grid-template-columns:minmax(0,1fr)"));
});

test("mobile active orders combine primary fields while retaining the unchanged desktop table", () => {
  const app = fs.readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
  const css = fs.readFileSync(new URL("../index.css", import.meta.url), "utf8");
  const orders = app.slice(app.indexOf("function Orders()"), app.indexOf("type ItemDraft"));
  const narrowCss = css.slice(css.indexOf("@media(max-width:359px){"));
  assert.ok(orders.includes("{!showCancelled && <div className=\"orders-mobile-list\""));
  assert.ok(orders.includes('href={`/orders/${o.id}`} className="orders-mobile-card"'));
  assert.ok(orders.includes('{showCancelled && <div className="orders-mobile-list cancelled-orders-mobile-list"'));
  assert.ok(orders.includes('className="orders-mobile-card cancelled-orders-mobile-card"'));
  assert.ok(orders.includes("<ProductWorkflowBadge key={item.id} status={item.workflowStatus} />"));
  assert.ok(orders.includes("تاريخ الإلغاء"));
  assert.ok(orders.includes("سبب الإلغاء"));
  assert.ok(orders.includes("className={`table-wrap orders-desktop-table-wrap"));
  assert.ok(orders.includes("orders-cancelled-table-wrap"));
  for (const label of [
    "الطلب / العميل",
    "الفرع / المنتجات",
    "حالة المنتجات",
  ]) assert.ok(orders.includes(`<dt>${label}</dt>`), `mobile orders must show ${label}`);
  for (const label of [
    "رقم الطلب",
    "العميل",
    "الفرع",
    "حالة المنتجات",
    "المصمم",
    "المسؤول",
    "الموعد المطلوب",
  ]) assert.ok(orders.includes(`<th>${label}</th>`), `desktop orders table must retain ${label}`);
  assert.ok(css.includes("@media(max-width:700px){\n  .orders-active-table-wrap{display:none}"));
  assert.ok(css.includes(".orders-cancelled-table-wrap{display:none}"));
  assert.ok(narrowCss.includes(".orders-mobile-card{grid-template-columns:repeat(2,minmax(0,1fr))"));
});

test("mobile logout uses the existing shared Clerk sign-out flow and closes the menu", () => {
  const app = fs.readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
  const css = fs.readFileSync(new URL("../index.css", import.meta.url), "utf8");
  const shell = app.slice(app.indexOf("function Shell("), app.indexOf("function Dashboard("));
  assert.ok(shell.includes("const signOut = async () => {"));
  assert.ok(shell.includes("resetNotificationClientState();"));
  assert.ok(shell.includes("await queryClient.cancelQueries();"));
  assert.ok(shell.includes("queryClient.clear();"));
  assert.ok(shell.includes("await clerk.signOut({ redirectUrl: basePath || '/' });"));
  assert.ok(shell.includes("setMobileMenuOpen(false);"));
  assert.ok(shell.includes('data-testid="mobile-button-signout"'));
  assert.ok(shell.includes("<span>تسجيل الخروج</span>"));
  assert.ok(shell.includes("<LogOut size={18} aria-hidden=\"true\" />"));
  assert.ok(shell.includes('data-testid="button-signout"'));
  assert.ok(css.includes("grid-template-rows:auto minmax(0,1fr) auto"));
  assert.ok(css.includes(".mobile-navigation-logout:focus-visible"));
});

test("sign-in page keeps Clerk path routing and fits mobile and desktop layouts", () => {
  const app = fs.readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
  const css = fs.readFileSync(new URL("../index.css", import.meta.url), "utf8");
  const signIn = app.slice(app.indexOf("function SignInPage()"), app.indexOf("function SignUpPage()"));
  assert.ok(signIn.includes('className="sign-in-page"'));
  assert.ok(signIn.includes('className="sign-in-brand-panel"'));
  assert.ok(signIn.includes('className="sign-in-mobile-brand"'));
  assert.ok(signIn.includes('<SignIn routing="path" path={`${basePath}/sign-in`} signUpUrl={`${basePath}/sign-up`} />'));
  assert.ok(css.includes(".sign-in-page{min-height:100dvh"));
  assert.ok(css.includes("@media(max-width:900px){\n  .sign-in-page{grid-template-columns:minmax(240px,.72fr)"));
  assert.ok(css.includes("@media(max-width:700px){\n  .sign-in-page{grid-template-columns:minmax(0,1fr)}"));
  assert.ok(css.includes(".sign-in-main .cl-formFieldInput{box-sizing:border-box;width:100%"));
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
    new URL("../pages/designer-task-details.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(source.includes("href={`tel:${task.customerPhone}`}"));
  assert.ok(source.includes("navigator.clipboard.writeText(task.customerPhone)"));
  assert.ok(source.includes("task.orderSource"));
  assert.ok(source.includes("task.orderSourceDetails"));
  assert.ok(source.includes("task.referenceFiles"));
  assert.ok(source.includes("<DesignerWorkflowPanel"));
  assert.ok(source.includes("useListDesignerTaskEvents"));
  assert.ok(source.includes("archivedTaskQuery"));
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
    new URL("../pages/designer-task-details.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(source.includes("task.orderSource"));
  assert.ok(source.includes("task.orderSourceDetails"));
  assert.ok(source.includes("displayStageStatus(orderSourceLabels, task.orderSource)"));
  assert.ok(source.includes("task.referenceFiles"));
  assert.ok(source.includes("existingFiles={task.referenceFiles.map"));
});

test("designer task details route stays designer-only while archive details link to it", () => {
  const app = fs.readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
  const archive = fs.readFileSync(
    new URL("../pages/designer-tasks-archive.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(app.includes('<Route path="/designer-tasks/:itemId">'));
  assert.ok(app.includes("!canSeeDesignerTasks"));
  assert.ok(archive.includes("link-archive-task-details-"));
  assert.ok(archive.includes("`/designer-tasks/${task.itemId}`"));
});
