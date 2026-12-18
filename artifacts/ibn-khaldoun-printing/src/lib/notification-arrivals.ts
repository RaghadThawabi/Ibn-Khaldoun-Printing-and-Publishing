export type NotificationIdentity = { id: number };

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

export function queueNotificationSoundBatch(
  pendingIds: Set<number>,
  newIds: readonly number[],
  suppressedIds: ReadonlySet<number>,
  isVisible: boolean,
): void {
  if (!isVisible) {
    pendingIds.clear();
    return;
  }
  for (const id of newIds) {
    if (!suppressedIds.has(id)) pendingIds.add(id);
  }
}

export function takeNotificationSoundBatch(
  pendingIds: Set<number>,
  isVisible: boolean,
  audioRunning: boolean,
): boolean {
  if (!isVisible) {
    pendingIds.clear();
    return false;
  }
  if (!audioRunning || pendingIds.size === 0) return false;
  pendingIds.clear();
  return true;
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
