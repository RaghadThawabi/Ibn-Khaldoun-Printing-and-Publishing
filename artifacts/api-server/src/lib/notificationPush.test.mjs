import assert from "node:assert/strict";
import { test } from "node:test";

if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = "postgresql://localhost/push_test";
}

const {
  enqueueNotificationPushOutboxSafely,
  fingerprintPushEndpoint,
  hasValidPushConfiguration,
  isAllowedPushEndpoint,
  matchesBearerSecret,
  sameOriginRequest,
} = await import("./notificationPush.ts");

test("accepts HTTPS browser push services and rejects arbitrary or unsafe endpoints", () => {
  assert.equal(isAllowedPushEndpoint("https://fcm.googleapis.com/send/token"), true);
  assert.equal(
    isAllowedPushEndpoint("https://updates.push.services.mozilla.com/wpush/token"),
    true,
  );
  assert.equal(isAllowedPushEndpoint("https://web.push.apple.com/token"), true);
  assert.equal(isAllowedPushEndpoint("http://fcm.googleapis.com/send/token"), false);
  assert.equal(isAllowedPushEndpoint("https://127.0.0.1/private"), false);
  assert.equal(isAllowedPushEndpoint("https://example.com/push"), false);
  assert.equal(isAllowedPushEndpoint("https://user:pass@fcm.googleapis.com/x"), false);
});

test("fingerprints endpoints without returning the capability URL", () => {
  const endpoint = "https://fcm.googleapis.com/send/private-capability";
  const fingerprint = fingerprintPushEndpoint(endpoint);
  assert.equal(fingerprint.length, 64);
  assert.equal(fingerprint, fingerprintPushEndpoint(endpoint));
  assert.notEqual(fingerprint, endpoint);
});

test("requires same-origin HTTPS requests and constant-time bearer secret matching", () => {
  assert.equal(sameOriginRequest("https://app.example.test", "app.example.test"), true);
  assert.equal(sameOriginRequest("https://attacker.example", "app.example.test"), false);
  assert.equal(sameOriginRequest(undefined, "app.example.test"), false);
  assert.equal(matchesBearerSecret("Bearer test-secret", "test-secret"), true);
  assert.equal(matchesBearerSecret("Bearer wrong-secret", "test-secret"), false);
  assert.equal(matchesBearerSecret("Basic test-secret", "test-secret"), false);
  assert.equal(matchesBearerSecret("Bearer test-secret", undefined), false);
});

test("keeps push configuration disabled without explicit development configuration", () => {
  const original = process.env.WEB_PUSH_ENABLED;
  process.env.WEB_PUSH_ENABLED = "false";
  assert.equal(hasValidPushConfiguration(), false);
  if (original === undefined) delete process.env.WEB_PUSH_ENABLED;
  else process.env.WEB_PUSH_ENABLED = original;
});

test("outbox write failures are logged without leaking the error or notification content", async () => {
  const warnings = [];
  const log = { warn: (...args) => warnings.push(args) };
  await assert.doesNotReject(() =>
    enqueueNotificationPushOutboxSafely(
      37,
      async () => {
        throw new Error("private endpoint and notification text");
      },
      log,
    ),
  );
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0][0].notificationId, 37);
  assert.equal(JSON.stringify(warnings).includes("private endpoint"), false);
  assert.equal(JSON.stringify(warnings).includes("notification text"), false);
});
