// Only for notifications (lib/push.js): the push is empty, so nothing private passes through anyone else, and this asks
// the site what to say. It keeps nothing and never stands between the page and the site.
self.addEventListener("push", (e) => e.waitUntil((async () => {
  const n = await fetch("/api/doing?note=1", { credentials: "include" }).then((r) => (r.ok ? r.json() : null)).catch(() => null) || { title: "docsource", body: "Open docsource to see what's new", url: "/" };
  await self.registration.showNotification(n.title, { body: n.body, icon: "/icons/192.png", tag: "docsource", data: n.url });
})()));
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: "window" }))[0];
    return open ? open.focus() : self.clients.openWindow(e.notification.data || "/");
  })());
});
