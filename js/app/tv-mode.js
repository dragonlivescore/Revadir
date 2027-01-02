/**
 * ============================================================================
 * TV BROADCAST MODE (TỰ PHÓNG TO, CHIA TRANG, LUÂN PHIÊN, WAKE LOCK & TICKER)
 * ============================================================================
 * Toàn bộ hàm tính toán thuần được export để Vitest kiểm thử trực tiếp mà không
 * phụ thuộc DOM thật; `tvModeMixin` được gộp vào `App` trong `js/main.js`.
 */

import {
  DataService,
  sanitizeBannerUrl,
  normalizeTournamentLogoUrls
} from "../services/data-service.js";
import { computeFreshnessStatus, FRESHNESS_THRESHOLDS } from "../services/engine-telemetry.js";
import { appScheduler } from "../services/lifecycle-scheduler.js";
import { ECO_TV_POLL_MS, PB_ECO_TV_POLL_MS } from "../services/data/constants.js";
import { isStrokePlayFormat, isPeoriaFormat, isPeoriaPublicRevealed } from "../engines/stroke-play-engine.js";
import { LeaderboardUI } from "../ui/leaderboard-ui.js";
import { renderTournamentLogosStripHTML } from "../ui/leaderboard/helpers.js";
import { escapeHtml } from "../utils/dom.js";
import { setElText, toggleElHidden } from "./helpers.js";
import {
  TV_DEFAULT_PAGE_SEC,
  TV_MIN_PAGE_SEC,
  TV_MAX_PAGE_SEC,
  TV_DEFAULT_ROTATE_SEC,
  parseTvUrlParams
} from "./tv-params.js";

export {
  TV_DEFAULT_PAGE_SEC,
  TV_MIN_PAGE_SEC,
  TV_MAX_PAGE_SEC,
  TV_DEFAULT_ROTATE_SEC,
  parseTvUrlParams
};

export const TV_IDLE_PAUSE_MS = 30 * 1000;
export const TV_CURSOR_HIDE_MS = 3 * 1000;
export const TV_TICKER_DISPLAY_MS = 6 * 1000;
export const TV_TICKER_MAX_QUEUE = 5;
export const TV_BANNER_INTERLUDE_MS = 6500;

function clampInt(val, min, max, fallback) {
  const num = Number.parseInt(String(val ?? ""), 10);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

/**
 * Tính hệ số scale `--tv-scale` lấy 1920×1080 làm chuẩn 1.0 (4K = 2.0).
 */
export function computeTvScale(width, height) {
  const w = Number(width) || 1920;
  const h = Number(height) || 1080;
  if (w <= 0 || h <= 0) return 1;
  const raw = Math.min(w / 1920, h / 1080);
  const clamped = Math.max(0.52, Math.min(2.5, raw));
  return Math.round(clamped * 10000) / 10000;
}

/**
 * Tính tổng số trang dựa trên tổng số hàng và số hàng vừa 1 màn hình.
 */
export function computeTvPages(totalItems, itemsPerPage) {
  const total = Math.max(0, Math.floor(Number(totalItems) || 0));
  const perPage = Math.max(1, Math.floor(Number(itemsPerPage) || 1));
  if (total === 0) return 1;
  return Math.max(1, Math.ceil(total / perPage));
}

/**
 * Chuyển sang trang tiếp theo (0-indexed); trả về `wrapped: true` khi hết trang cuối.
 */
export function nextTvPage(currentPage, totalPages) {
  const pages = Math.max(1, Math.floor(Number(totalPages) || 1));
  if (pages <= 1) {
    return { nextPage: 0, wrapped: true };
  }
  const cur = Math.max(0, Math.min(pages - 1, Math.floor(Number(currentPage) || 0)));
  if (cur + 1 < pages) {
    return { nextPage: cur + 1, wrapped: false };
  }
  return { nextPage: 0, wrapped: true };
}

function isPeoriaHiddenOnTv(settings) {
  return Boolean(settings && isPeoriaFormat(settings.formatType) && !isPeoriaPublicRevealed(settings));
}

/**
 * Xây dựng danh sách các tab hợp lệ để TV tự luân phiên (bỏ qua tab rỗng).
 */
export function buildTvRotationSequence(tournament, evaluation) {
  if (!tournament || !evaluation) return [];
  const settings = tournament.settings || {};
  const isStroke = isStrokePlayFormat(settings.formatType);

  if (isStroke) {
    if (isPeoriaHiddenOnTv(settings)) {
      return [
        {
          type: "stroke_division",
          competitionTab: "individual",
          divisionTab: "gross",
          label: "Chờ Công Bố Peoria"
        }
      ];
    }
    const showBestGrossTab = settings.prizeConfig?.enableBestGross !== false;
    const showBestNetTab = Boolean(settings.prizeConfig?.enableBestNet);
    const showOverallTab = !showBestGrossTab && !showBestNetTab;
    const seq = [];
    const grossList = Array.isArray(evaluation.grossLeaderboard) ? evaluation.grossLeaderboard : [];
    const netList = Array.isArray(evaluation.netLeaderboard) ? evaluation.netLeaderboard : [];

    if (showBestGrossTab && grossList.length > 0) {
      seq.push({
        type: "stroke_division",
        competitionTab: "individual",
        divisionTab: "gross",
        label: "Best Gross"
      });
    }

    if (showBestNetTab && netList.length > 0) {
      seq.push({
        type: "stroke_division",
        competitionTab: "individual",
        divisionTab: "net_all",
        label: "Best Net"
      });
    }

    if (showOverallTab && netList.length > 0) {
      seq.push({
        type: "stroke_division",
        competitionTab: "individual",
        divisionTab: "overall",
        label: "Bảng Tổng"
      });
    }

    const divisions = Array.isArray(evaluation.divisions) ? evaluation.divisions : [];
    divisions.forEach((div) => {
      const divList = evaluation.divisionLeaderboards?.[div.id] || [];
      if (divList.length > 0) {
        seq.push({
          type: "stroke_division",
          competitionTab: "individual",
          divisionTab: div.id,
          label: div.name || div.id
        });
      }
    });

    const teamEval = evaluation.teamCompetition;
    if (
      settings.teamCompetition?.enabled &&
      teamEval?.enabled &&
      Number(teamEval.totalAssignedGolfers) > 0 &&
      Array.isArray(teamEval.teams) &&
      teamEval.teams.length > 0
    ) {
      seq.push({
        type: "stroke_team",
        competitionTab: "team",
        divisionTab: null,
        label: teamEval.config?.title || "Giải Đồng Đội"
      });
    }

    if (seq.length === 0) {
      const fallbackTab = showBestGrossTab ? "gross" : showBestNetTab ? "net_all" : "overall";
      const fallbackLabel = showBestGrossTab ? "Best Gross" : showBestNetTab ? "Best Net" : "Bảng Tổng";
      seq.push({
        type: "stroke_division",
        competitionTab: "individual",
        divisionTab: fallbackTab,
        label: fallbackLabel
      });
    }
    return seq;
  }

  // Match Play: luân phiên theo Ngày công khai (nếu có nhiều ngày)
  const matches = Array.isArray(evaluation.evaluatedMatches) ? evaluation.evaluatedMatches : [];
  const hasMultiDay = Boolean(evaluation.hasMultiDay);
  if (!hasMultiDay) {
    return [{ type: "match_day", day: "1", label: "Đối Kháng" }];
  }

  const seq = [];
  const day1Count = matches.filter((m) => String(m.day || "1") === "1").length;
  if (day1Count > 0) {
    seq.push({ type: "match_day", day: "1", label: "Ngày 1" });
  }
  if (settings.showDay2Public) {
    const day2Count = matches.filter((m) => String(m.day) === "2").length;
    if (day2Count > 0) {
      seq.push({ type: "match_day", day: "2", label: "Ngày 2" });
    }
    const day3Count = matches.filter((m) => String(m.day) === "3").length;
    if ((evaluation.effectiveDaysCount || 1) >= 3 && day3Count > 0) {
      seq.push({ type: "match_day", day: "3", label: "Ngày 3" });
    }
  }
  if (seq.length === 0) {
    seq.push({ type: "match_day", day: "1", label: "Ngày 1" });
  }
  return seq;
}

/**
 * Định dạng đồng hồ `HH:MM:SS` hoặc `HH:MM`.
 */
export function formatTvClock(tsMs, includeSeconds = true) {
  const ms = Number(tsMs);
  if (!Number.isFinite(ms) || ms <= 0) {
    return includeSeconds ? "--:--:--" : "--:--";
  }
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  if (!includeSeconds) return `${hh}:${mm}`;
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

/**
 * Tính trạng thái kết nối & tuổi dữ liệu cho thanh chân TV (Xanh / Vàng / Đỏ — P1.3).
 */
export function computeTvConnectionState({
  connected = true,
  online = true,
  lastDataAt = 0,
  lastSyncAt = 0,
  lastEventAt = 0,
  sseHeartbeatAt = 0,
  now = Date.now(),
  pollMs = ECO_TV_POLL_MS,
  mode = "firebase",
  realtime = false,
  transport = ""
} = {}) {
  const refNow = Number(now) || Date.now();
  const effectiveLastAt = Math.max(
    Number(lastSyncAt) || 0,
    Number(lastEventAt) || 0,
    Number(lastDataAt) || 0
  );
  const hbTs = Number(sseHeartbeatAt) || 0;
  const hasTs = effectiveLastAt > 0;
  const timeText = hasTs ? formatTvClock(effectiveLastAt, true) : "--:--:--";
  const ageSec = hasTs ? Math.max(0, Math.floor((refNow - effectiveLastAt) / 1000)) : null;

  const freshness = computeFreshnessStatus({
    now: refNow,
    lastSyncAt: effectiveLastAt,
    lastEventAt: Number(lastEventAt) || 0,
    sseHeartbeatAt: hbTs,
    transport: transport || (realtime ? "tv_sse" : "edge_rest"),
    isOnline: online !== false,
    connected: connected !== false,
    isTvMode: true
  });

  if (online === false || connected === false) {
    const label = hasTs ? `Mất kết nối — dữ liệu lúc ${timeText}` : "Mất kết nối";
    return {
      level: "offline",
      dotClass: "tv-dot-offline",
      label,
      text: label,
      ageSec,
      freshnessLevel: "offline",
      freshnessLabel: freshness.label
    };
  }

  if (realtime && mode === "firebase") {
    if (hbTs > 0) {
      const sseRefTs = Math.max(effectiveLastAt, hbTs);
      const sseAgeSec = Math.max(0, Math.floor((refNow - sseRefTs) / 1000));
      if (sseAgeSec > FRESHNESS_THRESHOLDS.criticalSec) {
        const label = `Dữ liệu có thể đã cũ • ${sseAgeSec} giây trước (${timeText})`;
        return {
          level: "stale",
          dotClass: "tv-dot-stale",
          label,
          text: label,
          ageSec: sseAgeSec,
          freshnessLevel: "critical",
          freshnessLabel: freshness.label
        };
      }
      if (sseAgeSec > FRESHNESS_THRESHOLDS.warningSec) {
        const label = `Cập nhật chậm • ${sseAgeSec} giây trước (${timeText})`;
        return {
          level: "stale",
          dotClass: "tv-dot-stale",
          label,
          text: label,
          ageSec: sseAgeSec,
          freshnessLevel: "warning",
          freshnessLabel: freshness.label
        };
      }
    } else if (hasTs && ageSec !== null && ageSec > 180) {
      const label = `Dữ liệu có thể đã cũ • ${ageSec} giây trước (${timeText})`;
      return {
        level: "stale",
        dotClass: "tv-dot-stale",
        label,
        text: label,
        ageSec,
        freshnessLevel: "critical",
        freshnessLabel: freshness.label
      };
    }
    const label = hasTs
      ? transport === "tv_sse" && ageSec !== null
        ? `Trực tiếp SSE • ${ageSec} giây trước (${timeText})`
        : `Trực tiếp SSE • ${timeText}`
      : "Trực tiếp SSE...";
    return {
      level: "live",
      dotClass: "tv-dot-live",
      label,
      text: label,
      ageSec,
      freshnessLevel: hasTs ? "healthy" : freshness.level,
      freshnessLabel: freshness.label
    };
  }

  const warningThresholdMs = FRESHNESS_THRESHOLDS.warningSec * 1000;
  const criticalThresholdMs = FRESHNESS_THRESHOLDS.criticalSec * 1000;
  const elapsedMs = hasTs ? Math.max(0, refNow - effectiveLastAt) : 0;

  if (mode === "firebase" && hasTs && elapsedMs > criticalThresholdMs) {
    const label = `Dữ liệu có thể đã cũ • ${ageSec} giây trước (${timeText})`;
    return {
      level: "stale",
      dotClass: "tv-dot-stale",
      label,
      text: label,
      ageSec,
      freshnessLevel: "critical",
      freshnessLabel: freshness.label
    };
  }

  if (mode === "firebase" && hasTs && elapsedMs > warningThresholdMs) {
    const label = `Cập nhật chậm • ${ageSec} giây trước (${timeText})`;
    return {
      level: "stale",
      dotClass: "tv-dot-stale",
      label,
      text: label,
      ageSec,
      freshnessLevel: "warning",
      freshnessLabel: freshness.label
    };
  }

  const label = hasTs
    ? transport
      ? `${freshness.transportLabel} • ${ageSec} giây trước (${timeText})`
      : `Cập nhật lúc ${timeText}`
    : "Đang đồng bộ...";
  return {
    level: "live",
    dotClass: "tv-dot-live",
    label,
    text: label,
    ageSec,
    freshnessLevel: freshness.level,
    freshnessLabel: freshness.label
  };
}

/**
 * Ghi lại ảnh chụp nhanh điểm & thứ hạng để phát hiện sự kiện Ticker & mũi tên ▲▼.
 */
export function captureTvScoreSnapshot(tournament, evaluation) {
  if (!tournament || !evaluation) return null;
  const isStroke = isStrokePlayFormat(tournament.settings?.formatType);
  if (isStroke) {
    const grossList = Array.isArray(evaluation.grossLeaderboard) ? evaluation.grossLeaderboard : [];
    const activeGross = grossList.filter((g) => g.played > 0);
    const grossLeaderId = activeGross[0]?.id || "";
    const top3Ids = new Set(
      grossList
        .filter((g) => g.played > 0 && Number(g.rank) >= 1 && Number(g.rank) <= 3)
        .map((g) => g.id)
    );
    const rankById = {};
    const holeScoresById = {};
    grossList.forEach((g) => {
      if (g.played > 0 && Number(g.rank) > 0) {
        rankById[g.id] = Number(g.rank);
      }
      const holeMap = {};
      if (g.holeDetails && typeof g.holeDetails === "object") {
        Object.values(g.holeDetails).forEach((d) => {
          if (d && d.rawGross !== null && d.rawGross !== undefined) {
            holeMap[String(d.holeNumber)] = Number(d.rawGross);
          }
        });
      }
      holeScoresById[g.id] = holeMap;
    });

    const divisionLeaderIds = {};
    (evaluation.divisions || []).forEach((div) => {
      const list = evaluation.divisionLeaderboards?.[div.id] || [];
      const leader = list.find((g) => g.played > 0);
      divisionLeaderIds[div.id] = leader?.id || "";
    });

    return {
      isStroke: true,
      grossLeaderId,
      divisionLeaderIds,
      top3Ids,
      rankById,
      holeScoresById
    };
  }

  const hideLaterMatchDays = Boolean(evaluation.hasMultiDay && !tournament?.settings?.showDay2Public);
  const matchStateById = {};
  (evaluation.evaluatedMatches || []).forEach((m) => {
    if (hideLaterMatchDays && Number(m.day) >= 2) return;
    const s = m.stats || {};
    matchStateById[m.id] = {
      state: s.state || "upcoming",
      winner: s.winner || null,
      leader: s.leader || null,
      shortStatus: s.shortStatus || ""
    };
  });
  return {
    isStroke: false,
    matchStateById
  };
}

/**
 * So sánh snapshot trước/sau để tạo sự kiện Ticker TV (bỏ qua ở lần nạp đầu).
 */
export function detectTvTickerEvents(prevSnap, nextSnap, tournament, evaluation) {
  if (!prevSnap || !nextSnap || !tournament || !evaluation) return [];
  if (nextSnap.isStroke && isPeoriaHiddenOnTv(tournament?.settings)) return [];
  const events = [];

  if (nextSnap.isStroke && prevSnap.isStroke) {
    const grossList = Array.isArray(evaluation.grossLeaderboard) ? evaluation.grossLeaderboard : [];

    // 1. Birdie / Eagle / Albatross / Hole-in-One cho điểm hố mới nhập
    grossList.forEach((g) => {
      const prevHoles = prevSnap.holeScoresById?.[g.id] || {};
      const details = g.holeDetails ? Object.values(g.holeDetails) : [];
      details.forEach((d) => {
        if (!d || d.rawGross === null || d.rawGross === undefined) return;
        const hKey = String(d.holeNumber);
        if (prevHoles[hKey] !== undefined) return;
        const par = Number(d.par) || 4;
        const gross = Number(d.rawGross);
        const diff = gross - par;
        if (gross === 1) {
          events.push({
            priority: 1,
            icon: "🏆",
            tag: "HOLE-IN-ONE",
            text: `${g.name} ghi Hole-in-One tại hố ${d.holeNumber}!`
          });
        } else if (diff <= -3) {
          events.push({
            priority: 2,
            icon: "🦅",
            tag: "ALBATROSS",
            text: `${g.name} ghi Albatross tại hố ${d.holeNumber}!`
          });
        } else if (diff === -2) {
          events.push({
            priority: 3,
            icon: "🦅",
            tag: "EAGLE",
            text: `${g.name} ghi Eagle tại hố ${d.holeNumber}!`
          });
        } else if (diff === -1) {
          events.push({
            priority: 4,
            icon: "🐦",
            tag: "BIRDIE",
            text: `${g.name} ghi Birdie tại hố ${d.holeNumber}`
          });
        }
      });
    });

    // 2. Đổi người dẫn đầu Best Gross
    if (
      nextSnap.grossLeaderId &&
      prevSnap.grossLeaderId &&
      nextSnap.grossLeaderId !== prevSnap.grossLeaderId
    ) {
      const leader = grossList.find((g) => g.id === nextSnap.grossLeaderId);
      if (leader && leader.played > 0) {
        events.push({
          priority: 2,
          icon: "👑",
          tag: "DẪN ĐẦU MỚI",
          text: `${leader.name} vươn lên dẫn đầu Best Gross (${leader.grossToParText})`
        });
      }
    }

    // 3. Đổi người dẫn đầu Bảng
    (evaluation.divisions || []).forEach((div) => {
      const prevId = prevSnap.divisionLeaderIds?.[div.id];
      const nextId = nextSnap.divisionLeaderIds?.[div.id];
      if (prevId && nextId && prevId !== nextId) {
        const leader = (evaluation.divisionLeaderboards?.[div.id] || []).find((g) => g.id === nextId);
        if (leader && leader.played > 0) {
          events.push({
            priority: 3,
            icon: "👑",
            tag: div.name ? `DẪN ĐẦU ${div.name.toUpperCase()}` : "DẪN ĐẦU BẢNG",
            text: `${leader.name} vươn lên dẫn đầu ${div.name || "Bảng"}`
          });
        }
      }
    });

    // 4. Vào Top 3 Best Gross
    grossList.forEach((g) => {
      if (
        g.played > 0 &&
        Number(g.rank) >= 1 &&
        Number(g.rank) <= 3 &&
        prevSnap.top3Ids &&
        !prevSnap.top3Ids.has(g.id) &&
        g.id !== nextSnap.grossLeaderId
      ) {
        events.push({
          priority: 4,
          icon: "🔥",
          tag: "TOP 3",
          text: `${g.name} lọt vào Top 3 (#${g.rank} • ${g.grossToParText})`
        });
      }
    });
  } else if (!nextSnap.isStroke && !prevSnap.isStroke) {
    const hideLaterMatchDays = Boolean(evaluation.hasMultiDay && !tournament?.settings?.showDay2Public);
    (evaluation.evaluatedMatches || []).forEach((m) => {
      if (hideLaterMatchDays && Number(m.day) >= 2) return;
      const prevM = prevSnap.matchStateById?.[m.id];
      const nextM = nextSnap.matchStateById?.[m.id];
      if (!prevM || !nextM) return;
      if (prevM.state !== "finished" && nextM.state === "finished") {
        events.push({
          priority: 2,
          icon: "🏆",
          tag: "KẾT THÚC",
          text: `${m.matchCode}: ${nextM.shortStatus}`
        });
      } else if (prevM.leader && nextM.leader && prevM.leader !== nextM.leader) {
        events.push({
          priority: 3,
          icon: "⚡",
          tag: "ĐẢO CHIỀU",
          text: `${m.matchCode} đổi thế dẫn: ${nextM.shortStatus}`
        });
      }
    });
  }

  events.sort((a, b) => a.priority - b.priority);
  return events;
}

/**
 * Đưa sự kiện mới vào hàng đợi Ticker, giữ tối đa `maxSize` mục (mặc định 5).
 */
export function enqueueTvTickerEvents(queue = [], newEvents = [], maxSize = TV_TICKER_MAX_QUEUE) {
  const limit = Math.max(1, Number(maxSize) || TV_TICKER_MAX_QUEUE);
  const merged = [...(Array.isArray(queue) ? queue : []), ...(Array.isArray(newEvents) ? newEvents : [])];
  if (merged.length <= limit) return merged;
  return merged.slice(merged.length - limit);
}

/**
 * Tính thay đổi thứ hạng (`prevRank - nextRank`; >0 = tăng hạng ▲, <0 = tụt hạng ▼).
 */
export function computeTvRankDeltas(prevRankById, nextRankById) {
  if (!prevRankById || !nextRankById) return {};
  const deltas = {};
  Object.keys(nextRankById).forEach((id) => {
    const prevRank = prevRankById[id];
    const nextRank = nextRankById[id];
    if (Number.isFinite(prevRank) && Number.isFinite(nextRank) && prevRank !== nextRank) {
      deltas[id] = prevRank - nextRank;
    }
  });
  return deltas;
}

export const tvModeMixin = {
  toggleTvMode() {
    this.setTvMode(!this.state.tvMode);
  },

  setTvMode(enabled, options = {}) {
    const nextEnabled = Boolean(enabled);

    if (nextEnabled) {
      const cfg = this.state.tvConfig || {
        pageSec: TV_DEFAULT_PAGE_SEC,
        rotateEnabled: true,
        rotateSec: TV_DEFAULT_ROTATE_SEC
      };
      if (options.pageSec !== undefined) {
        cfg.pageSec = clampInt(options.pageSec, TV_MIN_PAGE_SEC, TV_MAX_PAGE_SEC, TV_DEFAULT_PAGE_SEC);
      }
      if (options.rotateEnabled !== undefined) {
        cfg.rotateEnabled = Boolean(options.rotateEnabled);
      }
      if (options.rotateSec !== undefined) {
        cfg.rotateSec = clampInt(options.rotateSec, TV_MIN_PAGE_SEC, 120, TV_DEFAULT_ROTATE_SEC);
      }
      this.state.tvConfig = cfg;

      if (this.state.tvMode) {
        this._applyTvScale();
        this._renderTvChrome();
        this._scheduleTvPagingRecalc(true);
        return;
      }

      this.state.tvMode = true;
      this.state.tvCurrentPage = 0;
      this.state.tvTotalPages = 1;
      this.state.tvPausedUntil = 0;
      this._tvRotationIndex = 0;
      this._tvPageOffsets = [0];

      document.body.classList.add("tv-mode");
      document.body.classList.remove("tv-cursor-hidden");
      DataService.setClientContext({ tvMode: true });
      setElText("btn-tv-mode-label", "Thoát TV Mode");

      toggleElHidden("sw-update-banner", true);
      toggleElHidden("toast", true);
      toggleElHidden("tv-header", false);
      toggleElHidden("tv-footer", false);
      toggleElHidden("btn-tv-exit-float", false);

      this.state.leaderboardFilter = "all";
      this.state.strokeStatusFilter = "all";
      this.state.strokeCourseFilter = "all";
      this.state.strokeSearchQuery = "";
      this.state.matchSearchQuery = "";
      this.state.strokeDisplayMode = "table";
      if (this.state.confirmDialogOpen) {
        this.resolveConfirmDialog?.(false);
      }
      if (
        !isStrokePlayFormat(this.state.tournament?.settings?.formatType) &&
        this.state.evaluation?.hasMultiDay &&
        !this.state.tournament?.settings?.showDay2Public
      ) {
        this.state.leaderboardDay = "1";
      }
      if (isPeoriaHiddenOnTv(this.state.tournament?.settings)) {
        this.state.tvRankDeltaMap = {};
        this._tvTickerQueue = [];
        this._tvActiveTickerEvent = null;
        this._tvScoreSnapshot = null;
        appScheduler.cancel("tv:ticker");
        toggleElHidden("tv-ticker", true);
      }
      this.closeScorecardModal?.();
      if (this.state.expandedGolferIds instanceof Set) {
        this.state.expandedGolferIds.clear();
      }

      this._applyTvScale();
      this._renderTvChrome();
      LeaderboardUI.render(this, new Set(), { forceFullRender: true });
      this._syncTvRotationIndexToCurrentState();

      this._stopLeaderboardFreshnessTimer?.();
      this._bindTvListeners();
      this._startTvClockAndStatusTimers();
      this._resetTvCursorTimer();
      this._acquireTvWakeLock();
      this._scheduleTvPagingRecalc(true);
      this._scheduleNextTvCycleStep();

      if (options.skipFullscreen) {
        this._tvEnteredWithoutFullscreen = true;
      } else if (typeof document.documentElement?.requestFullscreen === "function") {
        try {
          const fsPromise = document.documentElement.requestFullscreen();
          if (fsPromise && typeof fsPromise.then === "function") {
            fsPromise
              .then(() => {
                this._tvEnteredWithoutFullscreen = false;
                this.dismissTvFullscreenPrompt();
              })
              .catch(() => {
                this._tvEnteredWithoutFullscreen = true;
                if (options.fromUrl) {
                  this._showTvFullscreenPrompt();
                }
              });
          } else {
            this._tvEnteredWithoutFullscreen = false;
          }
        } catch {
          this._tvEnteredWithoutFullscreen = true;
          if (options.fromUrl) {
            this._showTvFullscreenPrompt();
          }
        }
      } else {
        this._tvEnteredWithoutFullscreen = true;
      }
      return;
    }

    // Tắt TV mode + dọn sạch toàn bộ timer, listener, Wake Lock & khôi phục giao diện
    if (this._tvExiting) return;
    this._tvExiting = true;
    try {
      const wasActive = this.state.tvMode || document.body.classList.contains("tv-mode");
      this.state.tvMode = false;
      this.state.tvPausedUntil = 0;
      this.state.tvCurrentPage = 0;
      this.state.tvTotalPages = 1;
      this.state.tvRankDeltaMap = {};
      this._tvTickerQueue = [];
      this._tvActiveTickerEvent = null;
      this._tvEnteredWithoutFullscreen = false;

      document.body.classList.remove("tv-mode");
      document.body.classList.remove("tv-cursor-hidden");
      document.documentElement?.style?.removeProperty?.("--tv-scale");
      DataService.setClientContext({ tvMode: false });
      setElText("btn-tv-mode-label", "Màn hình TV");

      toggleElHidden("tv-header", true);
      toggleElHidden("tv-ticker", true);
      toggleElHidden("tv-footer", true);
      toggleElHidden("btn-tv-exit-float", true);
      toggleElHidden("tv-fullscreen-prompt", true);
      toggleElHidden("tv-sponsor-overlay", true);
      toggleElHidden("tv-banner-overlay", true);
      this._tvSingleTabCycleCount = 0;

      this._clearAllTvTimers();
      this._unbindTvListeners();
      this._releaseTvWakeLock();

      const strokeScroll = document.querySelector("#stroke-leaderboard-body .stroke-desktop-table");
      if (strokeScroll) strokeScroll.scrollTop = 0;
      const teamScroll = document.querySelector("#stroke-team-panel .tv-team-scroll-viewport");
      if (teamScroll) teamScroll.scrollTop = 0;
      const matchScroll = document.getElementById("matches-grid");
      if (matchScroll) matchScroll.scrollTop = 0;
      const matchSection = document.getElementById("leaderboard-matchplay-section");
      if (matchSection) matchSection.scrollTop = 0;

      const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
      if (fsEl && typeof document.exitFullscreen === "function") {
        document.exitFullscreen().catch(() => {});
      }

      if (this._swWaitingWorker) {
        toggleElHidden("sw-update-banner", false);
      }

      if (wasActive && this.state.view === "leaderboard") {
        if (this.state.tournament && this.state.evaluation) {
          LeaderboardUI.render(this, new Set(), { forceFullRender: true });
        }
        this._startLeaderboardFreshnessTimer?.();
      }
    } finally {
      this._tvExiting = false;
    }
  },

  _applyTvScale() {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    const scale = computeTvScale(window.innerWidth, window.innerHeight);
    document.documentElement?.style?.setProperty?.("--tv-scale", String(scale));
  },

  _getTvActiveTabLabel() {
    const t = this.state.tournament;
    const ev = this.state.evaluation;
    if (!t || !ev) return "Live Leaderboard";
    if (!isStrokePlayFormat(t.settings?.formatType)) {
      if (ev.hasMultiDay) {
        if (!t.settings?.showDay2Public) return "Đối Kháng • Ngày 1";
        return this.state.leaderboardDay === "all"
          ? "Tất cả các ngày"
          : `Đối Kháng • Ngày ${this.state.leaderboardDay || "1"}`;
      }
      return "Đối Kháng";
    }
    if (isPeoriaHiddenOnTv(t.settings)) {
      return "Chờ Công Bố Peoria";
    }
    if (this.state.strokeCompetitionTab === "team" && ev.teamCompetition?.enabled) {
      return ev.teamCompetition.config?.title || "Giải Đồng Đội";
    }
    const showBestGrossTab = t.settings?.prizeConfig?.enableBestGross !== false;
    const showBestNetTab = Boolean(t.settings?.prizeConfig?.enableBestNet);
    const defaultTab = showBestGrossTab ? "gross" : showBestNetTab ? "net_all" : "overall";
    const tab = this.state.strokeDivisionTab || defaultTab;
    if (tab === "gross") return "Best Gross";
    if (tab === "net_all") return "Best Net";
    if (tab === "overall") return "Bảng Tổng";
    const divObj = (ev.divisions || []).find((d) => d.id === tab);
    return divObj?.name || "Bảng Đấu";
  },

  _renderTvChrome() {
    if (!this.state.tvMode) return;
    const t = this.state.tournament;
    const ev = this.state.evaluation;
    const settings = t?.settings || {};

    setElText("tv-header-title", settings.name || "DRAGON GOLF LINKS LIVE SCORE");
    setElText("tv-header-subtitle", settings.subtitle || ev?.course?.fullLabel || "Dragon Golf Links • 27 Hố");
    setElText("tv-active-tab-badge", this._getTvActiveTabLabel());
    setElText("tv-live-clock", formatTvClock(Date.now(), false));

    const logosEl = document.getElementById("tv-header-logos");
    if (logosEl) {
      const urls = normalizeTournamentLogoUrls(settings.tournamentLogoUrls, settings.tournamentLogoUrl);
      if (urls.length > 0) {
        logosEl.innerHTML = urls
          .slice(0, 4)
          .map(
            (u, i) =>
              `<div class="tv-header-logo-pill"><img src="${escapeHtml(u)}" alt="Logo ${i + 1}" onerror="this.parentElement.style.display='none'" /></div>`
          )
          .join("");
        logosEl.classList.remove("hidden");
      } else {
        logosEl.innerHTML = "";
        logosEl.classList.add("hidden");
      }
    }

    this._updateTvFooterStatus();
    this._updateTvPageIndicator();
  },

  _updateTvFooterStatus() {
    if (!this.state.tvMode) return;
    const nowMs = Date.now();
    const conn = this.state.connection || {};
    const isPbEngine = DataService.engine === "pocketbase";
    const isPbRealtime =
      isPbEngine &&
      (DataService._pbTransportMode === "tv_sse" || DataService._pbTransportMode === "admin_sse");
    const freshnessSnap =
      typeof DataService.getFreshnessSnapshot === "function"
        ? DataService.getFreshnessSnapshot(nowMs)
        : null;
    const effectiveLastSyncAt = Math.max(
      Number(freshnessSnap?.lastSyncAt) || 0,
      Number(freshnessSnap?.lastEventAt) || 0,
      Number(this.state.tvLastDataUpdatedAt) || 0
    );
    const status = computeTvConnectionState({
      connected: conn.connected !== false && (freshnessSnap ? freshnessSnap.connected !== false : true),
      online: typeof navigator !== "undefined" ? navigator.onLine !== false : true,
      lastDataAt: Number(this.state.tvLastDataUpdatedAt) || 0,
      lastSyncAt: effectiveLastSyncAt,
      lastEventAt: Number(freshnessSnap?.lastEventAt) || 0,
      sseHeartbeatAt: Number(freshnessSnap?.sseHeartbeatAt) || 0,
      now: nowMs,
      pollMs: isPbEngine ? PB_ECO_TV_POLL_MS : ECO_TV_POLL_MS,
      mode: conn.mode || DataService.mode || "firebase",
      realtime: isPbRealtime,
      transport: freshnessSnap?.transport || (isPbRealtime ? "tv_sse" : "edge_rest")
    });

    const dot = document.getElementById("tv-conn-dot");
    if (dot) {
      dot.className = `tv-conn-dot ${status.dotClass}`;
    }
    setElText("tv-conn-text", status.label);

    const pauseBadge = document.getElementById("tv-pause-badge");
    if (pauseBadge) {
      const isPaused = nowMs < (this.state.tvPausedUntil || 0);
      pauseBadge.classList.toggle("hidden", !isPaused);
    }
  },

  _updateTvPageIndicator() {
    if (!this.state.tvMode) return;
    const total = Math.max(1, Number(this.state.tvTotalPages) || 1);
    const cur = Math.max(0, Math.min(total - 1, Number(this.state.tvCurrentPage) || 0));
    const wrap = document.getElementById("tv-page-wrap");
    const textEl = document.getElementById("tv-page-indicator");
    const barEl = document.getElementById("tv-page-progress-bar");

    if (wrap) {
      wrap.classList.toggle("hidden", total <= 1);
    }
    if (textEl) {
      textEl.textContent = `Trang ${cur + 1}/${total}`;
    }
    if (barEl) {
      const pct = Math.round(((cur + 1) / total) * 100);
      barEl.style.width = `${pct}%`;
    }
  },

  _startTvClockAndStatusTimers() {
    this._tvTimers = this._tvTimers || {};
    this._tvTimers.clockTimer = appScheduler.scheduleInterval(
      "tv:clock",
      () => {
        if (!this.state.tvMode) return;
        setElText("tv-live-clock", formatTvClock(Date.now(), false));
        this._updateTvFooterStatus();
      },
      1000,
      { group: "tv", pauseWhenHidden: true }
    );
  },

  _bindTvListeners() {
    if (this._tvListenersBound) return;
    this._tvListenersBound = true;
    this._tvBoundHandlers = {
      fullscreenchange: () => this._onTvFullscreenChange(),
      resize: () => {
        if (!this.state.tvMode) return;
        this._applyTvScale();
        this._scheduleTvPagingRecalc(false);
      },
      activity: (ev) => {
        if (!this.state.tvMode) return;
        this._showTvExitControls();
        if (ev?.type === "mousemove" || ev?.type === "pointerdown" || ev?.type === "mousedown" || ev?.type === "touchstart" || ev?.type === "wheel") {
          this._pauseTvAuto(TV_IDLE_PAUSE_MS);
        }
      },
      visibilitychange: () => {
        if (!this.state.tvMode) return;
        if (!document.hidden && document.visibilityState !== "hidden") {
          this._acquireTvWakeLock();
          this._updateTvFooterStatus();
        }
      },
      connectionChange: () => {
        if (!this.state.tvMode) return;
        this._updateTvFooterStatus();
      }
    };

    document.addEventListener("fullscreenchange", this._tvBoundHandlers.fullscreenchange);
    document.addEventListener("webkitfullscreenchange", this._tvBoundHandlers.fullscreenchange);
    window.addEventListener("resize", this._tvBoundHandlers.resize);
    window.addEventListener("online", this._tvBoundHandlers.connectionChange);
    window.addEventListener("offline", this._tvBoundHandlers.connectionChange);
    document.addEventListener("visibilitychange", this._tvBoundHandlers.visibilitychange);

    ["mousemove", "pointerdown", "touchstart", "wheel"].forEach((evt) => {
      window.addEventListener(evt, this._tvBoundHandlers.activity, { passive: true });
    });
  },

  _unbindTvListeners() {
    if (!this._tvListenersBound || !this._tvBoundHandlers) return;
    this._tvListenersBound = false;
    const h = this._tvBoundHandlers;
    document.removeEventListener("fullscreenchange", h.fullscreenchange);
    document.removeEventListener("webkitfullscreenchange", h.fullscreenchange);
    window.removeEventListener("resize", h.resize);
    window.removeEventListener("online", h.connectionChange);
    window.removeEventListener("offline", h.connectionChange);
    document.removeEventListener("visibilitychange", h.visibilitychange);
    ["mousemove", "pointerdown", "touchstart", "wheel"].forEach((evt) => {
      window.removeEventListener(evt, h.activity);
    });
    this._tvBoundHandlers = null;
  },

  _clearAllTvTimers() {
    appScheduler.cancelGroup("tv");
    this._tvTimers = {};
  },

  _onTvFullscreenChange() {
    if (!this.state.tvMode || this._tvExiting) return;
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl) {
      this._tvEnteredWithoutFullscreen = false;
      this.dismissTvFullscreenPrompt();
      this._applyTvScale();
      this._scheduleTvPagingRecalc(false);
    } else if (!this._tvEnteredWithoutFullscreen) {
      this.setTvMode(false);
    }
  },

  _isAnyBlockingOverlayOpen() {
    if (this.state.confirmDialogOpen) return true;
    const modalIds = [
      "modal-pin",
      "modal-scorecard",
      "modal-engine-switch",
      "modal-system-login",
      "modal-create-tournament",
      "modal-banner-designer",
      "modal-ops-dashboard",
      "modal-audit-log",
      "modal-official-export",
      "modal-html-export",
      "modal-preflight",
      "modal-swap-golfers",
      "modal-scorecard-scan",
      "modal-smart-roster-upload"
    ];
    for (const id of modalIds) {
      const el = document.getElementById(id);
      if (el && !el.classList.contains("hidden")) return true;
    }
    const active = document.activeElement;
    const tag = active?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || active?.isContentEditable) {
      return true;
    }
    return false;
  },

  _onTvKeydown(e) {
    if (!e || this._isAnyBlockingOverlayOpen()) return false;
    const promptEl = document.getElementById("tv-fullscreen-prompt");
    const promptOpen = Boolean(promptEl && !promptEl.classList.contains("hidden"));

    if (this.state.tvMode) {
      const bannerEl = document.getElementById("tv-banner-overlay");
      const bannerOpen = Boolean(bannerEl && !bannerEl.classList.contains("hidden"));
      if (e.key === "Escape") {
        e.preventDefault();
        if (bannerOpen) {
          this.dismissTvBannerInterlude();
        } else if (promptOpen) {
          this.dismissTvFullscreenPrompt();
        } else {
          this.setTvMode(false);
        }
        return true;
      }
      if (!e.ctrlKey && !e.altKey && !e.metaKey && (e.key === "t" || e.key === "T")) {
        e.preventDefault();
        this.setTvMode(false);
        return true;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        if (bannerOpen) {
          this.dismissTvBannerInterlude();
        } else if (promptOpen) {
          this.requestTvFullscreenFromPrompt();
        } else if (Date.now() < (this.state.tvPausedUntil || 0)) {
          this.state.tvPausedUntil = 0;
          this._updateTvFooterStatus();
          this._scheduleNextTvCycleStep();
        } else {
          this._pauseTvAuto(TV_IDLE_PAUSE_MS);
        }
        return true;
      }
      if (e.key === "ArrowRight" || e.key === "PageDown") {
        e.preventDefault();
        if (bannerOpen) this.dismissTvBannerInterlude();
        this._pauseTvAuto(TV_IDLE_PAUSE_MS);
        this._advanceTvPageManual(1);
        return true;
      }
      if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        if (bannerOpen) this.dismissTvBannerInterlude();
        this._pauseTvAuto(TV_IDLE_PAUSE_MS);
        this._advanceTvPageManual(-1);
        return true;
      }
      return false;
    }

    if (
      this.state.view === "leaderboard" &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey &&
      (e.key === "t" || e.key === "T")
    ) {
      e.preventDefault();
      this.setTvMode(true);
      return true;
    }
    return false;
  },

  _showTvExitControls() {
    if (!this.state.tvMode) return;
    document.body.classList.remove("tv-cursor-hidden");
    const btn = document.getElementById("btn-tv-exit-float");
    if (btn) btn.classList.remove("hidden");
    this._resetTvCursorTimer();
  },

  _resetTvCursorTimer() {
    this._tvTimers = this._tvTimers || {};
    this._tvTimers.cursorTimer = appScheduler.scheduleTimeout(
      "tv:cursor",
      () => {
        if (!this.state.tvMode) return;
        document.body.classList.add("tv-cursor-hidden");
      },
      TV_CURSOR_HIDE_MS,
      { group: "tv" }
    );
  },

  _pauseTvAuto(durationMs = TV_IDLE_PAUSE_MS) {
    if (!this.state.tvMode) return;
    this.state.tvPausedUntil = Date.now() + durationMs;
    this._updateTvFooterStatus();
    this._tvTimers = this._tvTimers || {};
    this._tvTimers.pauseTimer = appScheduler.scheduleTimeout(
      "tv:pause",
      () => {
        if (!this.state.tvMode) return;
        this.state.tvPausedUntil = 0;
        this._updateTvFooterStatus();
        this._scheduleNextTvCycleStep();
      },
      durationMs + 20,
      { group: "tv" }
    );
  },

  _getTvScrollContext() {
    const t = this.state.tournament;
    if (!t) return null;
    const isStroke = isStrokePlayFormat(t.settings?.formatType);
    if (isStroke) {
      if (this.state.strokeCompetitionTab === "team" && this.state.evaluation?.teamCompetition?.enabled) {
        const vp = document.querySelector("#stroke-team-panel .tv-team-scroll-viewport");
        if (!vp) return null;
        return {
          kind: "table",
          viewport: vp,
          thead: vp.querySelector("thead"),
          items: Array.from(vp.querySelectorAll("tbody tr"))
        };
      }
      const vp = document.querySelector("#stroke-leaderboard-body .stroke-desktop-table");
      if (!vp) return null;
      return {
        kind: "table",
        viewport: vp,
        thead: vp.querySelector("thead"),
        items: Array.from(vp.querySelectorAll('tbody[data-slot-key="desktop-tbody"] tr, tbody tr'))
      };
    }

    const grid = document.getElementById("matches-grid");
    if (!grid) return null;
    return {
      kind: "grid",
      viewport: grid,
      thead: null,
      items: Array.from(grid.querySelectorAll("article.match-card"))
    };
  },

  _scheduleTvPagingRecalc(resetPage = false) {
    this._tvTimers = this._tvTimers || {};
    appScheduler.cancel("tv:resize");
    this._tvTimers.resizeTimer = null;
    const run = () => {
      if (!this.state.tvMode) return;
      this._recalcTvPaging({ resetPage });
    };
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(() => run());
    } else {
      this._tvTimers.resizeTimer = appScheduler.scheduleTimeout("tv:resize", run, 16, { group: "tv" });
    }
  },

  _recalcTvPaging({ resetPage = false } = {}) {
    if (!this.state.tvMode) return;
    const prevTotalPages = Math.max(1, Number(this.state.tvTotalPages) || 1);
    const maybeRescheduleCycle = () => {
      const nextTotalPages = Math.max(1, Number(this.state.tvTotalPages) || 1);
      if (resetPage || (prevTotalPages === 1) !== (nextTotalPages === 1)) {
        this._scheduleNextTvCycleStep();
      }
    };
    const ctx = this._getTvScrollContext();
    if (!ctx || !ctx.viewport || ctx.items.length === 0) {
      this._tvPageOffsets = [0];
      this.state.tvTotalPages = 1;
      this.state.tvCurrentPage = 0;
      this._updateTvPageIndicator();
      maybeRescheduleCycle();
      return;
    }

    const vp = ctx.viewport;
    const vpHeight = vp.clientHeight || 0;
    const scrollHeight = vp.scrollHeight || 0;

    if (vpHeight <= 0 || scrollHeight <= vpHeight + 2) {
      this._tvPageOffsets = [0];
      this.state.tvTotalPages = 1;
      this.state.tvCurrentPage = 0;
      vp.scrollTop = 0;
      this._updateTvPageIndicator();
      maybeRescheduleCycle();
      return;
    }

    const offsets = [0];
    if (ctx.kind === "table") {
      const theadH = ctx.thead ? ctx.thead.offsetHeight || 0 : 0;
      const bodyHeight = Math.max(40, vpHeight - theadH);
      const firstRowH = ctx.items[0]?.offsetHeight || 56;
      const rowsPerPage = Math.max(1, Math.floor(bodyHeight / Math.max(24, firstRowH)));
      const totalPages = computeTvPages(ctx.items.length, rowsPerPage);

      for (let p = 1; p < totalPages; p++) {
        const targetRow = ctx.items[p * rowsPerPage];
        if (targetRow) {
          const top = Math.max(0, targetRow.offsetTop - theadH);
          offsets.push(Math.min(Math.max(0, scrollHeight - vpHeight), top));
        }
      }
    } else {
      // Match Play: nhóm các card theo từng hàng ngang (`offsetTop`) để không bị cắt nửa thẻ
      const rowTops = [];
      ctx.items.forEach((card) => {
        const t = card.offsetTop;
        if (rowTops.length === 0 || Math.abs(t - rowTops[rowTops.length - 1].top) > 6) {
          rowTops.push({ top: t, height: card.offsetHeight || 180 });
        }
      });
      const firstRowH = rowTops[0]?.height || 200;
      const gridRowsPerPage = Math.max(1, Math.floor(vpHeight / Math.max(80, firstRowH + 8)));
      const totalPages = computeTvPages(rowTops.length, gridRowsPerPage);
      const baseTop = rowTops[0]?.top || 0;

      for (let p = 1; p < totalPages; p++) {
        const targetRow = rowTops[p * gridRowsPerPage];
        if (targetRow) {
          const top = Math.max(0, targetRow.top - baseTop);
          offsets.push(Math.min(Math.max(0, scrollHeight - vpHeight), top));
        }
      }
    }

    this._tvPageOffsets = offsets;
    this.state.tvTotalPages = offsets.length;
    if (resetPage) {
      this.state.tvCurrentPage = 0;
    } else {
      this.state.tvCurrentPage = Math.max(0, Math.min(offsets.length - 1, this.state.tvCurrentPage || 0));
    }

    this._scrollTvToPage(this.state.tvCurrentPage, { instant: resetPage });
    this._updateTvPageIndicator();
    maybeRescheduleCycle();
  },

  _scrollTvToPage(pageIndex, { instant = false } = {}) {
    const offsets = Array.isArray(this._tvPageOffsets) && this._tvPageOffsets.length > 0 ? this._tvPageOffsets : [0];
    const safeIdx = Math.max(0, Math.min(offsets.length - 1, Number(pageIndex) || 0));
    const top = offsets[safeIdx] || 0;
    this.state.tvCurrentPage = safeIdx;
    this._updateTvPageIndicator();

    const ctx = this._getTvScrollContext();
    if (!ctx || !ctx.viewport) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (typeof ctx.viewport.scrollTo === "function") {
      try {
        ctx.viewport.scrollTo({
          top,
          behavior: instant || prefersReduced ? "auto" : "smooth"
        });
      } catch {
        ctx.viewport.scrollTop = top;
      }
    } else {
      ctx.viewport.scrollTop = top;
    }
    this._updateTvPageIndicator();
  },

  _advanceTvPageManual(delta = 1) {
    if (!this.state.tvMode) return;
    const total = Math.max(1, Number(this.state.tvTotalPages) || 1);
    if (total <= 1) {
      if (this.state.tvConfig?.rotateEnabled) {
        this._rotateToNextTvTab(delta < 0 ? -1 : 1);
      }
      return;
    }
    const cur = this.state.tvCurrentPage || 0;
    const nextIdx = (cur + delta + total) % total;
    this._scrollTvToPage(nextIdx, { instant: false });
  },

  _syncTvRotationIndexToCurrentState() {
    const seq = buildTvRotationSequence(this.state.tournament, this.state.evaluation);
    if (seq.length === 0) {
      this._tvRotationIndex = 0;
      return;
    }
    const idx = seq.findIndex((item) => {
      if (item.type === "stroke_team") return this.state.strokeCompetitionTab === "team";
      if (item.type === "stroke_division") {
        return this.state.strokeCompetitionTab !== "team" && this.state.strokeDivisionTab === item.divisionTab;
      }
      if (item.type === "match_day") {
        return String(this.state.leaderboardDay) === String(item.day);
      }
      return false;
    });
    this._tvRotationIndex = idx >= 0 ? idx : 0;
  },

  _rotateToNextTvTab(direction = 1) {
    const seq = buildTvRotationSequence(this.state.tournament, this.state.evaluation);
    if (seq.length <= 1) {
      this._scrollTvToPage(0, { instant: false });
      return false;
    }

    const nextIdx = ((this._tvRotationIndex || 0) + direction + seq.length) % seq.length;
    const wrappedCycle = direction > 0 && nextIdx === 0;
    this._tvRotationIndex = nextIdx;
    const step = seq[nextIdx];

    if (step.type === "stroke_team") {
      this.state.strokeCompetitionTab = "team";
      this.state.strokeTeamViewMode = "by_club";
    } else if (step.type === "stroke_division") {
      this.state.strokeCompetitionTab = "individual";
      this.state.strokeDivisionTab = step.divisionTab;
      this.state.strokeDisplayMode = "table";
    } else if (step.type === "match_day") {
      this.state.leaderboardDay = String(step.day);
    }

    LeaderboardUI.render(this, new Set(), { forceFullRender: true });
    this._renderTvChrome();
    this._scheduleTvPagingRecalc(true);

    if (wrappedCycle) {
      this._maybeFlashSponsorOverlay();
    }
    return true;
  },

  dismissTvBannerInterlude() {
    this._tvTimers = this._tvTimers || {};
    appScheduler.cancel("tv:banner");
    this._tvTimers.bannerTimer = null;
    toggleElHidden("tv-banner-overlay", true);
  },

  _flashTvBannerInterlude(bannerUrl, tournamentName = "") {
    const safeUrl = sanitizeBannerUrl(bannerUrl);
    const overlay = document.getElementById("tv-banner-overlay");
    const imgEl = document.getElementById("tv-banner-overlay-img");
    const bgEl = document.getElementById("tv-banner-overlay-bg");
    const titleEl = document.getElementById("tv-banner-overlay-title");
    const barEl = document.getElementById("tv-banner-progress-bar");
    if (!safeUrl || !overlay || !imgEl) return false;

    imgEl.src = safeUrl;
    imgEl.alt = tournamentName || "Banner Giải Đấu";
    if (bgEl) bgEl.src = safeUrl;
    if (titleEl) titleEl.textContent = tournamentName || "Dragon Golf Links";

    toggleElHidden("tv-sponsor-overlay", true);
    overlay.classList.remove("hidden");

    if (barEl) {
      barEl.style.animation = "none";
      // Trigger reflow để chạy lại animation thanh đếm ngược mượt mà
      void barEl.offsetWidth;
      barEl.style.animation = `tvBannerProgress ${TV_BANNER_INTERLUDE_MS}ms linear forwards`;
    }

    this._tvTimers = this._tvTimers || {};
    this._tvTimers.bannerTimer = appScheduler.scheduleTimeout(
      "tv:banner",
      () => {
        overlay.classList.add("hidden");
        this._tvTimers.bannerTimer = null;
      },
      TV_BANNER_INTERLUDE_MS,
      { group: "tv" }
    );
    return true;
  },

  _maybeFlashSponsorOverlay() {
    const settings = this.state.tournament?.settings || {};
    const bannerUrl = sanitizeBannerUrl(settings.bannerUrl);
    if (bannerUrl && settings.bannerTvInterlude !== false) {
      if (this._flashTvBannerInterlude(bannerUrl, settings.name)) {
        return;
      }
    }

    const urls = normalizeTournamentLogoUrls(
      settings.tournamentLogoUrls,
      settings.tournamentLogoUrl
    );
    const overlay = document.getElementById("tv-sponsor-overlay");
    const grid = document.getElementById("tv-sponsor-logos-grid");
    const titleEl = document.getElementById("tv-sponsor-title");
    if (!overlay || !grid || urls.length === 0) return;

    if (titleEl) {
      titleEl.textContent = settings.name || "Dragon Golf Links";
    }
    grid.innerHTML = renderTournamentLogosStripHTML(urls, titleEl?.textContent || "Nhà tài trợ", "desktop");
    overlay.classList.remove("hidden");
    this._tvTimers = this._tvTimers || {};
    this._tvTimers.sponsorTimer = appScheduler.scheduleTimeout(
      "tv:sponsor",
      () => {
        overlay.classList.add("hidden");
      },
      3500,
      { group: "tv" }
    );
  },

  _scheduleNextTvCycleStep() {
    this._tvTimers = this._tvTimers || {};
    appScheduler.cancel("tv:page");
    this._tvTimers.pageTimer = null;
    if (!this.state.tvMode) return;

    const cfg = this.state.tvConfig || {};
    const pageSec = clampInt(cfg.pageSec, TV_MIN_PAGE_SEC, TV_MAX_PAGE_SEC, TV_DEFAULT_PAGE_SEC);
    const rotateSec = clampInt(cfg.rotateSec, TV_MIN_PAGE_SEC, 120, TV_DEFAULT_ROTATE_SEC);
    const totalPages = Math.max(1, Number(this.state.tvTotalPages) || 1);
    const delayMs = (totalPages === 1 && cfg.rotateEnabled ? Math.max(pageSec, rotateSec) : pageSec) * 1000;

    this._tvTimers.pageTimer = appScheduler.scheduleTimeout(
      "tv:page",
      () => {
        if (!this.state.tvMode) return;
        this._stepTvAutoCycle();
      },
      delayMs,
      { group: "tv" }
    );
  },

  _stepTvAutoCycle() {
    if (!this.state.tvMode) return;
    const pausedUntil = this.state.tvPausedUntil || 0;
    if (Date.now() < pausedUntil) {
      const waitMs = Math.max(200, pausedUntil - Date.now() + 20);
      this._tvTimers = this._tvTimers || {};
      this._tvTimers.pageTimer = appScheduler.scheduleTimeout(
        "tv:page",
        () => this._stepTvAutoCycle(),
        waitMs,
        { group: "tv" }
      );
      return;
    }

    const totalPages = Math.max(1, Number(this.state.tvTotalPages) || 1);
    const { nextPage, wrapped } = nextTvPage(this.state.tvCurrentPage || 0, totalPages);

    if (!wrapped) {
      this._scrollTvToPage(nextPage, { instant: false });
    } else if (this.state.tvConfig?.rotateEnabled !== false) {
      const rotated = this._rotateToNextTvTab(1);
      if (!rotated) {
        this._scrollTvToPage(0, { instant: false });
        this._tvSingleTabCycleCount = (this._tvSingleTabCycleCount || 0) + 1;
        if (this._tvSingleTabCycleCount % 2 === 0) {
          this._maybeFlashSponsorOverlay();
        }
      }
    } else {
      this._scrollTvToPage(0, { instant: false });
    }

    this._scheduleNextTvCycleStep();
  },

  _onTvDataUpdated(tournament, evaluation) {
    this.state.tvLastDataUpdatedAt = Date.now();
    const settings = tournament?.settings || {};
    const isAdminViewer = !this.state.tvMode && Boolean(this.state.adminUnlocked || this.state.systemAdminLoggedIn);
    const peoriaHiddenForViewer =
      isPeoriaFormat(settings.formatType) &&
      !isAdminViewer &&
      !isPeoriaPublicRevealed(settings);

    if (peoriaHiddenForViewer) {
      this.state.tvRankDeltaMap = {};
      this._tvTickerQueue = [];
      this._tvActiveTickerEvent = null;
      appScheduler.cancel("tv:ticker");
      setElText("tv-ticker-icon", "");
      setElText("tv-ticker-tag", "");
      setElText("tv-ticker-text", "");
      toggleElHidden("tv-ticker", true);
      if (this.state.tvMode) {
        this._renderTvChrome();
        this._scheduleTvPagingRecalc(false);
      }
      this._tvScoreSnapshot = null;
      return;
    }

    const nextSnap = captureTvScoreSnapshot(tournament, evaluation);
    const prevSnap = this._tvScoreSnapshot || null;

    if (prevSnap && nextSnap && prevSnap.isStroke && nextSnap.isStroke) {
      const deltas = computeTvRankDeltas(prevSnap.rankById, nextSnap.rankById);
      if (Object.keys(deltas).length > 0) {
        this.state.tvRankDeltaMap = deltas;
      }
    }

    if (this.state.tvMode) {
      if (prevSnap && nextSnap) {
        const events = detectTvTickerEvents(prevSnap, nextSnap, tournament, evaluation);
        if (events.length > 0) {
          this._tvTickerQueue = enqueueTvTickerEvents(this._tvTickerQueue, events, TV_TICKER_MAX_QUEUE);
          this._pumpTvTicker();
        }
      }
      this._renderTvChrome();
      this._scheduleTvPagingRecalc(false);
    }

    this._tvScoreSnapshot = nextSnap;
  },

  _pumpTvTicker() {
    if (!this.state.tvMode) return;
    if (this._tvActiveTickerEvent) return;
    const queue = Array.isArray(this._tvTickerQueue) ? this._tvTickerQueue : [];
    if (queue.length === 0) {
      toggleElHidden("tv-ticker", true);
      return;
    }

    const evt = queue.shift();
    this._tvActiveTickerEvent = evt;
    setElText("tv-ticker-icon", evt.icon || "⛳");
    setElText("tv-ticker-tag", evt.tag || "CẬP NHẬT");
    setElText("tv-ticker-text", evt.text || "");
    toggleElHidden("tv-ticker", false);

    this._tvTimers = this._tvTimers || {};
    this._tvTimers.tickerTimer = appScheduler.scheduleTimeout(
      "tv:ticker",
      () => {
        this._tvActiveTickerEvent = null;
        this._pumpTvTicker();
      },
      TV_TICKER_DISPLAY_MS,
      { group: "tv" }
    );
  },

  async _acquireTvWakeLock() {
    if (!this.state.tvMode) return false;
    if (typeof navigator === "undefined" || !navigator.wakeLock?.request) return false;
    if (this._tvWakeLockSentinel && !this._tvWakeLockSentinel.released) return true;
    try {
      const sentinel = await navigator.wakeLock.request("screen");
      if (!this.state.tvMode) {
        sentinel?.release?.().catch?.(() => {});
        return false;
      }
      this._tvWakeLockSentinel = sentinel;
      if (typeof sentinel?.addEventListener === "function") {
        sentinel.addEventListener("release", () => {
          if (this._tvWakeLockSentinel === sentinel) {
            this._tvWakeLockSentinel = null;
          }
        });
      }
      return true;
    } catch {
      return false;
    }
  },

  _releaseTvWakeLock() {
    const sentinel = this._tvWakeLockSentinel;
    this._tvWakeLockSentinel = null;
    if (sentinel && typeof sentinel.release === "function") {
      try {
        const res = sentinel.release();
        if (res && typeof res.catch === "function") res.catch(() => {});
      } catch {}
    }
  },

  _showTvFullscreenPrompt() {
    if (!this.state.tvMode) return;
    toggleElHidden("tv-fullscreen-prompt", false);
  },

  dismissTvFullscreenPrompt() {
    toggleElHidden("tv-fullscreen-prompt", true);
  },

  requestTvFullscreenFromPrompt() {
    this.dismissTvFullscreenPrompt();
    if (typeof document.documentElement?.requestFullscreen === "function") {
      try {
        const p = document.documentElement.requestFullscreen();
        if (p && typeof p.then === "function") {
          p.then(() => {
            this._tvEnteredWithoutFullscreen = false;
          }).catch(() => {});
        }
      } catch {}
    }
  },

  async copyTvModeLink() {
    const slug = this.state.currentSlug;
    const baseUrl = slug
      ? `${window.location.origin}/${encodeURIComponent(slug)}`
      : `${window.location.origin}${window.location.pathname}`;
    const tvUrl = `${baseUrl}?tv=1`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(tvUrl);
        this.showToast(`📺 Đã sao chép link TV Mode: ${tvUrl}`);
        return;
      }
    } catch {}
    try {
      const ta = document.createElement("textarea");
      ta.value = tvUrl;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      this.showToast(`📺 Đã sao chép link TV Mode: ${tvUrl}`);
    } catch {
      this.showToast(`📺 Link TV Mode: ${tvUrl}`);
    }
  }
};
