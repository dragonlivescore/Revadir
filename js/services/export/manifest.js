/**
 * ============================================================================
 * EXPORT MANIFEST, CHECKSUM & TIMEZONE HELPERS (PURE / PIN-FREE — TASK P1.9)
 * ============================================================================
 * - Sinh metadata chuẩn cho mọi bản xuất Word (.docx), Excel (.xlsx) & CSV.
 * - Tuyệt đối không bao giờ chứa mã PIN, secret, token hay password.
 */

import { computeTournamentParityDigest } from "../engine-telemetry.js";

export const EXPORT_TIMEZONE = "Asia/Ho_Chi_Minh";
export const EXPORT_MANIFEST_SCHEMA_VERSION = 1;

const VIETNAM_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;
const SECRET_KEY_PATTERN = /pin|secret|token|password/i;
const VALID_EXPORT_KINDS = new Set(["template", "roster", "result"]);

function fnv1a32Hex(str) {
  let hash = 0x811c9dc5;
  const input = String(str || "");
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function resolveTimestampMs(input) {
  if (input instanceof Date) {
    const ms = input.getTime();
    return Number.isFinite(ms) ? ms : Date.now();
  }
  if (typeof input === "number") {
    return Number.isFinite(input) && input > 0 ? input : Date.now();
  }
  if (typeof input === "string" && input.trim()) {
    const parsed = Date.parse(input);
    return Number.isFinite(parsed) ? parsed : Date.now();
  }
  return Date.now();
}

/**
 * Định dạng ngày `YYYYMMDD` tất định theo múi giờ Việt Nam (Asia/Ho_Chi_Minh, UTC+7),
 * không phụ thuộc vào múi giờ cục bộ của trình duyệt hay máy chủ.
 */
export function formatVietnamDateStamp(date = new Date()) {
  const ms = resolveTimestampMs(date);
  const vn = new Date(ms + VIETNAM_UTC_OFFSET_MS);
  const year = vn.getUTCFullYear();
  const month = String(vn.getUTCMonth() + 1).padStart(2, "0");
  const day = String(vn.getUTCDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

function canonicalizePublicPayload(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  if (typeof value !== "object") return null;

  if (seen.has(value)) return null;
  seen.add(value);

  if (Array.isArray(value)) {
    const arr = value.map((item) => canonicalizePublicPayload(item, seen));
    seen.delete(value);
    return arr;
  }

  const out = {};
  Object.keys(value)
    .sort()
    .forEach((key) => {
      if (SECRET_KEY_PATTERN.test(key)) return;
      const val = value[key];
      if (typeof val === "function" || typeof val === "symbol" || val === undefined) return;
      out[key] = canonicalizePublicPayload(val, seen);
    });
  seen.delete(value);
  return out;
}

/**
 * Tính checksum FNV-1a 32-bit hex tất định trên payload công khai đã lọc sạch PIN/secret.
 */
export function computeExportChecksum(payload) {
  try {
    const canonical = canonicalizePublicPayload(payload);
    return fnv1a32Hex(JSON.stringify(canonical));
  } catch (_) {
    return fnv1a32Hex("EMPTY");
  }
}

/**
 * Lọc options thành plain object phẳng chỉ giữ boolean/string/number an toàn,
 * loại bỏ hoàn toàn các khóa chứa `pin`, `secret`, `token`, `password`.
 */
export function sanitizeManifestOptions(options) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    return {};
  }
  const clean = {};
  Object.keys(options)
    .sort()
    .forEach((key) => {
      if (SECRET_KEY_PATTERN.test(key)) return;
      const val = options[key];
      if (typeof val === "boolean" || typeof val === "string") {
        clean[key] = val;
      } else if (typeof val === "number" && Number.isFinite(val)) {
        clean[key] = val;
      }
    });
  return clean;
}

function resolveGeneratedAtIso(generatedAt) {
  if (typeof generatedAt === "string" && generatedAt.trim()) {
    const parsed = Date.parse(generatedAt);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : generatedAt.trim();
  }
  if (generatedAt instanceof Date && Number.isFinite(generatedAt.getTime())) {
    return generatedAt.toISOString();
  }
  if (typeof generatedAt === "number" && Number.isFinite(generatedAt) && generatedAt > 0) {
    return new Date(generatedAt).toISOString();
  }
  return new Date().toISOString();
}

/**
 * Dựng Export Manifest chuẩn schema v1 cho snapshot kết quả / danh sách / mẫu.
 */
export function buildExportManifest({
  tournament,
  slug,
  sourceEngine,
  officialStatus,
  exportKind = "result",
  options = {},
  generatedAt
} = {}) {
  const safeTournament = tournament && typeof tournament === "object" ? tournament : null;
  const rawKind = String(exportKind || "result")
    .trim()
    .toLowerCase();
  const normalizedKind = VALID_EXPORT_KINDS.has(rawKind) ? rawKind : "result";
  const digest = computeTournamentParityDigest(safeTournament);
  const rawRevision = safeTournament?.revision ?? safeTournament?.rev ?? safeTournament?.updatedAt ?? 0;
  const revision = Number.isFinite(Number(rawRevision)) ? Number(rawRevision) : 0;

  return {
    tournamentSlug: String(slug || safeTournament?.slug || safeTournament?.settings?.slug || "").trim(),
    generatedAt: resolveGeneratedAtIso(generatedAt),
    timezone: EXPORT_TIMEZONE,
    officialStatus: String(
      officialStatus || safeTournament?.settings?.resultStatus || "DRAFT"
    )
      .trim()
      .toUpperCase(),
    sourceEngine: String(sourceEngine || safeTournament?.sourceEngine || "pocketbase").trim(),
    revision,
    parityChecksum: String(digest?.checksum || computeExportChecksum(safeTournament)),
    exportKind: normalizedKind,
    options: sanitizeManifestOptions(options),
    schemaVersion: EXPORT_MANIFEST_SCHEMA_VERSION
  };
}
