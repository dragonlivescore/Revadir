import { describe, it, expect, afterEach, vi } from "vitest";
import { DataService } from "../js/services/data-service.js";
import { LeaderboardUI, buildLiveMarqueeInnerHTML } from "../js/ui/leaderboard-ui.js";
import { adminTournamentSetupMixin } from "../js/app/admin/tournament-setup.js";

function createFakeBarElement() {
  const classes = new Set(["hidden", "dgl-marquee-bar"]);
  const styleProps = {};
  let innerHtmlWrites = 0;
  let html = "";
  return {
    classList: {
      toggle(cls, force) {
        const shouldAdd = typeof force === "boolean" ? force : !classes.has(cls);
        if (shouldAdd) classes.add(cls);
        else classes.delete(cls);
      },
      contains(cls) {
        return classes.has(cls);
      }
    },
    style: {
      setProperty(k, v) {
        styleProps[k] = v;
      },
      getPropertyValue(k) {
        return styleProps[k] || "";
      }
    },
    get innerHTML() {
      return html;
    },
    set innerHTML(val) {
      innerHtmlWrites++;
      html = String(val);
    },
    get _writes() {
      return innerHtmlWrites;
    }
  };
}

describe("Live Marquee Ticker & Hole-in-One Sparkle Mode", () => {
  const origDocument = globalThis.document;

  afterEach(() => {
    globalThis.document = origDocument;
    LeaderboardUI.resetRenderCache();
  });

  it("normalizes marquee settings safely and reflects changes in _computeCheapSignature", () => {
    const base = DataService.normalizeTournament({
      settings: {
        name: "Giải Test",
        marqueeEnabled: true,
        marqueeText: "  Chúc mừng\n\tGolfer Nguyễn Văn A   ghi HIO!  ",
        marqueeHoleInOne: false
      }
    });

    expect(base.settings.marqueeEnabled).toBe(true);
    expect(base.settings.marqueeText).toBe("Chúc mừng Golfer Nguyễn Văn A ghi HIO!");
    expect(base.settings.marqueeHoleInOne).toBe(false);

    const hioOn = DataService.normalizeTournament({
      settings: {
        ...base.settings,
        marqueeHoleInOne: true
      }
    });
    expect(hioOn.settings.marqueeHoleInOne).toBe(true);

    const sig1 = DataService._computeCheapSignature(base);
    const sig2 = DataService._computeCheapSignature(hioOn);
    expect(sig1).not.toBe(sig2);

    const disabled = DataService.normalizeTournament({
      settings: {
        ...base.settings,
        marqueeEnabled: false
      }
    });
    expect(DataService._computeCheapSignature(disabled)).not.toBe(sig1);
  });

  it("buildLiveMarqueeInnerHTML renders normal vs Hole-in-One sparkle markup and escapes XSS", () => {
    const normalHtml = buildLiveMarqueeInnerHTML({
      text: 'Thông báo <script>alert(1)</script> "quan trọng"',
      holeInOne: false
    });
    expect(normalHtml).toContain("📢 THÔNG BÁO");
    expect(normalHtml).not.toContain("<script>");
    expect(normalHtml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(normalHtml).not.toContain("dgl-marquee-text--hio");

    const hioHtml = buildLiveMarqueeInnerHTML({
      text: "Chúc mừng Golfer Trần B ghi Hole in One Hố 12!",
      holeInOne: true
    });
    expect(hioHtml).toContain("⛳ HOLE IN ONE ✨");
    expect(hioHtml).toContain("dgl-marquee-text--hio");
    expect(hioHtml).toContain("dgl-marquee-sparkle");
    expect(hioHtml).toContain("Chúc mừng Golfer Trần B ghi Hole in One Hố 12!");
  });

  it("LeaderboardUI.renderMarqueeBar toggles visibility, HIO class, and avoids DOM writes when unchanged", () => {
    const barEl = createFakeBarElement();
    globalThis.document = {
      getElementById(id) {
        return id === "live-marquee-bar" ? barEl : null;
      }
    };

    const app = {
      state: {
        tournament: {
          settings: {
            marqueeEnabled: true,
            marqueeText: "Chào mừng quý Golfer đến với Dragon Golf Links!",
            marqueeHoleInOne: false
          }
        }
      }
    };

    LeaderboardUI.resetRenderCache();
    LeaderboardUI.renderMarqueeBar(app);
    expect(barEl.classList.contains("hidden")).toBe(false);
    expect(barEl.classList.contains("dgl-marquee-bar--hio")).toBe(false);
    expect(barEl.innerHTML).toContain("📢 THÔNG BÁO");
    expect(barEl.style.getPropertyValue("--marquee-duration")).toMatch(/^\d+s$/);
    const writesAfterFirst = barEl._writes;

    // Re-rendering with same marquee settings must NOT rewrite innerHTML (prevents animation stutter)
    LeaderboardUI.renderMarqueeBar(app);
    expect(barEl._writes).toBe(writesAfterFirst);

    // Switching to Hole-in-One mode updates class & markup
    app.state.tournament.settings.marqueeHoleInOne = true;
    app.state.tournament.settings.marqueeText = "CHÚC MỪNG GOLFER A GHI HOLE IN ONE HỐ 16!";
    LeaderboardUI.renderMarqueeBar(app);
    expect(barEl.classList.contains("hidden")).toBe(false);
    expect(barEl.classList.contains("dgl-marquee-bar--hio")).toBe(true);
    expect(barEl.innerHTML).toContain("⛳ HOLE IN ONE ✨");
    expect(barEl._writes).toBe(writesAfterFirst + 1);

    // Disabling hides and clears bar
    app.state.tournament.settings.marqueeEnabled = false;
    LeaderboardUI.renderMarqueeBar(app);
    expect(barEl.classList.contains("hidden")).toBe(true);
    expect(barEl.classList.contains("dgl-marquee-bar--hio")).toBe(false);
    expect(barEl.innerHTML).toBe("");
  });

  it("saveMarqueeSettings and disableMarqueeSettings call DataService.updateSettings and showToast", async () => {
    const updateSpy = vi.spyOn(DataService, "updateSettings").mockResolvedValue(undefined);
    const toasts = [];
    globalThis.document = {
      getElementById(id) {
        if (id === "admin-marquee-enabled") return { checked: true };
        if (id === "admin-marquee-text") return { value: "  Chúc mừng Golfer A ghi HIO Hố 12!  ", focus: vi.fn() };
        if (id === "admin-marquee-hio") return { checked: true };
        return null;
      }
    };
    const mockApp = {
      ...adminTournamentSetupMixin,
      state: {
        adminUnlocked: true,
        systemAdminLoggedIn: false,
        tournament: { settings: {} }
      },
      showToast: (msg) => toasts.push(msg)
    };

    await mockApp.saveMarqueeSettings();
    expect(updateSpy).toHaveBeenCalledWith({
      marqueeEnabled: true,
      marqueeText: "Chúc mừng Golfer A ghi HIO Hố 12!",
      marqueeHoleInOne: true
    });
    expect(toasts.some((m) => m.includes("Hole-in-One"))).toBe(true);

    await mockApp.disableMarqueeSettings();
    expect(updateSpy).toHaveBeenLastCalledWith({ marqueeEnabled: false });
    updateSpy.mockRestore();
  });
});
