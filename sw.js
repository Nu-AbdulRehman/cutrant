// Catches audio shared from WhatsApp, and keeps the app opening offline.
const APP_CACHE = "app-v4";
const FILES = ["./", "style.css", "fonts/anybody.woff2", "fonts/hanken-grotesk.woff2", "app.js", "prompt.js", "github.js", "manifest.webmanifest", "icon-192.png"];

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(APP_CACHE).then((c) => c.addAll(FILES)));
});
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  const old = (await caches.keys()).filter((k) => k.startsWith("app-") && k !== APP_CACHE);
  await Promise.all(old.map((k) => caches.delete(k)));
  await self.clients.claim();
})()));

async function receiveShare(request) {
  const file = (await request.formData()).get("audio");
  const ok = file instanceof File && file.size > 0;
  if (ok) {
    const cache = await caches.open("audio");
    await cache.put("./last-audio", new Response(file, { headers: { "Content-Type": file.type || "audio/ogg" } }));
  }
  return Response.redirect(`./?shared=${ok ? 1 : 0}`, 303);
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (e.request.method === "POST" && url.pathname.endsWith("/share")) {
    e.respondWith(receiveShare(e.request));
  } else if (e.request.method === "GET") {
    // Network first, so your edits to prompt.js show up straight away.
    e.respondWith(
      fetch(e.request, { cache: "no-cache" }).catch(() =>
        caches.open(APP_CACHE).then((c) => c.match(e.request, { ignoreSearch: true })).then((r) => r || Response.error())),
    );
  }
});
