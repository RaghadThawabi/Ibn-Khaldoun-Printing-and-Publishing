import assert from "node:assert/strict";
import test from "node:test";
import {
  filterNotificationSoundIds,
  playNotificationTone,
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

test("system-notified IDs are excluded from in-page sound candidates", () => {
  assert.deepEqual(
    filterNotificationSoundIds([4, 5, 6], new Set([5])),
    [4, 6],
  );
});

test("one notification schedules a short Web Audio tone", () => {
  const calls = [];
  const audioParam = {
    setValueAtTime: (...args) => calls.push(["set", ...args]),
    exponentialRampToValueAtTime: (...args) => calls.push(["ramp", ...args]),
  };
  const context = {
    currentTime: 1,
    state: "running",
    destination: {},
    createOscillator: () => ({
      type: "",
      frequency: audioParam,
      connect: (node) => calls.push(["oscillator-connect", node]),
      start: (time) => calls.push(["start", time]),
      stop: (time) => calls.push(["stop", time]),
    }),
    createGain: () => ({
      gain: audioParam,
      connect: (node) => calls.push(["gain-connect", node]),
    }),
  };

  assert.equal(playNotificationTone(context), true);
  assert.ok(calls.some(([name, time]) => name === "start" && time === 1));
  assert.ok(calls.some(([name, time]) => name === "stop" && time === 1.22));
});
