import assert from "node:assert/strict";
import test from "node:test";
import {
  playNotificationTone,
  queueNotificationSoundBatch,
  takeNotificationSoundBatch,
  trackNotificationArrivals,
} from "./notification-arrivals.ts";

test("initial notification data establishes a baseline without arrivals", () => {
  const result = trackNotificationArrivals(null, [{ id: 1 }, { id: 2 }]);
  assert.deepEqual(result.newIds, []);
  assert.deepEqual([...result.seenIds], [1, 2]);
});

test("refetches do not repeat sounds for existing notification IDs", () => {
  const seen = new Set([1, 2]);
  const result = trackNotificationArrivals(seen, [{ id: 2 }, { id: 1 }]);
  assert.deepEqual(result.newIds, []);
  assert.equal(result.seenIds, seen);
});

test("only genuinely new notification IDs are reported once", () => {
  const seen = new Set([1]);
  const result = trackNotificationArrivals(seen, [{ id: 1 }, { id: 2 }, { id: 2 }, { id: 3 }]);
  assert.deepEqual(result.newIds, [2, 3]);
  assert.deepEqual(trackNotificationArrivals(result.seenIds, [{ id: 2 }, { id: 3 }]).newIds, []);
});

test("coalesces a detected batch into one pending tone and excludes system alerts", () => {
  const pendingIds = new Set();
  queueNotificationSoundBatch(
    pendingIds,
    [4, 5, 6],
    new Set([5]),
    true,
  );

  assert.deepEqual([...pendingIds], [4, 6]);
  assert.equal(takeNotificationSoundBatch(pendingIds, true, false), false);
  assert.deepEqual([...pendingIds], [4, 6]);
  assert.equal(takeNotificationSoundBatch(pendingIds, true, true), true);
  assert.equal(pendingIds.size, 0);
  assert.equal(takeNotificationSoundBatch(pendingIds, true, true), false);
});

test("hidden tabs neither enqueue nor retain delayed sound batches", () => {
  const pendingIds = new Set([8]);
  queueNotificationSoundBatch(pendingIds, [9], new Set(), false);
  assert.equal(pendingIds.size, 0);

  pendingIds.add(10);
  assert.equal(takeNotificationSoundBatch(pendingIds, false, true), false);
  assert.equal(pendingIds.size, 0);
});

test("notification tone schedules one short Web Audio sound", () => {
  const calls = [];
  const audioParam = {
    setValueAtTime: (...args) => calls.push(["set", ...args]),
    exponentialRampToValueAtTime: (...args) => calls.push(["ramp", ...args]),
  };
  const oscillator = {
    type: "",
    frequency: audioParam,
    connect: (node) => calls.push(["oscillator-connect", node]),
    start: (time) => calls.push(["start", time]),
    stop: (time) => calls.push(["stop", time]),
  };
  const gain = {
    gain: audioParam,
    connect: (node) => calls.push(["gain-connect", node]),
  };
  const context = {
    currentTime: 1,
    destination: {},
    createOscillator: () => oscillator,
    createGain: () => gain,
  };

  assert.equal(playNotificationTone(context, 0.5), true);
  assert.equal(oscillator.type, "sine");
  assert.ok(calls.some(([name, time]) => name === "start" && time === 1.5));
  assert.ok(calls.some(([name, time]) => name === "stop" && time === 1.72));
});
