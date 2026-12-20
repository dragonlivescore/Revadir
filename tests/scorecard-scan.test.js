import { describe, it, expect, vi, afterEach } from "vitest";
import {
  normalizeOverCellValue,
  normalizeScannedExtraction,
  buildCompactRosterHints,
  matchScannedGolferToRoster,
  reconcileScannedScorecard,
  recomputeReconciliationWithEditedCardGross
} from "../js/ui/admin/scorecard-scan-model.js";
import {
  clonePlayerMeta,
  diffPlayerMeta,
  mergeLivePlayerMetaIntoDraft
} from "../js/ui/admin/score-entry-model.js";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { DataService } from "../js/services/data-service.js";
import worker from "../public/_worker.js";

function buildPanelHoles(startHole, grossList, overList, uncertainSet = new Set()) {
  return grossList.map((gross, idx) => ({
    hole: startHole + idx,
    gross,
    over: overList[idx],
    uncertain: uncertainSet.has(startHole + idx)
  }));
}

function buildScoresMap(startHole, grossList) {
  const out = {};
  grossList.forEach((gross, idx) => {
    out[String(startHole + idx)] = gross;
  });
  return out;
}

// Fixture thực tế từ 3 thẻ mẫu trong examples/
const CARD_1_GROSS_B = [5, 4, 3, 7, 4, 6, 4, 5, 6]; // sum 44, par 36, over +8
const CARD_1_OVER_B = [1, 0, 0, 2, 0, 2, 4, 1, 1]; // Hố 16 (Par 3): Gross=4, Over=4 (viết nhầm tay)
const CARD_1_GROSS_C = [4, 4, 7, 3, 4, 6, 4, 5, 6]; // sum 43, par 36, over +7
const CARD_1_OVER_C = [0, 0, 2, 0, 0, 1, 0, 2, 2];

const CARD_2_GROSS_B = [6, 5, 3, 6, 5, 7, 5, 6, 8]; // sum 51, over +15
const CARD_2_OVER_B = [2, 1, 0, 1, 1, 3, 2, 2, 3];
const CARD_2_GROSS_C = [7, 5, 6, 5, 5, 8, 8, 4, 6]; // sum 54, over +18
const CARD_2_OVER_C = [3, 1, 1, 2, 1, 3, 4, 1, 2];

const CARD_3_GROSS_B = [5, 5, 3, 6, 5, 6, 3, 6, 7]; // sum 46, over +10
const CARD_3_OVER_B = [1, 1, 0, 1, 1, 2, 0, 2, 2];
const CARD_3_GROSS_C = [6, 4, 6, 3, 4, 6, 5, 4, 5]; // sum 43, over +7
const CARD_3_OVER_C = [2, 0, 1, 0, 0, 1, 1, 1, 1];

const FIXTURE_CARD_1 = {
  orientationDegrees: 0,
  stickerPlayerNameRaw: "MR. 김홍균 KIM, HONG KYUN",
  stickerPlayerNameLatin: "KIM, HONG KYUN",
  stickerFlightNumber: 7,
  handwrittenCaddieCode: "CD 64",
  handwrittenHdc: null,
  suggestedPlayerId: "",
  activePanels: ["B", "C"],
  panels: {
    A: { hasScores: false, holes: [], writtenGrossTotal: null, writtenOverTotal: null },
    B: {
      hasScores: true,
      holes: buildPanelHoles(10, CARD_1_GROSS_B, CARD_1_OVER_B),
      writtenGrossTotal: 44,
      writtenOverTotal: 8
    },
    C: {
      hasScores: true,
      holes: buildPanelHoles(19, CARD_1_GROSS_C, CARD_1_OVER_C),
      writtenGrossTotal: 43,
      writtenOverTotal: 7
    }
  },
  writtenGrandGrossTotal: 87,
  writtenGrandOverTotal: 15,
  notes: []
};

const FIXTURE_CARD_2 = {
  orientationDegrees: 0,
  stickerPlayerNameRaw: "MR. 이용배 LEE, YONG BAE",
  stickerPlayerNameLatin: "LEE, YONG BAE",
  stickerFlightNumber: 9,
  handwrittenCaddieCode: "CD 93",
  handwrittenHdc: 10,
  suggestedPlayerId: "",
  activePanels: ["B", "C"],
  panels: {
    A: { hasScores: false, holes: [], writtenGrossTotal: null, writtenOverTotal: null },
    B: {
      hasScores: true,
      holes: buildPanelHoles(10, CARD_2_GROSS_B, CARD_2_OVER_B),
      writtenGrossTotal: 51,
      writtenOverTotal: 15
    },
    C: {
      hasScores: true,
      holes: buildPanelHoles(19, CARD_2_GROSS_C, CARD_2_OVER_C),
      writtenGrossTotal: 54,
      writtenOverTotal: 18
    }
  },
  writtenGrandGrossTotal: 105,
  writtenGrandOverTotal: 33,
  notes: []
};

const FIXTURE_CARD_3 = {
  orientationDegrees: 90,
  stickerPlayerNameRaw: "MR. 나기홍 NA KI HONG",
  stickerPlayerNameLatin: "NA KI HONG",
  stickerFlightNumber: 2,
  handwrittenCaddieCode: "CD 137",
  handwrittenHdc: null,
  suggestedPlayerId: "",
  activePanels: ["B", "C"],
  panels: {
    A: { hasScores: false, holes: [], writtenGrossTotal: null, writtenOverTotal: null },
    B: {
      hasScores: true,
      holes: buildPanelHoles(10, CARD_3_GROSS_B, CARD_3_OVER_B),
      writtenGrossTotal: 46,
      writtenOverTotal: 10
    },
    C: {
      hasScores: true,
      holes: buildPanelHoles(19, CARD_3_GROSS_C, CARD_3_OVER_C),
      writtenGrossTotal: 43,
      writtenOverTotal: 7
    }
  },
  writtenGrandGrossTotal: 89,
  writtenGrandOverTotal: 17,
  notes: []
};

function makeFlightsRoster() {
  return [
    {
      id: "fl-2",
      flightNumber: 2,
      courseCombo: "BC",
      players: [{ id: "p-na", name: "NA KI HONG", hdc: 15, excluded: false, paperVerifiedAt: 0 }],
      scores: {
        "p-na": { ...buildScoresMap(10, CARD_3_GROSS_B), ...buildScoresMap(19, CARD_3_GROSS_C) }
      }
    },
    {
      id: "fl-7",
      flightNumber: 7,
      courseCombo: "BC",
      players: [{ id: "p-kim", name: "KIM, HONG KYUN", hdc: 12, excluded: false, paperVerifiedAt: 0 }],
      scores: {
        "p-kim": { ...buildScoresMap(10, CARD_1_GROSS_B), ...buildScoresMap(19, CARD_1_GROSS_C) }
      }
    },
    {
      id: "fl-9",
      flightNumber: 9,
      courseCombo: "BC",
      players: [{ id: "p-lee", name: "LEE YONG BAE", hdc: 10, excluded: false, paperVerifiedAt: 0 }],
      scores: {
        "p-lee": { ...buildScoresMap(10, CARD_2_GROSS_B), ...buildScoresMap(19, CARD_2_GROSS_C) }
      }
    }
  ];
}

describe("scorecard-scan-model: chuẩn hóa & roster hints", () => {
  it("chuẩn hóa đầy đủ các dạng giá trị dòng Over", () => {
    expect(normalizeOverCellValue(0)).toBe(0);
    expect(normalizeOverCellValue("0")).toBe(0);
    expect(normalizeOverCellValue("+0")).toBe(0);
    expect(normalizeOverCellValue("-0")).toBe(0);
    expect(normalizeOverCellValue("-")).toBe(0);
    expect(normalizeOverCellValue("E")).toBe(0);
    expect(normalizeOverCellValue("Par")).toBe(0);
    expect(normalizeOverCellValue("+2")).toBe(2);
    expect(normalizeOverCellValue("3")).toBe(3);
    expect(normalizeOverCellValue(4)).toBe(4);
    expect(normalizeOverCellValue("-1")).toBe(-1);
    expect(normalizeOverCellValue("−2")).toBe(-2);
    expect(normalizeOverCellValue("")).toBeNull();
    expect(normalizeOverCellValue(null)).toBeNull();
    expect(normalizeOverCellValue("abc")).toBeNull();
    expect(normalizeOverCellValue(true)).toBeNull();
    expect(normalizeOverCellValue(30)).toBeNull();
  });

  it("normalizeScannedExtraction loại hố sai cụm và lọc gross ngoài biên 1..25", () => {
    const cleaned = normalizeScannedExtraction({
      orientationDegrees: 45,
      panels: {
        A: {
          hasScores: true,
          holes: [
            { hole: 1, gross: 4, over: "0", uncertain: false },
            { hole: 10, gross: 5, over: 1, uncertain: false }, // sai cụm A
            { hole: 2, gross: 30, over: "+2", uncertain: false } // ngoài biên gross
          ],
          writtenGrossTotal: 36,
          writtenOverTotal: 0
        }
      }
    });
    expect(cleaned.orientationDegrees).toBe(0);
    expect(cleaned.panels.A.holes.map((h) => h.hole)).toEqual([1, 2]);
    expect(cleaned.cardGrossByHole["1"]).toBe(4);
    expect(cleaned.cardGrossByHole["2"]).toBeUndefined();
    expect(cleaned.cardGrossByHole["10"]).toBeUndefined();
    expect(cleaned.activePanels).toEqual(["A"]);
  });

  it("buildCompactRosterHints cắt <= 250 người, không lộ PIN/scores, ưu tiên chưa đối chiếu", () => {
    const manyPlayers = Array.from({ length: 260 }, (_, idx) => ({
      id: `p${idx}`,
      name: `Golfer ${idx}`,
      excluded: false,
      paperVerifiedAt: idx < 5 ? 1766214000000 : 0
    }));
    const hints = buildCompactRosterHints(
      [{ id: "f1", flightNumber: 1, courseCombo: "BC", pin: "1234", scores: { p0: { 10: 4 } }, players: manyPlayers }],
      { courseCombo: "BC" }
    );
    expect(hints.length).toBe(250);
    expect(hints[0].id).toBe("p5"); // chưa đối chiếu được xếp trước p0..p4
    expect(Object.keys(hints[0]).sort()).toEqual(["combo", "fl", "id", "name"]);
    expect(hints.some((h) => "pin" in h || "scores" in h)).toBe(false);
  });
});

describe("scorecard-scan-model: 3 fixture thực tế từ examples/", () => {
  it("Thẻ 1 (KIM, HONG KYUN): tam giác hóa lỗi Over hố 16 thành over_pen_slip & bắt lệch hố 15", () => {
    const flights = makeFlightsRoster();
    const match = matchScannedGolferToRoster(FIXTURE_CARD_1, flights, { courseCombo: "BC" });
    expect(match.confidence).toBe("high");
    expect(match.matchedPlayer?.id).toBe("p-kim");

    // Khi Live Score khớp đủ 18/18 hố -> WARN_REVIEW, 0 hố cần ghi đè
    const recCleanLive = reconcileScannedScorecard({
      extracted: FIXTURE_CARD_1,
      flight: match.matchedFlight,
      player: match.matchedPlayer,
      settings: { courseCombo: "BC" },
      matchConfidence: match.confidence
    });
    expect(recCleanLive.status).toBe("WARN_REVIEW");
    expect(recCleanLive.flags.overPenSlipHoles).toEqual([16]);
    expect(recCleanLive.flags.grossConflictHoles).toEqual([]);
    expect(recCleanLive.totals.computedGrandGross).toBe(87);
    expect(recCleanLive.totals.computedGrandOver).toBe(15);
    expect(recCleanLive.applyHoleCount).toBe(0);
    expect(recCleanLive.holePatchesForApply).toEqual({});

    // Khi Live Score hố 15 đang là 5 (thẻ ghi 6) -> DIFF_ACTION + patch đúng hố 15
    const flightWithDiff = {
      ...match.matchedFlight,
      scores: {
        "p-kim": { ...match.matchedFlight.scores["p-kim"], "15": 5 }
      }
    };
    const recDiff = reconcileScannedScorecard({
      extracted: FIXTURE_CARD_1,
      flight: flightWithDiff,
      player: match.matchedPlayer,
      settings: { courseCombo: "BC" },
      matchConfidence: match.confidence
    });
    expect(recDiff.status).toBe("DIFF_ACTION");
    expect(recDiff.flags.diffValueHoles).toEqual([15]);
    expect(recDiff.holePatchesForApply).toEqual({ "15": { "p-kim": 6 } });

    // Sửa trực tiếp ô thẻ giấy hố 15 thành 5 -> tính lại WARN_REVIEW, không mutate bản cũ
    const recEdited = recomputeReconciliationWithEditedCardGross(recDiff, 15, 5);
    expect(recEdited.flags.diffValueHoles).toEqual([]);
    expect(recEdited.status).toBe("DIFF_ACTION"); // tổng 9 hố B giờ là 43 ≠ 44 ghi tay
    expect(recDiff.flags.diffValueHoles).toEqual([15]); // bản gốc không bị sửa in-place
  });

  it("Thẻ 2 (LEE, YONG BAE): khớp tên song ngữ Hàn–Anh kể cả khi đảo thứ tự tên", () => {
    const flights = makeFlightsRoster();
    const match1 = matchScannedGolferToRoster(FIXTURE_CARD_2, flights, { courseCombo: "BC" });
    expect(match1.confidence).toBe("high");
    expect(match1.matchedPlayer?.id).toBe("p-lee");

    const rec = reconcileScannedScorecard({
      extracted: FIXTURE_CARD_2,
      flight: match1.matchedFlight,
      player: match1.matchedPlayer,
      settings: { courseCombo: "BC" },
      matchConfidence: match1.confidence
    });
    expect(rec.status).toBe("MATCH_CLEAN");
    expect(rec.totals.computedGrandGross).toBe(105);

    const flightsReversedName = flights.map((fl) =>
      fl.id === "fl-9"
        ? { ...fl, players: [{ ...fl.players[0], name: "Yong Bae Lee" }] }
        : fl
    );
    const match2 = matchScannedGolferToRoster(FIXTURE_CARD_2, flightsReversedName, { courseCombo: "BC" });
    expect(match2.confidence).toBe("high");
    expect(match2.matchedPlayer?.id).toBe("p-lee");
  });

  it("Thẻ 3 (NA KI HONG, xoay 90°): chuẩn hóa & đối chiếu MATCH_CLEAN 100%", () => {
    const flights = makeFlightsRoster();
    const match = matchScannedGolferToRoster(FIXTURE_CARD_3, flights, { courseCombo: "BC" });
    expect(match.confidence).toBe("high");
    expect(match.matchedPlayer?.id).toBe("p-na");

    const rec = reconcileScannedScorecard({
      extracted: FIXTURE_CARD_3,
      flight: match.matchedFlight,
      player: match.matchedPlayer,
      settings: { courseCombo: "BC" },
      matchConfidence: match.confidence
    });
    expect(rec.status).toBe("MATCH_CLEAN");
    expect(rec.totals.computedGrandGross).toBe(89);
    expect(rec.totals.computedGrandOver).toBe(17);
  });
});

describe("scorecard-scan-model: tổ hợp sân CA & lệch cụm sân", () => {
  it("ánh xạ đúng thứ tự CA (19..27 rồi 1..9) theo khóa số hố, không tráo Front/Back 9", () => {
    const grossA = [4, 5, 3, 5, 4, 4, 5, 3, 4]; // Hố 1..9 = 37 (+1)
    const overA = [0, 1, 0, 0, 0, 0, 0, 0, 0];
    const grossC = [4, 4, 5, 3, 4, 5, 4, 3, 4]; // Hố 19..27 = 36 (0)
    const overC = [0, 0, 0, 0, 0, 0, 0, 0, 0];

    const extCA = {
      orientationDegrees: 0,
      stickerPlayerNameRaw: "TRAN VAN A",
      stickerPlayerNameLatin: "TRAN VAN A",
      stickerFlightNumber: 1,
      activePanels: ["A", "C"],
      panels: {
        A: { hasScores: true, holes: buildPanelHoles(1, grossA, overA), writtenGrossTotal: 37, writtenOverTotal: 1 },
        B: { hasScores: false, holes: [], writtenGrossTotal: null, writtenOverTotal: null },
        C: { hasScores: true, holes: buildPanelHoles(19, grossC, overC), writtenGrossTotal: 36, writtenOverTotal: 0 }
      },
      writtenGrandGrossTotal: 73,
      writtenGrandOverTotal: 1
    };

    const flightCA = {
      id: "fl-ca",
      flightNumber: 1,
      courseCombo: "CA",
      players: [{ id: "p-ca", name: "Trần Văn A", hdc: 8, paperVerifiedAt: 0 }],
      scores: {
        "p-ca": {
          ...buildScoresMap(19, grossC),
          ...buildScoresMap(1, grossA),
          "2": 4 // Lệch đúng Hố 2 (thẻ giấy là 5)
        }
      }
    };

    const match = matchScannedGolferToRoster(extCA, [flightCA], { courseCombo: "CA" });
    expect(match.confidence).toBe("high");

    const rec = reconcileScannedScorecard({
      extracted: extCA,
      flight: flightCA,
      player: flightCA.players[0],
      settings: { courseCombo: "CA" },
      matchConfidence: match.confidence
    });

    expect(rec.flags.courseComboMismatch).toBe(false);
    expect(rec.holeComparisons[0].holeNumber).toBe(19);
    expect(rec.holeComparisons[8].holeNumber).toBe(27);
    expect(rec.holeComparisons[9].holeNumber).toBe(1);
    expect(rec.holeComparisons[17].holeNumber).toBe(9);
    expect(rec.flags.diffValueHoles).toEqual([2]);
    expect(rec.holePatchesForApply).toEqual({ "2": { "p-ca": 5 } });

    // Nếu Flight khai báo AB mà thẻ ghi điểm cụm BC -> báo lệch cụm sân
    const recComboMismatch = reconcileScannedScorecard({
      extracted: FIXTURE_CARD_2,
      flight: { ...flightCA, courseCombo: "AB" },
      player: flightCA.players[0],
      settings: { courseCombo: "AB" },
      matchConfidence: "high"
    });
    expect(recComboMismatch.flags.courseComboMismatch).toBe(true);
    expect(recComboMismatch.status).toBe("DIFF_ACTION");
  });
});

describe("bảo toàn paperVerifiedAt qua DataService & score-entry-model", () => {
  it("normalizeFlightPlayers, clonePlayerMeta, diffPlayerMeta, mergeLivePlayerMetaIntoDraft và _computeCheapSignature đều giữ & phản ánh paperVerifiedAt", () => {
    const stamp = 1766214000000;
    const normalizedPlayers = DataService.normalizeFlightPlayers([
      { id: "p1", name: "KIM", hdc: 12, paperVerifiedAt: stamp },
      { id: "p2", name: "LEE", hdc: 10, paperVerifiedAt: -5 }
    ]);
    expect(normalizedPlayers[0].paperVerifiedAt).toBe(stamp);
    expect(normalizedPlayers[1].paperVerifiedAt).toBe(0);

    const flight = { id: "fl-1", players: normalizedPlayers };
    const cloned = clonePlayerMeta(flight);
    expect(cloned[0].paperVerifiedAt).toBe(stamp);

    // Sửa HDC/tên không làm mất paperVerifiedAt
    const editedDraft = cloned.map((p, idx) => (idx === 0 ? { ...p, hdc: 14 } : p));
    const diff = diffPlayerMeta(normalizedPlayers, editedDraft, cloned);
    expect(diff.hasChanges).toBe(true);
    expect(diff.updatedPlayers[0].paperVerifiedAt).toBe(stamp);

    // Hợp nhất live khi máy khác vừa đánh dấu paperVerifiedAt cho p2
    const nextStamp = 1766214060000;
    const livePlayers = [
      { ...normalizedPlayers[0] },
      { ...normalizedPlayers[1], paperVerifiedAt: nextStamp }
    ];
    const merged = mergeLivePlayerMetaIntoDraft(livePlayers, editedDraft, cloned);
    expect(merged.playerDrafts[1].paperVerifiedAt).toBe(nextStamp);
    expect(merged.playerBaseline[1].paperVerifiedAt).toBe(nextStamp);

    // Chữ ký _computeCheapSignature đổi khi paperVerifiedAt thay đổi
    const makeDoc = (verifiedAt) => ({
      settings: { tournamentName: "Test", formatType: "stroke_net", courseCombo: "BC" },
      flights: [
        {
          id: "fl-1",
          flightName: "Flight 01",
          courseCombo: "BC",
          players: [{ id: "p1", name: "KIM", hdc: 12, paperVerifiedAt: verifiedAt }],
          scores: {}
        }
      ],
      matches: []
    });
    const sig0 = DataService._computeCheapSignature(makeDoc(0));
    const sig1 = DataService._computeCheapSignature(makeDoc(stamp));
    expect(sig0).not.toBe(sig1);

    const serialized = DataService._serializeFlight(
      {
        id: "fl_01",
        flightNumber: 1,
        courseCombo: "AB",
        players: [{ id: "p1", name: "KIM", hdc: 12, paperVerifiedAt: stamp }],
        scores: {}
      },
      { courseCombo: "AB" }
    );
    expect(serialized.players[0].paperVerifiedAt).toBe(stamp);
  });
});

describe("public/_worker.js: bảo mật POST /api/admin/scan-scorecard", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  function makeScanRequest(bodyObj, headers = {}, method = "POST") {
    return new Request("https://dragonlivescore.com/api/admin/scan-scorecard", {
      method,
      headers: {
        "Content-Type": "application/json",
        ...headers
      },
      body: method === "GET" ? undefined : JSON.stringify(bodyObj)
    });
  }

  const baseBody = {
    slug: "test-scan-tourney",
    mimeType: "image/jpeg",
    imageBase64: "ZmFrZS1pbWFnZS1ieXRlcw==",
    activeCombos: ["BC"],
    rosterHints: [{ id: "p1", name: "KIM, HONG KYUN", fl: 7, combo: "BC" }]
  };

  it("chặn method không phải POST bằng 405", async () => {
    const res = await worker.fetch(makeScanRequest(baseBody, { "CF-Connecting-IP": "10.0.0.1" }, "GET"), {}, {});
    expect(res.status).toBe(405);
  });

  it("chặn thiếu token bằng 401 và không gọi fetch Gemini", async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy;
    const res = await worker.fetch(
      makeScanRequest(baseBody, { "CF-Connecting-IP": "10.0.0.2" }),
      { GEMINI_API_KEY: "test-key" },
      {}
    );
    expect(res.status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("chặn token Caddie thường bằng 403 và không gọi Gemini", async () => {
    const fetchSpy = vi.fn(async (url) => {
      const u = String(url);
      if (u.includes("/api/dgl/auth/verify-admin")) {
        return new Response(JSON.stringify({ ok: false, errorCode: "FORBIDDEN" }), { status: 403 });
      }
      throw new Error(`Unexpected fetch to ${u}`);
    });
    globalThis.fetch = fetchSpy;

    const res = await worker.fetch(
      makeScanRequest(baseBody, {
        "CF-Connecting-IP": "10.0.0.3",
        Authorization: "Bearer caddie-token-unique-1"
      }),
      { GEMINI_API_KEY: "test-key", POCKETBASE_URL: "https://pb.example.test", SCAN_FORCE_EDGE_GEMINI: "1" },
      {}
    );
    expect(res.status).toBe(403);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][0])).toContain("/api/dgl/auth/verify-admin");
  });

  it("chặn payload > 1.5 MB bằng 413 và không gọi fetch", async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy;
    const bigBody = { ...baseBody, imageBase64: "A".repeat(1_550_000) };
    const res = await worker.fetch(
      makeScanRequest(bigBody, {
        "CF-Connecting-IP": "10.0.0.4",
        Authorization: "Bearer admin-token-big"
      }),
      { GEMINI_API_KEY: "test-key" },
      {}
    );
    expect(res.status).toBe(413);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("trả 503 an toàn khi Admin hợp lệ nhưng thiếu GEMINI_API_KEY", async () => {
    const fetchSpy = vi.fn(async (url) => {
      if (String(url).includes("/api/dgl/auth/verify-admin")) {
        return new Response(JSON.stringify({ ok: true, role: "admin", label: "admin" }), { status: 200 });
      }
      throw new Error(`Unexpected fetch to ${url}`);
    });
    globalThis.fetch = fetchSpy;

    const res = await worker.fetch(
      makeScanRequest(baseBody, {
        "CF-Connecting-IP": "10.0.0.5",
        Authorization: "Bearer admin-token-no-key"
      }),
      { POCKETBASE_URL: "https://pb.example.test", SCAN_FORCE_EDGE_GEMINI: "1" },
      {}
    );
    expect(res.status).toBe(503);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("truyền x-goog-api-key qua header (không gắn lên URL) và trả extracted hợp lệ", async () => {
    const fetchSpy = vi.fn(async (url) => {
      const u = String(url);
      if (u.includes("/api/dgl/auth/verify-admin")) {
        return new Response(JSON.stringify({ ok: true, role: "admin", label: "admin" }), { status: 200 });
      }
      if (u.includes("generativelanguage.googleapis.com")) {
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify(FIXTURE_CARD_3) }] } }]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      throw new Error(`Unexpected fetch to ${u}`);
    });
    globalThis.fetch = fetchSpy;

    const res = await worker.fetch(
      makeScanRequest(baseBody, {
        "CF-Connecting-IP": "10.0.0.6",
        Authorization: "Bearer admin-token-ok"
      }),
      { GEMINI_API_KEY: "secret-gemini-key", POCKETBASE_URL: "https://pb.example.test", SCAN_FORCE_EDGE_GEMINI: "1" },
      {}
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.extracted.orientationDegrees).toBe(90);
    expect(json.extracted.activePanels).toEqual(["B", "C"]);

    const geminiCall = fetchSpy.mock.calls.find((c) => String(c[0]).includes("generativelanguage.googleapis.com"));
    expect(geminiCall).toBeTruthy();
    expect(String(geminiCall[0])).not.toContain("secret-gemini-key");
    expect(geminiCall[1].headers["x-goog-api-key"]).toBe("secret-gemini-key");
  });

  it("proxy mặc định chuyển tiếp Bearer token sang VPS /api/dgl/admin/scan-scorecard", async () => {
    const fetchSpy = vi.fn(async (url, init) => {
      const u = String(url);
      expect(u).toBe("https://pb.example.test/api/dgl/admin/scan-scorecard");
      expect(init.method).toBe("POST");
      expect(init.headers.Authorization).toBe("Bearer pb-proxy-token-ok");
      expect(init.headers["Content-Type"]).toBe("application/json");
      return new Response(
        JSON.stringify({ ok: true, model: "gemini-2.5-flash-lite", extracted: FIXTURE_CARD_3 }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });
    globalThis.fetch = fetchSpy;

    const res = await worker.fetch(
      makeScanRequest(baseBody, {
        "CF-Connecting-IP": "10.0.0.7",
        Authorization: "Bearer pb-proxy-token-ok"
      }),
      { POCKETBASE_URL: "https://pb.example.test" },
      {}
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.model).toBe("gemini-2.5-flash-lite");
    expect(json.extracted.activePanels).toEqual(["B", "C"]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("proxy chuyển tiếp phản hồi 429 kèm header Retry-After từ VPS", async () => {
    const fetchSpy = vi.fn(async () => {
      return new Response(
        JSON.stringify({ ok: false, errorCode: "RATE_LIMITED", message: "Quét quá nhanh." }),
        { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "12" } }
      );
    });
    globalThis.fetch = fetchSpy;

    const res = await worker.fetch(
      makeScanRequest(baseBody, {
        "CF-Connecting-IP": "10.0.0.8",
        Authorization: "Bearer pb-proxy-rate-limit"
      }),
      { POCKETBASE_URL: "https://pb.example.test" },
      {}
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("12");
    const json = await res.json();
    expect(json.errorCode).toBe("RATE_LIMITED");
  });

  it("proxy bọc lỗi 502 HTML từ VPS thành HTTP 500 JSON (upstreamStage: vps_proxy)", async () => {
    const fetchSpy = vi.fn(async () => {
      return new Response("<html><body>502 Bad Gateway</body></html>", {
        status: 502,
        headers: { "Content-Type": "text/html" }
      });
    });
    globalThis.fetch = fetchSpy;

    const res = await worker.fetch(
      makeScanRequest(baseBody, {
        "CF-Connecting-IP": "10.0.0.9",
        Authorization: "Bearer pb-proxy-502"
      }),
      { POCKETBASE_URL: "https://pb.example.test" },
      {}
    );
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.ok).toBe(false);
    expect(json.upstreamStage).toBe("vps_proxy");
    expect(json.upstreamStatus).toBe(502);
  });
});

function loadDglLibForScan(extraGlobals = {}) {
  const src = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_lib.js"), "utf8");
  const mod = { exports: {} };
  const ctx = {
    module: mod,
    exports: mod.exports,
    ApiError: class FakeApiError extends Error {
      constructor(status, message, data) {
        super(message);
        this.status = status;
        this.data = data;
      }
    },
    ValidationError: class FakeValidationError {
      constructor(code, message) {
        this.code = code;
        this.message = message;
      }
    },
    $security: {
      sha256: (s) => String(s).padEnd(64, "0").slice(0, 64)
    },
    ...extraGlobals
  };
  vm.runInNewContext(src, ctx);
  return mod.exports;
}

function makeFakeStore() {
  const map = new Map();
  return {
    get: (k) => (map.has(k) ? map.get(k) : null),
    set: (k, v) => {
      map.set(k, v);
    }
  };
}

describe("pocketbase/pb_hooks/dgl_lib.js: helper AI scan trên VPS", () => {
  it("readGeminiScanEnv đọc giá trị mặc định và biến tùy chỉnh (clamp maxRpm)", () => {
    const lib = loadDglLibForScan();
    expect(lib.readGeminiScanEnv({ getenv: () => "" })).toEqual({
      apiKey: "",
      model: "gemini-2.5-flash",
      maxRpm: 30
    });

    const customEnv = {
      GEMINI_API_KEY: "  AIzaTestKey123  ",
      GEMINI_MODEL: "gemini-2.5-flash-lite",
      SCAN_MAX_RPM_PER_IP: "999"
    };
    expect(lib.readGeminiScanEnv({ getenv: (k) => customEnv[k] || "" })).toEqual({
      apiKey: "AIzaTestKey123",
      model: "gemini-2.5-flash-lite",
      maxRpm: 300
    });

    expect(lib.readGeminiScanEnv({ getenv: (k) => (k === "SCAN_MAX_RPM_PER_IP" ? "-5" : "") }).maxRpm).toBe(1);

    expect(lib.buildGeminiGenerateContentUrl("gemini-2.5-flash", "AIzaSyTest")).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
    );
    expect(lib.buildGeminiGenerateContentUrl("gemini-2.5-flash", "AQ.Ab8RN6Test")).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
    );
  });

  it("sanitizeGeminiExtractedPayload lọc hố sai cụm, loại hố trùng, clamp biên và suy ra activePanels", () => {
    const lib = loadDglLibForScan();
    const cleaned = lib.sanitizeGeminiExtractedPayload({
      orientationDegrees: 123,
      stickerPlayerNameRaw: "  KIM\nHONG  ",
      stickerFlightNumber: 7,
      handwrittenHdc: 99,
      activePanels: [],
      panels: {
        A: {
          hasScores: true,
          holes: [
            { hole: 1, gross: null, over: null, uncertain: false }
          ],
          writtenGrossTotal: 45,
          writtenOverTotal: 9
        },
        B: {
          hasScores: true,
          holes: [
            { hole: 10, gross: 5, over: 1, uncertain: false },
            { hole: 10, gross: 6, over: 2, uncertain: true },
            { hole: 3, gross: 4, over: 0, uncertain: false },
            { hole: 11, gross: 25, over: -10, uncertain: true }
          ],
          writtenGrossTotal: 40,
          writtenOverTotal: 4
        },
        C: { hasScores: false, holes: [] }
      },
      writtenGrandGrossTotal: 999,
      writtenGrandOverTotal: 15,
      notes: ["  ghi chú 1  ", "", "ghi chú 2"]
    });

    expect(cleaned.orientationDegrees).toBe(0);
    expect(cleaned.stickerPlayerNameRaw).toBe("KIM HONG");
    expect(cleaned.stickerFlightNumber).toBe(7);
    expect(cleaned.handwrittenHdc).toBeNull();
    expect(cleaned.activePanels).toEqual(["B"]);
    expect(cleaned.panels.A.hasScores).toBe(false);
    expect(cleaned.panels.A.holes).toEqual([]);
    expect(cleaned.panels.B.holes).toEqual([
      { hole: 10, gross: 5, over: 1, uncertain: false },
      { hole: 11, gross: null, over: null, uncertain: true }
    ]);
    expect(cleaned.writtenGrandGrossTotal).toBeNull();
    expect(cleaned.writtenGrandOverTotal).toBe(15);
    expect(cleaned.notes).toEqual(["ghi chú 1", "ghi chú 2"]);
  });

  it("checkScanRateLimit đếm lượt trên mock store, chặn khi chạm trần và mở lại sau 60 giây", () => {
    const lib = loadDglLibForScan();
    const store = makeFakeStore();
    const fakeApp = { store: () => store };

    const t0 = 1_700_000_000_000;
    expect(lib.checkScanRateLimit(fakeApp, "ip1:slug", 2, t0)).toEqual({ allowed: true, retryAfterSec: 0 });
    expect(lib.checkScanRateLimit(fakeApp, "ip1:slug", 2, t0 + 1000)).toEqual({ allowed: true, retryAfterSec: 0 });
    const blocked = lib.checkScanRateLimit(fakeApp, "ip1:slug", 2, t0 + 5000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBe(55);

    expect(lib.checkScanRateLimit(fakeApp, "ip1:slug", 2, t0 + 60_001)).toEqual({ allowed: true, retryAfterSec: 0 });
  });
});

describe("pocketbase/pb_hooks/dgl_public.pb.js: route POST /api/dgl/admin/scan-scorecard", () => {
  function loadScanRoute({ envMap = {}, httpSend = null, authRecord = null } = {}) {
    const routes = new Map();
    const store = makeFakeStore();
    const dglLib = loadDglLibForScan({
      $os: { getenv: (k) => envMap[k] || "" }
    });
    const publicSrc = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_public.pb.js"), "utf8");

    const ctx = {
      __hooks: "/opt/pocketbase/pb_hooks",
      require: () => dglLib,
      routerAdd: (method, routePath, handler) => {
        routes.set(`${method} ${routePath}`, handler);
      },
      $apis: {
        requireAuth: () => ({ __requireAuth: true })
      },
      $app: {
        store: () => store,
        findFirstRecordByFilter: () => null
      },
      $os: {
        getenv: (k) => envMap[k] || ""
      },
      $http: {
        send:
          httpSend ||
          (() => {
            throw new Error("Unexpected $http.send");
          })
      }
    };
    vm.runInNewContext(publicSrc, ctx);

    const handler = routes.get("POST /api/dgl/admin/scan-scorecard");
    expect(typeof handler).toBe("function");

    return {
      invoke: (bodyObj, overrideAuth = authRecord) => {
        const headers = {};
        let response = null;
        const e = {
          auth: overrideAuth,
          request: {
            header: { get: () => "" },
            remoteAddr: "127.0.0.1:12345"
          },
          requestInfo: () => ({ body: bodyObj }),
          response: {
            header: () => ({
              set: (k, v) => {
                headers[k] = v;
              }
            })
          },
          json: (status, data) => {
            response = { status, data, headers };
            return response;
          }
        };
        const out = handler(e);
        return out || response;
      }
    };
  }

  function makeAuthRec(collectionName) {
    return {
      id: "u1",
      collection: () => ({ name: collectionName }),
      isSuperuser: () => collectionName === "_superusers",
      getString: (k) => (k === "email" ? "admin@dragon.test" : "other-slug")
    };
  }

  const validBody = {
    slug: "test-scan-tourney",
    mimeType: "image/jpeg",
    imageBase64: "ZmFrZS1pbWFnZS1ieXRlcw==",
    activeCombos: ["BC", "INVALID"],
    rosterHints: [{ id: "p1", name: "KIM, HONG KYUN", fl: 7, combo: "BC" }]
  };

  it("chặn tài khoản Caddie bằng 403 FORBIDDEN và không gọi $http.send", () => {
    const httpSend = vi.fn();
    const route = loadScanRoute({
      envMap: { GEMINI_API_KEY: "secret-key" },
      httpSend,
      authRecord: makeAuthRec("caddies")
    });
    const res = route.invoke(validBody);
    expect(res.status).toBe(403);
    expect(res.data.errorCode).toBe("FORBIDDEN");
    expect(httpSend).not.toHaveBeenCalled();
  });

  it("chặn imageBase64 vượt 1.5 MB bằng 413 PAYLOAD_TOO_LARGE", () => {
    const httpSend = vi.fn();
    const route = loadScanRoute({
      envMap: { GEMINI_API_KEY: "secret-key" },
      httpSend,
      authRecord: makeAuthRec("admins")
    });
    const res = route.invoke({ ...validBody, imageBase64: "A".repeat(1_500_001) });
    expect(res.status).toBe(413);
    expect(res.data.errorCode).toBe("PAYLOAD_TOO_LARGE");
    expect(httpSend).not.toHaveBeenCalled();
  });

  it("trả 503 SCAN_NOT_CONFIGURED khi thiếu GEMINI_API_KEY", () => {
    const httpSend = vi.fn();
    const route = loadScanRoute({
      envMap: {},
      httpSend,
      authRecord: makeAuthRec("admins")
    });
    const res = route.invoke(validBody);
    expect(res.status).toBe(503);
    expect(res.data.errorCode).toBe("SCAN_NOT_CONFIGURED");
    expect(httpSend).not.toHaveBeenCalled();
  });

  it("gọi Gemini qua $http.send (x-goog-api-key, timeout 30s) và trả extracted đã sanitize", () => {
    const httpSend = vi.fn((opts) => {
      expect(opts.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent");
      expect(opts.method).toBe("POST");
      expect(opts.timeout).toBe(30);
      expect(opts.headers["x-goog-api-key"]).toBe("vps-secret-key");
      expect(opts.url).not.toContain("vps-secret-key");
      return {
        statusCode: 200,
        raw: JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify(FIXTURE_CARD_3) }] } }]
        })
      };
    });
    const route = loadScanRoute({
      envMap: { GEMINI_API_KEY: "vps-secret-key", GEMINI_MODEL: "gemini-2.5-flash-lite" },
      httpSend,
      authRecord: makeAuthRec("admins")
    });
    const res = route.invoke(validBody);
    expect(res.status).toBe(200);
    expect(res.data.ok).toBe(true);
    expect(res.data.model).toBe("gemini-2.5-flash-lite");
    expect(res.data.extracted.activePanels).toEqual(["B", "C"]);
    expect(httpSend).toHaveBeenCalledTimes(1);
  });

  it("ẩn GEMINI_API_KEY khỏi upstreamDetail khi Gemini trả lỗi", () => {
    const httpSend = vi.fn(() => ({
      statusCode: 400,
      raw: JSON.stringify({
        error: {
          status: "FAILED_PRECONDITION",
          message: "Bad key vps-secret-key leaked in error"
        }
      })
    }));
    const route = loadScanRoute({
      envMap: { GEMINI_API_KEY: "vps-secret-key" },
      httpSend,
      authRecord: makeAuthRec("admins")
    });
    const res = route.invoke(validBody);
    expect(res.status).toBe(500);
    expect(res.data.upstreamStage).toBe("gemini");
    expect(res.data.upstreamStatus).toBe(400);
    expect(res.data.upstreamCode).toBe("FAILED_PRECONDITION");
    expect(res.data.upstreamDetail).not.toContain("vps-secret-key");
    expect(res.data.upstreamDetail).toContain("[redacted]");
  });
});
