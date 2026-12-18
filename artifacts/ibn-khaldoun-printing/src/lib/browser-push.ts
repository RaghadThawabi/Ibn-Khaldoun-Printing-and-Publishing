const pushStateDatabase = "ibn-khaldoun-push-state";
const pushStateStore = "system-alerts";

export type BrowserPushSupport = {
  supported: boolean;
  reason?: "insecure-context" | "missing-api";
};

export function getBrowserPushSupport(): BrowserPushSupport {
  if (
    typeof window === "undefined" ||
    typeof navigator === "undefined" ||
    !window.isSecureContext
  ) {
    return { supported: false, reason: "insecure-context" };
  }
  if (
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    !("Notification" in window)
  ) {
    return { supported: false, reason: "missing-api" };
  }
  return { supported: true };
}

export async function registerBrowserPushWorker(): Promise<ServiceWorkerRegistration> {
  const support = getBrowserPushSupport();
  if (!support.supported) {
    throw new Error("Browser push is not supported in this context.");
  }
  const scope = import.meta.env.BASE_URL || "/";
  const workerUrl = new URL("service-worker.js", window.location.origin + scope);
  return navigator.serviceWorker.register(workerUrl, { scope });
}

export function decodeVapidPublicKey(key: string): ArrayBuffer {
  const padding = "=".repeat((4 - (key.length % 4)) % 4);
  const base64 = (key + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const bytes = new Uint8Array(buffer);
  for (let index = 0; index < raw.length; index += 1) {
    bytes[index] = raw.charCodeAt(index);
  }
  return buffer;
}

export function openPushStateDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(pushStateDatabase, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(pushStateStore)) {
        database.createObjectStore(pushStateStore, { keyPath: "notificationId" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open push state."));
  });
}

export async function consumeSystemAlertIds(): Promise<Set<number>> {
  try {
    const database = await openPushStateDatabase();
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(pushStateStore, "readwrite");
      const store = transaction.objectStore(pushStateStore);
      const request = store.getAll();
      const ids = new Set<number>();
      request.onsuccess = () => {
        const now = Date.now();
        for (const row of request.result as Array<{ notificationId: number; createdAt: number }>) {
          if (now - row.createdAt < 7 * 24 * 60 * 60 * 1000) ids.add(row.notificationId);
          store.delete(row.notificationId);
        }
      };
      request.onerror = () => reject(request.error ?? new Error("Could not read push state."));
      transaction.oncomplete = () => {
        database.close();
        resolve(ids);
      };
      transaction.onerror = () => {
        database.close();
        reject(transaction.error ?? new Error("Could not consume push state."));
      };
    });
  } catch {
    return new Set<number>();
  }
}
