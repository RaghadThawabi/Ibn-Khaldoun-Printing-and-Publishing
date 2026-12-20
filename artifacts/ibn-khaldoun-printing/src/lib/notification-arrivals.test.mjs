import assert from "node:assert/strict";
import test from "node:test";
import {
  createNotificationSoundState,
  filterNotificationSoundIds,
  ingestNotificationSnapshot,
  playNotificationTone,
  playPendingNotificationSounds,
  suppressNotificationSoundId,
  trackNotificationArrivals,
} from "./notification-arrivals.ts";
import {
  notificationTitleForUnreadState,
  updateNotificationFavicon,
} from "./notification-visuals.ts";

test("notification tab title adds and removes one visual marker without replacing the base title", () => {
  assert.equal(
    notificationTitleForUnreadState("Ibn Khaldoun Printing", true),
    "(●) Ibn Khaldoun Printing",
  );
  assert.equal(
    notificationTitleForUnreadState("(●) Ibn Khaldoun Printing", true),
    "(●) Ibn Khaldoun Printing",
  );
  assert.equal(
    notificationTitleForUnreadState("(●) Orders · Ibn Khaldoun Printing", false),
    "Orders · Ibn Khaldoun Printing",
  );
});

test("favicon gets an alert badge while unread notifications exist and restores its original URL", () => {
  const previousDocument = globalThis.document;
  const previousImage = globalThis.Image;
  const originalHref = "https://example.test/ibn-khaldoun-logo.png";
  const link = { href: originalHref, dataset: {} };
  const drawingCalls = [];
  globalThis.document = {
    getElementById: () => link,
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        drawImage: (...args) => drawingCalls.push(["drawImage", ...args]),
        beginPath: () => drawingCalls.push(["beginPath"]),
        arc: (...args) => drawingCalls.push(["arc", ...args]),
        fill: () => drawingCalls.push(["fill"]),
        stroke: () => drawingCalls.push(["stroke"]),
      }),
      toDataURL: () => "data:image/png;base64,alert",
    }),
  };
  globalThis.Image = class {
    set src(value) {
      this.source = value;
      this.onload();
    }
  };
  try {
    updateNotificationFavicon(true);
    assert.equal(link.href, "data:image/png;base64,alert");
    assert.ok(drawingCalls.some(([name]) => name === "drawImage"));
    assert.ok(drawingCalls.some(([name]) => name === "arc"));
    updateNotificationFavicon(false);
    assert.equal(link.href, originalHref);
  } finally {
    globalThis.document = previousDocument;
    globalThis.Image = previousImage;
  }
});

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

test("pending notifications survive suspended playback and mark played only after tone succeeds", () => {
  const state = createNotificationSoundState();
  const suspendedContext = { state: "suspended" };
  const runningContext = { state: "running" };

  assert.deepEqual(ingestNotificationSnapshot(state, [{ id: 10 }], new Set()), []);
  assert.deepEqual(state.pendingIds, []);
  assert.equal(state.playedIds.size, 0);

  assert.deepEqual(ingestNotificationSnapshot(state, [{ id: 11 }, { id: 10 }], new Set()), [11]);
  assert.deepEqual(playPendingNotificationSounds(state, suspendedContext, () => true), []);
  assert.deepEqual(state.pendingIds, [11]);
  assert.equal(state.playedIds.has(11), false);

  // Playback failure also retains the pending notification for later recovery.
  assert.deepEqual(playPendingNotificationSounds(state, runningContext, () => false), []);
  assert.deepEqual(state.pendingIds, [11]);
  assert.equal(state.playedIds.has(11), false);

  // Once playback succeeds, the ID moves out of pending into played and does not replay on refetch.
  assert.deepEqual(playPendingNotificationSounds(state, runningContext, () => true), [11]);
  assert.deepEqual(state.pendingIds, []);
  assert.equal(state.playedIds.has(11), true);
  assert.deepEqual(ingestNotificationSnapshot(state, [{ id: 11 }, { id: 10 }], new Set()), []);
  assert.deepEqual(playPendingNotificationSounds(state, runningContext, () => true), []);
});

test("system-alert suppression removes pending IDs and blocks later playback", () => {
  const state = createNotificationSoundState();
  const runningContext = { state: "running" };

  ingestNotificationSnapshot(state, [{ id: 1 }], new Set());
  ingestNotificationSnapshot(state, [{ id: 2 }, { id: 3 }, { id: 1 }], new Set([2]));
  assert.deepEqual(state.pendingIds, [3]);

  suppressNotificationSoundId(state, 3);
  assert.deepEqual(state.pendingIds, []);
  assert.deepEqual(playPendingNotificationSounds(state, runningContext, () => true), []);
});
