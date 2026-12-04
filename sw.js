/**
 * DuitKu Web Push Service Worker
 * Delivers real-time OS / Device notifications (Desktop & Android/Mobile Browser)
 * even when the browser tab is minimized or in the background.
 */
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let payload = {
    id: Date.now(),
    title: "DuitKu",
    message: "Ada pembaruan baru untuk akun DuitKu kamu.",
    tag: "duitku-notif-general",
    url: "/index.html"
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    } catch (_) {
      payload.message = event.data.text() || payload.message;
    }
  }

  const notifOptions = {
    body: payload.message,
    tag: payload.tag || `duitku-notif-${payload.id}`,
    vibrate: [0, 260, 120, 260],
    renotify: true,
    silent: false,
    data: {
      id: payload.id,
      url: payload.url || "/index.html"
    }
  };

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(payload.title || "DuitKu", notifOptions),
      self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
        clientList.forEach((client) => {
          client.postMessage({
            type: "DUITKU_PUSH_RECEIVED",
            payload
          });
        });
      })
    ])
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || "/index.html";

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ("focus" in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return null;
    })
  );
});
