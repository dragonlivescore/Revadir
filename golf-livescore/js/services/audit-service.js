/**
 * Nghiệp vụ Audit Log bất biến & Trạng thái chốt kết quả giải đấu (pure functions, không phụ thuộc DOM/SDK).
 * Task P0.2: DRAFT -> LIVE -> PROVISIONAL -> OFFICIAL -> ARCHIVED.
 */

export const RESULT_STATUSES = Object.freeze([
  "DRAFT",
  "LIVE",
  "PROVISIONAL",
  "OFFICIAL",
  "ARCHIVED"
]);

export const RESULT_STATUS_META = Object.freeze({
  DRAFT: Object.freeze({
    id: "DRAFT",
    label: "Nháp (Đang cấu hình)",
    shortLabel: "Cấu hình",
    badgeText: "🛠️ ĐANG CẤU HÌNH",
    description: "Giải đang được BTC thiết lập, Caddie chưa được phép nhập điểm.",
    badgeCls: "bg-slate-200 text-slate-800 border-slate-300"
  }),
  LIVE: Object.freeze({
    id: "LIVE",
    label: "Đang diễn ra (LIVE)",
    shortLabel: "Đang nhập điểm",
    badgeText: "🔴 LIVE",
    description: "Caddie đang nhập điểm trực tiếp theo phân quyền và auto-lock.",
    badgeCls: "bg-emerald-100 text-emerald-900 border-emerald-300"
  }),
  PROVISIONAL: Object.freeze({
    id: "PROVISIONAL",
    label: "Tạm thời (Chờ BTC xác nhận)",
    shortLabel: "Tạm thời",
    badgeText: "⏳ TẠM THỜI",
    description: "Đã hoàn thành hoặc đang rà soát số liệu, chờ BTC chốt kết quả chính thức.",
    badgeCls: "bg-amber-100 text-amber-950 border-amber-300"
  }),
  OFFICIAL: Object.freeze({
    id: "OFFICIAL",
    label: "Chính thức (Đã chốt)",
    shortLabel: "Chính thức",
    badgeText: "🏆 CHÍNH THỨC",
    description: "Kết quả đã chốt chính thức. Caddie không thể sửa điểm; chỉ Admin có quyền mở khóa (kèm lý do).",
    badgeCls: "bg-sky-100 text-sky-950 border-sky-300"
  }),
  ARCHIVED: Object.freeze({
    id: "ARCHIVED",
    label: "Đã đóng (Chỉ đọc)",
    shortLabel: "Đã đóng",
    badgeText: "📦 ĐÃ ĐÓNG",
    description: "Giải đấu đã kết thúc và lưu trữ chỉ đọc. Cần Admin mở lại có lý do nếu muốn chỉnh sửa.",
    badgeCls: "bg-slate-800 text-white border-slate-900"
  })
});

export const AUDIT_SOURCES = Object.freeze([
  "realtime",
  "offline_queue",
  "retry",
  "admin_correction"
]);

export const AUDIT_ROLES = Object.freeze(["caddie", "admin", "system"]);

export function normalizeResultStatus(raw, fallback = "LIVE") {
  const clean = String(raw || "")
    .trim()
    .toUpperCase();
  if (RESULT_STATUSES.includes(clean)) return clean;
  return RESULT_STATUSES.includes(fallback) ? fallback : "LIVE";
}

export function getResultStatusMeta(status) {
  const norm = normalizeResultStatus(status, "LIVE");
  return RESULT_STATUS_META[norm] || RESULT_STATUS_META.LIVE;
}

export function canTransitionResultStatus(fromStatus, toStatus, role) {
  if (role !== "admin") {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: "Chỉ Ban Tổ Chức (Admin) mới có quyền thay đổi trạng thái kết quả giải đấu."
    };
  }
  const cleanTo = String(toStatus || "")
    .trim()
    .toUpperCase();
  if (!RESULT_STATUSES.includes(cleanTo)) {
    return {
      ok: false,
      code: "INVALID_STATUS",
      message: `Trạng thái kết quả "${String(toStatus || "")}" không hợp lệ.`
    };
  }
  const cleanFrom = normalizeResultStatus(fromStatus, "LIVE");
  if (cleanFrom === cleanTo) {
    return {
      ok: false,
      code: "SAME_STATUS",
      message: `Giải đấu đã ở trạng thái ${cleanTo}.`
    };
  }
  const requiresReason = cleanFrom === "OFFICIAL" || cleanFrom === "ARCHIVED";
  return {
    ok: true,
    fromStatus: cleanFrom,
    toStatus: cleanTo,
    requiresReason
  };
}

export function canActorEditScores(resultStatus, role) {
  const status = normalizeResultStatus(resultStatus, "LIVE");
  if (status === "ARCHIVED") {
    return {
      allowed: false,
      code: "TOURNAMENT_ARCHIVED",
      message: "Giải đấu đã đóng và lưu trữ (ARCHIVED) — chỉ đọc."
    };
  }
  if (status === "OFFICIAL") {
    return {
      allowed: false,
      code: "RESULT_OFFICIAL_LOCKED",
      message: "Kết quả đã chốt CHÍNH THỨC (OFFICIAL) — chỉ Admin có quyền mở khóa."
    };
  }
  if (status === "DRAFT" && role !== "admin") {
    return {
      allowed: false,
      code: "TOURNAMENT_DRAFT",
      message: "Giải đang ở trạng thái cấu hình (DRAFT) — chưa mở nhập điểm."
    };
  }
  return { allowed: true };
}

export function validateAdminCorrectionReason(reason) {
  const clean = String(reason == null ? "" : reason).trim();
  if (clean.length < 2) {
    return {
      ok: false,
      reason: clean,
      code: "AUDIT_REASON_REQUIRED",
      message: "Vui lòng nhập lý do chỉnh sửa / mở khóa (tối thiểu 2 ký tự) để lưu Audit Log."
    };
  }
  return {
    ok: true,
    reason: clean,
    code: "",
    message: ""
  };
}

export function generateAuditEventId(prefix = "aud") {
  const cleanPrefix = String(prefix || "aud").replace(/[^a-zA-Z0-9_-]/g, "") || "aud";
  const rand = Math.random().toString(36).slice(2, 8);
  return `${cleanPrefix}_${Date.now().toString(36)}_${rand}`;
}

function stableNormalizeValue(val) {
  if (val === undefined) return null;
  if (val === null || typeof val !== "object") return val;
  if (Array.isArray(val)) return val.map((item) => stableNormalizeValue(item));
  const out = {};
  Object.keys(val)
    .sort()
    .forEach((k) => {
      out[k] = stableNormalizeValue(val[k]);
    });
  return out;
}

export function hasScoreValueChanged(oldValue, newValue) {
  try {
    return (
      JSON.stringify(stableNormalizeValue(oldValue)) !==
      JSON.stringify(stableNormalizeValue(newValue))
    );
  } catch (e) {
    return true;
  }
}

export function buildAuditEventRecord(params = {}) {
  const rawRole = String(params.role || "").trim().toLowerCase();
  const role = AUDIT_ROLES.includes(rawRole) ? rawRole : "caddie";
  const rawSource = String(params.source || "").trim().toLowerCase();
  const source = AUDIT_SOURCES.includes(rawSource) ? rawSource : "realtime";
  const rawEntityType = String(params.entityType || "").trim().toLowerCase();
  const entityType =
    rawEntityType === "flight" || rawEntityType === "match" || rawEntityType === "tournament"
      ? rawEntityType
      : "tournament";

  const players = Array.isArray(params.players)
    ? params.players
        .filter((p) => p && typeof p === "object")
        .map((p) => ({
          id: String(p.id || ""),
          name: String(p.name || "")
        }))
    : [];

  const holeNum =
    params.holeNumber !== undefined && params.holeNumber !== null && params.holeNumber !== ""
      ? Number(params.holeNumber)
      : null;

  const clientTs = Number(params.clientTimestamp);
  const serverTs = Number(params.serverTimestamp);

  return {
    eventId: String(params.eventId || generateAuditEventId("aud")).replace(/[.#$/[\]\s]+/g, "_"),
    tournamentSlug: String(params.tournamentSlug || ""),
    entityType,
    entityId: String(params.entityId || "_tournament"),
    scope: String(params.scope || "hole"),
    holeNumber: Number.isFinite(holeNum) ? holeNum : null,
    players,
    oldValue: params.oldValue === undefined ? null : stableNormalizeValue(params.oldValue),
    newValue: params.newValue === undefined ? null : stableNormalizeValue(params.newValue),
    actorUid: String(params.actorUid || ""),
    actorLabel: String(params.actorLabel || ""),
    role,
    clientTimestamp: Number.isFinite(clientTs) && clientTs > 0 ? Math.round(clientTs) : Date.now(),
    serverTimestamp: Number.isFinite(serverTs) && serverTs > 0 ? Math.round(serverTs) : null,
    source,
    reason: String(params.reason || "").trim()
  };
}
