import { describe, it, expect } from "vitest";
import { StrokePlayEngine } from "../js/engines/stroke-play-engine.js";
import { getCourseData } from "../js/config/courses.js";
import { CaddieUI } from "../js/ui/caddie-ui.js";

describe("Caddie Scorecard Grid — Thẻ điểm gọn (OUT/IN xếp chồng, cột số thứ tự, có TOT, không SI)", () => {
  const settings = { formatType: "stroke_net", courseCombo: "AB" };
  const course = getCourseData("AB");

  function makeFlight({ startHole = 1, scores = {} } = {}) {
    return StrokePlayEngine.evaluateSingleFlight(
      {
        id: "fl_4p",
        flightNumber: 1,
        flightName: "Flight 01",
        courseCombo: "AB",
        startHole,
        startHoleExplicit: true,
        players: [
          { id: "p1", name: "Đặng Thu Trang", hdc: 18 },
          { id: "p2", name: "Nguyễn Văn Thắng", hdc: 12 },
          { id: "p3", name: "Lê Quốc Huy", hdc: 15 },
          { id: "p4", name: "Phạm Minh Sơn", hdc: 20 }
        ],
        scores
      },
      settings
    );
  }

  it("4 golfer: đủ 4 hàng mỗi khối, cột đầu là số 1..4, KHÔNG chứa tên golfer và KHÔNG chứa hàng SI", () => {
    const flight = makeFlight({
      startHole: 1,
      scores: {
        p1: { 1: 4, 2: 5 },
        p2: { 1: 4 }
      }
    });
    const fakeApp = {
      state: { caddieActiveHole: 2 },
      getPendingFlightHoleDraft: () => null,
      isCaddieHoleSoftLocked: () => false
    };

    const html = CaddieUI.buildStrokeScorecardGridHTML(fakeApp, flight, course, { isLocked: false }, settings);

    // Có đúng 4 huy hiệu số trong mỗi khối OUT và IN (4 * 2 = 8)
    const badgeMatches = html.match(/data-action="show-player-name"/g) || [];
    expect(badgeMatches).toHaveLength(8);
    for (const n of [1, 2, 3, 4]) {
      expect(html).toContain(`data-player-index="${n}"`);
    }

    // Không chứa tên golfer trong lưới khi chưa hoàn thành
    expect(html).not.toContain("Đặng Thu Trang");
    expect(html).not.toContain("Nguyễn Văn Thắng");
    expect(html).not.toContain("Lê Quốc Huy");
    expect(html).not.toContain("Phạm Minh Sơn");

    // Không chứa hàng SI
    expect(html).not.toContain(">SI<");

    // Có đủ OUT, IN, TOT
    expect(html).toContain(">OUT<");
    expect(html).toContain(">IN<");
    expect(html).toContain(">TOT<");

    // Số ô chạm scorecard-cell-click = 4 * 18 = 72
    const cellMatches = html.match(/data-action="scorecard-cell-click"/g) || [];
    expect(cellMatches).toHaveLength(72);

    // Đánh dấu 🚩 XP cho hố xuất phát và có ô trống caddie-grid-empty-box
    const xpMatches = html.match(/🚩 XP/g) || [];
    expect(xpMatches).toHaveLength(1);
    expect(html).toContain("caddie-grid-empty-box");

    // Tổng tạm tính khi chưa đủ 9 hố có dấu *
    expect(html).toContain("9*");
  });

  it("Đủ 18 hố: hiện nhắc xoay ngang để chốt điểm và không còn ô trống", () => {
    const fullScores = {};
    for (let h = 1; h <= 18; h++) fullScores[h] = 4;
    const flight = makeFlight({
      startHole: 10,
      scores: { p1: fullScores, p2: fullScores, p3: fullScores, p4: fullScores }
    });
    const fakeApp = {
      state: { caddieActiveHole: 10 },
      getPendingFlightHoleDraft: () => null,
      isCaddieHoleSoftLocked: () => false
    };

    const html = CaddieUI.buildStrokeScorecardGridHTML(fakeApp, flight, course, { isLocked: false }, settings);
    expect(html).toContain("✓ Đủ 18 hố");
    expect(html).toContain("xoay ngang điện thoại để chốt điểm với thẻ giấy");
    expect(html.match(/aria-label="Chưa nhập"/g) || []).toHaveLength(0);
    expect(html).toContain(">72<");
  });
});
