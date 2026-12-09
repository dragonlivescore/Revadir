import { describe, it, expect } from "vitest";
import {
  COURSE_COMBO_ORDER,
  getCourseData,
  clampHoleForCombo,
  getShotgunPlayingOrder,
  inferStartHoleFromPlayed,
  parseCourseComboInput,
  normalizeCourseComboId,
  normalizeActiveCourseCombos,
  inferCourseComboFromHole,
  listCourseCombinations
} from "../js/config/courses.js";

describe("courses.js — Cấu hình sân 27 hố (AB, BC, CA)", () => {
  it("cung cấp đủ 3 cụm sân 18 hố AB, BC, CA với tổng Par 72 và Stroke Index 1..18 duy nhất", () => {
    const combos = listCourseCombinations();
    expect(combos.map((c) => c.id)).toEqual(COURSE_COMBO_ORDER);

    for (const id of COURSE_COMBO_ORDER) {
      const course = getCourseData(id);
      expect(course.holes).toHaveLength(18);
      expect(course.frontPar).toBe(36);
      expect(course.backPar).toBe(36);
      expect(course.totalPar).toBe(72);

      const siSet = new Set(course.holes.map((h) => h.strokeIndex));
      expect(siSet.size).toBe(18);
      for (let si = 1; si <= 18; si++) {
        expect(siSet.has(si)).toBe(true);
      }
    }
  });

  it("định nghĩa đúng thứ tự số hố của AB (1-18), BC (10-27), CA (19-27 rồi 1-9)", () => {
    expect(getCourseData("AB").holeNumbers).toEqual(Array.from({ length: 18 }, (_, i) => i + 1));
    expect(getCourseData("BC").holeNumbers).toEqual(Array.from({ length: 18 }, (_, i) => i + 10));
    expect(getCourseData("CA").holeNumbers).toEqual([
      19, 20, 21, 22, 23, 24, 25, 26, 27, 1, 2, 3, 4, 5, 6, 7, 8, 9
    ]);
  });

  it("nhận diện chuỗi cụm sân linh hoạt (parseCourseComboInput / normalizeActiveCourseCombos)", () => {
    expect(parseCourseComboInput("Sân BC")).toBe("BC");
    expect(parseCourseComboInput("c-a")).toBe("CA");
    expect(parseCourseComboInput("10-27")).toBe("BC");
    expect(parseCourseComboInput("invalid")).toBeNull();
    expect(normalizeCourseComboId("invalid", "BC")).toBe("BC");
    expect(normalizeActiveCourseCombos(["CA", "AB", "CA"], "AB")).toEqual(["AB", "CA"]);
    expect(normalizeActiveCourseCombos([], "BC")).toEqual(["BC"]);
  });

  it("tính đúng thứ tự Shotgun khi xuất phát từ hố khác hố 1 (AB, BC, CA)", () => {
    const abFrom10 = getShotgunPlayingOrder("AB", 10);
    expect(abFrom10[0]).toBe(10);
    expect(abFrom10[8]).toBe(18);
    expect(abFrom10[9]).toBe(1);
    expect(abFrom10[17]).toBe(9);

    const caFrom25 = getShotgunPlayingOrder("CA", 25);
    expect(caFrom25.slice(0, 6)).toEqual([25, 26, 27, 1, 2, 3]);
    expect(caFrom25[17]).toBe(24);
  });

  it("kẹp hố ngoài cụm sân về hố mặc định (clampHoleForCombo) và đoán cụm sân từ số hố", () => {
    expect(clampHoleForCombo(25, "AB")).toBe(1);
    expect(clampHoleForCombo(1, "BC")).toBe(10);
    expect(clampHoleForCombo(15, "CA")).toBe(19);
    expect(clampHoleForCombo(22, "CA")).toBe(22);

    expect(inferCourseComboFromHole(24, ["AB", "BC"], "AB")).toBe("BC");
    expect(inferCourseComboFromHole(5, ["AB", "BC"], "AB")).toBe("AB");
  });

  it("tự nhận diện hố xuất phát Shotgun từ tập hố đã chơi (inferStartHoleFromPlayed)", () => {
    // Xuất phát ở hố 16 trên sân AB, đã đánh 16, 17, 18, 1, 2
    const inferred = inferStartHoleFromPlayed("AB", 1, false, [16, 17, 18, 1, 2]);
    expect(inferred).toEqual({ startHole: 16, hasKnownStartHole: true });

    // Đã chỉ định tường minh startHoleExplicit = true -> giữ nguyên
    const explicit = inferStartHoleFromPlayed("AB", 5, true, [16, 17]);
    expect(explicit).toEqual({ startHole: 5, hasKnownStartHole: true });

    // Chưa đánh hố nào -> defaultStartHole, hasKnownStartHole = false
    const empty = inferStartHoleFromPlayed("BC", 10, false, []);
    expect(empty).toEqual({ startHole: 10, hasKnownStartHole: false });
  });
});
