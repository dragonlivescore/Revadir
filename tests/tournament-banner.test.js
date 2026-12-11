import { describe, it, expect } from "vitest";
import {
  MAX_BANNER_URL_LENGTH,
  MAX_BANNER_THUMB_LENGTH,
  BANNER_WIDE_RATIO_THRESHOLD,
  sanitizeBannerUrl,
  sanitizeBannerThumbUrl,
  normalizeBannerDisplayMode,
  normalizeBannerMetaPosition,
  normalizeBannerOverlaySize,
  normalizeBannerAspectRatio,
  resolveEffectiveBannerLayout,
  applyLogoFieldsToSettings
} from "../js/services/data/branding.js";
import { DEFAULT_TOURNAMENT_SETTINGS } from "../js/services/data/constants.js";
import { DataService } from "../js/services/data-service.js";
import {
  renderTournamentBannerFrameHTML,
  renderBannerCornerOverlayHTML,
  getBannerOverlayHeightClasses,
  renderBannerVenueMetaStripHTML
} from "../js/ui/leaderboard/helpers.js";

describe("Tournament Banner (Adaptive Split/Full, Portal Cover, Backup & TV Interlude)", () => {
  it("sanitizes banner URLs, blocks XSS schemes, and enforces size caps", () => {
    expect(sanitizeBannerUrl("https://cdn.example.com/banner.webp")).toBe("https://cdn.example.com/banner.webp");
    expect(sanitizeBannerUrl("/banners/opg-2026.jpg")).toBe("/banners/opg-2026.jpg");
    expect(sanitizeBannerUrl("data:image/webp;base64,UklGRh4AAABXRUJQ")).toBe("data:image/webp;base64,UklGRh4AAABXRUJQ");
    expect(sanitizeBannerUrl("javascript:alert(1)")).toBe("");
    expect(sanitizeBannerUrl("data:text/html;base64,PHNjcmlwdD4=")).toBe("");

    const oversized = `data:image/webp;base64,${"A".repeat(MAX_BANNER_URL_LENGTH + 10)}`;
    expect(sanitizeBannerUrl(oversized)).toBe("");

    // Portal thumb falls back to non-inline banner URL, but rejects oversized inline data URLs
    expect(sanitizeBannerThumbUrl("", "https://cdn.example.com/banner.webp")).toBe("https://cdn.example.com/banner.webp");
    expect(sanitizeBannerThumbUrl("", "data:image/webp;base64,UklGRh4AAABXRUJQ")).toBe("");
    const oversizedThumb = `data:image/webp;base64,${"B".repeat(MAX_BANNER_THUMB_LENGTH + 10)}`;
    expect(sanitizeBannerThumbUrl(oversizedThumb, "")).toBe("");
  });

  it("auto-selects split layout for 16:9 banners (<=2.1:1) and full layout for ultra-wide (>2.1:1), with manual overrides", () => {
    expect(BANNER_WIDE_RATIO_THRESHOLD).toBe(2.1);
    expect(normalizeBannerDisplayMode("invalid")).toBe("auto");
    expect(normalizeBannerAspectRatio(16 / 9)).toBe(1.78);
    expect(normalizeBannerAspectRatio(0.1)).toBe(0);

    expect(resolveEffectiveBannerLayout("auto", 1.78)).toBe("split");
    expect(resolveEffectiveBannerLayout("auto", 2.1)).toBe("split");
    expect(resolveEffectiveBannerLayout("auto", 2.15)).toBe("full");
    expect(resolveEffectiveBannerLayout("auto", 3.2)).toBe("full");
    expect(resolveEffectiveBannerLayout("auto", 0)).toBe("split");

    expect(resolveEffectiveBannerLayout("full", 1.78)).toBe("full");
    expect(resolveEffectiveBannerLayout("split", 3.5)).toBe("split");
    expect(resolveEffectiveBannerLayout("overlay", 1.78)).toBe("overlay");
    expect(normalizeBannerDisplayMode("overlay")).toBe("overlay");
    expect(normalizeBannerMetaPosition("corners")).toBe("corners");
    expect(normalizeBannerMetaPosition("top_left")).toBe("top_left");
    expect(normalizeBannerMetaPosition("top_right")).toBe("top_right");
    expect(normalizeBannerMetaPosition("bar")).toBe("bar");
    expect(normalizeBannerMetaPosition("invalid")).toBe("corners");
    expect(normalizeBannerOverlaySize("compact")).toBe("compact");
    expect(normalizeBannerOverlaySize("standard")).toBe("standard");
    expect(normalizeBannerOverlaySize("tall")).toBe("tall");
    expect(normalizeBannerOverlaySize("invalid")).toBe("standard");
  });

  it("applies, preserves, and clears banner fields cleanly on settings", () => {
    const s = { ...DEFAULT_TOURNAMENT_SETTINGS };
    applyLogoFieldsToSettings(s, {
      bannerUrl: "data:image/webp;base64,AAAA",
      bannerThumbUrl: "data:image/webp;base64,BBBB",
      bannerAspectRatio: 1.78,
      bannerDisplayMode: "overlay",
      bannerMetaPosition: "top_right",
      bannerOverlaySize: "tall",
      bannerHideDefaultHeader: false,
      bannerTvInterlude: false
    });
    expect(s.bannerUrl).toBe("data:image/webp;base64,AAAA");
    expect(s.bannerThumbUrl).toBe("data:image/webp;base64,BBBB");
    expect(s.bannerAspectRatio).toBe(1.78);
    expect(s.bannerDisplayMode).toBe("overlay");
    expect(s.bannerMetaPosition).toBe("top_right");
    expect(s.bannerOverlaySize).toBe("tall");
    expect(s.bannerHideDefaultHeader).toBe(false);
    expect(s.bannerTvInterlude).toBe(false);

    // Clearing bannerUrl automatically clears thumb & aspectRatio
    applyLogoFieldsToSettings(s, s, {
      tournamentLogoUrls: [],
      tournamentLogoUrl: "",
      teamALogoUrl: "",
      teamBLogoUrl: "",
      clubs: [],
      bannerUrl: "",
      bannerThumbUrl: "data:image/webp;base64,STALE",
      bannerAspectRatio: 1.78,
      bannerDisplayMode: "auto",
      bannerHideDefaultHeader: true,
      bannerTvInterlude: true
    });
    expect(s.bannerUrl).toBe("");
    expect(s.bannerThumbUrl).toBe("");
    expect(s.bannerAspectRatio).toBe(0);
    expect(s.bannerHideDefaultHeader).toBe(true);
    expect(s.bannerTvInterlude).toBe(true);
  });

  it("strips inline base64 banners for backup and restores them cleanly on mergePreservedLogos", () => {
    const original = {
      settings: {
        ...DEFAULT_TOURNAMENT_SETTINGS,
        name: "Tất Niên OPG 2026",
        bannerUrl: "data:image/webp;base64,BIGBANNER",
        bannerThumbUrl: "data:image/webp;base64,SMALLTHUMB",
        bannerAspectRatio: 1.78
      },
      flights: []
    };

    const stripped = DataService.stripInlineBase64Logos(original);
    expect(stripped.settings.bannerUrl).toBe("");
    expect(stripped.settings.bannerThumbUrl).toBe("");
    expect(stripped.settings._inlineLogosStrippedForBackup).toBe(true);

    const restored = DataService.mergePreservedLogos(stripped, original);
    expect(restored.settings.bannerUrl).toBe("data:image/webp;base64,BIGBANNER");
    expect(restored.settings.bannerThumbUrl).toBe("data:image/webp;base64,SMALLTHUMB");
    expect(restored.settings.bannerAspectRatio).toBe(1.78);

    // External URL banner is preserved directly in backup
    const externalSample = {
      settings: {
        ...DEFAULT_TOURNAMENT_SETTINGS,
        bannerUrl: "https://cdn.example.com/opg-2026.webp",
        bannerThumbUrl: "https://cdn.example.com/opg-2026.webp"
      },
      flights: []
    };
    const strippedExt = DataService.stripInlineBase64Logos(externalSample);
    expect(strippedExt.settings.bannerUrl).toBe("https://cdn.example.com/opg-2026.webp");
  });

  it("stores compact bannerThumbUrl in portal index entries without leaking large inline banners", () => {
    const entry = DataService._buildIndexEntryFromTournament("opg-2026", {
      settings: {
        name: "Tất Niên Golf Ocean Park 2026",
        formatType: "stroke_sys36",
        courseCombo: "AB",
        bannerUrl: "data:image/webp;base64,HUGEDATA",
        bannerThumbUrl: "data:image/webp;base64,COMPACTTHUMB"
      },
      updatedAt: 1700000000000
    });
    expect(entry.bannerThumbUrl).toBe("data:image/webp;base64,COMPACTTHUMB");

    const cleared = DataService._buildIndexEntryFromTournament(
      "opg-2026",
      {
        settings: {
          name: "Tất Niên Golf Ocean Park 2026",
          formatType: "stroke_sys36",
          courseCombo: "AB",
          bannerUrl: "",
          bannerThumbUrl: ""
        },
        updatedAt: 1700000001000
      },
      entry
    );
    expect(cleared.bannerThumbUrl).toBe("");
  });

  it("renders adaptive split and full banner frames with ambient blur and Dragon venue meta strip", () => {
    const splitHtml = renderTournamentBannerFrameHTML("/banners/opg.jpg", "Tất Niên <OPG>", "split");
    expect(splitHtml).toContain("hero-banner-split");
    expect(splitHtml).toContain("hero-banner-blur-bg");
    expect(splitHtml).toContain("object-contain");
    expect(splitHtml).toContain("Tất Niên &lt;OPG&gt;");

    const fullHtml = renderTournamentBannerFrameHTML("/banners/wide.jpg", "Giải Mở Rộng", "full");
    expect(fullHtml).toContain("hero-banner-full");
    expect(fullHtml).toContain("lg:h-[270px]");

    const metaHtml = renderBannerVenueMetaStripHTML({
      badgesHtml: `<span>System 36</span>`,
      compact: true
    });
    expect(metaHtml).toContain("Dragon Golf Links • Official Live Score");
    expect(metaHtml).toContain("System 36");
    expect(metaHtml).toContain("/logo-dragon.jpg");

    const cornersHtml = renderBannerCornerOverlayHTML({
      metaPosition: "corners",
      badgesHtml: `<span>Net HDC</span>`,
      statusBadgeHtml: `<span>CHÍNH THỨC</span>`
    });
    expect(cornersHtml).toContain("justify-between");
    expect(cornersHtml).toContain("Dragon Golf Links • Official Live Score");
    expect(cornersHtml).toContain("Net HDC");
    expect(cornersHtml).toContain("CHÍNH THỨC");

    expect(renderBannerCornerOverlayHTML({ metaPosition: "top_left", badgesHtml: `<span>A</span>` })).toContain("left-3.5");
    expect(renderBannerCornerOverlayHTML({ metaPosition: "top_right", badgesHtml: `<span>A</span>` })).toContain("right-3.5");
    expect(renderBannerCornerOverlayHTML({ metaPosition: "bar", badgesHtml: `<span>A</span>` })).toBe("");

    expect(getBannerOverlayHeightClasses("compact")).toContain("lg:min-h-[440px]");
    expect(getBannerOverlayHeightClasses("standard")).toContain("lg:min-h-[520px]");
    expect(getBannerOverlayHeightClasses("tall")).toContain("md:aspect-[16/9]");
  });
});
