import { describe, it, expect } from "vitest";
import { fillSequentialPins, suggestNextSequentialPin, normalizeHeaderText } from "../js/services/excel/schema.js";
import { ExcelService } from "../js/services/excel-service.js";
import { createBlankTournament } from "../js/services/data-service.js";
import { strokeViewMixin } from "../js/ui/leaderboard/stroke-view.js";
import { strokeTeamViewMixin } from "../js/ui/leaderboard/team-view.js";

describe("Sequential 3-digit PIN auto-fill & Leaderboard UI cleanup", () => {
  it("kéo nối tiếp theo đầu số 101/102 hoặc 201/202 hoặc 501 người dùng đặt ở Flight đầu", () => {
    const flights1 = [{ pin: "101" }, { pin: "102" }, { pin: "" }, { pin: "" }, { pin: "" }];
    const r1 = fillSequentialPins(flights1);
    expect(r1.count).toBe(3);
    expect(flights1.map((f) => f.pin)).toEqual(["101", "102", "103", "104", "105"]);

    const flights2 = [{ pin: "201" }, { pin: "" }, { pin: "" }, { pin: "" }];
    fillSequentialPins(flights2);
    expect(flights2.map((f) => f.pin)).toEqual(["201", "202", "203", "204"]);

    const flights3 = [{ pin: "501" }, { pin: "" }, { pin: "" }];
    fillSequentialPins(flights3);
    expect(flights3.map((f) => f.pin)).toEqual(["501", "502", "503"]);
  });

  it("hỗ trợ đổi đầu số giữa danh sách, giữ số 0 đầu, và tránh trùng PIN Admin", () => {
    const splitFlights = [
      { pin: "101" },
      { pin: "" },
      { pin: "" },
      { pin: "301" },
      { pin: "" },
      { pin: "" }
    ];
    fillSequentialPins(splitFlights, { adminPin: "102" });
    // Tránh trùng adminPin = 102 nên nhảy sang 103, 104 rồi sang cụm 301, 302, 303
    expect(splitFlights.map((f) => f.pin)).toEqual(["101", "103", "104", "301", "302", "303"]);

    const zeroPadded = [{ pin: "001" }, { pin: "" }, { pin: "" }];
    fillSequentialPins(zeroPadded);
    expect(zeroPadded.map((f) => f.pin)).toEqual(["001", "002", "003"]);
  });

  it("mặc định sinh mã PIN 3 chữ số từ 101 khi để trống toàn bộ cột PIN (không còn đầu 180x)", () => {
    const emptyFlights = [{ pin: "" }, { pin: "" }, { pin: "" }];
    fillSequentialPins(emptyFlights);
    expect(emptyFlights.map((f) => f.pin)).toEqual(["101", "102", "103"]);
  });

  it("suggestNextSequentialPin gợi ý tiếp theo đầu số hiện có của giải", () => {
    expect(suggestNextSequentialPin([], { defaultStart: 101 })).toBe("101");
    expect(
      suggestNextSequentialPin([{ pin: "201" }, { pin: "202" }, { pin: "203" }], { defaultStart: 101 })
    ).toBe("204");
    expect(
      suggestNextSequentialPin([{ pin: "201" }, { pin: "202" }], { defaultStart: 101, adminPin: "203" })
    ).toBe("204");
  });

  it("nhập danh sách Stroke Play từ Excel kéo tự động mã PIN 3 số theo 2 Flight đầu", () => {
    const tournament = createBlankTournament({
      name: "Giải Test PIN",
      formatType: "stroke_net",
      courseCombo: "BC",
      activeCourseCombos: ["BC"],
      adminPin: "999999"
    });
    const rows = [
      ["Nhóm (Flight)", "Cụm Sân", "Giờ Tee", "Hố Xuất Phát", "Mã PIN", "Họ và Tên", "VGA", "HDC"],
      ["Flight 01", "BC", "06:30", 10, "201", "Golfer 1", "1001", 10],
      ["Flight 01", "BC", "06:30", 10, "", "Golfer 2", "1002", 12],
      ["Flight 02", "BC", "06:38", 11, "202", "Golfer 3", "1003", 14],
      ["Flight 03", "BC", "06:46", 12, "", "Golfer 4", "1004", 16],
      ["Flight 04", "BC", "06:54", 13, "", "Golfer 5", "1005", 18],
      ["Flight 05", "BC", "07:02", 14, "", "Golfer 6", "1006", 20]
    ];
    const headers = rows[0].map(normalizeHeaderText);
    const parsed = ExcelService._parseStrokeRosterSheet(rows, 0, headers, tournament);
    expect(parsed.valid).toBe(true);
    expect(parsed.flights.map((f) => f.pin)).toEqual(["201", "202", "203", "204", "205"]);
  });

  it("đã bỏ 2 cụm chữ thừa Hố Par 3 (NTP) và dòng tóm tắt luật đồng đội", () => {
    const strokeSrc = strokeViewMixin.renderStrokeLeaderboard.toString();
    expect(strokeSrc).not.toContain("Hố Par 3 (NTP)");

    const teamSrc = strokeTeamViewMixin.renderStrokeTeamCompetition.toString();
    expect(teamSrc).not.toContain("Mỗi bảng chọn");
    expect(teamSrc).not.toContain("ruleSummaryText");
  });
});
