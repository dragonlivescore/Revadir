/**
 * Bộ nhớ đệm đánh giá giải đấu theo phiên bản (Revision-Keyed Evaluation Cache — Task P1.4).
 * Module thuần túy chỉ phụ thuộc `stroke-play-engine.js` & `match-play-engine.js`.
 * - Cache hit O(1) khi cấu hình tính điểm & dữ liệu thực thể không đổi.
 * - Đánh giá gia tăng (incremental) theo từng Flight / Trận đấu khi chỉ có ít thực thể đổi điểm.
 * - Cung cấp `createRevisionMemoCache` cho bộ lọc/sắp xếp của Leaderboard views.
 */

import { StrokePlayEngine, isStrokePlayFormat } from "../engines/stroke-play-engine.js";
import { MatchPlayEngine } from "../engines/match-play-engine.js";

const COSMETIC_SETTINGS_KEYS = new Set([
  "updatedAt",
  "createdAt",
  "name",
  "subtitle",
  "bannerUrl",
  "bannerThumbUrl",
  "bannerDisplayMode",
  "bannerMetaPosition",
  "bannerOverlaySize",
  "bannerAspectRatio",
  "bannerHideDefaultHeader",
  "_detectedBannerAspectRatio",
  "tournamentLogoUrl",
  "tournamentLogoUrls",
  "teamALogoUrl",
  "teamBLogoUrl",
  "teamAColor",
  "teamBColor",
  "captainA",
  "captainB",
  "startDate",
  "endDate",
  "dateRangeText",
  "isPublicOnPortal",
  "resultStatus",
  "logos"
]);

function stableStringify(val) {
  if (val === null || val === undefined) return "null";
  const t = typeof val;
  if (t === "number") return Number.isFinite(val) ? String(val) : "null";
  if (t === "boolean") return val ? "true" : "false";
  if (t === "string") return JSON.stringify(val);
  if (Array.isArray(val)) {
    let out = "[";
    for (let i = 0; i < val.length; i++) {
      if (i > 0) out += ",";
      out += stableStringify(val[i]);
    }
    return out + "]";
  }
  if (t === "object") {
    const keys = Object.keys(val).sort();
    let out = "{";
    let first = true;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = val[k];
      if (v === undefined || typeof v === "function") continue;
      if (!first) out += ",";
      first = false;
      out += `${JSON.stringify(k)}:${stableStringify(v)}`;
    }
    return out + "}";
  }
  return "null";
}

function nowPerfMs() {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

/**
 * Tạo khóa cấu hình tính điểm (bỏ qua các trường thuần trang trí/thời gian).
 * Bất kỳ thay đổi nào tới thể thức, cụm sân, bảng đấu, giải thưởng, khách mời,
 * đồng đội, trần điểm, countback... đều lập tức làm đổi khóa này.
 */
export function scoringConfigKey(settings = {}) {
  if (!settings || typeof settings !== "object") return "{}";
  const filtered = {};
  const keys = Object.keys(settings).sort();
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (COSMETIC_SETTINGS_KEYS.has(k)) continue;
    const v = settings[k];
    if (v === undefined || typeof v === "function") continue;
    filtered[k] = v;
  }
  return stableStringify(filtered);
}

export const computeScoringConfigKey = scoringConfigKey;

function computeFlightSignature(fl, fIdx) {
  if (!fl || typeof fl !== "object") return `empty:${fIdx}`;
  const players = Array.isArray(fl.players) ? fl.players : [];
  const rawScores = fl.scores && typeof fl.scores === "object" ? fl.scores : {};

  let sig =
    `${fl.id ?? ""}|${fl.day ?? ""}|${fl.flightNumber ?? ""}|${fIdx}|${fl.flightName ?? ""}|${fl.courseCombo ?? ""}|` +
    `${fl.pin ?? ""}|${fl.teeTime ?? ""}|${fl.startHole ?? ""}|${fl.startHoleExplicit ? 1 : 0}|` +
    `${fl.locked ? 1 : 0}|${fl.adminUnlockedOverride ? 1 : 0}|${fl.finishedAt ?? ""}|${fl.updatedAt ?? ""}|P:`;

  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (!p) continue;
    sig +=
      `${p.id ?? ""}^${p.name ?? ""}^${p.vga ?? ""}^${p.club ?? ""}^${p.hdc ?? ""}^` +
      `${p.useSystem36 ? 1 : 0}^${p.divisionId ?? ""}^${p.teamDivision ?? ""}^` +
      `${p.isGuest ? 1 : 0}^${p.excluded ? 1 : 0};`;
  }

  sig += "|S:";
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (!p) continue;
    const pScores = rawScores[p.id];
    if (!pScores || typeof pScores !== "object") {
      sig += ";";
      continue;
    }
    const hKeys = Object.keys(pScores);
    if (hKeys.length === 0) {
      sig += ";";
      continue;
    }
    if (hKeys.length > 1) {
      hKeys.sort((a, b) => Number(a) - Number(b));
    }
    for (let j = 0; j < hKeys.length; j++) {
      const hk = hKeys[j];
      const val = pScores[hk];
      if (val !== null && val !== undefined && val !== "") {
        sig += `${hk}=${val},`;
      }
    }
    sig += ";";
  }

  return sig;
}

function computeMatchSignature(m, idx) {
  if (!m || typeof m !== "object") return `empty:${idx}`;
  const teamA = Array.isArray(m.teamAPlayers) ? m.teamAPlayers : [];
  const teamB = Array.isArray(m.teamBPlayers) ? m.teamBPlayers : [];
  const holes = m.holes && typeof m.holes === "object" ? m.holes : {};

  let sig =
    `${m.id ?? ""}|${m.day ?? ""}|${m.matchNumber ?? ""}|${idx}|${m.format ?? ""}|` +
    `${m.courseCombo ?? ""}|${m.pin ?? ""}|${m.teeTime ?? ""}|${m.startHole ?? ""}|${m.startHoleExplicit ? 1 : 0}|` +
    `${m.startingUp ?? ""}|${m.manualStartingUp ?? ""}|${m.useManualStartingUp ? 1 : 0}|` +
    `${m.locked ? 1 : 0}|${m.adminUnlockedOverride ? 1 : 0}|${m.hiddenByPrivacy ? 1 : 0}|${m.finishedAt ?? ""}|${m.updatedAt ?? ""}|A:`;

  for (let i = 0; i < teamA.length; i++) {
    const p = teamA[i];
    if (!p) continue;
    sig += `${p.name ?? ""}^${p.hdc ?? ""}^${p.vga ?? ""}^${p.club ?? ""};`;
  }
  sig += "|B:";
  for (let i = 0; i < teamB.length; i++) {
    const p = teamB[i];
    if (!p) continue;
    sig += `${p.name ?? ""}^${p.hdc ?? ""}^${p.vga ?? ""}^${p.club ?? ""};`;
  }
  sig += "|H:";
  const hKeys = Object.keys(holes);
  if (hKeys.length > 1) {
    hKeys.sort((a, b) => Number(a) - Number(b));
  }
  for (let i = 0; i < hKeys.length; i++) {
    const hk = hKeys[i];
    const val = holes[hk];
    if (val !== null && val !== undefined && val !== "") {
      sig += `${hk}=${val},`;
    }
  }
  return sig;
}

/**
 * Tính nhanh khóa phiên bản dữ liệu giải đấu dựa trên slug, rev/revision và danh sách flight/match.
 */
export function tournamentRevisionKey(tournament) {
  if (!tournament || typeof tournament !== "object") return "empty";
  const settings = tournament.settings || {};
  const slug = String(tournament.slug || tournament.id || settings.slug || "__default__");
  const rev = Number(tournament.revision ?? tournament.rev ?? 0) || 0;
  const isStroke = isStrokePlayFormat(settings.formatType);
  const flights = Array.isArray(tournament.flights) ? tournament.flights : [];
  const matches = Array.isArray(tournament.matches) ? tournament.matches : [];
  const entities = isStroke ? flights : matches;

  let entityPart = "";
  for (let i = 0; i < entities.length; i++) {
    const item = entities[i];
    if (!item || typeof item !== "object") continue;
    const itemRev = item.rev ?? item.revision ?? item.updatedAt ?? "";
    entityPart += `${item.id || i}:${itemRev};`;
  }
  return `${slug}|r${rev}|${isStroke ? "S" : "M"}|${entities.length}|${entityPart}`;
}

export const computeTournamentRevisionKey = tournamentRevisionKey;

/**
 * Tạo bộ nhớ đệm LRU gọn nhẹ cho kết quả lọc/sắp xếp theo `(revisionKey, filterKey)`.
 */
export function createRevisionMemoCache(maxEntries = 16) {
  const limit = Math.max(1, Number(maxEntries) || 16);
  const store = new Map();
  let hits = 0;
  let misses = 0;

  return {
    get(revisionKey, filterKey) {
      const key = `${revisionKey}\u001f${filterKey}`;
      if (!store.has(key)) return undefined;
      hits++;
      const val = store.get(key);
      store.delete(key);
      store.set(key, val);
      return val;
    },
    set(revisionKey, filterKey, value) {
      const key = `${revisionKey}\u001f${filterKey}`;
      if (store.has(key)) store.delete(key);
      store.set(key, value);
      while (store.size > limit) {
        const oldestKey = store.keys().next().value;
        store.delete(oldestKey);
      }
      return value;
    },
    getOrCompute(revisionKey, filterKey, computeFn) {
      const key = `${revisionKey}\u001f${filterKey}`;
      if (store.has(key)) {
        hits++;
        const val = store.get(key);
        store.delete(key);
        store.set(key, val);
        return val;
      }
      misses++;
      const computed = computeFn();
      store.set(key, computed);
      while (store.size > limit) {
        const oldestKey = store.keys().next().value;
        store.delete(oldestKey);
      }
      return computed;
    },
    clear() {
      store.clear();
      hits = 0;
      misses = 0;
    },
    getStats() {
      return {
        size: store.size,
        maxEntries: limit,
        hits,
        misses
      };
    }
  };
}

/**
 * Tạo một instance Evaluation Cache có hỗ trợ cache-hit toàn phần và đánh giá gia tăng theo Flight/Match.
 */
export function createEvaluationCache() {
  let lastSlug = "";
  let lastIsStroke = null;
  let lastConfigKey = "";
  let lastEntitySig = "";
  let lastEvaluation = null;
  let lastRevisionKey = "";
  let evalSeq = 0;

  // Map<entityKey, { sig, evaluated }>
  const flightCache = new Map();
  const matchCache = new Map();

  const stats = {
    hits: 0,
    misses: 0,
    fullEvaluations: 0,
    incrementalEvaluations: 0,
    lastDurationMs: 0
  };

  function reset() {
    lastSlug = "";
    lastIsStroke = null;
    lastConfigKey = "";
    lastEntitySig = "";
    lastEvaluation = null;
    lastRevisionKey = "";
    flightCache.clear();
    matchCache.clear();
    stats.hits = 0;
    stats.misses = 0;
    stats.fullEvaluations = 0;
    stats.incrementalEvaluations = 0;
    stats.lastDurationMs = 0;
  }

  function evaluate(tournament, options = {}) {
    if (!tournament || typeof tournament !== "object" || !tournament.settings) {
      return {
        evaluation: null,
        cacheHit: false,
        mode: "empty",
        durationMs: 0,
        reusedEntities: 0,
        computedEntities: 0,
        revisionKey: ""
      };
    }

    const t0 = nowPerfMs();
    const force = Boolean(options?.force);
    const settings = tournament.settings;
    const isStroke = isStrokePlayFormat(settings.formatType);
    const slug = String(options?.slug || tournament.slug || tournament.id || settings.slug || "__default__");
    const configKey = scoringConfigKey(settings);

    const rawEntities = isStroke
      ? Array.isArray(tournament.flights)
        ? tournament.flights
        : []
      : Array.isArray(tournament.matches)
        ? tournament.matches
        : [];

    const entitySigs = new Array(rawEntities.length);
    for (let i = 0; i < rawEntities.length; i++) {
      entitySigs[i] = isStroke
        ? computeFlightSignature(rawEntities[i], i)
        : computeMatchSignature(rawEntities[i], i);
    }
    const combinedEntitySig = `${rawEntities.length}\u001d${entitySigs.join("\u001e")}`;

    if (
      !force &&
      lastEvaluation &&
      lastSlug === slug &&
      lastIsStroke === isStroke &&
      lastConfigKey === configKey &&
      lastEntitySig === combinedEntitySig
    ) {
      const durationMs = Math.max(0, Math.round((nowPerfMs() - t0) * 100) / 100);
      stats.hits++;
      stats.lastDurationMs = durationMs;
      return {
        evaluation: lastEvaluation,
        cacheHit: true,
        mode: "cache_hit",
        durationMs,
        reusedEntities: rawEntities.length,
        computedEntities: 0,
        revisionKey: lastRevisionKey
      };
    }

    stats.misses++;

    const configOrScopeChanged =
      force || lastSlug !== slug || lastIsStroke !== isStroke || lastConfigKey !== configKey;
    if (configOrScopeChanged) {
      flightCache.clear();
      matchCache.clear();
    }

    let reusedEntities = 0;
    let computedEntities = 0;
    let evaluation = null;

    if (isStroke) {
      const canIncremental = !configOrScopeChanged && typeof StrokePlayEngine.evaluateSingleFlight === "function";
      if (canIncremental) {
        const activeKeys = new Set();
        const engineProxy = Object.create(StrokePlayEngine);
        engineProxy.evaluateSingleFlight = (fl, settingsArg, fIdx) => {
          const flKey = String(fl?.id || fIdx);
          activeKeys.add(flKey);
          const flSig = entitySigs[fIdx] ?? computeFlightSignature(fl, fIdx);
          const cached = flightCache.get(flKey);
          if (cached && cached.sig === flSig) {
            reusedEntities++;
            return {
              ...cached.evaluated,
              players: cached.evaluated.players.slice()
            };
          }
          computedEntities++;
          const evaluated = StrokePlayEngine.evaluateSingleFlight(fl, settingsArg, fIdx);
          flightCache.set(flKey, { sig: flSig, evaluated });
          return {
            ...evaluated,
            players: evaluated.players.slice()
          };
        };

        evaluation = StrokePlayEngine.evaluateTournament.call(engineProxy, tournament);

        for (const k of flightCache.keys()) {
          if (!activeKeys.has(k)) flightCache.delete(k);
        }
      } else {
        const engineProxy = Object.create(StrokePlayEngine);
        if (typeof StrokePlayEngine.evaluateSingleFlight === "function") {
          engineProxy.evaluateSingleFlight = (fl, settingsArg, fIdx) => {
            const flKey = String(fl?.id || fIdx);
            const flSig = entitySigs[fIdx] ?? computeFlightSignature(fl, fIdx);
            computedEntities++;
            const evaluated = StrokePlayEngine.evaluateSingleFlight(fl, settingsArg, fIdx);
            flightCache.set(flKey, { sig: flSig, evaluated });
            return {
              ...evaluated,
              players: evaluated.players.slice()
            };
          };
          evaluation = StrokePlayEngine.evaluateTournament.call(engineProxy, tournament);
        } else {
          computedEntities = rawEntities.length;
          evaluation = StrokePlayEngine.evaluateTournament(tournament);
        }
      }
    } else {
      const canIncremental = !configOrScopeChanged && typeof MatchPlayEngine.evaluateMatch === "function";
      if (canIncremental) {
        const activeKeys = new Set();
        const matchProxy = Object.create(MatchPlayEngine);
        let callIdx = 0;
        matchProxy.evaluateMatch = (match, teamAName, teamBName, settingsArg) => {
          const idx = callIdx++;
          const mKey = String(match?.id || idx);
          activeKeys.add(mKey);
          const mSig = entitySigs[idx] ?? computeMatchSignature(match, idx);
          const cached = matchCache.get(mKey);
          if (cached && cached.sig === mSig) {
            reusedEntities++;
            return cached.stats;
          }
          computedEntities++;
          const mStats = MatchPlayEngine.evaluateMatch(match, teamAName, teamBName, settingsArg);
          matchCache.set(mKey, { sig: mSig, stats: mStats });
          return mStats;
        };

        evaluation = MatchPlayEngine.evaluateTournament.call(matchProxy, tournament);

        for (const k of matchCache.keys()) {
          if (!activeKeys.has(k)) matchCache.delete(k);
        }
      } else {
        const matchProxy = Object.create(MatchPlayEngine);
        if (typeof MatchPlayEngine.evaluateMatch === "function") {
          let callIdx = 0;
          matchProxy.evaluateMatch = (match, teamAName, teamBName, settingsArg) => {
            const idx = callIdx++;
            const mKey = String(match?.id || idx);
            const mSig = entitySigs[idx] ?? computeMatchSignature(match, idx);
            computedEntities++;
            const mStats = MatchPlayEngine.evaluateMatch(match, teamAName, teamBName, settingsArg);
            matchCache.set(mKey, { sig: mSig, stats: mStats });
            return mStats;
          };
          evaluation = MatchPlayEngine.evaluateTournament.call(matchProxy, tournament);
        } else {
          computedEntities = rawEntities.length;
          evaluation = MatchPlayEngine.evaluateTournament(tournament);
        }
      }
    }

    const isIncremental = reusedEntities > 0 && computedEntities < rawEntities.length;
    const mode = isIncremental ? "incremental" : "full";
    if (isIncremental) {
      stats.incrementalEvaluations++;
    } else {
      stats.fullEvaluations++;
    }

    evalSeq++;
    const revisionKey = `${slug}|${isStroke ? "S" : "M"}|v${evalSeq}`;
    lastSlug = slug;
    lastIsStroke = isStroke;
    lastConfigKey = configKey;
    lastEntitySig = combinedEntitySig;
    lastEvaluation = evaluation;
    lastRevisionKey = revisionKey;

    const durationMs = Math.max(0, Math.round((nowPerfMs() - t0) * 100) / 100);
    stats.lastDurationMs = durationMs;

    return {
      evaluation,
      cacheHit: false,
      mode,
      durationMs,
      reusedEntities,
      computedEntities,
      revisionKey
    };
  }

  function getStats() {
    return {
      ...stats,
      cachedFlights: flightCache.size,
      cachedMatches: matchCache.size,
      lastRevisionKey
    };
  }

  return {
    evaluate,
    reset,
    getStats
  };
}

export const defaultEvaluationCache = createEvaluationCache();

export function evaluateTournamentCached(tournament, options = {}) {
  return defaultEvaluationCache.evaluate(tournament, options);
}

export function resetEvaluationCache() {
  defaultEvaluationCache.reset();
}
