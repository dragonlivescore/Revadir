/**
 * ============================================================================
 * CADDIE SCORE GUARDS — PURE LOGIC (KHÔNG PHỤ THUỘC DOM / FIREBASE)
 * ============================================================================
 * - checkScoreOutlier(strokes, par)
 * - findMissingHolesBefore(flight, currentHole, pendingDraftsByHole)
 * - getScoreNotation(strokes, par)
 */

/**
 * Kiểm tra điểm bất thường (Eagle / Hole-in-one / +4 trở lên).
 * Không chặn cứng — chỉ yêu cầu caddie xác nhận lại.
 *
 * @param {number|null|undefined} strokes
 * @param {number} par
 * @returns {{ level: "ok" | "confirm", reason: string, message: string }}
 */
export function checkScoreOutlier(strokes, par) {
  if (strokes === null || strokes === undefined || strokes === "") {
    return { level: "ok", reason: "empty", message: "" };
  }
  const s = Number(strokes);
  const p = Number(par);
  if (!Number.isFinite(s) || !Number.isFinite(p) || s <= 0 || p <= 0) {
    return { level: "ok", reason: "invalid", message: "" };
  }

  const diff = s - p;

  if (s === 1 && s <= p - 2) {
    return {
      level: "confirm",
      reason: "hole_in_one",
      message: `Hole-in-one (1 gậy ở Par ${p}) — đúng không?`
    };
  }

  if (s <= p - 2) {
    return {
      level: "confirm",
      reason: "eagle_or_better",
      message: `Eagle hoặc tốt hơn (${s} gậy ở Par ${p}) — đúng không?`
    };
  }

  if (s >= p + 4) {
    return {
      level: "confirm",
      reason: "high_score",
      message: `${s} gậy ở Par ${p} (+${diff}) — đúng không?`
    };
  }

  return { level: "ok", reason: "normal", message: "" };
}

/**
 * Tìm danh sách các hố đứng TRƯỚC `currentHole` theo đúng thứ tự đánh (`flight.stats.order`)
 * mà còn ít nhất 1 golfer chưa có điểm hợp lệ.
 *
 * Hỗ trợ tùy chọn `pendingDraftsByHole` ({ [holeStr]: { [playerId]: strokesOrNull } })
 * để không báo sót giả với các điểm vừa bấm đang chờ flush.
 *
 * @param {object} flight
 * @param {number} currentHole
 * @param {Record<string, Record<string, number|null>>|null} [pendingDraftsByHole]
 * @returns {Array<{ hole: number, missingPlayerIds: string[] }>}
 */
export function findMissingHolesBefore(flight, currentHole, pendingDraftsByHole = null, playerIdFilter = null) {
  if (!flight || !flight.stats || !Array.isArray(flight.stats.order)) return [];
  const allPlayers = Array.isArray(flight.players) ? flight.players : [];
  if (allPlayers.length === 0) return [];
  const activePlayers = allPlayers.filter((p) => !p.excluded);
  let players = activePlayers.length > 0 ? activePlayers : allPlayers;
  if (playerIdFilter) {
    const allowedSet = playerIdFilter instanceof Set ? playerIdFilter : new Set(playerIdFilter);
    const filtered = allPlayers.filter((p) => allowedSet.has(p.id));
    if (filtered.length > 0) players = filtered;
  }

  const order = flight.stats.order;
  const targetHole = Number(currentHole);
  const currentIdx = order.indexOf(targetHole);
  if (currentIdx <= 0) return [];

  const missing = [];
  for (let i = 0; i < currentIdx; i++) {
    const hole = order[i];
    const hKey = String(hole);
    const holeDraft = pendingDraftsByHole && pendingDraftsByHole[hKey] ? pendingDraftsByHole[hKey] : null;
    const missingPlayerIds = [];

    for (const p of players) {
      let effectiveVal = null;
      if (holeDraft && Object.prototype.hasOwnProperty.call(holeDraft, p.id)) {
        effectiveVal = holeDraft[p.id];
      } else if (p.holeDetails && p.holeDetails[hole] !== undefined) {
        effectiveVal = p.holeDetails[hole]?.rawGross ?? null;
      } else if (p.scores && (p.scores[hKey] !== undefined || p.scores[hole] !== undefined)) {
        effectiveVal = p.scores[hKey] ?? p.scores[hole] ?? null;
      } else if (flight.scores && flight.scores[p.id]) {
        effectiveVal = flight.scores[p.id][hKey] ?? flight.scores[p.id][hole] ?? null;
      }

      const num = effectiveVal === null || effectiveVal === undefined || effectiveVal === "" ? NaN : Number(effectiveVal);
      if (!Number.isFinite(num) || num < 1) {
        missingPlayerIds.push(p.id);
      }
    }

    if (missingPlayerIds.length > 0) {
      missing.push({ hole, missingPlayerIds });
    }
  }

  return missing;
}

/**
 * Ký hiệu điểm theo quy ước thẻ điểm golf chuẩn (không phụ thuộc màu):
 * - <= -2 (Eagle/Albatross/HIO): double-circle (hai vòng tròn)
 * - -1 (Birdie): circle (một vòng tròn)
 * - 0 (Par): none (không viền)
 * - +1 (Bogey): square (một ô vuông)
 * - >= +2 (Double+): double-square (hai ô vuông)
 *
 * @param {number|null|undefined} strokes
 * @param {number} par
 * @returns {{ shape: string, text: string, diff: number|null, cssClass: string }}
 */
export function getScoreNotation(strokes, par) {
  if (strokes === null || strokes === undefined || strokes === "") {
    return { shape: "empty", text: "—", diff: null, cssClass: "caddie-sym-empty" };
  }
  const s = Number(strokes);
  const p = Number(par);
  if (!Number.isFinite(s) || s <= 0 || !Number.isFinite(p) || p <= 0) {
    return { shape: "empty", text: "—", diff: null, cssClass: "caddie-sym-empty" };
  }

  const diff = s - p;
  if (diff <= -2) {
    const label = s === 1 ? "Hole-in-one" : diff === -2 ? "Eagle" : `Albatross (${diff})`;
    return { shape: "double-circle", text: label, diff, cssClass: "caddie-sym-eagle" };
  }
  if (diff === -1) {
    return { shape: "circle", text: "Birdie", diff, cssClass: "caddie-sym-birdie" };
  }
  if (diff === 0) {
    return { shape: "none", text: "Par", diff, cssClass: "caddie-sym-par" };
  }
  if (diff === 1) {
    return { shape: "square", text: "Bogey", diff, cssClass: "caddie-sym-bogey" };
  }
  return {
    shape: "double-square",
    text: diff === 2 ? "Double" : `+${diff}`,
    diff,
    cssClass: "caddie-sym-double"
  };
}
