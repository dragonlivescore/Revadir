import { describe, it, expect } from "vitest";
import {
  MAX_TOURNAMENT_LOGOS,
  normalizeTournamentLogoUrls,
  applyLogoFieldsToSettings
} from "../js/services/data/branding.js";
import { DEFAULT_SETTINGS } from "../js/services/data/constants.js";
import { renderTournamentLogosStripHTML, renderClubLogoImgHTML } from "../js/ui/leaderboard/helpers.js";
import { buildOfficialExportModel } from "../js/services/export/official-model.js";

describe("Multi Tournament Logos (1–4 logos)", () => {
  it("normalizes up to 4 logos, filters invalid/XSS URLs, and handles RTDB object arrays", () => {
    expect(MAX_TOURNAMENT_LOGOS).toBe(4);
    const res = normalizeTournamentLogoUrls([
      "https://example.com/hp.png",
      "javascript:alert(1)",
      "/logos/hn.png",
      "data:image/png;base64,AAAA",
      "https://example.com/qn.png",
      "https://example.com/extra5.png"
    ]);
    expect(res).toEqual([
      "https://example.com/hp.png",
      "/logos/hn.png",
      "data:image/png;base64,AAAA",
      "https://example.com/qn.png"
    ]);

    const fromRtdbObj = normalizeTournamentLogoUrls({
      0: "https://example.com/hp.png",
      1: "https://example.com/hn.png",
      2: "https://example.com/qn.png"
    });
    expect(fromRtdbObj).toEqual([
      "https://example.com/hp.png",
      "https://example.com/hn.png",
      "https://example.com/qn.png"
    ]);
  });

  it("migrates legacy single tournamentLogoUrl even when target starts from DEFAULT_SETTINGS, and honors explicit clear", () => {
    const legacyTarget = { ...DEFAULT_SETTINGS };
    applyLogoFieldsToSettings(legacyTarget, { tournamentLogoUrl: "https://example.com/legacy.png" });
    expect(legacyTarget.tournamentLogoUrls).toEqual(["https://example.com/legacy.png"]);
    expect(legacyTarget.tournamentLogoUrl).toBe("https://example.com/legacy.png");

    // Explicit clear via pendingPatch
    applyLogoFieldsToSettings(legacyTarget, legacyTarget, {
      tournamentLogoUrls: [],
      tournamentLogoUrl: "",
      teamALogoUrl: "",
      teamBLogoUrl: "",
      clubs: []
    });
    expect(legacyTarget.tournamentLogoUrls).toEqual([]);
    expect(legacyTarget.tournamentLogoUrl).toBe("");
  });

  it("renders balanced borderless desktop and mobile logo strips for 1..4 logos", () => {
    const threeUrls = [
      "/logos/hp.png",
      "/logos/hn.png",
      "/logos/qn.png"
    ];
    const desktop3 = renderTournamentLogosStripHTML(threeUrls, "Giải Nữ 2026", "desktop");
    expect((desktop3.match(/tournament-logo-item/g) || []).length).toBe(3);
    expect(desktop3).not.toContain("dragon-logo-card");
    expect(desktop3).toContain("tournament-logo-on-dark");
    expect(desktop3).toContain("xl:h-[76px]");
    expect(desktop3).toContain("/logos/hp.png");
    expect(desktop3).toContain("/logos/hn.png");
    expect(desktop3).toContain("/logos/qn.png");

    const mobile3 = renderTournamentLogosStripHTML(threeUrls, "Giải Nữ 2026", "mobile");
    expect((mobile3.match(/tournament-logo-item/g) || []).length).toBe(3);
    expect(mobile3).not.toContain("dragon-logo-card");
    expect(mobile3).toContain("bg-white/25");

    const desktop4 = renderTournamentLogosStripHTML(
      [...threeUrls, "/logos/s4.png", "/logos/s5.png"],
      "Giải Nữ 2026",
      "desktop"
    );
    expect((desktop4.match(/tournament-logo-item/g) || []).length).toBe(4);
    expect(desktop4).toContain("inline-grid grid-cols-2");
    expect(desktop4).toContain("lg:h-12");

    const mobile4 = renderTournamentLogosStripHTML(
      [...threeUrls, "/logos/s4.png"],
      "Giải Nữ 2026",
      "mobile"
    );
    expect((mobile4.match(/tournament-logo-item/g) || []).length).toBe(4);
    expect(mobile4).toContain("inline-grid grid-cols-2");
    expect(mobile4).toContain("h-8");

    const clubLight = renderClubLogoImgHTML({ name: "HP", logoUrl: "/logos/hp.png" }, "h-12 w-16");
    expect(clubLight).not.toContain("bg-white");
    expect(clubLight).not.toContain("ring-1");
    expect(clubLight).not.toContain("club-logo-on-dark");

    const clubDark = renderClubLogoImgHTML({ name: "HP", logoUrl: "/logos/hp.png" }, "h-10", { onDark: true });
    expect(clubDark).toContain("club-logo-on-dark");
    expect(clubDark).not.toContain("bg-white");
  });

  it("exposes logoUrls array in Official Export model", () => {
    const model = buildOfficialExportModel({
      settings: {
        name: "Giải Vô Địch Golf Nữ 2026",
        formatType: "stroke_net",
        courseCombo: "BC",
        tournamentLogoUrls: ["/logos/hp.png", "/logos/hn.png", "/logos/qn.png"]
      },
      flights: []
    });
    expect(model.header.logoUrls).toEqual(["/logos/hp.png", "/logos/hn.png", "/logos/qn.png"]);
    expect(model.header.logoUrl).toBe("/logos/hp.png");
  });
});
