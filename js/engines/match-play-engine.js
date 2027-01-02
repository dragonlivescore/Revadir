/**
 * ============================================================================
 * BỘ TÍNH ĐIỂM ĐỐI KHÁNG (MATCH PLAY ENGINE)
 * ============================================================================
 * - Hỗ trợ giải 1 ngày, 2 ngày hoặc 3 ngày thi đấu VÀ hỗ trợ chia cặp thi đấu
 *   đồng thời trên 1, 2 hoặc cả 3 cụm sân (`AB`, `BC`, `CA`).
 * - Thể thức Fourball (4B - 2v2) và Single Match (SM - 1v1).
 * - Tự động nhận diện hố xuất phát Shotgun, cảnh báo Dormie, chốt thắng sớm X&Y (kể cả 0.5 UP).
 * - Kiến trúc Handicap Strategy (Plugin): `up_headstart` & `scratch`.
 */

import {
  getCourseData,
  clampHoleForCombo,
  getShotgunPlayingOrder,
  inferStartHoleFromPlayed,
  normalizeCourseComboId,
  parseCourseComboInput,
  COURSE_COMBO_ORDER
} from "../config/courses.js";
import { normalizeResultStatus } from "../services/audit-service.js";

export const AUTO_LOCK_DELAY_MS = 60 * 1000;
export const DEFAULT_AUTO_LOCK_DELAY_SECONDS = 60;

export function resolveAutoLockDelayMs(settings = {}) {
  const enabledFlag =
    settings?.autoLockEnabled !== undefined
      ? settings.autoLockEnabled
      : settings?.prizeConfig?.autoLockEnabled;
  if (enabledFlag === false) {
    return null;
  }
  const raw =
    settings?.autoLockDelaySeconds !== undefined
      ? settings.autoLockDelaySeconds
      : settings?.prizeConfig?.autoLockDelaySeconds;
  if (raw === null || raw === undefined || raw === "") {
    return DEFAULT_AUTO_LOCK_DELAY_SECONDS * 1000;
  }
  const sec = Number(raw);
  if (!Number.isFinite(sec)) {
    return DEFAULT_AUTO_LOCK_DELAY_SECONDS * 1000;
  }
  if (sec < 0) {
    return null; // Âm = tắt tự động khóa
  }
  return Math.round(sec * 1000);
}

const HANDICAP_STRATEGIES = new Map();

export function registerMatchHandicapStrategy(id, strategy) {
  HANDICAP_STRATEGIES.set(id, { id, ...strategy });
}

export function listMatchHandicapStrategies() {
  return Array.from(HANDICAP_STRATEGIES.values());
}

export function getMatchHandicapStrategy(id) {
  return HANDICAP_STRATEGIES.get(id) || HANDICAP_STRATEGIES.get("up_headstart");
}

function roundHalf(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const r = Math.round(n * 2) / 2;
  return Object.is(r, -0) ? 0 : r;
}

export const DEFAULT_MATCH_HANDICAP_CONFIG = Object.freeze({
  fourballFactor: 0.25,
  singleFactor: 0.4,
  roundingMode: "btc_half_first",
  halfMinThreshold: 0.25,
  intMinThreshold: 0.75,
  maxUpCap: null
});

export const MATCH_UP_ROUNDING_OPTIONS = [
  {
    id: "btc_half_first",
    label: "Bảng làm tròn BTC (≥ ngưỡng 0.5 → 0.5 UP; ≥ ngưỡng nguyên → làm tròn nguyên)"
  },
  {
    id: "nearest_half",
    label: "Làm tròn đến 0.5 UP gần nhất (0.5, 1, 1.5, 2...)"
  },
  {
    id: "nearest_int",
    label: "Làm tròn số nguyên gần nhất (0, 1, 2, 3...)"
  },
  {
    id: "floor_half",
    label: "Làm tròn xuống theo bậc 0.5 UP (0.49 → 0, 0.99 → 0.5)"
  },
  {
    id: "floor_int",
    label: "Làm tròn xuống số nguyên (0.99 → 0, 1.99 → 1)"
  }
];

export const MATCH_UP_PRESETS = [
  {
    id: "btc_standard",
    label: "Chuẩn BTC (4B × 0.25, SM × 0.40)",
    config: {
      fourballFactor: 0.25,
      singleFactor: 0.4,
      roundingMode: "btc_half_first",
      halfMinThreshold: 0.25,
      intMinThreshold: 0.75,
      maxUpCap: null
    }
  },
  {
    id: "half_step",
    label: "Làm tròn 0.5 UP (4B × 0.25, SM × 0.50)",
    config: {
      fourballFactor: 0.25,
      singleFactor: 0.5,
      roundingMode: "nearest_half",
      halfMinThreshold: 0.25,
      intMinThreshold: 0.75,
      maxUpCap: null
    }
  },
  {
    id: "integer_half",
    label: "Nguyên UP (4B × 0.25, SM × 0.50)",
    config: {
      fourballFactor: 0.25,
      singleFactor: 0.5,
      roundingMode: "nearest_int",
      halfMinThreshold: 0.25,
      intMinThreshold: 0.75,
      maxUpCap: null
    }
  },
  {
    id: "capped_3up",
    label: "Trần tối đa 3 UP (4B × 0.25, SM × 0.40)",
    config: {
      fourballFactor: 0.25,
      singleFactor: 0.4,
      roundingMode: "btc_half_first",
      halfMinThreshold: 0.25,
      intMinThreshold: 0.75,
      maxUpCap: 3
    }
  }
];

const VALID_ROUNDING_MODES = new Set(MATCH_UP_ROUNDING_OPTIONS.map((o) => o.id));

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function normalizeMatchHandicapConfig(raw = null) {
  const src = raw && typeof raw === "object" ? raw : {};
  const fourballFactor = Math.round(clampNum(src.fourballFactor, 0, 2, DEFAULT_MATCH_HANDICAP_CONFIG.fourballFactor) * 1000) / 1000;
  const singleFactor = Math.round(clampNum(src.singleFactor, 0, 2, DEFAULT_MATCH_HANDICAP_CONFIG.singleFactor) * 1000) / 1000;
  const roundingMode = VALID_ROUNDING_MODES.has(src.roundingMode)
    ? src.roundingMode
    : DEFAULT_MATCH_HANDICAP_CONFIG.roundingMode;
  const halfMinThreshold =
    Math.round(clampNum(src.halfMinThreshold, 0, 1, DEFAULT_MATCH_HANDICAP_CONFIG.halfMinThreshold) * 1000) / 1000;
  const intMinThreshold =
    Math.round(
      clampNum(src.intMinThreshold, halfMinThreshold, 1, Math.max(halfMinThreshold, DEFAULT_MATCH_HANDICAP_CONFIG.intMinThreshold)) *
        1000
    ) / 1000;

  let maxUpCap = null;
  if (src.maxUpCap !== null && src.maxUpCap !== undefined && String(src.maxUpCap).trim() !== "") {
    const parsedCap = Number(src.maxUpCap);
    if (Number.isFinite(parsedCap) && parsedCap > 0) {
      maxUpCap = roundHalf(Math.min(18, Math.max(0.5, parsedCap)));
    }
  }

  return {
    fourballFactor,
    singleFactor,
    roundingMode,
    halfMinThreshold,
    intMinThreshold,
    maxUpCap
  };
}

export function formatMatchHandicapSummary(raw = null) {
  const cfg = normalizeMatchHandicapConfig(raw);
  const f4 = cfg.fourballFactor.toFixed(2).replace(/0$/, "");
  const f1 = cfg.singleFactor.toFixed(2).replace(/0$/, "");
  const capText = cfg.maxUpCap !== null ? ` • Trần ${roundHalf(cfg.maxUpCap)} UP` : "";
  return `4B × ${f4} • SM × ${f1}${capText}`;
}

function getSideTotalHdc(players, format) {
  const list = Array.isArray(players) ? players : [];
  const limit = format === "4B" ? 2 : 1;
  let sum = 0;
  for (let i = 0; i < Math.min(limit, list.length); i++) {
    sum += Number(list[i]?.hdc) || 0;
  }
  return sum;
}

registerMatchHandicapStrategy("up_headstart", {
  label: "Chấp UP đầu trận (Theo công thức & tỉ lệ cấu hình)",
  shortLabel: "Chấp UP đầu trận",
  calculate(format, teamAPlayers, teamBPlayers, rawConfig = null) {
    const cfg = normalizeMatchHandicapConfig(rawConfig);
    const totalA = getSideTotalHdc(teamAPlayers, format);
    const totalB = getSideTotalHdc(teamBPlayers, format);
    const diff = totalA - totalB;
    const factor = format === "4B" ? cfg.fourballFactor : cfg.singleFactor;
    const rawUp = Math.abs(diff) * factor;

    let upAmount = 0;
    if (cfg.roundingMode === "nearest_half") {
      upAmount = roundHalf(rawUp);
    } else if (cfg.roundingMode === "nearest_int") {
      upAmount = Math.round(rawUp);
    } else if (cfg.roundingMode === "floor_half") {
      upAmount = Math.floor(rawUp * 2 + 1e-9) / 2;
    } else if (cfg.roundingMode === "floor_int") {
      upAmount = Math.floor(rawUp + 1e-9);
    } else {
      if (rawUp >= cfg.intMinThreshold) {
        upAmount = Math.round(rawUp);
      } else if (rawUp >= cfg.halfMinThreshold) {
        upAmount = 0.5;
      }
    }

    let isCapped = false;
    if (cfg.maxUpCap !== null && upAmount > cfg.maxUpCap) {
      upAmount = cfg.maxUpCap;
      isCapped = true;
    }

    let startingUp = 0;
    if (upAmount > 0) {
      startingUp = diff > 0 ? upAmount : -upAmount;
    }

    const upText = Number.isInteger(upAmount) ? String(upAmount) : upAmount.toFixed(1);
    const capSuffix = isCapped ? ` (chặn trần ${cfg.maxUpCap} UP)` : "";

    return {
      strategyId: "up_headstart",
      config: cfg,
      totalHdcA: totalA,
      totalHdcB: totalB,
      hdcDiff: Math.abs(diff),
      factor,
      rawUp,
      upAmount,
      isCapped,
      startingUp,
      formulaText: `Chênh HDC: |${totalA} - ${totalB}| = ${Math.abs(diff)} × ${factor} = ${rawUp.toFixed(2)} → làm tròn ${upText} UP${capSuffix}`
    };
  }
});

registerMatchHandicapStrategy("scratch", {
  label: "Không chấp (Scratch / Đánh đồng 0 UP)",
  shortLabel: "Không chấp (0 UP)",
  calculate(format, teamAPlayers, teamBPlayers) {
    const totalA = getSideTotalHdc(teamAPlayers, format);
    const totalB = getSideTotalHdc(teamBPlayers, format);
    return {
      strategyId: "scratch",
      totalHdcA: totalA,
      totalHdcB: totalB,
      hdcDiff: Math.abs(totalA - totalB),
      factor: 0,
      rawUp: 0,
      upAmount: 0,
      startingUp: 0,
      formulaText: `Chế độ Scratch (Không chấp): Đánh đồng 0 UP (Tổng HDC: ${totalA} vs ${totalB})`
    };
  }
});

export function normalizeMatchDay(rawDay) {
  const n = parseInt(rawDay, 10);
  if (n === 2) return 2;
  if (n === 3) return 3;
  return 1;
}

export const MatchPlayEngine = {
  getSideTotalHdc,
  roundHalf,
  normalizeMatchDay,

  formatUp(val) {
    const r = roundHalf(val);
    return Number.isInteger(r) ? String(r) : r.toFixed(1);
  },

  resolveHandicapStrategyId(settings = {}) {
    if (settings.formatType === "match_scratch" || settings.matchHandicapRule === "scratch") {
      return "scratch";
    }
    if (settings.matchHandicapRule && HANDICAP_STRATEGIES.has(settings.matchHandicapRule)) {
      return settings.matchHandicapRule;
    }
    return "up_headstart";
  },

  calculateStartingUp(format, teamAPlayers, teamBPlayers, strategyId = "up_headstart", configOrSettings = null) {
    const strat = getMatchHandicapStrategy(strategyId);
    const cfg =
      configOrSettings && typeof configOrSettings === "object" && configOrSettings.matchHandicapConfig !== undefined
        ? configOrSettings.matchHandicapConfig
        : configOrSettings;
    return strat.calculate(format, teamAPlayers, teamBPlayers, cfg);
  },

  getStartingUpLabel(startingUp, teamAShort = "Đội A", teamBShort = "Đội B") {
    const val = roundHalf(startingUp);
    if (val > 0) return `${teamAShort} được chấp +${this.formatUp(val)} UP`;
    if (val < 0) return `${teamBShort} được chấp +${this.formatUp(Math.abs(val))} UP`;
    return "Đánh đồng (0 UP)";
  },

  /**
   * Xác định tổ hợp sân 18 hố (`AB`, `BC`, `CA`) cho một trận đấu hoặc ngày đấu (1, 2, 3).
   * Cho phép từng trận chỉ định riêng `match.courseCombo` để đánh đồng thời nhiều sân trong cùng 1 ngày!
   */
  resolveCourseCombo(day = 1, settings = {}, match = null) {
    if (match && match.courseCombo) {
      const explicit = parseCourseComboInput(match.courseCombo);
      if (explicit) return explicit;
    }
    const cleanDay = normalizeMatchDay(day);
    if (cleanDay === 3) {
      return normalizeCourseComboId(settings?.day3CourseCombo || "CA", "CA");
    }
    if (cleanDay === 2) {
      return normalizeCourseComboId(settings?.day2CourseCombo || "BC", "BC");
    }
    return normalizeCourseComboId(settings?.day1CourseCombo || settings?.courseCombo || "AB", "AB");
  },

  getCourseForDay(day = 1, settings = {}, match = null) {
    const comboId = this.resolveCourseCombo(day, settings, match);
    return getCourseData(comboId);
  },

  getHoleRange(day = 1, settings = {}, match = null) {
    const course = this.getCourseForDay(day, settings, match);
    const fHoles = course.frontNine.holes;
    const bHoles = course.backNine.holes;
    return {
      comboId: course.id,
      comboLabel: course.fullLabel,
      min: fHoles[0].holeNumber,
      max: bHoles[8].holeNumber,
      firstNineMax: fHoles[8].holeNumber,
      firstNineLabel: `9 Hố Đầu (${course.frontNine.name})`,
      secondNineLabel: `9 Hố Sau (${course.backNine.name})`,
      firstNineShort: course.frontNine.name,
      secondNineShort: course.backNine.name,
      holeNumbers: course.holeNumbers,
      holeMap: course.holeMap,
      par3Holes: course.par3Holes
    };
  },

  clampHoleForDay(holeNum, day = 1, settings = {}, match = null) {
    const comboId = this.resolveCourseCombo(day, settings, match);
    return clampHoleForCombo(holeNum, comboId);
  },

  isNtpHole(day, holeNum, settings = {}, match = null) {
    const course = this.getCourseForDay(day, settings, match);
    return course.par3Holes.has(Number(holeNum));
  },

  getPlayingOrder(startHole, day = 1, settings = {}, match = null) {
    const comboId = this.resolveCourseCombo(day, settings, match);
    return getShotgunPlayingOrder(comboId, startHole);
  },

  normalizeHoles(rawHoles, day = 1, settings = {}, match = null) {
    const result = {};
    if (!rawHoles || typeof rawHoles !== "object") return result;
    const course = this.getCourseForDay(day, settings, match);
    for (const h of course.holeNumbers) {
      const raw = rawHoles[String(h)] || rawHoles[h] || rawHoles["h" + h] || "";
      const upper = String(raw).trim().toUpperCase();
      if (upper === "A" || upper === "TIGER") {
        result[String(h)] = "TIGER";
      } else if (upper === "B" || upper === "LION") {
        result[String(h)] = "LION";
      } else if (upper === "AS" || upper === "TIED" || upper === "H") {
        result[String(h)] = "TIED";
      }
    }
    return result;
  },

  resolveStartHole(match, normalizedHoles, settings = {}) {
    const day = normalizeMatchDay(match?.day);
    const comboId = this.resolveCourseCombo(day, settings, match);
    const playedNums = Object.keys(normalizedHoles || {}).map((k) => parseInt(k, 10));
    return inferStartHoleFromPlayed(
      comboId,
      match?.startHole,
      Boolean(match && match.startHoleExplicit === true),
      playedNums
    );
  },

  evaluateMatch(match, teamAName, teamBName, settings = {}) {
    const day = normalizeMatchDay(match.day);
    const format = match.format === "4B" ? "4B" : "SM";
    const course = this.getCourseForDay(day, settings, match);
    const holes = this.normalizeHoles(match.holes, day, settings, match);
    const startInfo = this.resolveStartHole(match, holes, settings);
    const startHole = startInfo.startHole;
    const hasKnownStartHole = startInfo.hasKnownStartHole;
    const order = getShotgunPlayingOrder(course.id, startHole);

    const strategyId = this.resolveHandicapStrategyId(settings);
    const hdcInfo = this.calculateStartingUp(
      format,
      match.teamAPlayers,
      match.teamBPlayers,
      strategyId,
      settings.matchHandicapConfig
    );
    const startingUp =
      typeof match.startingUp === "number" && Number.isFinite(match.startingUp)
        ? roundHalf(match.startingUp)
        : hdcInfo.startingUp;

    let winsA = 0;
    let winsB = 0;
    let halved = 0;

    const runningByHole = {};
    let runningDiff = startingUp;
    let hasGapBefore = false;
    let earlyDecided = false;

    for (const h of order) {
      if (earlyDecided) {
        runningByHole[h] = null;
        continue;
      }
      const val = holes[String(h)];
      if (val === "TIGER") {
        winsA++;
        runningDiff = roundHalf(runningDiff + 1);
        runningByHole[h] = runningDiff;
      } else if (val === "LION") {
        winsB++;
        runningDiff = roundHalf(runningDiff - 1);
        runningByHole[h] = runningDiff;
      } else if (val === "TIED") {
        halved++;
        runningByHole[h] = runningDiff;
      } else {
        hasGapBefore = true;
        runningByHole[h] = null;
        continue;
      }
      const playedSoFar = winsA + winsB + halved;
      const remSoFar = 18 - playedSoFar;
      if (!hasGapBefore && remSoFar > 0 && Math.abs(runningDiff) > remSoFar) {
        earlyDecided = true;
      }
    }

    const played = winsA + winsB + halved;
    const remaining = 18 - played;
    const diff = roundHalf(startingUp + (winsA - winsB));
    const lead = roundHalf(Math.abs(diff));
    const leadStr = this.formatUp(lead);

    let state = "upcoming";
    let isFinished = false;
    let isEarlyFinish = false;
    let isDormie = false;
    let leader = null;
    let winner = null;
    let shortStatus = "VS";
    let fullStatus = "Chưa xuất phát";
    let thruLabel = "-";

    let confirmedA = 0;
    let confirmedB = 0;
    let projectedA = 0;
    let projectedB = 0;

    if (played === 0) {
      state = "upcoming";
      const upAbsStr = this.formatUp(Math.abs(startingUp));
      shortStatus = startingUp === 0 ? "VS" : `+${upAbsStr} UP`;
      fullStatus =
        startingUp === 0
          ? "Chưa xuất phát (Đánh đồng)"
          : startingUp > 0
            ? `Chưa đấu • ${teamAName} khởi đầu +${upAbsStr} UP`
            : `Chưa đấu • ${teamBName} khởi đầu +${upAbsStr} UP`;
      thruLabel = "-";
    } else {
      if (diff > 0) leader = "A";
      else if (diff < 0) leader = "B";

      if (lead > remaining || remaining === 0) {
        isFinished = true;
        state = "finished";
        isEarlyFinish = remaining > 0;
        thruLabel = isEarlyFinish ? `F (${played})` : "F";

        if (diff > 0) {
          winner = "A";
          confirmedA = 1;
          projectedA = 1;
          shortStatus = isEarlyFinish ? `${leadStr}&${remaining}` : `${leadStr} Up`;
          fullStatus = `${teamAName} thắng ${shortStatus}`;
        } else if (diff < 0) {
          winner = "B";
          confirmedB = 1;
          projectedB = 1;
          shortStatus = isEarlyFinish ? `${leadStr}&${remaining}` : `${leadStr} Up`;
          fullStatus = `${teamBName} thắng ${shortStatus}`;
        } else {
          winner = "TIE";
          confirmedA = 0.5;
          confirmedB = 0.5;
          projectedA = 0.5;
          projectedB = 0.5;
          shortStatus = "TIED";
          fullStatus = "Hòa (TIED)";
        }
      } else {
        state = "live";
        thruLabel = `Thru ${played}`;
        isDormie = lead > 0 && lead === remaining;

        if (diff > 0) {
          shortStatus = `${leadStr} Up`;
          fullStatus = `${teamAName} dẫn ${leadStr} Up${isDormie ? " (Dormie)" : ""}`;
          projectedA = 1;
        } else if (diff < 0) {
          shortStatus = `${leadStr} Up`;
          fullStatus = `${teamBName} dẫn ${leadStr} Up${isDormie ? " (Dormie)" : ""}`;
          projectedB = 1;
        } else {
          shortStatus = "TIED";
          fullStatus = "Đang hòa (TIED)";
          projectedA = 0.5;
          projectedB = 0.5;
        }
      }
    }

    let nextHole = null;
    if (!isFinished) {
      for (const h of order) {
        if (!holes[String(h)]) {
          nextHole = h;
          break;
        }
      }
    }

    return {
      format,
      courseCombo: course.id,
      courseData: course,
      startHole,
      hasKnownStartHole,
      totalHdcA: hdcInfo.totalHdcA,
      totalHdcB: hdcInfo.totalHdcB,
      startingUp,
      holes,
      order,
      runningByHole,
      winsA,
      winsB,
      halved,
      played,
      remaining,
      diff,
      lead,
      state,
      isFinished,
      isEarlyFinish,
      isDormie,
      leader,
      winner,
      shortStatus,
      fullStatus,
      thruLabel,
      nextHole,
      confirmedA,
      confirmedB,
      projectedA,
      projectedB
    };
  },

  getMatchLockState(entity, stats, settings, now = Date.now()) {
    const resultStatus = normalizeResultStatus(settings && settings.resultStatus, "LIVE");
    if (resultStatus === "ARCHIVED") {
      return {
        isLocked: true,
        reason: "archived",
        remainingMs: 0,
        label: "Giải đấu đã đóng & lưu trữ (ARCHIVED) — chỉ đọc"
      };
    }
    if (resultStatus === "OFFICIAL") {
      return {
        isLocked: true,
        reason: "official",
        remainingMs: 0,
        label: "Kết quả đã chốt CHÍNH THỨC (OFFICIAL) — chỉ Admin có quyền mở khóa"
      };
    }
    if (resultStatus === "DRAFT") {
      return {
        isLocked: true,
        reason: "draft",
        remainingMs: 0,
        label: "Giải đang cấu hình (DRAFT) — chưa mở nhập điểm"
      };
    }

    const globalLocked = Boolean(settings && settings.scoringLocked === true);
    const manualLocked = Boolean(entity && entity.locked === true);
    const adminOverride = Boolean(entity && entity.adminUnlockedOverride === true);
    const finishedAt = Number(entity && entity.finishedAt) || 0;

    if (adminOverride && !manualLocked) {
      return {
        isLocked: false,
        reason: "admin_unlocked",
        remainingMs: 0,
        label: "Admin đã mở khóa sửa điểm"
      };
    }

    if (globalLocked) {
      return {
        isLocked: true,
        reason: "global",
        remainingMs: 0,
        label: "BTC đã khóa sửa điểm toàn giải"
      };
    }

    if (manualLocked) {
      return {
        isLocked: true,
        reason: "manual",
        remainingMs: 0,
        label: "Đã bị khóa sửa điểm"
      };
    }

    if (stats && stats.isFinished) {
      const autoLockDelayMs = resolveAutoLockDelayMs(settings);
      // Nếu Admin tắt tự động khóa -> giữ mở cho đến khi khóa tay hoặc khóa toàn giải
      if (autoLockDelayMs === null) {
        return {
          isLocked: false,
          reason: "open",
          remainingMs: 0,
          label: "Đã hoàn thành (Đang tắt tự động khóa)"
        };
      }

      const delaySecText = Math.round(autoLockDelayMs / 1000);
      if (autoLockDelayMs === 0) {
        return {
          isLocked: true,
          reason: "auto_finished",
          remainingMs: 0,
          label: "Đã hoàn thành & tự động khóa ngay"
        };
      }

      if (finishedAt > 0) {
        const elapsed = Math.max(0, now - finishedAt);
        const remainingMs = autoLockDelayMs - elapsed;
        if (remainingMs > 0) {
          return {
            isLocked: false,
            reason: "grace_period",
            remainingMs,
            label: `Còn ${Math.ceil(remainingMs / 1000)}s để kiểm tra trước khi tự động khóa`
          };
        }
        return {
          isLocked: true,
          reason: "auto_finished",
          remainingMs: 0,
          label: `Đã tự động khóa sau ${delaySecText}s hoàn thành`
        };
      }
      return {
        isLocked: true,
        reason: "auto_finished",
        remainingMs: 0,
        label: "Đã kết thúc & tự động khóa"
      };
    }

    return {
      isLocked: false,
      reason: "open",
      remainingMs: 0,
      label: "Đang mở nhập điểm"
    };
  },

  evaluateTournament(tournament) {
    const settings = tournament.settings || {};
    const teamAName = settings.teamAName || "ĐỘI A";
    const teamBName = settings.teamBName || "ĐỘI B";
    const matches = Array.isArray(tournament.matches) ? tournament.matches : [];

    const createBucket = () => ({
      totalMatches: 0,
      confirmedA: 0,
      confirmedB: 0,
      projectedA: 0,
      projectedB: 0,
      countFinished: 0,
      countLive: 0,
      countUpcoming: 0
    });

    const overall = createBucket();
    const day1 = createBucket();
    const day2 = createBucket();
    const day3 = createBucket();
    const usedCombosSet = new Set(Array.isArray(settings.activeCourseCombos) ? settings.activeCourseCombos : []);

    const evaluatedMatches = matches.map((match, idx) => {
      const day = normalizeMatchDay(match.day);
      const matchNumber = Number(match.matchNumber) || idx + 1;
      const stats = this.evaluateMatch(match, teamAName, teamBName, settings);
      usedCombosSet.add(stats.courseCombo);

      const dayBucket = day === 3 ? day3 : day === 2 ? day2 : day1;
      [overall, dayBucket].forEach((b) => {
        b.totalMatches++;
        b.confirmedA += stats.confirmedA;
        b.confirmedB += stats.confirmedB;
        b.projectedA += stats.projectedA;
        b.projectedB += stats.projectedB;
        if (stats.state === "finished") b.countFinished++;
        else if (stats.state === "live") b.countLive++;
        else b.countUpcoming++;
      });

      return {
        ...match,
        day,
        matchNumber,
        courseCombo: stats.courseCombo,
        matchCode: "#" + String(matchNumber).padStart(2, "0"),
        stats
      };
    });

    const totalMatches = overall.totalMatches;
    const targetToWin = totalMatches > 0 ? totalMatches / 2 + 0.5 : 0;

    let champion = null;
    if (totalMatches > 0) {
      if (overall.confirmedA >= targetToWin) champion = "A";
      else if (overall.confirmedB >= targetToWin) champion = "B";
      else if (overall.countFinished === totalMatches && overall.confirmedA === overall.confirmedB) {
        champion = "TIE";
      }
    }

    const configuredDays = Math.min(
      3,
      Math.max(1, Number(settings.matchDaysCount) || (settings.multiDayMatchPlay ? 2 : 1))
    );
    const maxDayWithMatches = day3.totalMatches > 0 ? 3 : day2.totalMatches > 0 ? 2 : 1;
    const effectiveDaysCount = Math.max(configuredDays, maxDayWithMatches);
    const hasMultiDay = effectiveDaysCount >= 2;
    const usedCourseCombos = COURSE_COMBO_ORDER.filter((c) => usedCombosSet.has(c));

    return {
      mode: "matchplay",
      hasMultiDay,
      effectiveDaysCount,
      usedCourseCombos: usedCourseCombos.length > 0 ? usedCourseCombos : [this.resolveCourseCombo(1, settings)],
      evaluatedMatches,
      overall,
      day1,
      day2,
      day3,
      totalMatches,
      targetToWin,
      confirmedA: overall.confirmedA,
      confirmedB: overall.confirmedB,
      projectedA: overall.projectedA,
      projectedB: overall.projectedB,
      countFinished: overall.countFinished,
      countLive: overall.countLive,
      countUpcoming: overall.countUpcoming,
      champion
    };
  }
};
