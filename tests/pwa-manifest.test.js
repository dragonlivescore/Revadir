import { describe, it, expect, afterEach } from "vitest";
import worker, { buildDynamicManifest } from "../public/_worker.js";
import { navigationMixin } from "../js/app/navigation.js";

describe("Dynamic per-tournament PWA manifest (iOS Add to Home Screen)", () => {
  it("builds tournament-scoped start_url and id for /api/manifest", async () => {
    const req = new Request(
      "https://dragonlivescore.com/api/manifest?t=Giai-Mua-Xuan_2026&name=Gi%E1%BA%A3i%20M%C3%B9a%20Xu%C3%A2n%202026"
    );
    const res = await worker.fetch(req, {}, {});
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("application/manifest+json");

    const json = await res.json();
    expect(json.start_url).toBe("/giai-mua-xuan_2026");
    expect(json.id).toBe("/giai-mua-xuan_2026");
    expect(json.scope).toBe("/");
    expect(json.display).toBe("standalone");
    expect(json.short_name).toBe("Giải Mùa Xuân 2026");
    expect(json.name).toBe("Giải Mùa Xuân 2026 • Dragon Score");
  });

  it("preserves allowed caddieUi flag and strips arbitrary/sensitive query params", () => {
    const url = new URL(
      "https://dragonlivescore.com/api/manifest?t=giai-test&caddieUi=v2&pin=123456&redirect=https://evil.com"
    );
    const manifest = buildDynamicManifest(url);
    expect(manifest.start_url).toBe("/giai-test?caddieUi=v2");
    expect(manifest.id).toBe("/giai-test");
    expect(JSON.stringify(manifest)).not.toContain("123456");
    expect(JSON.stringify(manifest)).not.toContain("evil.com");
  });

  it("sanitizes path traversal / control characters and falls back to root when slug is empty", () => {
    const badSlug = buildDynamicManifest(new URL("https://dragonlivescore.com/api/manifest?t=../../evil//path"));
    expect(badSlug.start_url).toBe("/evil-path");
    expect(badSlug.id).toBe("/evil-path");

    const rootManifest = buildDynamicManifest(new URL("https://dragonlivescore.com/api/manifest"));
    expect(rootManifest.start_url).toBe("/");
    expect(rootManifest.id).toBe("/");
    expect(rootManifest.short_name).toBe("Dragon Score");

    const longName = buildDynamicManifest(
      new URL(
        "https://dragonlivescore.com/api/manifest?t=open-2026&name=" +
          encodeURIComponent("Giải Golf Vô Địch Mở Rộng Dragon Golf Links Mùa Thu 2026\n\r\tTest")
      )
    );
    expect(longName.short_name.length).toBeLessThanOrEqual(24);
    expect(longName.name).not.toMatch(/[\r\n\t]/);
  });

  it("supports HEAD /api/manifest without body", async () => {
    const req = new Request("https://dragonlivescore.com/api/manifest?t=head-check", { method: "HEAD" });
    const res = await worker.fetch(req, {}, {});
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("application/manifest+json");
    expect(await res.text()).toBe("");
  });

  describe("navigationMixin._syncPwaManifest", () => {
    const origDocument = globalThis.document;
    const origWindow = globalThis.window;

    afterEach(() => {
      globalThis.document = origDocument;
      globalThis.window = origWindow;
    });

    it("switches manifest link and apple-mobile-web-app-title between portal and tournament", () => {
      const headChildren = [];
      let manifestLink = {
        id: "app-manifest-link",
        rel: "manifest",
        href: "/manifest.webmanifest",
        parentNode: null,
        getAttribute(attr) {
          return attr === "href" ? this.href : null;
        }
      };
      const appleTitle = {
        id: "apple-app-title",
        content: "Dragon Score",
        getAttribute(attr) {
          return attr === "content" ? this.content : null;
        },
        setAttribute(attr, val) {
          if (attr === "content") this.content = val;
        }
      };

      const fakeHead = {
        appendChild(el) {
          el.parentNode = fakeHead;
          headChildren.push(el);
          if (el.id === "app-manifest-link") manifestLink = el;
        },
        replaceChild(nextEl, oldEl) {
          nextEl.parentNode = fakeHead;
          const idx = headChildren.indexOf(oldEl);
          if (idx >= 0) headChildren[idx] = nextEl;
          else headChildren.push(nextEl);
          if (nextEl.id === "app-manifest-link") manifestLink = nextEl;
        }
      };
      manifestLink.parentNode = fakeHead;
      headChildren.push(manifestLink);

      globalThis.window = { location: { search: "?caddieUi=v2" } };
      globalThis.document = {
        title: "Dragon Golf Links • Hệ Thống Live Score",
        head: fakeHead,
        getElementById(id) {
          if (id === "app-manifest-link") return manifestLink;
          if (id === "apple-app-title") return appleTitle;
          return null;
        },
        querySelector() {
          return null;
        },
        createElement() {
          return {
            id: "",
            rel: "",
            href: "",
            parentNode: null,
            getAttribute(attr) {
              return attr === "href" ? this.href : null;
            }
          };
        }
      };

      navigationMixin._syncPwaManifest("giai-club-2026", "Giải CLB 2026");
      expect(manifestLink.href).toBe("/api/manifest?t=giai-club-2026&name=Gi%E1%BA%A3i+CLB+2026&caddieUi=v2");
      expect(appleTitle.content).toBe("Giải CLB 2026");
      expect(globalThis.document.title).toBe("Giải CLB 2026 • Dragon Golf Links");

      navigationMixin._syncPwaManifest("", "");
      expect(manifestLink.href).toBe("/manifest.webmanifest");
      expect(appleTitle.content).toBe("Dragon Score");
    });
  });
});
