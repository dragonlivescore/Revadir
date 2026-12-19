import { describe, it, expect } from "vitest";
import { getCourseData } from "../js/config/courses.js";
import { DataService } from "../js/services/data-service.js";
import { OfficialExportService } from "../js/services/official-export-service.js";

function makeRoundScores(comboId, deltaPerHole = 0) {
  const course = getCourseData(comboId);
  const scores = {};
  course.holes.forEach((h) => {
    scores[String(h.holeNumber)] = Math.max(1, h.par + deltaPerHole);
  });
  return scores;
}

function makeStrokeSampleTournament() {
  return DataService.normalizeTournament({
    schemaVersion: 6,
    storageLayout: "sharded_v2",
    settings: {
      name: "VINO & GREEN CUP <script>alert(9)</script>",
      subtitle: "Dragon Golf Links",
      startDate: "2026-11-26",
      endDate: "2026-11-26",
      adminPin: "SECRET_ADMIN_8386",
      formatType: "stroke_net",
      courseCombo: "AB",
      activeCourseCombos: ["AB"],
      maxScoreCap: "none",
      countbackRule: "9_6_3_1",
      divisions: [
        { id: "div_a", name: "A", minHdc: 0, maxHdc: 15, negCutLimit: -3 },
        { id: "div_b", name: "B", minHdc: 16, maxHdc: 36, negCutLimit: -3 }
      ],
      prizeConfig: {
        enableBestGross: true,
        enableBestNet: true,
        divisionPrizesCount: 3
      }
    },
    flights: [
      {
        id: "fl_1",
        flightNumber: 1,
        flightName: "Flight 01",
        courseCombo: "AB",
        pin: "PIN_FLIGHT_7777",
        players: [
          { id: "g1", name: "VU HOANG ANH", hdc: 13 },
          { id: "g2", name: "LEE CHAN SUB", hdc: 15 },
          { id: "g3", name: "NGUYEN VAN B", hdc: 20 },
          { id: "g4", name: "DO HUU TIEN", hdc: 14, excluded: true }
        ],
        scores: {
          g1: makeRoundScores("AB", 0), // Gross 72 -> Best Gross
          g2: makeRoundScores("AB", 1), // Gross 90, Net 75
          g3: makeRoundScores("AB", 1)  // Gross 90, Net 70 -> Best Net
        }
      }
    ]
  });
}

describe("html-report.js — Xuất báo cáo kết quả HTML song ngữ VI / EN & Copy Excel", () => {
  it("liệt kê đầy đủ tiêu chí lọc (Tổng hợp, Best Gross, Best Net, từng bảng đấu, Đạt giải)", () => {
    const t = makeStrokeSampleTournament();
    const criteriaVi = OfficialExportService.listHtmlReportCriteria(t, null, "vi");
    const ids = criteriaVi.map((c) => c.id);
    expect(ids).toContain("all_combined");
    expect(ids).toContain("best_gross");
    expect(ids).toContain("best_net");
    expect(ids).toContain("div:div_a");
    expect(ids).toContain("div:div_b");
    expect(ids).toContain("prizes_only");

    const criteriaEn = OfficialExportService.listHtmlReportCriteria(t, null, "en");
    expect(criteriaEn.find((c) => c.id === "div:div_a")?.label).toContain("Division A");
  });

  it("xuất HTML có màu inline, chú thích giải đạt được, DQ/OB footer, escape XSS và không lộ PIN", () => {
    const t = makeStrokeSampleTournament();
    const docEn = OfficialExportService.buildHtmlResultDocument(t, null, {
      lang: "en",
      criteria: "best_gross"
    });

    expect(docEn).toContain("xmlns:x=\"urn:schemas-microsoft-com:office:excel\"");
    expect(docEn).toContain("background-color:#005a32");
    expect(docEn).toContain("Traditional Results - Gross Scores (Best Gross)");
    expect(docEn).toContain("Handicap Index");
    expect(docEn).toContain("Award / Note");
    expect(docEn).toContain("Best Gross");
    expect(docEn).toContain("DO HUU TIEN");
    expect(docEn).toContain("lowest total gross strokes");
    expect(docEn).not.toContain("<script>alert(9)</script>");
    expect(docEn).not.toContain("SECRET_ADMIN_8386");
    expect(docEn).not.toContain("PIN_FLIGHT_7777");

    const docEnNet = OfficialExportService.buildHtmlResultDocument(t, null, {
      lang: "en",
      criteria: "best_net"
    });
    expect(docEnNet).toContain("Last 9631");

    const docViDivB = OfficialExportService.buildHtmlResultDocument(t, null, {
      lang: "vi",
      criteria: "div:div_b"
    });
    expect(docViDivB).toContain("Kết Quả Bảng B (16-36) - Điểm Net");
    expect(docViDivB).toContain("Giải Đạt Được / Ghi Chú");
    expect(docViDivB).toContain("Best Net");
    expect(docViDivB).toContain("9-6-3-1");
  });

  it("hỗ trợ xuất HTML cho giải Đối kháng (Match Play) song ngữ VI / EN và không lộ PIN", () => {
    const mp = DataService.normalizeTournament({
      schemaVersion: 6,
      settings: {
        name: "Dragon Match Cup",
        formatType: "match_up_cap",
        teamAName: "ĐỘI ĐỎ",
        teamBName: "ĐỘI XANH",
        adminPin: "ADMIN_MP_999"
      },
      matches: [
        {
          id: "m1",
          day: 1,
          matchNumber: 1,
          format: "SM",
          pin: "MP_PIN_111",
          teamAPlayers: [{ name: "Golfer A", hdc: 10 }],
          teamBPlayers: [{ name: "Golfer B", hdc: 10 }],
          holes: { 1: "TIGER", 2: "TIED" }
        }
      ]
    });

    const viReport = OfficialExportService.buildHtmlResultReport(mp, null, { lang: "vi", criteria: "match_all" });
    expect(viReport.fragment).toContain("ĐỘI ĐỎ");
    expect(viReport.fragment).toContain("ĐỘI XANH");
    expect(viReport.fragment).not.toContain("MP_PIN_111");
    expect(viReport.fragment).not.toContain("ADMIN_MP_999");

    const enReport = OfficialExportService.buildHtmlResultReport(mp, null, { lang: "en", criteria: "match_day_1" });
    expect(enReport.fragment).toContain("Match Play Day 1 — Course AB");
    expect(enReport.fragment).toContain("Even (0 UP)");
    expect(enReport.fragment).toContain("leads 1 Up");
    expect(enReport.fragment).not.toContain("Đánh đồng");
    expect(enReport.fragment).not.toContain("dẫn ");
    expect(enReport.fragment).not.toContain("Sân AB");
    expect(enReport.tsv).toContain("Match\tFormat");
  });
});
