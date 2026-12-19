import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getCourseData } from "../js/config/courses.js";
import { StrokePlayEngine } from "../js/engines/stroke-play-engine.js";
import { MatchPlayEngine } from "../js/engines/match-play-engine.js";
import { DataService } from "../js/services/data-service.js";
import {
  OfficialExportService,
  buildOfficialExportFilename,
  buildOfficialExportModel,
  buildOfficialDocxBytes,
  downloadOfficialDocx,
  renderOfficialExportPreviewHtml,
  readZipTextEntries,
  readZipEntries
} from "../js/services/official-export-service.js";
import { resolveLogoAssetBytes } from "../js/services/export/official-docx.js";
import { AdminUI } from "../js/ui/admin-ui.js";
import { backupToolsMixin } from "../js/app/backup-tools.js";

function makeStrokeScoresForCourse(comboId, totalTargetDelta = 0) {
  const course = getCourseData(comboId);
  const scores = {};
  const sign = totalTargetDelta >= 0 ? 1 : -1;
  let remaining = Math.abs(totalTargetDelta);
  course.holes.forEach((h) => {
    const add = remaining > 0 ? Math.min(2, remaining) * sign : 0;
    remaining -= Math.abs(add);
    scores[String(h.holeNumber)] = Math.max(1, h.par + add);
  });
  return scores;
}

function makeBackNineWeightedScores(comboId, backNineDelta, frontNineDelta) {
  const course = getCourseData(comboId);
  const scores = {};
  let remF = Math.max(0, frontNineDelta);
  let remB = Math.max(0, backNineDelta);
  course.holes.forEach((h, idx) => {
    let add = 0;
    if (idx < 9 && remF > 0) {
      add = Math.min(2, remF);
      remF -= add;
    } else if (idx >= 9 && remB > 0) {
      add = Math.min(2, remB);
      remB -= add;
    }
    scores[String(h.holeNumber)] = h.par + add;
  });
  return scores;
}

function makeRich27HoleStrokeTournament() {
  const t = DataService.normalizeTournament({
    schemaVersion: 6,
    storageLayout: "sharded_v2",
    settings: {
      name: "VINO & GREEN BUSINESS GOLF <script>alert(1)</script>",
      subtitle: "Dragon Golf Links • 27 Hố",
      startDate: "2026-11-26",
      endDate: "2026-11-26",
      adminPin: "SECRET_ADMIN_9999",
      formatType: "stroke_net",
      courseCombo: "AB",
      activeCourseCombos: ["AB", "BC", "CA"],
      maxScoreCap: "none",
      preferLowerHdcOnTie: false,
      countbackRule: "9_6_3_1",
      divisions: [
        { id: "div_a", name: "A", minHdc: 0, maxHdc: 20, negCutLimit: -3 },
        { id: "div_lady", name: "Lady", minHdc: 0, maxHdc: 36, negCutLimit: -4 }
      ],
      prizeConfig: {
        enableBestGross: true,
        enableBestNet: true,
        divisionPrizesCount: 3,
        preferLowerHdcOnTie: false
      },
      resultStatus: "OFFICIAL",
      resultStatusUpdatedAt: new Date(2026, 10, 26, 18, 30, 0).getTime()
    },
    flights: [
      {
        id: "fl_01",
        flightNumber: 1,
        flightName: "Flight 01",
        pin: "FLPIN_888",
        courseCombo: "AB",
        startHole: 1,
        players: [
          { id: "p_bg", name: "Vũ Hoàng Anh", hdc: 4, divisionId: "div_a" }, // Gross 75 (AB +3) -> Best Gross
          { id: "p_bn", name: "Dương Kim Ngân", hdc: 25, divisionId: "div_lady" }, // Gross 89 (+17) -> Net 64 -> Cut -4 = 68 -> Best Net
          { id: "p_a1", name: "Lee Chan Sub", hdc: 15, divisionId: "div_a" } // Gross 85 (AB +13) -> Net 70 -> Nhất A
        ],
        scores: {
          p_bg: makeStrokeScoresForCourse("AB", 3),
          p_bn: makeStrokeScoresForCourse("AB", 17),
          p_a1: makeStrokeScoresForCourse("AB", 13)
        }
      },
      {
        id: "fl_02",
        flightNumber: 2,
        flightName: "Flight 02",
        pin: "FLPIN_889",
        courseCombo: "BC",
        startHole: 10,
        players: [
          // Hai golfer Bảng A cùng Gross 87 (+15), cùng HDC 15 -> cùng Net 72; p_a2 thắng countback 9 hố sau!
          { id: "p_a2", name: "Hoàng Tiến Thịnh", hdc: 15, divisionId: "div_a" },
          { id: "p_a3", name: "Nguyễn Hữu Xạ", hdc: 15, divisionId: "div_a" }
        ],
        scores: {
          p_a2: makeBackNineWeightedScores("BC", 6, 9), // front +9, back +6 (tổng +15)
          p_a3: makeBackNineWeightedScores("BC", 10, 5) // front +5, back +10 (tổng +15)
        }
      },
      {
        id: "fl_03",
        flightNumber: 3,
        flightName: "Flight 03",
        pin: "FLPIN_890",
        courseCombo: "CA",
        startHole: 19,
        players: [
          { id: "p_a4", name: "Vũ Thanh Ngọc", hdc: 17, divisionId: "div_a" }, // Gross 88 (+16) -> Net 71
          { id: "p_l1", name: "Đỗ Phương Anh", hdc: 22, divisionId: "div_lady" } // Gross 90 (+18) -> Net 68 -> Nhất Lady
        ],
        scores: {
          p_a4: makeStrokeScoresForCourse("CA", 16),
          p_l1: makeStrokeScoresForCourse("CA", 18)
        }
      }
    ]
  });
  return { ...t, slug: "vino-green-2026" };
}

function makeMultiDayMatchPlayTournament() {
  const mkWins = (comboId, count, side) => {
    const course = getCourseData(comboId);
    const holes = {};
    for (let i = 0; i < count; i++) {
      holes[String(course.holeNumbers[i])] = side;
    }
    return holes;
  };
  return DataService.normalizeTournament({
    schemaVersion: 6,
    storageLayout: "sharded_v2",
    slug: "ict-3day-cup",
    settings: {
      name: "ICT Team Cup 3 Ngày",
      startDate: "2026-11-28",
      endDate: "2026-11-30",
      adminPin: "MP_ADMIN_SECRET",
      formatType: "match_up_cap",
      courseCombo: "AB",
      activeCourseCombos: ["AB", "BC", "CA"],
      day1CourseCombo: "AB",
      day2CourseCombo: "BC",
      day3CourseCombo: "CA",
      multiDayMatchPlay: true,
      matchDaysCount: 3,
      teamAName: "ICT TIGER",
      teamBName: "ICT LION",
      resultStatus: "OFFICIAL",
      resultStatusUpdatedAt: new Date(2026, 10, 30, 17, 15, 0).getTime()
    },
    matches: [
      {
        id: "d1_m01",
        day: 1,
        matchNumber: 1,
        format: "4B",
        pin: "MPIN_777",
        courseCombo: "AB",
        startHole: 1,
        teamAPlayers: [{ name: "Tiger A1", hdc: 10 }, { name: "Tiger A2", hdc: 12 }],
        teamBPlayers: [{ name: "Lion B1", hdc: 10 }, { name: "Lion B2", hdc: 12 }],
        startingUp: 0,
        holes: mkWins("AB", 10, "TIGER") // 10 Up w/ 8 to play -> thắng sớm
      },
      {
        id: "d2_m01",
        day: 2,
        matchNumber: 1,
        format: "SM",
        pin: "MPIN_778",
        courseCombo: "BC",
        startHole: 10,
        teamAPlayers: [{ name: "Tiger A3", hdc: 14 }],
        teamBPlayers: [{ name: "Lion B3", hdc: 14 }],
        startingUp: 0,
        holes: { "10": "TIED", "11": "TIED" }
      },
      {
        id: "d3_m01",
        day: 3,
        matchNumber: 1,
        format: "SM",
        pin: "MPIN_779",
        courseCombo: "CA",
        startHole: 19,
        teamAPlayers: [{ name: "Tiger A4", hdc: 18 }],
        teamBPlayers: [{ name: "Lion B4", hdc: 18 }],
        startingUp: 0,
        holes: mkWins("CA", 10, "LION")
      }
    ]
  });
}

describe("Task P1.5 — Export kết quả chính thức (Preview HTML & Word .docx)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("1. Xử lý an toàn dữ liệu rỗng cho cả Stroke Play & Match Play", () => {
    const emptyStroke = DataService.normalizeTournament({
      settings: { name: "Giải Rỗng Stroke", formatType: "stroke_net", courseCombo: "AB" },
      flights: []
    });
    const emptyMatch = DataService.normalizeTournament({
      settings: { name: "Giải Rỗng Match", formatType: "match_up_cap", courseCombo: "AB" },
      matches: []
    });

    for (const t of [emptyStroke, emptyMatch]) {
      const model = buildOfficialExportModel(t, null, { includeScorecards: true });
      const html = renderOfficialExportPreviewHtml(model, model.options);
      const docxBytes = buildOfficialDocxBytes(model, model.options);
      const unzipped = readZipTextEntries(docxBytes);

      expect(html).not.toContain("undefined");
      expect(html).not.toContain("NaN");
      expect(unzipped.has("word/document.xml")).toBe(true);
      expect(unzipped.get("word/document.xml")).not.toContain("undefined");
      expect(unzipped.get("word/document.xml")).not.toContain("NaN");
    }
  });

  it("2. Khớp 100% Leaderboard tại thời điểm chốt, giữ (CUT -X) và chú thích countback đồng điểm", () => {
    const t = makeRich27HoleStrokeTournament();
    const ev = StrokePlayEngine.evaluateTournament(t);
    const model = buildOfficialExportModel(t, ev, {
      includeTechnicalPrizes: true,
      includeMainPrizes: true,
      includeGrossLeaderboard: true,
      includeNetLeaderboard: true,
      includeDivisionLeaderboards: true
    });

    const bgWinner = ev.grossLeaderboard.find((g) => g.prizeBadge?.code === "BEST_GROSS");
    const bnWinner = ev.netLeaderboard.find((g) => g.prizeBadge?.code === "BEST_NET");
    expect(model.mainPrizes.grandPrizes[0].golferName).toBe(bgWinner.name);
    expect(model.mainPrizes.grandPrizes[0].hdcText).toBe("");
    expect(model.mainPrizes.grandPrizes[0].netText).toBe("");
    expect(model.mainPrizes.grandPrizes[1].golferName).toBe(bnWinner.name);
    expect(model.mainPrizes.grandPrizes[1].netText).toBe("64"); // Best Net không cắt âm (Raw Net 64 thay vì 68)
    expect(model.netLeaderboard[0].netText).toBe("64");
    expect(model.netLeaderboard[0].isNetCut).toBe(false);

    const divA = model.mainPrizes.divisionTables.find((d) => d.divisionId === "div_a");
    expect(divA.headerTitle).toBe("BẢNG A (0-20)");
    expect(divA.netHeaderSub).toBe("(CUT -3)");
    expect(divA.rows.map((r) => r.golferName)).toEqual([
      "Lee Chan Sub",
      "Vũ Thanh Ngọc",
      "Hoàng Tiến Thịnh"
    ]);
    // Chú thích đồng điểm giữa Hoàng Tiến Thịnh và Nguyễn Hữu Xạ
    expect(divA.rows[2].tieBreakNote).toContain("thắng countback");
    expect(divA.rows[2].tieBreakNote).toContain("Nguyễn Hữu Xạ");

    const html = renderOfficialExportPreviewHtml(model, model.options);
    expect(html).toContain("(CUT -3)");
    expect(html).toContain("Nguyễn Hữu Xạ");

    const docXml = readZipTextEntries(buildOfficialDocxBytes(model, model.options)).get("word/document.xml");
    expect(docXml).toContain("BEST GROSS");
    expect(docXml).toContain("BEST NET");
    expect(docXml).toContain("BẢNG A (0-20)");
    expect(docXml).toContain("(CUT -3)");
    expect(docXml).toContain("Hoàng Tiến Thịnh");
    expect(docXml).toContain("Nguyễn Hữu Xạ");
  });

  it("3. Giải Match Play nhiều ngày (3 ngày AB/BC/CA) xuất đúng theo từng ngày & khớp engine", () => {
    const t = makeMultiDayMatchPlayTournament();
    const ev = MatchPlayEngine.evaluateTournament(t);
    const model = buildOfficialExportModel(t, ev, {
      includeTechnicalPrizes: true,
      includeMatchPlayByDay: true,
      includeScorecards: true
    });

    expect(model.mode).toBe("matchplay");
    expect(model.matchPlay.days).toHaveLength(3);
    expect(model.matchPlay.days[0].title).toContain("NGÀY 1 — Sân AB");
    expect(model.matchPlay.days[1].title).toContain("NGÀY 2 — Sân BC");
    expect(model.matchPlay.days[2].title).toContain("NGÀY 3 — Sân CA");
    expect(model.matchPlay.confirmedA).toBe(ev.confirmedA);
    expect(model.matchPlay.confirmedB).toBe(ev.confirmedB);

    const html = renderOfficialExportPreviewHtml(model, model.options);
    expect(html).toContain("NGÀY 1 — Sân AB");
    expect(html).toContain("NGÀY 2 — Sân BC");
    expect(html).toContain("NGÀY 3 — Sân CA");
    expect(html).toContain("Tiger A1");

    const docXml = readZipTextEntries(buildOfficialDocxBytes(model, model.options)).get("word/document.xml");
    expect(docXml).toContain("KẾT QUẢ ĐỐI KHÁNG THEO NGÀY");
    expect(docXml).toContain("NGÀY 3 — Sân CA");
    expect(docXml).toContain("Lion B4");
  });

  it("4. Giải 27 hố đa cụm sân (AB + BC + CA) hiển thị đủ Par 3 NTP & đúng dải hố trên Scorecard", () => {
    const t = makeRich27HoleStrokeTournament();
    const model = buildOfficialExportModel(t, null, { includeScorecards: true });

    const ntpHoles = model.technicalPrizes.nearestToPinRows.map((r) => r.holeNumber);
    expect(ntpHoles).toEqual([3, 8, 12, 16, 22, 26]);

    // Scorecard của Vũ Thanh Ngọc (chơi Sân CA -> Front: C 19..27, Back: A 1..9)
    const caCard = model.scorecards.find((c) => c.title === "Vũ Thanh Ngọc");
    expect(caCard.frontHoles.map((h) => h.holeNumber)).toEqual([19, 20, 21, 22, 23, 24, 25, 26, 27]);
    expect(caCard.backHoles.map((h) => h.holeNumber)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);

    const bcCard = model.scorecards.find((c) => c.title === "Hoàng Tiến Thịnh");
    expect(bcCard.frontHoles.map((h) => h.holeNumber)).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18]);
    expect(bcCard.backHoles.map((h) => h.holeNumber)).toEqual([19, 20, 21, 22, 23, 24, 25, 26, 27]);
  });

  it("5. Bật/tắt các phần export, khu vực Giải kỹ thuật LUÔN để trống & hoạt động qua Preview Modal AdminUI", async () => {
    const t = makeRich27HoleStrokeTournament();
    const modelTechOnly = buildOfficialExportModel(t, null, {
      includeTechnicalPrizes: true,
      includeMainPrizes: false,
      includeGrossLeaderboard: false,
      includeNetLeaderboard: false,
      includeDivisionLeaderboards: false,
      includeScorecards: false
    });

    // Khu vực Giải kỹ thuật KHÔNG chứa bất kỳ tên golfer live nào
    modelTechOnly.technicalPrizes.longestDriveRows.forEach((r) => {
      expect(r.golferName).toBe("");
      expect(r.distance).toBe("");
    });
    modelTechOnly.technicalPrizes.nearestToPinRows.forEach((r) => {
      expect(r.golferName).toBe("");
      expect(r.distance).toBe("");
    });

    const htmlTechOnly = renderOfficialExportPreviewHtml(modelTechOnly, modelTechOnly.options);
    expect(htmlTechOnly).toContain("I. GIẢI KỸ THUẬT:");
    expect(htmlTechOnly).not.toContain("GIẢI THƯỞNG CHÍNH");
    expect(htmlTechOnly).not.toContain("Vũ Hoàng Anh");

    // Khi tắt luôn Giải kỹ thuật và chỉ bật Gross
    const modelGrossOnly = buildOfficialExportModel(t, null, {
      includeTechnicalPrizes: false,
      includeMainPrizes: false,
      includeGrossLeaderboard: true
    });
    const docXmlGrossOnly = readZipTextEntries(
      buildOfficialDocxBytes(modelGrossOnly, modelGrossOnly.options)
    ).get("word/document.xml");
    expect(docXmlGrossOnly).not.toContain("GIẢI KỸ THUẬT");
    expect(docXmlGrossOnly).toContain("I. BẢNG XẾP HẠNG GROSS");

    // Kiểm tra AdminUI.renderOfficialExportModal + backupToolsMixin.toggleOfficialExportOption
    const bodyEl = { innerHTML: "" };
    const subEl = { textContent: "" };
    const modalEl = { classList: { toggle: vi.fn(), add: vi.fn(), remove: vi.fn() } };
    vi.stubGlobal("document", {
      body: { style: { overflow: "" } },
      getElementById: (id) =>
        id === "modal-official-export-body"
          ? bodyEl
          : id === "official-export-subtitle"
            ? subEl
            : id === "modal-official-export"
              ? modalEl
              : null
    });

    const mockApp = {
      ...backupToolsMixin,
      state: {
        tournament: t,
        evaluation: StrokePlayEngine.evaluateTournament(t),
        adminUnlocked: true,
        officialExportModalOpen: true,
        officialExportOptions: OfficialExportService.resolveExportOptions(t)
      },
      showToast: vi.fn()
    };
    AdminUI.renderOfficialExportModal(mockApp, OfficialExportService);
    expect(bodyEl.innerHTML).toContain("GIẢI KỸ THUẬT");
    expect(bodyEl.innerHTML).toContain("toggleOfficialExportOption");
  });

  it("6. KHÔNG xuất mã PIN / dữ liệu nhạy cảm & escape an toàn XSS + ký tự XML", () => {
    const t1 = makeRich27HoleStrokeTournament();
    const t2 = makeMultiDayMatchPlayTournament();

    for (const t of [t1, t2]) {
      const model = buildOfficialExportModel(t, null, {
        includeTechnicalPrizes: true,
        includeMainPrizes: true,
        includeGrossLeaderboard: true,
        includeNetLeaderboard: true,
        includeDivisionLeaderboards: true,
        includeMatchPlayByDay: true,
        includeScorecards: true
      });
      const html = renderOfficialExportPreviewHtml(model, model.options);
      const zipEntries = readZipTextEntries(buildOfficialDocxBytes(model, model.options));
      const allText = html + "\n" + Array.from(zipEntries.values()).join("\n");

      expect(allText).not.toContain("SECRET_ADMIN_9999");
      expect(allText).not.toContain("FLPIN_888");
      expect(allText).not.toContain("MPIN_777");
      expect(allText).not.toContain("MP_ADMIN_SECRET");
      expect(allText).not.toContain("<script>alert(1)</script>");
    }

    const model1 = buildOfficialExportModel(t1);
    const xml1 = readZipTextEntries(buildOfficialDocxBytes(model1, model1.options)).get("word/document.xml");
    expect(xml1).toContain("VINO &amp; GREEN BUSINESS GOLF &lt;SCRIPT&gt;ALERT(1)&lt;/SCRIPT&gt;");
  });

  it("7. Cấu trúc file .docx chuẩn OOXML (ZIP + watermark + thứ tự mục khớp file mẫu) & tên file ổn định", () => {
    const t = makeRich27HoleStrokeTournament();
    const exportedAt = new Date(2026, 11, 3, 14, 0, 0).getTime();
    const fileName = buildOfficialExportFilename(t, exportedAt);
    expect(fileName).toBe("KetQua_vino-green-2026_20261203_OFFICIAL.docx");

    const model = buildOfficialExportModel(t, null, {
      includeTechnicalPrizes: true,
      includeMainPrizes: true,
      includeWatermark: true,
      exportedAt
    });
    const fakeJpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const docxBytes = buildOfficialDocxBytes(model, model.options, { logoBytes: fakeJpg, logoExt: "jpg" });
    const rawEntries = readZipEntries(docxBytes);
    const textEntries = readZipTextEntries(docxBytes);

    expect(rawEntries.has("[Content_Types].xml")).toBe(true);
    expect(rawEntries.has("_rels/.rels")).toBe(true);
    expect(rawEntries.has("word/document.xml")).toBe(true);
    expect(rawEntries.has("word/styles.xml")).toBe(true);
    expect(rawEntries.has("word/header1.xml")).toBe(true);
    expect(rawEntries.has("word/_rels/header1.xml.rels")).toBe(true);
    expect(rawEntries.get("word/media/logo.jpg")).toEqual(fakeJpg);

    const headerXml = textEntries.get("word/header1.xml");
    expect(headerXml).toContain("DglWatermarkLogo");
    expect(headerXml).toContain("rIdWatermark");

    const docXml = textEntries.get("word/document.xml");
    const posTitle = docXml.indexOf("KẾT QUẢ GIẢI VINO &amp; GREEN");
    const posDate = docXml.indexOf("DRAGON GOLF LINKS, ngày 26 tháng 11 năm 2026");
    const posTech = docXml.indexOf("I. GIẢI KỸ THUẬT:");
    const posMain = docXml.indexOf("II. GIẢI THƯỞNG CHÍNH");
    const posBestGross = docXml.indexOf("BEST GROSS");
    const posBangA = docXml.indexOf("BẢNG A (0-20)");

    expect(posTitle).toBeGreaterThan(-1);
    expect(posDate).toBeGreaterThan(posTitle);
    expect(posTech).toBeGreaterThan(posDate);
    expect(posMain).toBeGreaterThan(posTech);
    expect(posBestGross).toBeGreaterThan(posMain);
    expect(posBangA).toBeGreaterThan(posBestGross);
  });

  it("8. Fix #2: Xuất Word tự động chuyển đổi logo WebP (data:image/webp) sang PNG tương thích Microsoft Word", async () => {
    const samplePngB64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
    const sampleWebpDataUrl =
      "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";

    // 1. PNG trực tiếp (kể cả có khoảng trắng) giải mã thẳng sang bytes PNG
    const directPng = await resolveLogoAssetBytes(`data:image/png;base64, ${samplePngB64}`);
    expect(directPng).toBeTruthy();
    expect(directPng.logoExt).toBe("png");
    expect(directPng.logoBytes).toBeInstanceOf(Uint8Array);
    expect(directPng.logoBytes.length).toBeGreaterThan(20);

    // 2. WebP data URL được chuyển sang PNG qua Canvas thay vì bị rơi logo
    const drawImageSpy = vi.fn();
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({ drawImage: drawImageSpy })),
      toDataURL: vi.fn(() => `data:image/png;base64,${samplePngB64}`)
    };
    const origDoc = globalThis.document;
    const origImg = globalThis.Image;
    try {
      vi.stubGlobal("document", {
        createElement: vi.fn((tag) => (tag === "canvas" ? fakeCanvas : {}))
      });
      class FakeImage {
        constructor() {
          this.naturalWidth = 128;
          this.naturalHeight = 128;
        }
        set src(val) {
          this._src = val;
          queueMicrotask(() => {
            if (typeof this.onload === "function") this.onload();
          });
        }
        get src() {
          return this._src;
        }
      }
      vi.stubGlobal("Image", FakeImage);

      const converted = await resolveLogoAssetBytes(sampleWebpDataUrl);
      expect(converted).toBeTruthy();
      expect(converted.logoExt).toBe("png");
      expect(converted.logoBytes).toBeInstanceOf(Uint8Array);
      expect(converted.logoBytes.length).toBe(directPng.logoBytes.length);
      expect(drawImageSpy).toHaveBeenCalledTimes(1);

      // 3. Nhúng kết quả đã chuyển đổi vào .docx tạo đúng word/media/logo.png
      const t = makeRich27HoleStrokeTournament();
      const model = buildOfficialExportModel(t, null, { includeWatermark: true });
      const docxBytes = buildOfficialDocxBytes(model, model.options, converted);
      const rawEntries = readZipEntries(docxBytes);
      expect(rawEntries.has("word/media/logo.png")).toBe(true);
      expect(rawEntries.get("word/media/logo.png")).toEqual(converted.logoBytes);
    } finally {
      vi.stubGlobal("document", origDoc);
      vi.stubGlobal("Image", origImg);
    }
  });

  it("9. Fix XML heading không bị escape thô, bỏ dấu 3 chấm ở Giải kỹ thuật & Watermark luôn lấy logo sân", async () => {
    const t = makeRich27HoleStrokeTournament();
    const clubLogo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
    t.settings.tournamentLogoUrl = clubLogo;
    t.settings.tournamentLogoUrls = [clubLogo];

    const model = buildOfficialExportModel(t, null, {
      includeTechnicalPrizes: true,
      includeMainPrizes: true,
      includeWatermark: true
    });
    expect(model.header.venueLogoUrl).toBe("/logo-dragon.jpg");
    expect(model.header.logoUrl).toBe(clubLogo);

    const previewHtml = renderOfficialExportPreviewHtml(model, model.options);
    expect(previewHtml).not.toContain("....");
    expect(previewHtml).not.toContain("#...");
    expect(previewHtml).toContain('<div class="official-doc-watermark" aria-hidden="true">\n        <img src="/logo-dragon.jpg"');

    const docXml = readZipTextEntries(buildOfficialDocxBytes(model, model.options)).get("word/document.xml");
    expect(docXml).not.toContain("&lt;w:r&gt;");
    expect(docXml).not.toContain("&lt;w:t");
    expect(docXml).not.toContain("....");
    expect(docXml).not.toContain("#...");
    expect(docXml).toContain('<w:t xml:space="preserve">I. GIẢI KỸ THUẬT:</w:t>');
    expect(docXml).toContain('<w:t xml:space="preserve">II. GIẢI THƯỞNG CHÍNH</w:t>');

    const fetchedUrls = [];
    const fakeVenueJpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    vi.stubGlobal("fetch", vi.fn(async (url) => {
      fetchedUrls.push(url);
      return {
        ok: true,
        headers: { get: () => "image/jpeg" },
        arrayBuffer: async () => fakeVenueJpg.buffer
      };
    }));

    const res = await downloadOfficialDocx(t, null, { includeWatermark: true });
    expect(fetchedUrls).toEqual(["/logo-dragon.jpg"]);
    expect(res.byteLength).toBeGreaterThan(0);
  });

  it("9. Xuất Word (.docx) & Preview HTML hỗ trợ song ngữ tiếng Anh (lang='en') đầy đủ", () => {
    const t = makeRich27HoleStrokeTournament();
    const modelEn = buildOfficialExportModel(t, null, {
      lang: "en",
      includeTechnicalPrizes: true,
      includeMainPrizes: true,
      includeGrossLeaderboard: true,
      includeNetLeaderboard: true,
      includeDivisionLeaderboards: true,
      includeScorecards: true
    });

    expect(modelEn.options.lang).toBe("en");
    expect(modelEn.header.title).toContain("TOURNAMENT RESULTS");
    expect(modelEn.header.dateLine).toBe("DRAGON GOLF LINKS, 26-Nov-2026");
    expect(modelEn.header.coursesText).toContain("Course AB (Holes");

    const previewEn = renderOfficialExportPreviewHtml(modelEn, modelEn.options);
    expect(previewEn).toContain("I. TECHNICAL PRIZES:");
    expect(previewEn).toContain("II. MAIN PRIZES");
    expect(previewEn).toContain("GOLFER NAME");
    expect(previewEn).toContain("Champion");
    expect(previewEn).toContain('1<sup style="font-size:0.68em;line-height:0;">st</sup> Runner-up');
    expect(previewEn).toContain("GROSS LEADERBOARD");
    expect(previewEn).toContain("DETAILED SCORECARDS (18 HOLES)");
    expect(previewEn).not.toContain("GIẢI KỸ THUẬT");
    expect(previewEn).not.toContain("TÊN GOLFER");
    expect(previewEn).not.toContain("Bảng ");
    expect(previewEn).not.toContain("NHẤT BẢNG");
    expect(previewEn).not.toContain("Sân A");

    const docXml = readZipTextEntries(buildOfficialDocxBytes(modelEn, modelEn.options)).get("word/document.xml") || "";
    expect(docXml).toContain("TOURNAMENT RESULTS");
    expect(docXml).toContain("I. TECHNICAL PRIZES:");
    expect(docXml).toContain("II. MAIN PRIZES");
    expect(docXml).toContain("GOLFER NAME");
    expect(docXml).toContain("Champion");
    expect(docXml).toContain('<w:vertAlign w:val="superscript"/>');
    expect(docXml).toContain("Runner-up");
    expect(docXml).toContain("Overall Gross Standings");
    expect(docXml).toContain("DETAILED SCORECARDS (18 HOLES)");
    expect(docXml).toContain("DIVISION A");
    expect(docXml).toContain("Course A");
    expect(docXml).not.toContain("GIẢI KỸ THUẬT");
    expect(docXml).not.toContain("GIẢI THƯỞNG CHÍNH");
    expect(docXml).not.toContain("TÊN GOLFER");
    expect(docXml).not.toContain("Bảng ");
    expect(docXml).not.toContain("NHẤT BẢNG");
    expect(docXml).not.toContain("Sân A");
  });
});
