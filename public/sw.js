/**
 * ============================================================================
 * DRAGON GOLF LINKS — OFFLINE-READY PWA SERVICE WORKER
 * ============================================================================
 * - Giúp Caddie đứng ở các hố vùng trũng mất sóng 4G vẫn mở / reload lại được trang
 *   nhập điểm mà không bị màn hình trắng.
 * - Tuyệt đối KHÔNG cache các API dữ liệu động (`/api/*`, PocketBase VPS, RTDB, Firebase Auth).
 * - `/assets/*` (có mã hash của Vite): Cache-First siêu tốc.
 * - Điều hướng trang HTML (`/` hoặc `/<slug>`): Network-First (timeout 4s) -> fallback `/index.html`.
 */

const CACHE_NAME = "dragon-livescore-shell-__BUILD_VERSION__";
const CRITICAL_SHELL_URLS = ["/", "/index.html"];
const OPTIONAL_PRECACHE_URLS = ["/logo-dragon.jpg", "/firebase-config.js", "/manifest.webmanifest"];

function isCacheableResponse(resp) {
  return Boolean(resp && resp.ok && resp.type !== "opaque" && resp.status >= 200 && resp.status < 300);
}

function isValidImmutableAssetResponse(url, resp) {
  if (!isCacheableResponse(resp)) return false;
  const ct = String(resp.headers?.get("content-type") || "").toLowerCase();
  if (ct.includes("text/html")) return false;
  const p = String(url?.pathname || "").toLowerCase();
  if (p.endsWith(".js") || p.endsWith(".mjs")) {
    return ct.includes("javascript") || ct.includes("ecmascript");
  }
  if (p.endsWith(".css")) {
    return ct.includes("text/css");
  }
  return true;
}

self.addEventListener("install", (event) => {
  // Không tự động skipWaiting() để tránh làm lệch HTML/JS giữa chừng khi Caddie đang mở app.
  // Phiên bản mới sẽ chờ người dùng xác nhận qua message { type: "SKIP_WAITING" }.
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      const [criticalRes] = await Promise.all([
        Promise.allSettled(CRITICAL_SHELL_URLS.map((u) => cache.add(u))),
        Promise.allSettled(OPTIONAL_PRECACHE_URLS.map((u) => cache.add(u)))
      ]);
      if (!criticalRes.some((r) => r.status === "fulfilled")) {
        throw new Error("Failed to precache critical App Shell");
      }
    })
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

function shouldBypassCache(url) {
  if (url.pathname.startsWith("/api/")) return true;
  const host = url.hostname.toLowerCase();
  return (
    host.includes("api.dragonlivescore.com") ||
    host.includes("firebasedatabase.app") ||
    host.includes("firebaseio.com") ||
    host.includes("identitytoolkit.googleapis.com") ||
    host.includes("securetoken.googleapis.com")
  );
}

function isImmutableAsset(url) {
  if (url.origin === self.location.origin && url.pathname.startsWith("/assets/")) return true;
  const host = url.hostname.toLowerCase();
  return host === "fonts.gstatic.com" || host === "cdn.sheetjs.com";
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.protocol !== "http:" && url.protocol !== "https:") return;
  if (shouldBypassCache(url)) return;

  // 1. Điều hướng trang SPA (`/` hoặc `/<slug>`): Network-First (4s) -> Fallback App Shell
  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        let timer = null;
        try {
          const controller = new AbortController();
          timer = setTimeout(() => controller.abort(), 4000);
          const networkResp = await fetch(req, { signal: controller.signal });
          const ct = String(networkResp?.headers?.get("content-type") || "").toLowerCase();
          if (
            isCacheableResponse(networkResp) &&
            ct.includes("text/html") &&
            (url.pathname === "/" || url.pathname === "/index.html")
          ) {
            cache.put("/index.html", networkResp.clone()).catch(() => {});
          }
          if (networkResp && networkResp.status >= 500) {
            const cachedShell = (await cache.match("/index.html")) || (await cache.match("/"));
            if (cachedShell) return cachedShell;
          }
          return networkResp;
        } catch (err) {
          const cachedShell = (await cache.match("/index.html")) || (await cache.match("/"));
          if (cachedShell) return cachedShell;
          throw err;
        } finally {
          if (timer) clearTimeout(timer);
        }
      })()
    );
    return;
  }

  // 2. Các bundle có hash của Vite & thư viện tĩnh có version: Cache-First (không cache lỗi / opaque / HTML fallback)
  if (isImmutableAsset(url)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) {
          if (isValidImmutableAssetResponse(url, hit)) return hit;
          cache.delete(req).catch(() => {});
        }
        const resp = await fetch(req);
        if (isValidImmutableAssetResponse(url, resp)) {
          cache.put(req, resp.clone()).catch(() => {});
        }
        return resp;
      })
    );
    return;
  }

  // 3. Các file cấu hình tĩnh (`/firebase-config.js`, `/logo-dragon.jpg`, Google Fonts CSS): Stale-While-Revalidate / Network-First
  if (url.origin === self.location.origin || url.hostname === "fonts.googleapis.com") {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        try {
          const fresh = await fetch(req);
          if (isCacheableResponse(fresh)) {
            cache.put(req, fresh.clone()).catch(() => {});
          }
          return fresh;
        } catch (err) {
          const fallback = await cache.match(req);
          if (fallback && isCacheableResponse(fallback)) return fallback;
          throw err;
        }
      })
    );
  }
});
