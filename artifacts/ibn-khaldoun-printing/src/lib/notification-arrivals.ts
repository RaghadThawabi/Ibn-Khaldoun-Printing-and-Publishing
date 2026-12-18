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

export function filterNotificationSoundIds(
  newIds: readonly number[],
  suppressedIds: ReadonlySet<number>,
): number[] {
  return newIds.filter((id) => !suppressedIds.has(id));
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
    oscillator.onended = () => {
      if (import.meta.env?.DEV) {
        console.info('[notification-audio]', 'tone-ended', {
          contextState: context.state,
        });
      }
    };
    oscillator.start(startAt);
    oscillator.stop(startAt + 0.22);
    return true;
  } catch (error) {
    if (import.meta.env?.DEV) {
      console.warn('[notification-audio]', 'tone-scheduling-failed', {
        contextState: context.state,
        errorName: error instanceof Error ? error.name : 'unknown',
      });
    }
    return false;
  }
}
