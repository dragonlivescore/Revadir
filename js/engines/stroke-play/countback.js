/**
 * So sánh đồng điểm Countback (`9_6_3_1` / `18_to_1`) & Xếp hạng Golfer.
 */

import { resolvePreferLowerHdcOnTie } from "./config.js";

export const strokeCountbackMixin = {
  /**
   * Tính điểm thành phần trên một lát cắt hố (9, 6, 3, 1) chuẩn hóa theo độ lệch Par (`to-Par`):
   * - Mặc định Countback theo Gross thực tế (`sumRawGross - sumPar`) cho cả Gross, Net & System 36.
   *   (Stableford vẫn countback theo tổng điểm Stableford.)
   * - Cùng cụm sân: `sumPar` giống nhau -> tương đương tuyệt đối với cộng tổng gậy Gross.
   * - Khác cụm sân (VD: giải chơi cả AB, BC, CA): chuẩn hóa `sumPar` giúp so sánh công bằng tuyệt đối!
   */
  _getCountbackSliceMetric(golferEval, holeNumsSlice, rankingMode, formatType) {
    let sumPar = 0;
    let sumRawGross = 0;
    let sumStab = 0;
    let countScored = 0;

    for (const hNum of holeNumsSlice) {
      const d = golferEval.holeDetails[hNum];
      if (!d || d.rawGross === null) continue;
      countScored++;
      sumPar += d.par;
      sumRawGross += d.rawGross;
      sumStab += d.stablefordPoints;
    }

    if (countScored === 0) return Number.POSITIVE_INFINITY;

    if (rankingMode === "stableford" || rankingMode === "best_stableford" || formatType === "stroke_stableford") {
      return -sumStab;
    }
    return sumRawGross - sumPar;
  },

  compareByCountback(a, b, rankingMode, settings) {
    const formatType = settings.formatType || "stroke_net";
    const rule = settings.countbackRule || "9_6_3_1";
    const orderA = a.countbackOrder;
    const orderB = b.countbackOrder;

    if (rule === "9_6_3_1") {
      const slices = [
        [9, 18],
        [12, 18],
        [15, 18],
        [17, 18]
      ];
      for (const [startIdx, endIdx] of slices) {
        const valA = this._getCountbackSliceMetric(a, orderA.slice(startIdx, endIdx), rankingMode, formatType);
        const valB = this._getCountbackSliceMetric(b, orderB.slice(startIdx, endIdx), rankingMode, formatType);
        if (Math.abs(valA - valB) > 1e-6) {
          return valA - valB;
        }
      }
    }

    for (let idx = 17; idx >= 0; idx--) {
      const valA = this._getCountbackSliceMetric(a, [orderA[idx]], rankingMode, formatType);
      const valB = this._getCountbackSliceMetric(b, [orderB[idx]], rankingMode, formatType);
      if (Math.abs(valA - valB) > 1e-6) {
        return valA - valB;
      }
    }

    const hdcA = Number(a.numericHdc) || 0;
    const hdcB = Number(b.numericHdc) || 0;
    if (hdcA !== hdcB) {
      return hdcA - hdcB;
    }
    return a.flightNumber - b.flightNumber;
  },

  rankGolfers(golfers, rankingMode, settings) {
    const formatType = settings.formatType || "stroke_net";
    const isBestNetScope = rankingMode === "raw_net" || rankingMode === "best_stableford";
    // Phân tách ưu tiên HDC thấp hơn khi bằng điểm riêng giữa Giải Best Net và Các Bảng đấu (không áp dụng cho Best Gross)
    const preferLowerHdc =
      rankingMode !== "gross" &&
      resolvePreferLowerHdcOnTie(settings, isBestNetScope ? "best_net" : "division");
    const list = [...golfers];

    list.sort((a, b) => {
      const aActive = a.played > 0 ? 1 : 0;
      const bActive = b.played > 0 ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      if (!aActive && !bActive) {
        if (a.flightNumber !== b.flightNumber) return a.flightNumber - b.flightNumber;
        return String(a.name).localeCompare(String(b.name), "vi");
      }

      if (rankingMode === "gross") {
        if (a.grossToPar !== b.grossToPar) return a.grossToPar - b.grossToPar;
        if (a.isFinished !== b.isFinished) return a.isFinished ? -1 : 1;
        if (a.played !== b.played) return b.played - a.played;
        return this.compareByCountback(a, b, "gross", settings);
      }

      if (formatType === "stroke_stableford" || rankingMode === "stableford" || rankingMode === "best_stableford") {
        if (a.stablefordTotal !== b.stablefordTotal) return b.stablefordTotal - a.stablefordTotal;
        if (a.isFinished !== b.isFinished) return a.isFinished ? -1 : 1;
        if (a.played !== b.played) return b.played - a.played;
        if (preferLowerHdc && a.numericHdc !== b.numericHdc) return a.numericHdc - b.numericHdc;
        return this.compareByCountback(a, b, "stableford", settings);
      }

      if (rankingMode === "raw_net") {
        const netParA = a.rawNetToPar ?? a.officialNetToPar;
        const netParB = b.rawNetToPar ?? b.officialNetToPar;
        if (netParA !== netParB) return netParA - netParB;
        if (a.isFinished !== b.isFinished) return a.isFinished ? -1 : 1;
        if (a.played !== b.played) return b.played - a.played;
        if (preferLowerHdc && a.numericHdc !== b.numericHdc) return a.numericHdc - b.numericHdc;
        return this.compareByCountback(a, b, "net", settings);
      }

      if (a.officialNetToPar !== b.officialNetToPar) return a.officialNetToPar - b.officialNetToPar;
      if (a.isFinished !== b.isFinished) return a.isFinished ? -1 : 1;
      if (a.played !== b.played) return b.played - a.played;
      if (preferLowerHdc && a.numericHdc !== b.numericHdc) return a.numericHdc - b.numericHdc;
      return this.compareByCountback(a, b, "net", settings);
    });

    return list.map((g, idx) => ({
      ...g,
      rank: g.played > 0 ? idx + 1 : null,
      rankLabel: g.played > 0 ? String(idx + 1) : "-"
    }));
  }
};
