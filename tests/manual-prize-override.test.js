import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getCourseData } from "../js/config/courses.js";
import { StrokePlayEngine, normalizeManualPrizes } from "../js/engines/stroke-play-engine.js";
import { DataService } from "../js/services/data-service.js";
import {
  buildOfficialExportModel,
  buildOfficialDocxBytes,
  renderOfficialExportPreviewHtml,
  readZipTextEntries
} from "../js/services/official-export-service.js";
import { buildHtmlResultReport } from "../js/services/export/html-report.js";
import { App } from "../js/main.js";
import { dashboardActionsMixin } from "../js/app/dashboard-actions.js";

function makeEvenParScores(comboId = "AB", overrides = {}) {
  const course = getCourseData(comboId);
  const scores = {};
  for (const h of course.holes) {
    scores[String(h.holeNumber)] = overrides[h.holeNumber] ?? h.par;
  }
  return scores;
}

function makeMemoryStorage() {
  const store = new Map();
  return {
    get length() {
      return store.size;
    },
    key: (i) => Array.from(store.keys())[i] ?? null,
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    _raw: store
  };
}

function createFakeRtdbRef(pathLabel = "") {
  const children = new Map();
  const ref = {
    pathLabel,
    set: vi.fn(async () => {}),
    update: vi.fn(async () => {}),
    get: vi.fn(async () => ({ exists: () => false, val: () => null })),
    orderByChild: vi.fn(() => ref),
    limitToLast: vi.fn(() => ref),
    child: vi.fn((sub) => {
      if (!children.has(sub)) {
        children.set(sub, createFakeRtdbRef(`${pathLabel}/${sub}`));
      }
      return children.get(sub);
    }),
    _children: children
  };
  return ref;
}

function makeStrokeTournamentWithOverrides(manualPrizes = {}, overrides = {}) {
  const evenAB = makeEvenParScores("AB");
  const birdie1 = makeEvenParScores("AB", { 1: 3 }); // Gross 71 (-1)
  const birdie1And2 = makeEvenParScores("AB", { 1: 3, 2: 3 }); // Gross 70 (-2)

  return DataService.normalizeTournament({
    schemaVersion: 6,
    storageLayout: "sharded_v2",
    settings: {
      name: "Giải Vô Địch Mùa Đông 2026",
      subtitle: "Dragon Golf Links • Sân AB",
      startDate: "2026-12-16",
      endDate: "2026-12-16",
      formatType: "stroke_net",
      courseCombo: "AB",
      activeCourseCombos: ["AB"],
      maxScoreCap: "quadruple_bogey",
      preferLowerHdcOnTie: false,
      preferLowerHdcOnTieDivision: false,
      preferLowerHdcOnTieBestNet: false,
      countbackRule: "9_6_3_1",
      divisions: [
        { id: "div_a", name: "A", minHdc: 0, maxHdc: 15, negCutLimit: null },
        { id: "div_b", name: "B", minHdc: 16, maxHdc: 36, negCutLimit: null }
      ],
      prizeConfig: {
        enableBestGross: true,
        enableBestNet: true,
        divisionPrizesCount: 3,
        preferLowerHdcOnTie: false
      },
      manualPrizes,
      ...(overrides.settings || {})
    },
    flights: overrides.flights || [
      {
        id: "fl_01",
        flightNumber: 1,
        flightName: "Flight 01",
        courseCombo: "AB",
        startHole: 1,
        players: [
          { id: "p1", name: "Nguyễn Văn Nhất", hdc: 2, divisionId: "div_a" },
          { id: "p2", name: "Trần Văn Nhì", hdc: 10, divisionId: "div_a" },
          { id: "p3", name: "Lê Văn Ba", hdc: 10, divisionId: "div_a" },
          { id: "p4", name: "Phạm Văn Tư", hdc: 12, divisionId: "div_a" }
        ],
        scores: {
          p1: birdie1And2, // Gross 70, Net 68
          p2: evenAB,      // Gross 72, Net 62 (cùng điểm với p3)
          p3: evenAB,      // Gross 72, Net 62 (cùng điểm với p2)
          p4: birdie1      // Gross 71, Net 59
        }
      },
      {
        id: "fl_02",
        flightNumber: 2,
        flightName: "Flight 02",
        courseCombo: "AB",
        startHole: 1,
        players: [
          { id: "p5", name: "Hoàng Bảng B", hdc: 20, divisionId: "div_b" },
          { id: "p6", name: "Vũ Golfer OB", hdc: 8, divisionId: "div_a", excluded: true }
        ],
        scores: {
          p5: evenAB, // Gross 72, Net 52
          p6: birdie1And2
        }
      }
    ]
  });
}

describe("Chỉ định người đạt giải thủ công (`manualPrizes`), Audit Log, Export & Lazy Stubs", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    DataService.disconnectTournament();
  });

  describe("1. normalizeManualPrizes", () => {
    it("lọc đúng key hợp lệ, loại bỏ entry thiếu golferId/reason, giới hạn reason <= 400 và fallback updatedAt về 0", () => {
      const longReason = "A".repeat(450);
      const normalized = normalizeManualPrizes({
        BEST_GROSS: { golferId: "p1", reason: "  Xét tuổi cao hơn  ", updatedAt: 1700000000123.7, updatedBy: "admin@dgl.vn" },
        BEST_NET: { golferId: "p2", reason: longReason }, // thiếu updatedAt -> phải về 0
        DIV_div_a_1: { golferId: "p3", reason: "BTC xác nhận", updatedAt: "not-a-number" },
        DIV_div_lady_2: { golferId: "p4", reason: "Điều lệ riêng", updatedAt: -100 },
        DIV_div_a_3: { golferId: "p5", reason: "OK", updatedAt: 0 },
        // Các key/entry không hợp lệ bị loại
        DIV_div_a_4: { golferId: "p6", reason: "Slot 4 không hợp lệ" },
        DIV_div_a_0: { golferId: "p6", reason: "Slot 0 không hợp lệ" },
        BEST_POINTS: { golferId: "p6", reason: "Sai mã" },
        UNKNOWN_KEY: { golferId: "p6", reason: "Sai mã" },
        DIV_div_a_2: { golferId: "", reason: "Thiếu golferId" },
        DIV_div_b_1: { golferId: "p7", reason: "   " }, // Thiếu reason
        DIV_div_b_2: null,
        DIV_div_b_3: ["not", "object"]
      });

      expect(Object.keys(normalized)).toEqual([
        "BEST_GROSS",
        "BEST_NET",
        "DIV_div_a_1",
        "DIV_div_a_3",
        "DIV_div_lady_2"
      ]);
      expect(normalized.BEST_GROSS).toEqual({
        golferId: "p1",
        reason: "Xét tuổi cao hơn",
        updatedAt: 1700000000124,
        updatedBy: "admin@dgl.vn"
      });
      expect(normalized.BEST_NET.reason.length).toBe(400);
      expect(normalized.BEST_NET.updatedAt).toBe(0);
      expect(normalized.DIV_div_a_1.updatedAt).toBe(0);
      expect(normalized.DIV_div_lady_2.updatedAt).toBe(0);
      expect(normalized.DIV_div_a_3.updatedAt).toBe(0);

      expect(normalizeManualPrizes(null)).toEqual({});
      expect(normalizeManualPrizes([])).toEqual({});
    });
  });

  describe("2. StrokePlayEngine.evaluateTournament với manualPrizes", () => {
    it("chỉ định người hạng 2 tie-break làm Nhất Bảng A không đè giải người hạng 1 và giữ đúng thứ tự chống trùng giải", () => {
      const evenAB = makeEvenParScores("AB");
      const tournament = {
        settings: {
          formatType: "stroke_net",
          courseCombo: "AB",
          activeCourseCombos: ["AB"],
          preferLowerHdcOnTie: false,
          divisions: [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 15, negCutLimit: null }],
          prizeConfig: { enableBestGross: false, enableBestNet: false, divisionPrizesCount: 3 },
          manualPrizes: {
            DIV_div_a_1: {
              golferId: "p_second",
              reason: "Thắng tie-break theo độ tuổi cao hơn",
              updatedAt: 1700000000000,
              updatedBy: "admin"
            }
          }
        },
        flights: [
          {
            id: "fl_tie",
            flightNumber: 1,
            courseCombo: "AB",
            startHole: 1,
            players: [
              { id: "p_first", name: "An Trần", hdc: 10, divisionId: "div_a" },
              { id: "p_second", name: "Bình Nguyễn", hdc: 10, divisionId: "div_a" },
              { id: "p_third", name: "Cường Lê", hdc: 10, divisionId: "div_a" }
            ],
            scores: {
              p_first: evenAB, // Net 62
              p_second: evenAB, // Net 62 (bằng hệt điểm & countback với p_first)
              p_third: makeEvenParScores("AB", { 1: 5 }) // Net 63
            }
          }
        ]
      };

      const ev = StrokePlayEngine.evaluateTournament(tournament);
      const badgeSecond = ev.prizeByGolferId.get("p_second");
      const badgeFirst = ev.prizeByGolferId.get("p_first");
      const badgeThird = ev.prizeByGolferId.get("p_third");

      expect(badgeSecond).toMatchObject({
        code: "DIV_div_a_1",
        isManualOverride: true,
        manualReason: "Thắng tie-break theo độ tuổi cao hơn"
      });
      // Người hạng 1 tự động nhận Giải Nhì Bảng A, không bị đè hoặc mất giải
      expect(badgeFirst?.code).toBe("DIV_div_a_2");
      expect(badgeFirst?.isManualOverride).toBeFalsy();
      expect(badgeThird?.code).toBe("DIV_div_a_3");
    });

    it("giải tự động phía trên (BEST_GROSS / BEST_NET) tự động nhường cho người kế tiếp khi golfer được chỉ định riêng ở bảng dưới", () => {
      const evenAB = makeEvenParScores("AB");
      const under1 = makeEvenParScores("AB", { 1: 3 }); // Gross 71
      const under2 = makeEvenParScores("AB", { 1: 3, 2: 3 }); // Gross 70

      const tournament = {
        settings: {
          formatType: "stroke_net",
          courseCombo: "AB",
          activeCourseCombos: ["AB"],
          preferLowerHdcOnTie: false,
          divisions: [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 20, negCutLimit: null }],
          prizeConfig: { enableBestGross: true, enableBestNet: true, divisionPrizesCount: 3 },
          manualPrizes: {
            // p_top đứng #1 cả Gross (70) lẫn Net (55 với HDC 15), nhưng được BTC chỉ định riêng Nhất Bảng A
            DIV_div_a_1: {
              golferId: "p_top",
              reason: "BTC giữ suất Nhất Bảng A cho p_top",
              updatedAt: 1700000000000
            }
          }
        },
        flights: [
          {
            id: "fl_1",
            flightNumber: 1,
            courseCombo: "AB",
            startHole: 1,
            players: [
              { id: "p_top", name: "Top All", hdc: 15, divisionId: "div_a" },
              { id: "p_g2", name: "Second Gross", hdc: 2, divisionId: "div_a" },
              { id: "p_n2", name: "Second Net", hdc: 14, divisionId: "div_a" }
            ],
            scores: {
              p_top: under2, // Gross 70, Net 55
              p_g2: under1,  // Gross 71, Net 69
              p_n2: evenAB   // Gross 72, Net 58
            }
          }
        ]
      };

      const ev = StrokePlayEngine.evaluateTournament(tournament);
      expect(ev.prizeByGolferId.get("p_top")).toMatchObject({
        code: "DIV_div_a_1",
        isManualOverride: true,
        manualReason: "BTC giữ suất Nhất Bảng A cho p_top"
      });
      // BEST_GROSS nhường cho p_g2, BEST_NET nhường cho p_n2
      expect(ev.prizeByGolferId.get("p_g2")?.code).toBe("BEST_GROSS");
      expect(ev.prizeByGolferId.get("p_n2")?.code).toBe("BEST_NET");
    });

    it("bỏ qua override an toàn và rơi về xếp hạng tự động khi golfer bị OB (excluded) hoặc thuộc bảng khác", () => {
      const tournamentOB = makeStrokeTournamentWithOverrides({
        DIV_div_a_1: {
          golferId: "p6", // excluded: true (OB)
          reason: "Thử gán người bị OB",
          updatedAt: 1
        }
      });
      const evOB = StrokePlayEngine.evaluateTournament(tournamentOB);
      expect(evOB.prizeByGolferId.get("p6")).toBeUndefined();
      const obGolfer = evOB.excludedGolfers.find((g) => g.id === "p6");
      expect(obGolfer?.prizeBadge).toBeNull();
      // Giải Nhất Bảng A rơi an toàn về golfer hợp lệ kế tiếp trong Bảng A (p2 hoặc p3 sau p1 Best Gross, p4/p5 Best Net)
      const divA1WinnerOB = evOB.divisionLeaderboards.div_a.find((g) => g.prizeBadge?.code === "DIV_div_a_1");
      expect(divA1WinnerOB).toBeTruthy();
      expect(divA1WinnerOB.prizeBadge.isManualOverride).toBeFalsy();

      const tournamentWrongDiv = makeStrokeTournamentWithOverrides({
        DIV_div_a_1: {
          golferId: "p5", // thuộc div_b, không thuộc div_a
          reason: "Thử gán người bảng B vào bảng A",
          updatedAt: 1
        }
      });
      const evWrongDiv = StrokePlayEngine.evaluateTournament(tournamentWrongDiv);
      const divA1WinnerWD = evWrongDiv.divisionLeaderboards.div_a.find((g) => g.prizeBadge?.code === "DIV_div_a_1");
      expect(divA1WinnerWD).toBeTruthy();
      expect(divA1WinnerWD.divisionId).toBe("div_a");
      expect(divA1WinnerWD.prizeBadge.isManualOverride).toBeFalsy();
      // p5 không chiếm suất Bảng A và vẫn tham gia giải bình thường ở toàn giải / Bảng B
      expect(evWrongDiv.prizeByGolferId.get("p5")?.code).not.toBe("DIV_div_a_1");

      // Golfer chưa đánh hố nào (played === 0) cũng không nhận huy hiệu manual override
      const unplayedTourn = makeStrokeTournamentWithOverrides({
        DIV_div_b_1: {
          golferId: "p_unplayed",
          reason: "Golfer chưa đánh hố nào",
          updatedAt: 1
        }
      });
      unplayedTourn.flights[1].players.push(
        { id: "p_unplayed", name: "Chưa Xuất Phát", hdc: 20, divisionId: "div_b" },
        { id: "p_b2", name: "Hợp Lệ Bảng B", hdc: 18, divisionId: "div_b" }
      );
      unplayedTourn.flights[1].scores.p_b2 = makeEvenParScores("AB"); // Net 54 (sau p5 BEST_NET 52)
      const evUnplayed = StrokePlayEngine.evaluateTournament(unplayedTourn);
      expect(evUnplayed.prizeByGolferId.get("p_unplayed")).toBeUndefined();
      expect(evUnplayed.prizeByGolferId.get("p5")?.code).toBe("BEST_NET");
      const divB1Winner = evUnplayed.divisionLeaderboards.div_b.find((g) => g.prizeBadge?.code === "DIV_div_b_1");
      expect(divB1Winner?.id).toBe("p_b2");
    });
  });

  describe("3. DataService.setManualPrizeOverride", () => {
    let memStorage;
    let rtdbRef;
    let rtdbAuditRef;

    beforeEach(() => {
      memStorage = makeMemoryStorage();
      vi.stubGlobal("localStorage", memStorage);
      vi.stubGlobal("navigator", { onLine: true });
      vi.stubGlobal("window", {
        FIREBASE_CONFIG: {
          apiKey: "AIzaSyTestKey123456",
          projectId: "dragon-livescore",
          databaseURL: "https://dragon-livescore-default-rtdb.asia-southeast1.firebasedatabase.app"
        },
        location: { search: "", pathname: "/test-manual-prize", origin: "http://localhost:4173" },
        addEventListener: vi.fn()
      });
      vi.stubGlobal("document", {
        hidden: false,
        addEventListener: vi.fn(),
        getElementById: vi.fn(() => null)
      });

      DataService.disconnectTournament();
      rtdbRef = createFakeRtdbRef("tournaments/test-manual-prize");
      rtdbAuditRef = createFakeRtdbRef("audit_logs/test-manual-prize");

      DataService.mode = "firebase";
      DataService.engine = "rtdb";
      DataService.tournamentSlug = "test-manual-prize";
      DataService.rtdbRef = rtdbRef;
      DataService.rtdbAuditRef = rtdbAuditRef;
      DataService.auth = { currentUser: { uid: "admin_uid_1" } };
      DataService.authStatus = {
        initialized: true,
        uid: "admin_uid_1",
        email: "btc@dragongolf.vn",
        isAnonymous: false,
        isSystemAdmin: true
      };
      DataService.clientContext = { adminUnlocked: true };
      DataService._currentData = makeStrokeTournamentWithOverrides();
    });

    it("từ chối khi thiếu quyền Admin, lý do < 2 ký tự (AUDIT_REASON_REQUIRED) hoặc prizeCode sai định dạng", async () => {
      // 1. Thiếu quyền admin
      DataService.clientContext = { adminUnlocked: false };
      DataService.authStatus.isSystemAdmin = false;
      await expect(
        DataService.setManualPrizeOverride({
          prizeCode: "DIV_div_a_1",
          golferId: "p3",
          reason: "Lý do hợp lệ"
        })
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

      // Khôi phục quyền admin
      DataService.clientContext = { adminUnlocked: true };

      // 2. Sai prizeCode
      for (const badCode of ["", "BEST_POINTS", "DIV_div_a_4", "DIV_div_a_0", "RANDOM"]) {
        await expect(
          DataService.setManualPrizeOverride({
            prizeCode: badCode,
            golferId: "p3",
            reason: "Lý do hợp lệ"
          })
        ).rejects.toMatchObject({ code: "INVALID_PRIZE_CODE" });
      }

      // 3. Lý do < 2 ký tự
      for (const badReason of ["", "   ", "A"]) {
        await expect(
          DataService.setManualPrizeOverride({
            prizeCode: "DIV_div_a_1",
            golferId: "p3",
            reason: badReason
          })
        ).rejects.toMatchObject({ code: "AUDIT_REASON_REQUIRED" });
      }
    });

    it("cập nhật manualPrizes, kích hoạt normalizeTournament, ghi Audit Log scope prize_override và hỗ trợ hoàn tác", async () => {
      const normalizeSpy = vi.spyOn(DataService, "normalizeTournament");
      const delivered = [];
      const prevOnData = DataService.onData;
      DataService.onData = (d) => delivered.push(d);

      try {
        const res = await DataService.setManualPrizeOverride({
          prizeCode: "DIV_div_a_1",
          prizeLabel: "Giải Nhất BẢNG A",
          golferId: "p3",
          golferName: "Lê Văn Ba",
          reason: "  Xét độ tuổi cao hơn theo điều lệ BTC  "
        });

        expect(res.ok).toBe(true);
        expect(res.prizeCode).toBe("DIV_div_a_1");
        expect(res.manualPrizes.DIV_div_a_1).toMatchObject({
          golferId: "p3",
          reason: "Xét độ tuổi cao hơn theo điều lệ BTC",
          updatedBy: "admin"
        });
        expect(normalizeSpy).toHaveBeenCalled();
        expect(delivered.length).toBeGreaterThanOrEqual(1);
        expect(DataService._currentData.settings.manualPrizes.DIV_div_a_1.golferId).toBe("p3");
        expect(rtdbRef.update).toHaveBeenCalledWith(
          expect.objectContaining({
            "settings/manualPrizes": expect.objectContaining({
              DIV_div_a_1: expect.objectContaining({ golferId: "p3" })
            })
          })
        );

        // Kiểm tra Audit Log được ghi với scope = "prize_override"
        expect(res.auditResult.ok).toBe(true);
        expect(res.auditResult.event).toMatchObject({
          entityType: "tournament",
          entityId: "_tournament",
          scope: "prize_override",
          source: "admin_correction",
          role: "admin",
          reason: "Xét độ tuổi cao hơn theo điều lệ BTC",
          oldValue: {
            prizeCode: "DIV_div_a_1",
            prizeLabel: "Giải Nhất BẢNG A",
            mode: "auto"
          },
          newValue: {
            prizeCode: "DIV_div_a_1",
            prizeLabel: "Giải Nhất BẢNG A",
            golferId: "p3",
            golferName: "Lê Văn Ba",
            reason: "Xét độ tuổi cao hơn theo điều lệ BTC"
          }
        });

        const localLogs = DataService.getLocalAuditLogs("test-manual-prize");
        expect(localLogs[0]?.scope).toBe("prize_override");

        // Hoàn tác (golferId: "") -> xóa override và ghi Audit Log hoàn tác
        const undoRes = await DataService.setManualPrizeOverride({
          prizeCode: "DIV_div_a_1",
          prizeLabel: "Giải Nhất BẢNG A",
          golferId: "",
          golferName: "",
          reason: "Hoàn tác về xếp hạng tự động"
        });

        expect(undoRes.ok).toBe(true);
        expect(undoRes.manualPrizes).toEqual({});
        expect(DataService._currentData.settings.manualPrizes).toEqual({});
        expect(rtdbRef.update).toHaveBeenLastCalledWith(
          expect.objectContaining({
            "settings/manualPrizes": null
          })
        );
        expect(undoRes.auditResult.event).toMatchObject({
          scope: "prize_override",
          reason: "Hoàn tác về xếp hạng tự động",
          oldValue: expect.objectContaining({
            prizeCode: "DIV_div_a_1",
            golferId: "p3",
            golferName: "Lê Văn Ba"
          }),
          newValue: {
            prizeCode: "DIV_div_a_1",
            prizeLabel: "Giải Nhất BẢNG A",
            mode: "auto"
          }
        });
      } finally {
        DataService.onData = prevOnData;
      }
    });

    it("chặn chỉ định khi giải đã chốt OFFICIAL hoặc ARCHIVED, rollback khi ghi remote lỗi và xóa manualPrizes qua narrow RTDB listener", async () => {
      // 1. Chặn OFFICIAL & ARCHIVED
      DataService._currentData.settings.resultStatus = "OFFICIAL";
      await expect(
        DataService.setManualPrizeOverride({
          prizeCode: "DIV_div_a_1",
          golferId: "p3",
          reason: "Thử sửa sau khi chốt chính thức"
        })
      ).rejects.toMatchObject({ code: "RESULT_OFFICIAL_LOCKED" });

      DataService._currentData.settings.resultStatus = "ARCHIVED";
      await expect(
        DataService.setManualPrizeOverride({
          prizeCode: "DIV_div_a_1",
          golferId: "p3",
          reason: "Thử sửa sau khi đã đóng"
        })
      ).rejects.toMatchObject({ code: "TOURNAMENT_ARCHIVED" });

      // 2. Rollback khi ghi remote lỗi
      DataService._currentData.settings.resultStatus = "LIVE";
      const prevSnapshot = DataService._currentData;
      DataService._serverConfirmedData = prevSnapshot;
      rtdbRef.update.mockRejectedValueOnce(new Error("NETWORK_TIMEOUT"));

      await expect(
        DataService.setManualPrizeOverride({
          prizeCode: "DIV_div_a_1",
          golferId: "p3",
          reason: "Lỗi mạng lúc ghi server"
        })
      ).rejects.toThrow("NETWORK_TIMEOUT");
      expect(DataService._currentData.settings.manualPrizes).toEqual({});
      expect(DataService._serverConfirmedData).toBe(prevSnapshot);

      // 3. Narrow RTDB settings update khi key `manualPrizes` bị xóa (`null` -> thiếu key trong snapshot) phải xóa sạch bản ghi local cũ
      DataService._serverConfirmedData = DataService.normalizeTournament({
        ...prevSnapshot,
        settings: {
          ...prevSnapshot.settings,
          manualPrizes: {
            DIV_div_a_1: { golferId: "p3", reason: "Cũ", updatedAt: 1, updatedBy: "admin" }
          }
        }
      });
      DataService._currentData = DataService._serverConfirmedData;
      DataService._applyNarrowRtdbSettingsUpdate({
        name: prevSnapshot.settings.name,
        resultStatus: "LIVE"
      });
      expect(DataService._currentData.settings.manualPrizes).toEqual({});
      expect(DataService._serverConfirmedData.settings.manualPrizes).toEqual({});
    });
  });

  describe("4. Xuất Word (DOCX / Preview) & HTML / TSV hiển thị lý do BTC chỉ định", () => {
    it("buildOfficialExportModel, renderOfficialExportPreviewHtml và buildOfficialDocxBytes hiển thị (BTC xác nhận: <lý do>)", () => {
      const reasonText = "Thắng do xét độ tuổi cao hơn <BTC>";
      const tournament = makeStrokeTournamentWithOverrides({
        DIV_div_a_1: {
          golferId: "p3",
          reason: reasonText,
          updatedAt: 1700000000000,
          updatedBy: "admin"
        }
      });

      const model = buildOfficialExportModel(tournament, null, { includeScorecards: false });
      const divATable = model.mainPrizes.divisionTables.find((t) => t.divisionId === "div_a");
      const divA1Row = divATable?.rows.find((r) => r.prizeCode === "DIV_div_a_1");
      expect(divA1Row).toMatchObject({
        golferName: "Lê Văn Ba",
        isManualOverride: true,
        manualReason: reasonText,
        tieBreakNote: `(BTC xác nhận: ${reasonText})`
      });

      const previewHtml = renderOfficialExportPreviewHtml(model, model.options);
      expect(previewHtml).toContain("(BTC xác nhận: Thắng do xét độ tuổi cao hơn &lt;BTC&gt;)");

      const docxBytes = buildOfficialDocxBytes(model, model.options);
      const entries = readZipTextEntries(docxBytes);
      const docXml = entries.get("word/document.xml") || "";
      expect(docXml).toContain("(BTC xác nhận: Thắng do xét độ tuổi cao hơn &lt;BTC&gt;)");
    });

    it("buildHtmlResultReport (vi & en) hiển thị Lý do BTC / Committee decision trong cả HTML fragment và TSV", () => {
      const reasonText = "Thắng do tuổi cao hơn theo điều lệ";
      const tournament = makeStrokeTournamentWithOverrides({
        DIV_div_a_1: {
          golferId: "p3",
          reason: reasonText,
          updatedAt: 1700000000000,
          updatedBy: "admin"
        }
      });

      const viReport = buildHtmlResultReport(tournament, null, { lang: "vi", criteria: "all_combined" });
      expect(viReport.fragment).toContain(`Lý do BTC: ${reasonText}`);
      expect(viReport.tsv).toContain(`Lý do BTC: ${reasonText}`);

      const enReport = buildHtmlResultReport(tournament, null, { lang: "en", criteria: "all_combined" });
      expect(enReport.fragment).toContain(`Committee decision: ${reasonText}`);
      expect(enReport.tsv).toContain(`Committee decision: ${reasonText}`);

      // Kiểm tra escape XSS khi reason chứa ký tự HTML đặc biệt
      const xssTournament = makeStrokeTournamentWithOverrides({
        BEST_GROSS: {
          golferId: "p1",
          reason: `<script>alert("x")</script> & BTC`,
          updatedAt: 1700000000000
        }
      });
      const xssVi = buildHtmlResultReport(xssTournament, null, { lang: "vi", criteria: "best_gross" });
      expect(xssVi.fragment).not.toContain("<script>");
      expect(xssVi.fragment).toContain("Lý do BTC: &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; BTC");
    });
  });

  describe("5. Lazy Method Stubs trên App (js/main.js)", () => {
    it("App có đầy đủ method stubs cho toàn bộ method công khai của dashboardActionsMixin và 3 method chỉ định giải mới", async () => {
      const dashboardPublicMethods = Object.keys(dashboardActionsMixin).filter(
        (k) => typeof dashboardActionsMixin[k] === "function" && !k.startsWith("_")
      );
      expect(dashboardPublicMethods).toContain("openSystemLoginModal");
      expect(dashboardPublicMethods).toContain("openSystemDashboard");
      expect(dashboardPublicMethods).toContain("openCreateTournamentModal");
      expect(dashboardPublicMethods).toContain("openCloneTournamentModal");
      expect(dashboardPublicMethods).toContain("logoutSystemAdmin");

      const manualPrizeMethods = [
        "openManualPrizeOverrideFromExport",
        "saveManualPrizeOverride",
        "clearManualPrizeOverride"
      ];

      for (const methodName of [...dashboardPublicMethods, ...manualPrizeMethods]) {
        expect(typeof App[methodName], `Missing App.${methodName} stub`).toBe("function");
      }

      // Kiểm tra gọi đồng bộ các stub đóng modal khi chưa nạp lazy chunk không ném lỗi
      vi.stubGlobal("document", {
        getElementById: vi.fn(() => null),
        body: { style: {} }
      });
      expect(() => App.closeSystemLoginModal()).not.toThrow();
      expect(() => App.closeCreateTournamentModal()).not.toThrow();
      expect(() => App.closeHtmlExportModal()).not.toThrow();

      // Kiểm tra gọi lazy stub của 3 method mới không ném lỗi sync và resolve an toàn khi tournament = null
      App.state.tournament = null;
      await expect(App.saveManualPrizeOverride("BEST_GROSS", "BEST GROSS", "0_BEST_GROSS")).resolves.toBeUndefined();
      await expect(App.clearManualPrizeOverride("BEST_GROSS", "BEST GROSS", "0_BEST_GROSS")).resolves.toBeUndefined();
    });
  });
});
