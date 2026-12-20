/**
 * ============================================================================
 * ADMIN NHẬP ĐIỂM TAY — LOGIC THUẦN (không đụng DOM, không đụng Firebase)
 * ============================================================================
 * Tách riêng để test bằng Vitest. Giao diện toàn màn hình nằm ở
 * `score-entry-view.js`, điều phối thao tác nằm ở `app/admin/score-entry-actions.js`.
 *
 * Quy ước gõ phím (chế độ "Tự nhảy ô", mặc định BẬT):
 *   2–9        → nhập luôn, nhảy sang ô kế tiếp
 *   1 rồi 0–9  → điểm 10–19 (vd: 1,3 = 13). Bấm 1 giữ tạm giá trị 1 và ĐỨNG YÊN
 *                chờ số thứ 2; nếu là Hole-in-One (1 gậy) chỉ cần bấm chuột sang ô
 *                khác hoặc nhấn Enter/Tab/mũi tên để giữ nguyên số 1.
 *   0 rồi 0–9  → vẫn hỗ trợ điểm 10–19 (vd: 0,3 = 13) cho người quen thao tác cũ.
 *   Delete     → xóa ô, đứng yên
 *   Backspace  → xóa ô; nếu ô đã trống thì lùi về ô trước (trong cùng golfer)
 *   Enter/Tab  → sang ô kế (dừng ở hố 18, KHÔNG tự nhảy sang golfer tiếp theo)
 *   Shift+Tab  → lùi ô kế trước (trong cùng golfer, không xóa)
 *   - hoặc X   → xóa ô (nhặt bóng / chưa chơi) và sang ô kế
 *   Mũi tên    → di chuyển 4 hướng (↑/↓ có thể chủ động chuyển giữa các golfer)
 * Chế độ "Tự nhảy ô" TẮT: gõ nối tối đa 2 chữ số (1–25), nhảy ô bằng Enter/Tab.
 */

import { getCourseData, normalizeCourseComboId } from "../../config/courses.js";
import {
  AUTO_SYS36_HDC_SENTINEL,
  isAutoSys36Hdc,
  isPlayerEffectivelyExcluded,
  normalizeSearchKey,
  normalizeTeamDivisionCode
} from "../../engines/stroke-play/config.js";
import { isPeoriaFormat, formatPeoriaNumber } from "../../engines/stroke-play/peoria.js";

export const MIN_STROKE = 1;
export const MAX_STROKE = 25; // khớp setFlightHoleScores() / setFlightBulkScores()

const FORMAT_DISPLAY_META = {
  stroke_net: {
    badge: "Đấu Gậy • Net HDC",
    titleSuffix: "Nhập Điểm (Net HDC)",
    netLabel: "Net"
  },
  stroke_sys36: {
    badge: "Đấu Gậy • System 36",
    titleSuffix: "Nhập Điểm (System 36)",
    netLabel: "Net (S36)"
  },
  stroke_stableford: {
    badge: "Đấu Gậy • Stableford",
    titleSuffix: "Nhập Điểm (Stableford)",
    netLabel: "Stableford"
  },
  stroke_peoria: {
    badge: "Đấu Gậy • Peoria",
    titleSuffix: "Nhập Điểm (Peoria)",
    netLabel: "Net (Peoria)"
  },
  stroke_double_peoria: {
    badge: "Đấu Gậy • Double Peoria",
    titleSuffix: "Nhập Điểm (Double Peoria)",
    netLabel: "Net (DP)"
  },
  stroke_modified_peoria: {
    badge: "Đấu Gậy • Modified Peoria",
    titleSuffix: "Nhập Điểm (Modified Peoria)",
    netLabel: "Net (MP)"
  }
};

export function getFormatDisplayMeta(formatType) {
  return FORMAT_DISPLAY_META[formatType] || FORMAT_DISPLAY_META.stroke_net;
}

/** Vị trí ô trong lưới 1 golfer: 0..17 theo thứ tự thẻ điểm (9 hố đầu rồi 9 hố sau). */
export function cellIndexToHoleInfo(course, idx) {
  const h = course?.holes?.[idx];
  return h
    ? { holeNumber: h.holeNumber, par: h.par, strokeIndex: h.strokeIndex, half: h.half, cardIndex: idx }
    : null;
}

/**
 * Xử lý 1 phím trong 1 ô.
 * @param {{value:number|null, pendingTens:boolean, fresh:boolean}} cell
 * @param {string} key  event.key
 * @param {{quick:boolean}} opts
 * @returns {{value:number|null, pendingTens:boolean, fresh:boolean, move:string|null, handled:boolean}}
 *   move: "next" | "prev" | "left" | "right" | "up" | "down" | null
 */
export function reduceCellKey(cell, key, opts = {}) {
  const quick = opts.quick !== false;
  let value = Number.isFinite(cell?.value) ? cell.value : null;
  let pendingTens = Boolean(cell?.pendingTens);
  let pendingOrigin = cell?.pendingOrigin || (pendingTens && value === 1 ? "1" : pendingTens ? "0" : "");
  let fresh = Boolean(cell?.fresh);
  const out = (move = null, handled = true) => ({ value, pendingTens, pendingOrigin, fresh, move, handled });

  if (/^[0-9]$/.test(key)) {
    const d = Number(key);
    if (quick) {
      if (pendingTens) {
        value = 10 + d;
        pendingTens = false;
        pendingOrigin = "";
        fresh = false;
        return out("next");
      }
      if (d === 0) {
        pendingTens = true; // chờ chữ số thứ 2 của 10–19 (không làm mất giá trị cũ nếu hủy bằng Backspace)
        pendingOrigin = "0";
        return out(null);
      }
      if (d === 1) {
        // Ghi tạm 1 (Hole-in-One nếu người dùng bấm chuột/Enter sang ô khác) nhưng KHÔNG nhảy, chờ chữ số thứ 2 (10–19)
        value = 1;
        pendingTens = true;
        pendingOrigin = "1";
        fresh = false;
        return out(null);
      }
      value = d;
      pendingOrigin = "";
      fresh = false;
      return out("next");
    }
    // Chế độ thủ công: gõ nối tối đa 2 chữ số (1–25)
    if (fresh || value === null) {
      value = d === 0 ? null : d;
    } else {
      const merged = value * 10 + d;
      value = merged <= MAX_STROKE ? merged : d === 0 ? null : d;
    }
    pendingOrigin = "";
    fresh = false;
    return out(null);
  }

  switch (key) {
    case "Delete":
      value = null;
      pendingTens = false;
      pendingOrigin = "";
      return out(null);
    case "Backspace":
      if (pendingTens) {
        const wasFromOne = pendingOrigin === "1";
        pendingTens = false;
        pendingOrigin = "";
        if (wasFromOne) value = null;
        return out(null);
      }
      if (value === null) return out("prev");
      value = null;
      return out(null);
    case "Enter":
    case "Tab":
      pendingTens = false;
      pendingOrigin = "";
      return out("next");
    case "ArrowLeft":
      pendingTens = false;
      pendingOrigin = "";
      return out("left");
    case "ArrowRight":
      pendingTens = false;
      pendingOrigin = "";
      return out("right");
    case "ArrowUp":
      pendingTens = false;
      pendingOrigin = "";
      return out("up");
    case "ArrowDown":
      pendingTens = false;
      pendingOrigin = "";
      return out("down");
    case "-":
    case "x":
    case "X":
      // Ký hiệu "không có điểm" (nhặt bóng / chưa chơi) — xóa ô và đi tiếp
      value = null;
      pendingTens = false;
      pendingOrigin = "";
      return out("next");
    default:
      return out(null, false);
  }
}

/**
 * Tính ô đích khi di chuyển.
 * - "next" / "prev" chỉ di chuyển trong 18 hố của CÙNG 1 golfer (hết hố 18 thì dừng,
 *   KHÔNG tự nhảy sang golfer kế tiếp để tránh gõ nhầm dòng).
 * - "up" / "down" cho phép Admin chủ động chuyển giữa các golfer bằng phím mũi tên.
 * @returns {{p:number, i:number}|null}  p = chỉ số golfer, i = chỉ số ô 0..17
 */
export function moveCell(pos, move, playerCount) {
  if (!pos || playerCount <= 0) return null;
  const { p, i } = pos;
  const lastP = playerCount - 1;
  const half = i < 9 ? 0 : 1;
  const col = i % 9;
  switch (move) {
    case "next":
      return i < 17 ? { p, i: i + 1 } : null;
    case "prev":
      return i > 0 ? { p, i: i - 1 } : null;
    case "left":
      return col > 0 ? { p, i: i - 1 } : null;
    case "right":
      return col < 8 ? { p, i: i + 1 } : null;
    case "up":
      if (half === 1) return { p, i: i - 9 };
      return p > 0 ? { p: p - 1, i: 9 + col } : null;
    case "down":
      if (half === 0) return { p, i: i + 9 };
      return p < lastP ? { p: p + 1, i: col } : null;
    default:
      return null;
  }
}

/** Lấy bản nháp điểm {pid: {hole: n}} từ điểm đã lưu của flight (chỉ giá trị hợp lệ 1–25). */
export function cloneScores(flight) {
  const out = {};
  const players = Array.isArray(flight?.players) ? flight.players : [];
  for (const p of players) {
    const src = flight?.scores?.[p.id] || {};
    const dst = {};
    for (const [h, v] of Object.entries(src)) {
      const n = parseInt(v, 10);
      if (Number.isFinite(n) && n >= MIN_STROKE && n <= MAX_STROKE) dst[String(h)] = n;
    }
    out[p.id] = dst;
  }
  return out;
}

/** Chuẩn hóa bản sao thông tin golfer trong nhóm (tên, HDC, bảng, OB) để sửa trực tiếp. */
export function clonePlayerMeta(flight) {
  const players = Array.isArray(flight?.players) ? flight.players : [];
  return players.map((p) => {
    const blankSys36 = isAutoSys36Hdc(p.hdc, p.useSystem36);
    return {
      id: p.id,
      name: String(p.name || "").trim(),
      vga: String(p.vga || "").trim(),
      club: String(p.club || "").trim(),
      hdc: blankSys36 ? AUTO_SYS36_HDC_SENTINEL : Math.round(Number(p.hdc) || 0),
      divisionId: String(p.divisionId || "").trim(),
      teamDivision: normalizeTeamDivisionCode(p.teamDivision),
      excluded: Boolean(p.excluded === true),
      paperVerifiedAt: Number(p.paperVerifiedAt) > 0 ? Math.round(Number(p.paperVerifiedAt)) : 0
    };
  });
}

/**
 * So sánh nháp thông tin golfer với bản đang lưu → trả về danh sách `updatedPlayers`
 * (bảo toàn id/vga/club/excluded; không cho phép lưu tên rỗng).
 */
export function diffPlayerMeta(savedPlayers = [], draftPlayers = [], baselinePlayers = null) {
  const baseById = new Map((Array.isArray(baselinePlayers) ? baselinePlayers : []).map((p) => [p.id, p]));
  const draftById = new Map((Array.isArray(draftPlayers) ? draftPlayers : []).map((p) => [p.id, p]));
  let changedPlayers = 0;

  const updatedPlayers = (Array.isArray(savedPlayers) ? savedPlayers : []).map((saved) => {
    const draft = draftById.get(saved.id);
    if (!draft) return { ...saved };
    const base = baseById.get(saved.id) || saved;

    const cleanDraftName = String(draft.name || "").trim() || String(saved.name || "").trim();
    const cleanBaseName = String(base.name || "").trim();
    const nextName = cleanDraftName !== cleanBaseName ? cleanDraftName : String(saved.name || "").trim();

    const draftHdc = isAutoSys36Hdc(draft.hdc) ? AUTO_SYS36_HDC_SENTINEL : Math.round(Number(draft.hdc) || 0);
    const baseHdc = isAutoSys36Hdc(base.hdc) ? AUTO_SYS36_HDC_SENTINEL : Math.round(Number(base.hdc) || 0);
    const savedHdc = isAutoSys36Hdc(saved.hdc) ? AUTO_SYS36_HDC_SENTINEL : Math.round(Number(saved.hdc) || 0);
    const nextHdc = draftHdc !== baseHdc ? draftHdc : savedHdc;

    const draftDiv = String(draft.divisionId || "").trim();
    const baseDiv = String(base.divisionId || "").trim();
    const savedDiv = String(saved.divisionId || "").trim();
    const nextDiv = draftDiv !== baseDiv ? draftDiv : savedDiv;

    const draftEx = Boolean(draft.excluded === true);
    const baseEx = Boolean(base.excluded === true);
    const savedEx = Boolean(saved.excluded === true);
    const nextEx = draftEx !== baseEx ? draftEx : savedEx;

    if (
      nextName !== String(saved.name || "").trim() ||
      nextHdc !== savedHdc ||
      nextDiv !== savedDiv ||
      nextEx !== savedEx
    ) {
      changedPlayers++;
    }

    return {
      ...saved,
      name: nextName,
      hdc: nextHdc,
      divisionId: nextDiv,
      excluded: nextEx
    };
  });

  return { hasChanges: changedPlayers > 0, changedPlayers, updatedPlayers };
}

/** Hợp nhất cập nhật live của thông tin golfer (vd đổi OB / tên từ máy khác) vào nháp. */
export function mergeLivePlayerMetaIntoDraft(livePlayers = [], draftPlayers = [], baselinePlayers = []) {
  const draftById = new Map((Array.isArray(draftPlayers) ? draftPlayers : []).map((p) => [p.id, p]));
  const baseById = new Map((Array.isArray(baselinePlayers) ? baselinePlayers : []).map((p) => [p.id, p]));

  const nextDraft = [];
  const nextBaseline = [];

  for (const live of Array.isArray(livePlayers) ? livePlayers : []) {
    const draft = draftById.get(live.id);
    const base = baseById.get(live.id);
    const livePaperVerifiedAt =
      Number(live.paperVerifiedAt) > 0 ? Math.round(Number(live.paperVerifiedAt)) : 0;
    if (!draft || !base) {
      nextDraft.push({ ...live, paperVerifiedAt: livePaperVerifiedAt });
      nextBaseline.push({ ...live, paperVerifiedAt: livePaperVerifiedAt });
      continue;
    }

    const mergedDraft = {
      ...draft,
      vga: live.vga,
      club: live.club,
      teamDivision: live.teamDivision || "",
      paperVerifiedAt: livePaperVerifiedAt
    };
    const mergedBase = {
      ...base,
      vga: live.vga,
      club: live.club,
      teamDivision: live.teamDivision || "",
      paperVerifiedAt: livePaperVerifiedAt
    };

    for (const field of ["name", "hdc", "divisionId", "excluded"]) {
      if (draft[field] === base[field]) {
        mergedDraft[field] = live[field];
        mergedBase[field] = live[field];
      }
    }
    nextDraft.push(mergedDraft);
    nextBaseline.push(mergedBase);
  }

  const diff = diffPlayerMeta(livePlayers, nextDraft, nextBaseline);
  return {
    playerDrafts: nextDraft,
    playerBaseline: nextBaseline,
    hasMetaChanges: diff.hasChanges
  };
}

/**
 * So bản nháp với điểm đã lưu → danh sách thay đổi gom theo hố.
 * `saved` = điểm đang lưu thật; `baseline` = bản chụp lúc mở nhóm (hoặc sau live-merge).
 * Trả về `modifiesExisting` = có ghi đè/xóa điểm đã lưu (cần lý do — admin correction).
 */
export function diffScores(saved, draft, course, baseline = null) {
  const holes = [];
  let modifiesExisting = false;
  let changedCells = 0;
  for (const h of course.holes) {
    const key = String(h.holeNumber);
    const patch = {};
    let holeModifies = false;
    for (const pid of Object.keys(draft || {})) {
      const before = saved?.[pid]?.[key] ?? null;
      const after = draft?.[pid]?.[key] ?? null;
      // Ô admin chưa đụng tới (giống baseline) thì bỏ qua — tránh ghi đè điểm caddie vừa nhập
      if (baseline && (baseline?.[pid]?.[key] ?? null) === after) continue;
      if (before === after) continue;
      patch[pid] = after;
      changedCells++;
      if (before !== null) {
        modifiesExisting = true;
        holeModifies = true;
      }
    }
    if (Object.keys(patch).length > 0) {
      holes.push({ holeNumber: h.holeNumber, patch, modifiesExisting: holeModifies });
    }
  }
  return { holes, modifiesExisting, changedCells };
}

/** Chuyển kết quả diffScores() thành map `{ [holeNumber]: { [pid]: strokeOrNull } }` cho `setFlightBulkScores()`. */
export function buildBulkHolePatches(diff) {
  const map = {};
  for (const h of diff?.holes || []) {
    map[h.holeNumber] = { ...h.patch };
  }
  return map;
}

/**
 * Hợp nhất dữ liệu live mới nhất (vd: Caddie vừa nhập hố khác ngoài sân) vào bản nháp Admin.
 * - Ô nào Admin CHƯA đụng tới (`draft === baseline`) -> tự động cập nhật cả `draft` và `baseline` theo `live`.
 * - Ô nào Admin ĐANG sửa dở (`draft !== baseline`) -> giữ nguyên `draft` và `baseline` để không mất thao tác Admin.
 * Trả về `{ draft, baseline, dirty, mergedCount }`.
 */
export function mergeLiveScoresIntoDraft(liveScores, draft, baseline, course, players = []) {
  const nextDraft = {};
  const nextBaseline = {};
  let mergedCount = 0;

  for (const p of players) {
    const pid = p.id;
    nextDraft[pid] = { ...(draft?.[pid] || {}) };
    nextBaseline[pid] = { ...(baseline?.[pid] || {}) };

    for (const h of course.holes) {
      const key = String(h.holeNumber);
      const baseVal = baseline?.[pid]?.[key] ?? null;
      const draftVal = draft?.[pid]?.[key] ?? null;
      const liveVal = liveScores?.[pid]?.[key] ?? null;

      if (draftVal === baseVal) {
        if (liveVal !== baseVal) mergedCount++;
        if (liveVal !== null) {
          nextDraft[pid][key] = liveVal;
          nextBaseline[pid][key] = liveVal;
        } else {
          delete nextDraft[pid][key];
          delete nextBaseline[pid][key];
        }
      }
    }
  }

  const diff = diffScores(liveScores, nextDraft, course, nextBaseline);
  return {
    draft: nextDraft,
    baseline: nextBaseline,
    dirty: diff.changedCells > 0,
    mergedCount
  };
}

/** Nhận diện ô cần cảnh báo màu/biểu tượng. Khớp `classifyGolfSymbol` của engine. */
export function classifyCell(score, par) {
  if (!score || score <= 0) return "empty";
  const diff = score - par;
  if (diff <= -2) return "eagle";
  if (diff === -1) return "birdie";
  if (diff === 0) return "par";
  if (diff === 1) return "bogey";
  return "double";
}

/** Cảnh báo nhẹ trước khi lưu: điểm bất thường để admin soát lại. */
export function findSuspiciousCells(draft, course, players) {
  const warnings = [];
  for (const p of players || []) {
    for (const h of course.holes) {
      const v = draft?.[p.id]?.[String(h.holeNumber)];
      if (!v) continue;
      if (v >= h.par + 5) {
        warnings.push({ pid: p.id, name: p.name, holeNumber: h.holeNumber, value: v, kind: "high" });
      } else if (v === 1 && h.par >= 4) {
        warnings.push({ pid: p.id, name: p.name, holeNumber: h.holeNumber, value: v, kind: "ace" });
      }
    }
  }
  return warnings;
}

/** Thiếu điểm: golfer nào còn ô trống (để báo "thiếu X hố" / "đủ 18 hố"). */
export function countMissing(draft, course, players) {
  const result = {};
  for (const p of players || []) {
    let missing = 0;
    for (const h of course.holes) {
      if (!draft?.[p.id]?.[String(h.holeNumber)]) missing++;
    }
    result[p.id] = missing;
  }
  return result;
}

/** Tổng OUT / IN của 1 golfer từ bản nháp. */
export function halfTotals(playerScores, course) {
  let out = 0;
  let inn = 0;
  let outN = 0;
  let inN = 0;
  course.holes.forEach((h, idx) => {
    const v = playerScores?.[String(h.holeNumber)];
    if (!v) return;
    if (idx < 9) {
      out += v;
      outN++;
    } else {
      inn += v;
      inN++;
    }
  });
  return { out, inn, outN, inN };
}

/** Tính tiến độ nhập điểm của 1 Flight (Golfer OB không làm kẹt trạng thái đủ 18 hố của nhóm). */
export function computeFlightProgress(flight, settings = {}) {
  const comboId = normalizeCourseComboId(flight?.courseCombo || settings?.courseCombo || "AB");
  const course = getCourseData(comboId);
  const players = Array.isArray(flight?.players) ? flight.players : [];
  const activePlayers = players.filter((p) => !isPlayerEffectivelyExcluded(p, settings));
  const targetPlayers = activePlayers.length > 0 ? activePlayers : players;
  const totalCells = targetPlayers.length * 18;
  let filledCells = 0;
  let fullyScoredHoles = 0;

  for (const h of course.holes) {
    const hk = String(h.holeNumber);
    let allFilled = targetPlayers.length > 0;
    for (const p of targetPlayers) {
      const raw = flight?.scores?.[p.id]?.[hk];
      const n = parseInt(raw, 10);
      if (Number.isFinite(n) && n >= MIN_STROKE && n <= MAX_STROKE) {
        filledCells++;
      } else {
        allFilled = false;
      }
    }
    if (allFilled) fullyScoredHoles++;
  }

  return {
    courseCombo: comboId,
    totalPlayers: players.length,
    activePlayers: activePlayers.length,
    excludedPlayers: players.length - activePlayers.length,
    totalCells,
    filledCells,
    completedHoles: fullyScoredHoles,
    isComplete: targetPlayers.length > 0 && fullyScoredHoles === 18,
    hasAnyScore: filledCells > 0
  };
}

/**
 * Chuẩn hóa số liệu hiển thị Gross / HC / Net cho từng thể thức Đấu Gậy
 * (khắc phục lỗi hiển thị HC & Net tạm ở thể thức System 36).
 */
export function computeDisplayMetrics(ev, formatType = "stroke_net") {
  const meta = getFormatDisplayMeta(formatType);
  if (!ev || typeof ev !== "object") {
    return {
      grossText: "",
      hcText: "",
      netText: "",
      netLabel: meta.netLabel,
      isProvisionalNet: false
    };
  }

  const played = Number(ev.played) || 0;
  const grossText = played > 0 && ev.rawGrossTotal !== null && ev.rawGrossTotal !== undefined ? String(ev.rawGrossTotal) : "";

  let hcText = "";
  if (isPeoriaFormat(formatType)) {
    hcText =
      ev.peoriaReady && ev.peoriaHdc !== null && ev.peoriaHdc !== undefined
        ? formatPeoriaNumber(ev.peoriaHdc, ev.peoriaRoundingMode)
        : "…";
  } else if (formatType === "stroke_sys36") {
    hcText = played > 0 && ev.sys36Hdc !== null && ev.sys36Hdc !== undefined ? String(ev.sys36Hdc) : "S36";
  } else if (ev.useSystem36) {
    hcText = ev.inputHdc !== null && ev.inputHdc !== undefined ? String(ev.inputHdc) : "S36";
  } else if (ev.rawHdc !== null && ev.rawHdc !== undefined) {
    hcText = String(ev.rawHdc);
  }

  let netText = "";
  let isProvisionalNet = false;
  if (played > 0) {
    if (formatType === "stroke_stableford") {
      netText = ev.stablefordTotal !== null && ev.stablefordTotal !== undefined ? String(ev.stablefordTotal) : "";
    } else if (isPeoriaFormat(formatType)) {
      netText =
        ev.peoriaReady && ev.officialNet !== null && ev.officialNet !== undefined
          ? formatPeoriaNumber(ev.officialNet, ev.peoriaRoundingMode)
          : "";
    } else if (formatType === "stroke_sys36") {
      if (ev.officialNet !== null && ev.officialNet !== undefined) {
        netText = String(ev.officialNet);
      } else if (Number.isFinite(ev.adjustedGrossTotal) && Number.isFinite(ev.sys36Hdc)) {
        netText = String(ev.adjustedGrossTotal - ev.sys36Hdc);
        isProvisionalNet = true;
      }
    } else if (ev.officialNet !== null && ev.officialNet !== undefined) {
      netText = String(ev.officialNet);
    }
  }

  return {
    grossText,
    hcText,
    netText,
    netLabel: meta.netLabel,
    isProvisionalNet
  };
}

/**
 * Lọc tức thời danh sách Flight và Golfer khi Admin gõ vào ô tìm kiếm nhanh (không dấu / có dấu).
 * - Khi có từ khóa `query`: trả về cả `matchedGolfers` (ưu tiên tên bắt đầu bằng từ khóa trước)
 *   và `filteredFlights` (các nhóm khớp số nhóm/tên nhóm/giờ tee hoặc có golfer khớp).
 * - Khi không có từ khóa: trả về `filteredFlights` theo bộ lọc trạng thái & cụm sân.
 */
export function searchFlightsAndGolfers(flights = [], query = "", opts = {}) {
  const settings = opts.settings || {};
  const statusFilter = opts.statusFilter || "all"; // "all" | "incomplete" | "complete"
  const courseFilter = opts.courseFilter || "all"; // "all" | "AB" | "BC" | "CA"
  const qKey = normalizeSearchKey(query);
  const qDigits = qKey.replace(/\D/g, "");

  const sorted = [...(Array.isArray(flights) ? flights : [])].sort(
    (a, b) => (Number(a.flightNumber) || 0) - (Number(b.flightNumber) || 0)
  );

  const matchedGolfers = [];
  const filteredFlights = [];

  for (const fl of sorted) {
    const prog = computeFlightProgress(fl, settings);
    if (courseFilter !== "all" && prog.courseCombo !== courseFilter) continue;
    if (statusFilter === "incomplete" && prog.isComplete) continue;
    if (statusFilter === "complete" && !prog.isComplete) continue;

    const course = getCourseData(prog.courseCombo);
    const players = Array.isArray(fl.players) ? fl.players : [];

    if (!qKey) {
      filteredFlights.push({ flight: fl, progress: prog, matchedPlayerIds: [] });
      continue;
    }

    const numStr = String(Number(fl.flightNumber) || 0);
    const padNum = numStr.padStart(3, "0");
    const flMetaKey = normalizeSearchKey(`${fl.flightName || ""} ${padNum} ${numStr} ${fl.teeTime || ""}`);
    const flightMetaMatched = flMetaKey.includes(qKey) || (qDigits.length > 0 && (numStr === qDigits || padNum.includes(qDigits)));

    const matchedPlayerIds = [];
    players.forEach((p, pIdx) => {
      const nameKey = normalizeSearchKey(p.name || "");
      const vgaKey = normalizeSearchKey(p.vga || "");
      const clubKey = normalizeSearchKey(p.club || "");
      const nameHit = nameKey.includes(qKey);
      const metaHit = vgaKey.includes(qKey) || clubKey.includes(qKey);
      if (nameHit || metaHit) {
        matchedPlayerIds.push(p.id);
        let filled = 0;
        for (const h of course.holes) {
          const n = parseInt(fl.scores?.[p.id]?.[String(h.holeNumber)], 10);
          if (Number.isFinite(n) && n >= MIN_STROKE && n <= MAX_STROKE) filled++;
        }
        // Xếp hạng mức khớp: bắt đầu tên / bắt đầu từ trong tên ưu tiên cao nhất
        const wordStarts = nameKey.split(" ").some((w) => w.startsWith(qKey));
        const rank = nameKey.startsWith(qKey) ? 0 : wordStarts ? 1 : nameHit ? 2 : 3;
        matchedGolfers.push({
          flightId: fl.id,
          flightNumber: fl.flightNumber,
          flightName: fl.flightName || `Flight ${String(fl.flightNumber || 0).padStart(2, "0")}`,
          teeTime: fl.teeTime || "",
          courseCombo: prog.courseCombo,
          playerId: p.id,
          playerIndex: pIdx,
          name: p.name,
          vga: p.vga || "",
          club: p.club || "",
          excluded: isPlayerEffectivelyExcluded(p, settings),
          filledHoles: filled,
          missingHoles: 18 - filled,
          rank
        });
      }
    });

    if (flightMetaMatched || matchedPlayerIds.length > 0) {
      filteredFlights.push({ flight: fl, progress: prog, matchedPlayerIds });
    }
  }

  matchedGolfers.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    const flDiff = (Number(a.flightNumber) || 0) - (Number(b.flightNumber) || 0);
    if (flDiff !== 0) return flDiff;
    return a.playerIndex - b.playerIndex;
  });

  return {
    query: qKey,
    matchedGolfers,
    filteredFlights
  };
}
