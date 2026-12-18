export type NotificationIdentity = { id: number };

export type NotificationSoundState = {
  detectedIds: Set<number> | null;
  pendingIds: number[];
  playedIds: Set<number>;
  suppressedIds: Set<number>;
};

export function createNotificationSoundState(): NotificationSoundState {
  return {
    detectedIds: null,
    pendingIds: [],
    playedIds: new Set<number>(),
    suppressedIds: new Set<number>(),
  };
}

export function trackNotificationArrivals(
  existingIds: Set<number> | null,
  notifications: readonly NotificationIdentity[],
): { seenIds: Set<number>; newIds: number[] } {
  const seenIds = existingIds ?? new Set<number>();
  if (!existingIds) {
    for (const notification of notifications) seenIds.add(notification.id);
    return { seenIds, newIds: [] };
  }

  const newIds: number[] = [];
  for (const notification of notifications) {
    if (seenIds.has(notification.id)) continue;
    seenIds.add(notification.id);
    newIds.push(notification.id);
  }
  return { seenIds, newIds };
}

export function filterNotificationSoundIds(
  newIds: readonly number[],
  suppressedIds: ReadonlySet<number>,
): number[] {
  return newIds.filter((id) => !suppressedIds.has(id));
}

export function ingestNotificationSnapshot(
  state: NotificationSoundState,
  notifications: readonly NotificationIdentity[],
  suppressedIds: ReadonlySet<number>,
): number[] {
  for (const id of suppressedIds) {
    state.suppressedIds.add(id);
  }
  if (state.pendingIds.length > 0 && state.suppressedIds.size > 0) {
    state.pendingIds = state.pendingIds.filter((id) => !state.suppressedIds.has(id));
  }

  const tracked = trackNotificationArrivals(state.detectedIds, notifications);
  state.detectedIds = tracked.seenIds;

  const newlyQueued: number[] = [];
  for (const id of tracked.newIds) {
    if (
      state.suppressedIds.has(id) ||
      state.playedIds.has(id) ||
      state.pendingIds.includes(id)
    ) {
      continue;
    }
    state.pendingIds.push(id);
    newlyQueued.push(id);
  }
  return newlyQueued;
}

export function suppressNotificationSoundId(
  state: NotificationSoundState,
  notificationId: number,
): void {
  state.suppressedIds.add(notificationId);
  state.pendingIds = state.pendingIds.filter((id) => id !== notificationId);
}

export function playPendingNotificationSounds(
  state: NotificationSoundState,
  context: AudioContext | null,
  playTone: (context: AudioContext, delaySeconds?: number) => boolean = playNotificationTone,
): number[] {
  if (!context || context.state !== "running" || state.pendingIds.length === 0) {
    return [];
  }

  const played: number[] = [];
  const remaining: number[] = [];
  let scheduledIndex = 0;

  for (const id of state.pendingIds) {
    if (state.suppressedIds.has(id) || state.playedIds.has(id)) {
      continue;
    }
    if (playTone(context, scheduledIndex * 0.24)) {
      state.playedIds.add(id);
      played.push(id);
      scheduledIndex += 1;
    } else {
      remaining.push(id);
    }
  }

  state.pendingIds = remaining;
  return played;
}

export function playNotificationTone(context: AudioContext, delaySeconds = 0): boolean {
  try {
    const startAt = context.currentTime + Math.max(0, delaySeconds);
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(660, startAt);
    oscillator.frequency.exponentialRampToValueAtTime(880, startAt + 0.08);
    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.exponentialRampToValueAtTime(0.035, startAt + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.21);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(startAt);
    oscillator.stop(startAt + 0.22);
    return true;
  } catch {
    return false;
  }
}
