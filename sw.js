// 알림만 맡는다. 화면이나 자료는 저장하지 않으므로 새 버전이 늦게 보이는 일이 없다.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let n = {}; try { n = e.data.json(); } catch { /* 내용 없음 */ }
  e.waitUntil(self.registration.showNotification(n.title || '출결관리', { body: n.body || '', tag: n.tag || 'note', icon: 'android-chrome-192x192.png?v=3', data: { go: n.go } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close(); const go = /^[a-z]+$/.test((e.notification.data || {}).go || '') ? e.notification.data.go : 'dashboard';
  e.waitUntil((async () => {
    const w = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).find((c) => new URL(c.url).pathname === new URL('./', self.registration.scope).pathname);
    if (w) { w.postMessage({ go }); try { await w.focus(); return; } catch { /* 새로 연다 */ } }
    await self.clients.openWindow('./#' + go);
  })());
});
