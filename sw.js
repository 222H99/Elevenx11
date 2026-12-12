/* Eleven×11 Service Worker
   作用一：缓存主页面，第二次打开时不再重新下载整页 HTML，直接出首屏。
   作用二：提供通知点击回到 App 的最小能力。
   策略（stale-while-revalidate）：
   - 有缓存先在很短时间内等一次线上最新 HTML；拿到且构建号更新就用新的，
     拿不到或没变化就回缓存；后台始终把成功的新 HTML 写回缓存，下次打开即最新。
   - 版本号直接从 HTML 的 app-build meta 提取，不依赖外部 version.json。 */
const E11_VERSION = "2026-12-12v265r129-150000";
const E11_CACHE = "e11-shell-" + E11_VERSION;
const E11_INDEX = "./index.html";
/* 有旧壳缓存时，在线在短等待内优先取一次线上最新 HTML，避免一直停在旧壳；离线则回缓存。 */
const E11_WAIT_FRESH = 150;
const E11_TIMEOUT = 150;

function e11BuildOf(text) {
  if (!text) return "";
  const m = text.match(/name="app-build"\s+content="([^"]+)"/);
  return m ? m[1] : "";
}
function e11Timeout(ms) {
  return new Promise((res) => setTimeout(() => res(null), ms));
}

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    try {
      const c = await caches.open(E11_CACHE);
      await c.add(new Request(E11_INDEX, { cache: "reload" }));
      /* 拆分出来的样式与主逻辑一起预缓存 */
      try {
        const html = await c.match(E11_INDEX);
        const t = html ? await html.text() : "";
        const refs = (t.match(/e11\.css\?v=[^"']+|e11-core\.js\?v=[^"']+/g) || []);
        for (const r of refs) { try { await c.add(new Request("./" + r, { cache: "reload" })); } catch (_) {} }
      } catch (_) {}
    } catch (_) {}
    try { await self.skipWaiting(); } catch (_) {}
  })());
});

let __e11NavDone = false;
self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    let hadOld = false;
    try {
      const keys = await caches.keys();
      hadOld = keys.some((k) => k.indexOf("e11-shell-") === 0 && k !== E11_CACHE);
      /* ⚠ 只清自己的页面壳缓存。
         以前这里是 keys.map 删掉「除当前壳以外的一切」，把 e11-backup（手动备份）、
         e11-bg（背景图）、表情包缓存一起删了——每次换版本，用户的手动备份列表就整排消失，
         背景/表情图也跟着丢，看起来像“更新后数据莫名其妙少了”。
         备份/图库不属于页面壳，任何时候都不许被版本清理删掉。 */
      const stale = keys.filter((k) => k.indexOf("e11-shell-") === 0 && k !== E11_CACHE);
      await Promise.all(stale.map((k) => caches.delete(k).catch(() => null)));
    } catch (_) {}
    try { await self.clients.claim(); } catch (_) {}
    try {
      const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const c of wins) {
        try { c.postMessage({ type: "build", ver: E11_VERSION }); } catch (_) {}
        try { c.postMessage({ type: "e11-build", build: E11_VERSION }); } catch (_) {}
        try { c.postMessage({ type: "e11-sw-activated", build: E11_VERSION }); } catch (_) {}
      }
    } catch (_) {}
    /* 旧版 PWA 自己身上没有升级逻辑，装了旧版的人打开就一直停在旧页面。
       只要这一版 SW 接管（旧缓存存在就说明是「换版」而不是首次安装），
       就把还在旧页面的窗口直接导航到线上最新页。首次安装不动。 */
    if (hadOld && !__e11NavDone) {
      __e11NavDone = true;
      /* 注意：这里绝对不能 await navigate。
         navigate 触发的这次加载还要走本 SW 的 fetch 事件，而 fetch 事件要等 activate
         完成才派发，在 activate 里 await 就是自己等自己，页面会一直转圈。 */
      setTimeout(() => {
        self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((ws) => {
          for (const c of ws) {
            try {
              if (!c.url || c.url.indexOf("http") !== 0) continue;
              if (c.url.indexOf("__e11sw=") !== -1) continue;
              const u = new URL(c.url);
              u.searchParams.set("__e11sw", E11_VERSION);
              c.navigate(u.href).catch(() => {});
            } catch (_) {}
          }
        }).catch(() => {});
      }, 1000);
    }
  })());
});

function offlineResponse() {
  return new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<body style="margin:0;background:#000;color:#fff;font:15px -apple-system,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh">' +
    '网络不可用，请连网后重试</body>',
    { headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
}

async function e11Navigate(request, event) {
  const cache = await caches.open(E11_CACHE);
  const cached = await cache.match(E11_INDEX);
  let netUrl = request.url;
  try {
    const u = new URL(request.url);
    u.searchParams.set("__e11entry", Date.now().toString(36));
    netUrl = u.href;
  } catch (_) {}

  const network = fetch(netUrl, { cache: "no-store" }).then(async (r) => {
    if (r && r.ok) {
      try { await cache.put(E11_INDEX, r.clone()); } catch (_) {}
    }
    return r;
  }).catch(() => null);

  /* 首次无缓存：必须等网络，失败才回离线页 */
  if (!cached) {
    const r = await network;
    if (r) return r;
    return offlineResponse();
  }

  const cachedText = await cached.clone().text().catch(() => "");
  const cachedBuild = e11BuildOf(cachedText);

  /* 有缓存：后台刷新缓存；本次在短时间内等一次线上最新 HTML。 */
  try { event.waitUntil(network.catch(() => null)); } catch (_) {}
  const fresh = await Promise.race([network, e11Timeout(E11_WAIT_FRESH)]);

  if (fresh && fresh.ok) {
    const freshText = await fresh.clone().text().catch(() => "");
    const freshBuild = e11BuildOf(freshText);
    /* 线上有更新（构建号不同且能解析出来）→ 用新页面；否则回缓存。 */
    if (freshBuild && (!cachedBuild || freshBuild !== cachedBuild)) {
      return fresh;
    }
  }
  return cached;
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  let url;
  try { url = new URL(req.url); } catch (_) { return; }
  if (url.origin !== self.location.origin) return;
  if (req.mode === "navigate" || (req.destination === "document" && url.pathname.endsWith("/"))) {
    e.respondWith(e11Navigate(req, e));
    return;
  }
  /* v102：拆分后多了 e11.css / e11-core.js，必须进缓存，否则离线打开无样式无逻辑。
     它们的 URL 带 ?v=构建号，换版本自动换键，所以这里敢直接缓存优先。 */
  /* 老版本把 buji.html 当成缓存优先，导致手机上永远停在旧的布叽岛页 */
  if (url.pathname.endsWith("/buji.html")) {
    e.respondWith((async () => {
      try {
        const r = await fetch(req, { cache: "no-store" });
        if (r && r.ok) { try { const c = await caches.open(E11_CACHE); await c.put(req, r.clone()); } catch (_) {} return r; }
      } catch (_) {}
      try { const c = await caches.open(E11_CACHE); const hit = await c.match(req); if (hit) return hit; } catch (_) {}
      try { return Response.redirect(new URL("./index.html", self.location.href).href, 302); } catch (_) { return Response.error(); }
    })());
    return;
  }
  if (req.destination === "style" || req.destination === "script" || req.destination === "image" || req.destination === "font") {
    e.respondWith((async () => {
      try {
        const cache = await caches.open(E11_CACHE);
        const hit = await cache.match(req);
        if (hit) return hit;
        const r = await fetch(req);
        if (r && r.ok) { try { await cache.put(req, r.clone()); } catch (_) {} }
        return r;
      } catch (_) { return Response.error(); }
    })());
    return;
  }
  /* sw.js 自身永远走网络，保证下次启动能拿到新版本 */
  if (url.pathname.endsWith("/sw.js")) return;
});

self.addEventListener("message", (e) => {
  const d = e.data || {};
  try {
    if (d.type === "query-build" || d.type === "e11-build") {
      if (e.source) e.source.postMessage({ type: "e11-build", build: E11_VERSION });
    }
    if (d.type === "skip-waiting") self.skipWaiting();
    /* 手动「检查更新」：把线上最新 HTML 抓一次写进缓存，页面随后 reload 就是新版 */
    if (d.type === "e11-refresh-shell") {
      e.waitUntil((async () => {
        let ok = false;
        try {
          const r = await fetch(new URL(E11_INDEX, self.registration.scope).href + "?__e11f=" + Date.now().toString(36), { cache: "reload" });
          if (r && r.ok) {
            const c = await caches.open(E11_CACHE);
            await c.put(E11_INDEX, r.clone());
            ok = true;
          }
        } catch (_) {}
        try { if (e.source) e.source.postMessage({ type: "e11-refresh-done", ok }); } catch (_) {}
      })());
    }
  } catch (_) {}
});

self.addEventListener("notificationclick", (e) => {
  try { e.notification.close(); } catch (_) {}
  const data = (e.notification && e.notification.data) || {};
  const view = data.view || "view-chat";
  const momentId = data.momentId || "";
  const commentId = data.commentId || "";
  const hash = view === "view-moments" ? "#moments" : view === "view-letters" ? "#letters" : view === "view-guestbook" ? "#guestbook" : "#chat";
  let qs = "";
  try {
    const q = new URLSearchParams();
    if (view === "view-moments" && momentId) { q.set("e11mid", momentId); if (commentId) q.set("e11cid", commentId); }
    qs = q.toString() ? ("?" + q.toString()) : "";
  } catch (_) {}
  e.waitUntil((async () => {
    try {
      const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const c of list) {
        if (c.url && c.focus) {
          await c.focus();
          try { c.postMessage({ e11Open: view, momentId: momentId, commentId: commentId }); } catch (_) {}
          return;
        }
      }
      if (self.clients.openWindow) await self.clients.openWindow("./index.html" + qs + hash);
    } catch (_) {}
  })());
});
