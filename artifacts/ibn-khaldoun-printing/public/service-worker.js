const PUSH_STATE_DATABASE = "ibn-khaldoun-push-state";
const PUSH_STATE_STORE = "system-alerts";

function openPushStateDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(PUSH_STATE_DATABASE, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(PUSH_STATE_STORE)) {
        request.result.createObjectStore(PUSH_STATE_STORE, { keyPath: "notificationId" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function storeSystemAlertId(notificationId) {
  const database = await openPushStateDatabase();
  await new Promise((resolve, reject) => {
    const transaction = database.transaction(PUSH_STATE_STORE, "readwrite");
    transaction.objectStore(PUSH_STATE_STORE).put({
      notificationId,
      createdAt: Date.now(),
    });
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
  });
  database.close();
}

async function removeSystemAlertId(notificationId) {
  const database = await openPushStateDatabase();
  await new Promise((resolve, reject) => {
    const transaction = database.transaction(PUSH_STATE_STORE, "readwrite");
    transaction.objectStore(PUSH_STATE_STORE).delete(notificationId);
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
  });
  database.close();
}

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      let payload;
      try {
        payload = event.data ? event.data.json() : null;
      } catch {
        return;
      }
      const notificationId = Number(payload?.notificationId);
      if (!Number.isSafeInteger(notificationId) || notificationId < 1) return;
      const target = new URL(
        typeof payload.url === "string" ? payload.url : "/dashboard",
        self.location.origin,
      );
      if (target.origin !== self.location.origin || !target.pathname.startsWith("/")) return;

      const clients = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const visibleClient = clients.find((client) => {
        try {
          return (
            new URL(client.url).origin === self.location.origin &&
            client.visibilityState === "visible"
          );
        } catch {
          return false;
        }
      });
      if (visibleClient) {
        visibleClient.postMessage({
          type: "push-notification-arrived",
          notificationId,
          foreground: true,
        });
        return;
      }

      try {
        await storeSystemAlertId(notificationId);
        await self.registration.showNotification("مطبعة ابن خلدون", {
          body: "لديك تحديث جديد في مساحة العمل.",
          icon: "/ibn-khaldoun-logo.png",
          badge: "/favicon.svg",
          tag: `app-notification-${notificationId}`,
          renotify: false,
          data: { notificationId, url: target.pathname + target.search },
        });
      } catch {
        await removeSystemAlertId(notificationId).catch(() => {});
        return;
      }
      for (const client of clients) {
        client.postMessage({
          type: "push-notification-arrived",
          notificationId,
          systemNotificationShown: true,
        });
      }
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  const target = new URL(
    typeof event.notification.data?.url === "string"
      ? event.notification.data.url
      : "/dashboard",
    self.location.origin,
  );
  event.notification.close();
  event.waitUntil(
    (async () => {
      if (
        target.origin !== self.location.origin ||
        !target.pathname.startsWith("/")
      ) {
        return;
      }
      const clients = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const existing = clients.find((client) => {
        try {
          return new URL(client.url).origin === self.location.origin;
        } catch {
          return false;
        }
      });
      if (existing) {
        await existing.navigate(target.href);
        await existing.focus();
      } else {
        await self.clients.openWindow(target.href);
      }
      // Keep the alert ID until the page consumes it so the in-page tone is not replayed.
    })(),
  );
});
