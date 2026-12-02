// push-sw.js — imported into the Workbox service worker (vite.config.ts → workbox.importScripts).
// The 09:00 push carries no payload: the text is fixed here. A click opens (or focuses) HOME.
// A push WITH a payload (send-verify alarms, 2026-12-02) brings its own { title, body, tag, url }.
self.addEventListener('push', (event) => {
  let d = null
  try { d = event.data ? event.data.json() : null } catch (e) { d = null }
  if (d && typeof d.title === 'string') {
    event.waitUntil(self.registration.showNotification(d.title, {
      body: String(d.body || ''),
      icon: '/icons/icon-192.png?v=4',
      badge: '/icons/icon-192.png?v=4',
      tag: String(d.tag || 'stanley-alert'),
      renotify: true,
      requireInteraction: true,
      data: { url: typeof d.url === 'string' ? d.url : '/' },
    }))
    return
  }
  event.waitUntil(self.registration.showNotification('Daily brief ready', {
    body: 'Stanley has prepared the daily brief. Open HOME.',
    icon: '/icons/icon-192.png?v=4',
    badge: '/icons/icon-192.png?v=4',
    tag: 'stanley-brief',
    renotify: true,
    data: { url: '/' },
  }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = (event.notification.data && event.notification.data.url) || '/'
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const c of all) {
      if ('focus' in c) {
        await c.focus()
        if ('navigate' in c) await c.navigate(url).catch(() => {})
        return
      }
    }
    await self.clients.openWindow(url)
  })())
})
