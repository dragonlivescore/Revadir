import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { StrokePlayEngine } from "../js/engines/stroke-play-engine.js";
import { getCourseData } from "../js/config/courses.js";
import {
  LANDSCAPE_MEDIA_QUERY,
  shouldShowLandscapeScorecard,
  buildLandscapeScorecardHTML
} from "../js/ui/caddie/landscape-scorecard.js";
import { PocketGuard } from "../js/ui/caddie/pocket-guard.js";

describe("Caddie Landscape Final-Check Mode — shouldShowLandscapeScorecard", () => {
  it("Media query chuẩn khớp orientation landscape và max-height 520px", () => {
    expect(LANDSCAPE_MEDIA_QUERY).toBe("(orientation: landscape) and (max-height: 520px)");
  });

  it("Trả true khi ngang + max-height <= 520 + Stroke Play + v2 + chưa đóng thủ công", () => {
    expect(
      shouldShowLandscapeScorecard({
        isLandscapeCompact: true,
        isStrokePlay: true,
        isCaddieView: true,
        isV2: true,
        dismissed: false
      })
    ).toBe(true);
  });

  it("Trả false cho Match Play, máy tính bảng / xoay dọc, đã đóng thủ công, v1 hoặc ngoài màn caddie", () => {
    expect(
      shouldShowLandscapeScorecard({
        isLandscapeCompact: true,
        isStrokePlay: false,
        isCaddieView: true,
        isV2: true,
        dismissed: false
      })
    ).toBe(false);
    expect(
      shouldShowLandscapeScorecard({
        isLandscapeCompact: false,
        isStrokePlay: true,
        isCaddieView: true,
        isV2: true,
        dismissed: false
      })
    ).toBe(false);
    expect(
      shouldShowLandscapeScorecard({
        isLandscapeCompact: true,
        isStrokePlay: true,
        isCaddieView: true,
        isV2: true,
        dismissed: true
      })
    ).toBe(false);
    expect(
      shouldShowLandscapeScorecard({
        isLandscapeCompact: true,
        isStrokePlay: true,
        isCaddieView: true,
        isV2: false,
        dismissed: false
      })
    ).toBe(false);
    expect(
      shouldShowLandscapeScorecard({
        isLandscapeCompact: true,
        isStrokePlay: true,
        isCaddieView: false,
        isV2: true,
        dismissed: false
      })
    ).toBe(false);
  });
});

describe("Caddie Landscape Final-Check Mode — buildLandscapeScorecardHTML & PocketGuard pause", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    PocketGuard.destroy();
    vi.useRealTimers();
  });

  it("Dựng đủ 22 cột (18 hố + OUT + IN + TOT), 72 ô chỉ đọc cho 4 golfer, giữ 🚩 XP, không có SI", () => {
    const settings = { formatType: "stroke_net", courseCombo: "AB" };
    const course = getCourseData("AB");
    const flight = StrokePlayEngine.evaluateSingleFlight(
      {
        id: "fl_ls",
        flightNumber: 2,
        flightName: "Flight 02",
        courseCombo: "AB",
        startHole: 10,
        startHoleExplicit: true,
        players: [
          { id: "p1", name: "Golfer Một", hdc: 10 },
          { id: "p2", name: "Golfer Hai", hdc: 14 },
          { id: "p3", name: "Golfer Ba", hdc: 18 },
          { id: "p4", name: "Golfer Bốn", hdc: 20 }
        ],
        scores: { p1: { 10: 4 } }
      },
      settings
    );
    const fakeApp = {
      state: { caddieActiveHole: 10 },
      getPendingFlightHoleDraft: () => null
    };

    const html = buildLandscapeScorecardHTML(fakeApp, flight, course, settings);
    expect(html).toContain("caddie-landscape-grid");
    expect(html).toContain(">OUT<");
    expect(html).toContain(">IN<");
    expect(html).toContain(">TOT<");
    expect(html).not.toContain(">SI<");
    expect(html).not.toContain("Golfer Một");

    const cellTapMatches = html.match(/data-landscape-action="landscape-cell-tap"/g) || [];
    expect(cellTapMatches).toHaveLength(72);

    const xpMatches = html.match(/🚩 XP/g) || [];
    expect(xpMatches).toHaveLength(1);
  });

  it("PocketGuard.setIdleLockPaused(true) tạm dừng tự khóa idle và setIdleLockPaused(false) khôi phục lại", () => {
    PocketGuard._initialized = true;
    PocketGuard._engaged = false;
    PocketGuard._app = { state: { view: "caddie" } };

    PocketGuard.setIdleLockPaused(true);
    expect(PocketGuard._idlePaused).toBe(true);
    expect(PocketGuard._idleTimer).toBeNull();

    PocketGuard.touchActivity();
    expect(PocketGuard._idleTimer).toBeNull();

    PocketGuard.setIdleLockPaused(false);
    expect(PocketGuard._idlePaused).toBe(false);
    expect(PocketGuard._idleTimer).not.toBeNull();
  });

  it("PocketGuard.setDisabledForFinished(true) tắt hoàn toàn khóa túi khi đã xong 18 hố", () => {
    PocketGuard._initialized = true;
    PocketGuard._engaged = false;
    PocketGuard._app = {
      state: { view: "caddie" },
      _getActiveCaddieEntityEval: () => ({ stats: { isFinished: true } })
    };

    PocketGuard.setDisabledForFinished(true);
    expect(PocketGuard._disabledForFinished).toBe(true);
    expect(PocketGuard._idleTimer).toBeNull();

    // Kể cả gọi engage() trực tiếp hay touchActivity() cũng không bật khóa túi
    PocketGuard.touchActivity();
    expect(PocketGuard._idleTimer).toBeNull();
    PocketGuard.engage();
    expect(PocketGuard.isEngaged()).toBe(false);

    // Nếu xoay ngang rồi xoay dọc (setIdleLockPaused(false)) vẫn không bật lại khóa túi
    PocketGuard.setIdleLockPaused(true);
    PocketGuard.setIdleLockPaused(false);
    expect(PocketGuard._idleTimer).toBeNull();
  });
});
