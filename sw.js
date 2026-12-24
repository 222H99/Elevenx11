/* 旧站（/Elevenx11/）的"自我注销"Service Worker。
   这个旧地址已经关闭，但它当年注册的 SW 还留在访问过的人的浏览器里，
   会用缓存把旧页面一直吐出来 —— 服务器已经 404，用户却还能打开。
   这里让浏览器在下次检查更新时换上本文件：装上后立刻注销自己，
   之后 /Elevenx11/ 的所有请求都会走网络，只剩 404 或关闭说明。
   注意：不碰 localStorage、不删任何 cache —— 新站与旧站同源，
   动了会把新站的数据和离线缓存一起毁掉。 */
self.addEventListener("install", (e) => { try { self.skipWaiting(); } catch (_) {} });

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    try { await self.registration.unregister(); } catch (_) {}
    try {
      const cs = await self.clients.matchAll({ includeUncontrolled: true, type: "window" });
      for (const c of cs) {
        try { if (c.url && c.url.indexOf("/Elevenx11/") > -1) c.navigate(c.url); } catch (_) {}
      }
    } catch (_) {}
  })());
});

/* 不拦截任何请求：全部走网络 */
self.addEventListener("fetch", () => {});
