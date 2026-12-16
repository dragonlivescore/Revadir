import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import worker, {
  extractSlugFromPageUrl,
  buildTournamentMetaTags,
  rewriteHtmlWithTournamentMeta
} from "../public/_worker.js";

const SAMPLE_INDEX_HTML = `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <title>Dragon Golf Links • Hệ Thống Live Score</title>
  <meta name="description" content="Default desc" />
  <meta property="og:title" content="Dragon Golf Links • Hệ Thống Live Score" />
  <meta property="og:description" content="Default og desc" />
  <meta property="og:image" content="https://dragonlivescore.com/logo-livescore-light.png" />
  <meta property="og:url" content="https://dragonlivescore.com/" />
  <meta name="twitter:title" content="Dragon Golf Links • Hệ Thống Live Score" />
  <meta name="twitter:description" content="Default tw desc" />
  <meta name="twitter:image" content="https://dragonlivescore.com/logo-livescore-light.png" />
</head>
<body><div id="app"></div></body>
</html>`;

// 1x1 transparent PNG base64
const TINY_PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

function createMockCache() {
  const store = new Map();
  return {
    async match(req) {
      const key = typeof req === "string" ? req : req.url;
      const hit = store.get(key);
      return hit ? hit.clone() : undefined;
    },
    async put(req, res) {
      const key = typeof req === "string" ? req : req.url;
      store.set(key, res.clone());
    },
    _store: store
  };
}

describe("Dynamic Open Graph / Link Preview (public/_worker.js)", () => {
  const origFetch = globalThis.fetch;
  const origCaches = globalThis.caches;

  beforeEach(() => {
    globalThis.caches = { default: createMockCache() };
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    globalThis.caches = origCaches;
    vi.restoreAllMocks();
  });

  it("extractSlugFromPageUrl parses tournament slugs and ignores root & static assets", () => {
    expect(extractSlugFromPageUrl(new URL("https://dragonlivescore.com/bffgt"))).toBe("bffgt");
    expect(extractSlugFromPageUrl(new URL("https://dragonlivescore.com/bffgt/?tv=1"))).toBe("bffgt");
    expect(extractSlugFromPageUrl(new URL("https://dragonlivescore.com/?t=Giai-Mua-Xuan"))).toBe("giai-mua-xuan");
    expect(extractSlugFromPageUrl(new URL("https://dragonlivescore.com/"))).toBe("");
    expect(extractSlugFromPageUrl(new URL("https://dragonlivescore.com/index.html"))).toBe("");
    expect(extractSlugFromPageUrl(new URL("https://dragonlivescore.com/robots.txt"))).toBe("");
    expect(extractSlugFromPageUrl(new URL("https://dragonlivescore.com/assets/index-abc.js"))).toBe("");
    expect(extractSlugFromPageUrl(new URL("https://dragonlivescore.com/logo-dragon.jpg"))).toBe("");
  });

  it("buildTournamentMetaTags formats Stroke Play, Match Play, dates, courses, and image URLs safely", () => {
    const strokeMeta = buildTournamentMetaTags(
      "bffgt",
      {
        name: "Giải Golf BFFGT 2026",
        startDate: "2026-12-16",
        courseCombo: "BC",
        activeCourseCombos: ["AB", "BC"],
        formatType: "stroke_net",
        bannerUrl: TINY_PNG_DATA_URI,
        adminPin: "999999"
      },
      "https://dragonlivescore.com",
      7
    );
    expect(strokeMeta.title).toBe("Giải Golf BFFGT 2026 • Dragon Golf Links");
    expect(strokeMeta.ogTitle).toBe("Giải Golf BFFGT 2026");
    expect(strokeMeta.description).toContain("16/12/2026");
    expect(strokeMeta.description).toContain("Sân AB • BC");
    expect(strokeMeta.description).toContain("Đấu gậy (Stroke Play • Net HDC)");
    expect(strokeMeta.image).toBe("https://dragonlivescore.com/api/og-image?slug=bffgt&v=7");
    expect(strokeMeta.url).toBe("https://dragonlivescore.com/bffgt");
    expect(JSON.stringify(strokeMeta)).not.toContain("999999");
    expect(strokeMeta.image).not.toContain("data:image");

    const matchMeta = buildTournamentMetaTags(
      "cup-doi-khang",
      {
        name: "Cúp Đối Kháng Mùa Đông",
        startDate: "2026-12-16",
        endDate: "2026-12-18",
        courseCombo: "CA",
        formatType: "match_play",
        bannerUrl: "https://cdn.example.com/poster.jpg"
      },
      "https://dragonlivescore.com"
    );
    expect(matchMeta.description).toContain("16/12/2026 – 18/12/2026");
    expect(matchMeta.description).toContain("Sân CA");
    expect(matchMeta.description).toContain("Đối kháng (Match Play)");
    expect(matchMeta.image).toBe("https://cdn.example.com/poster.jpg");

    const fallbackMeta = buildTournamentMetaTags("empty-slug", {}, "https://dragonlivescore.com");
    expect(fallbackMeta.image).toBe("https://dragonlivescore.com/logo-livescore-light.png");
  });

  it("rewriteHtmlWithTournamentMeta replaces title/OG tags and escapes HTML special chars", () => {
    const out = rewriteHtmlWithTournamentMeta(SAMPLE_INDEX_HTML, {
      title: 'Giải "A & B" <script> • Dragon Golf Links',
      ogTitle: 'Giải "A & B" <script>',
      description: "16/12/2026 • Sân AB",
      image: "https://dragonlivescore.com/api/og-image?slug=ab&v=2",
      url: "https://dragonlivescore.com/ab"
    });
    expect(out).toContain("<title>Giải &quot;A &amp; B&quot; &lt;script&gt; • Dragon Golf Links</title>");
    expect(out).toContain('<meta property="og:title" content="Giải &quot;A &amp; B&quot; &lt;script&gt;" />');
    expect(out).toContain('<meta property="og:description" content="16/12/2026 • Sân AB" />');
    expect(out).toContain('<meta property="og:image" content="https://dragonlivescore.com/api/og-image?slug=ab&amp;v=2" />');
    expect(out).toContain('<meta property="og:url" content="https://dragonlivescore.com/ab" />');
    expect(out).not.toContain("<script>");
  });

  it("worker.fetch injects dynamic OG tags for /<slug>, supports HEAD, and serves /api/og-image", async () => {
    const fetchMock = vi.fn(async (input) => {
      const target = typeof input === "string" ? input : input.url;
      if (target.includes("/api/dgl/public/bffgt")) {
        return new Response(
          JSON.stringify({
            ok: true,
            revision: 12,
            data: {
              settings: {
                name: "Giải Golf BFFGT 2026",
                startDate: "2026-12-16",
                courseCombo: "AB",
                formatType: "stroke_net",
                bannerUrl: TINY_PNG_DATA_URI
              },
              flights: {}
            }
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("Not Found", { status: 404 });
    });
    globalThis.fetch = fetchMock;

    const assetsFetch = vi.fn(async () => {
      return new Response(SAMPLE_INDEX_HTML, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" }
      });
    });

    const waitUntilPromises = [];
    const ctx = { waitUntil: (p) => waitUntilPromises.push(p) };
    const env = { ASSETS: { fetch: assetsFetch }, POCKETBASE_URL: "https://api.dragonlivescore.com" };

    // 1. GET /bffgt -> rewritten HTML
    const res = await worker.fetch(
      new Request("https://dragonlivescore.com/bffgt", {
        headers: { "User-Agent": "Zalo/24.0" }
      }),
      env,
      ctx
    );
    await Promise.all(waitUntilPromises);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("<title>Giải Golf BFFGT 2026 • Dragon Golf Links</title>");
    expect(html).toContain('<meta property="og:title" content="Giải Golf BFFGT 2026" />');
    expect(html).toContain("16/12/2026 • Sân AB • Đấu gậy (Stroke Play • Net HDC)");
    expect(html).toContain("/api/og-image?slug=bffgt&amp;v=12");

    // 2. HEAD /bffgt -> 200 with empty body
    const headRes = await worker.fetch(
      new Request("https://dragonlivescore.com/bffgt", { method: "HEAD" }),
      env,
      ctx
    );
    expect(headRes.status).toBe(200);
    expect(await headRes.text()).toBe("");

    // 3. GET /api/og-image?slug=bffgt&v=12 -> binary PNG decoded from data URI
    const imgRes = await worker.fetch(
      new Request("https://dragonlivescore.com/api/og-image?slug=bffgt&v=12"),
      env,
      ctx
    );
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get("Content-Type")).toBe("image/png");
    const imgBuf = new Uint8Array(await imgRes.arrayBuffer());
    expect(imgBuf.length).toBeGreaterThan(20);
    // PNG magic header: 0x89 0x50 0x4E 0x47
    expect(imgBuf[0]).toBe(0x89);
    expect(imgBuf[1]).toBe(0x50);
    expect(imgBuf[2]).toBe(0x4e);
    expect(imgBuf[3]).toBe(0x47);

    // 4. GET / (root portal) -> passes straight to ASSETS without extra upstream fetch
    const callsBeforeRoot = fetchMock.mock.calls.length;
    const rootRes = await worker.fetch(new Request("https://dragonlivescore.com/"), env, ctx);
    expect(rootRes.status).toBe(200);
    expect(fetchMock.mock.calls.length).toBe(callsBeforeRoot);
  });

  it("gracefully falls back to unmodified index.html if upstream fails", async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new Error("NETWORK_DOWN");
    });
    const env = {
      ASSETS: {
        fetch: async () =>
          new Response(SAMPLE_INDEX_HTML, {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" }
          })
      }
    };
    const res = await worker.fetch(new Request("https://dragonlivescore.com/broken-slug"), env, {});
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<title>Dragon Golf Links • Hệ Thống Live Score</title>");
  });

  it("public/_routes.json uses valid Cloudflare Pages route patterns", () => {
    const routesPath = path.resolve(process.cwd(), "public/_routes.json");
    const parsed = JSON.parse(fs.readFileSync(routesPath, "utf8"));
    expect(parsed.version).toBe(1);
    expect(Array.isArray(parsed.include)).toBe(true);
    expect(Array.isArray(parsed.exclude)).toBe(true);
    expect(parsed.include).toContain("/*");
    expect(parsed.exclude).toContain("/assets/*");

    for (const rule of [...parsed.include, ...parsed.exclude]) {
      expect(rule.startsWith("/")).toBe(true);
      // Cloudflare Pages only allows `*` at the very end of a rule
      const starIdx = rule.indexOf("*");
      if (starIdx !== -1) {
        expect(starIdx).toBe(rule.length - 1);
      }
    }
  });
});
