import { describe, it, expect } from "vitest";
import { escapeHtml, escapeJsStr, sanitizeHexColor } from "../js/utils/dom.js";
import { getCourseData } from "../js/config/courses.js";
import { StrokePlayEngine } from "../js/engines/stroke-play-engine.js";
import { MatchPlayEngine } from "../js/engines/match-play-engine.js";
import { LeaderboardUI } from "../js/ui/leaderboard-ui.js";
import { CaddieUI } from "../js/ui/caddie-ui.js";

const XSS_PAYLOAD = `<img src=x onerror=alert(1)>`;
const ATTR_BREAKOUT = `'" onclick="alert(1)" <script>alert(2)</script>`;

describe("Task 4.2 — Chống XSS trong các hàm escape và render HTML", () => {
  it("escapeHtml & escapeJsStr vô hiệu hóa hoàn toàn thẻ HTML và thuộc tính inline event", () => {
    const escaped = escapeHtml(XSS_PAYLOAD);
    expect(escaped).not.toContain("<img");
    expect(escaped).toContain("&lt;img");

    const jsSafe = escapeJsStr(ATTR_BREAKOUT);
    expect(jsSafe).not.toContain("<");
    expect(jsSafe).not.toContain(">");
    expect(jsSafe).not.toContain('"');
    expect(jsSafe).toContain("\\x3c");
    expect(jsSafe).toContain("\\'");

    expect(sanitizeHexColor("red; background:url(javascript:alert(1))", "#ea580c")).toBe("#ea580c");
    expect(sanitizeHexColor("#1e3a8a")).toBe("#1e3a8a");
  });

  it("LeaderboardUI không sinh ra thẻ <img hay onerror thô khi tên golfer/flight/đội chứa payload XSS", () => {
    const strokeTournament = {
      settings: {
        name: `Giải ${XSS_PAYLOAD}`,
        formatType: "stroke_net",
        courseCombo: "AB",
        divisions: [{ id: "div_a", name: `Bảng ${XSS_PAYLOAD}`, minHdc: 0, maxHdc: 36, negCutLimit: null }]
      },
      flights: [
        {
          id: `fl_${ATTR_BREAKOUT}`,
          flightNumber: 1,
          flightName: `Flight ${XSS_PAYLOAD}`,
          teeTime: `07:00${XSS_PAYLOAD}`,
          players: [
            { id: `p_${ATTR_BREAKOUT}`, name: XSS_PAYLOAD, vga: XSS_PAYLOAD, hdc: 10 }
          ],
          scores: { [`p_${ATTR_BREAKOUT}`]: { 1: 4 } }
        }
      ]
    };

    const evStroke = StrokePlayEngine.evaluateTournament(strokeTournament);
    const golfer = evStroke.grossLeaderboard[0];
    const fl = evStroke.evaluatedFlights[0];

    const desktopRow = LeaderboardUI._buildStrokeGolferRowHTML(golfer, strokeTournament.settings, false, true);
    const mobileRow = LeaderboardUI._buildStrokeGolferMobileRowHTML(golfer, strokeTournament.settings, false, true);
    const flightCard = LeaderboardUI._buildStrokeFlightCardHTML(fl, strokeTournament.settings);

    for (const html of [desktopRow, mobileRow, flightCard]) {
      expect(html).not.toContain("<img src=x");
      expect(html).not.toContain("<script>");
      expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    }

    // Match Play card
    const matchTournament = {
      settings: {
        formatType: "match_scratch",
        teamAName: `TeamA ${XSS_PAYLOAD}`,
        teamBName: `TeamB ${XSS_PAYLOAD}`
      },
      matches: [
        {
          id: `m_${ATTR_BREAKOUT}`,
          day: 1,
          matchNumber: 1,
          format: "SM",
          teamAPlayers: [{ name: XSS_PAYLOAD, hdc: 10 }],
          teamBPlayers: [{ name: ATTR_BREAKOUT, hdc: 10 }],
          holes: { 1: "TIGER" }
        }
      ]
    };
    const evMatch = MatchPlayEngine.evaluateTournament(matchTournament);
    const matchCard = LeaderboardUI._buildMatchCardHTML(evMatch.evaluatedMatches[0], matchTournament.settings, false, true, true);
    expect(matchCard).not.toContain("<img src=x");
    expect(matchCard).not.toContain("<script>");
    expect(matchCard).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("CaddieUI không sinh thẻ <img thô khi tên golfer chứa payload XSS", () => {
    const settings = { formatType: "stroke_net", courseCombo: "AB" };
    const fl = StrokePlayEngine.evaluateSingleFlight(
      {
        id: "fl_xss",
        flightNumber: 1,
        flightName: `Flight ${XSS_PAYLOAD}`,
        players: [{ id: "p1", name: XSS_PAYLOAD, hdc: 12 }],
        scores: { p1: { 1: 5 } }
      },
      settings
    );
    const fakeApp = {
      getPendingFlightHoleDraft: () => null,
      isCaddieHoleSoftUnlocked: () => false
    };
    const holeHtml = CaddieUI._buildStrokeHoleCardHTML(
      fakeApp,
      fl,
      1,
      getCourseData("AB"),
      { isLocked: false },
      settings
    );
    expect(holeHtml).not.toContain("<img src=x");
    expect(holeHtml).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});
