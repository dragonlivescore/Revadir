/**
 * Giao diện Quản lý Chốt Kết Quả Chính Thức & Nhật ký thay đổi điểm (Audit Log — Task P0.2).
 */

import { DataService } from "../../services/data-service.js";
import {
  RESULT_STATUSES,
  RESULT_STATUS_META,
  getResultStatusMeta,
  normalizeResultStatus
} from "../../services/audit-service.js";
import { escapeHtml } from "../../utils/dom.js";
import { createLogger } from "../../utils/logger.js";

const log = createLogger("audit-view");

function formatAuditTimeVN(ts) {
  const ms = Number(ts);
  if (!Number.isFinite(ms) || ms <= 0) return "Chưa có";
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} • ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
}

function formatAuditValue(val, players = [], settings = null) {
  if (val === null || val === undefined || val === "") return "Trống";
  if (typeof val === "object") {
    try {
      const nameById = new Map(
        (Array.isArray(players) ? players : [])
          .filter((p) => p && p.id)
          .map((p) => [p.id, p.name || p.id])
      );
      const entries = Object.entries(val);
      if (entries.length === 0) return "Trống";
      // Hỗ trợ cả object `{ h1: {...} }` / `{ "1": {...} }` lẫn mảng thưa do RTDB trả về `[null, {...}]`
      const nonEmptyEntries = entries.filter(([, v]) => v !== null && v !== undefined);
      const isNestedHoleMap =
        nonEmptyEntries.length > 0 &&
        nonEmptyEntries.every(([, v]) => typeof v === "object" && !Array.isArray(v));
      if (isNestedHoleMap) {
        const parseHoleNum = (k) => Number(String(k).replace(/^h/i, "")) || 0;
        return nonEmptyEntries
          .sort(([a], [b]) => parseHoleNum(a) - parseHoleNum(b))
          .map(([holeKey, pMap]) => {
            const hLabel = `H${String(holeKey).replace(/^h/i, "")}`;
            const inner = Object.entries(pMap)
              .map(
                ([pid, score]) =>
                  `${nameById.get(pid) || pid}: ${score === null || score === undefined || score === "" ? "Trống" : score}`
              )
              .join(", ");
            return `${hLabel}(${inner})`;
          })
          .join(" · ");
      }
      return entries
        .map(([k, v]) => `${nameById.get(k) || k}: ${v === null || v === undefined || v === "" ? "Trống" : v}`)
        .join(", ") || "Trống";
    } catch (e) {
      return String(val);
    }
  }
  if (val === "TIGER") return String(settings?.teamAName || "").trim() || "Đội A";
  if (val === "LION") return String(settings?.teamBName || "").trim() || "Đội B";
  if (val === "TIED") return "Hòa (TIED)";
  return String(val);
}

function formatSourceLabel(source) {
  if (source === "admin_correction") return "Admin chỉnh sửa";
  if (source === "offline_queue") return "Offline Queue";
  if (source === "retry") return "Retry đồng bộ";
  return "Realtime";
}

function formatRoleLabel(role) {
  if (role === "admin") return "Admin";
  if (role === "system") return "Hệ thống";
  return "Caddie";
}

export const adminAuditMixin = {
  renderAuditModal(app) {
    try {
      const status = normalizeResultStatus(app?.state?.tournament?.settings?.resultStatus, "LIVE");
      const meta = getResultStatusMeta(status);

      const headerBtnBadge = document.getElementById("btn-admin-audit-badge");
      if (headerBtnBadge) {
        if (status === "LIVE") {
          headerBtnBadge.classList.add("hidden");
        } else {
          headerBtnBadge.classList.remove("hidden");
          headerBtnBadge.className = `px-1.5 py-0.5 rounded-full text-[10px] font-black border ${meta.badgeCls}`;
          headerBtnBadge.textContent = meta.shortLabel;
        }
      }

      if (!app?.state?.auditModalOpen) return;

      const subtitleEl = document.getElementById("audit-modal-subtitle");
      const bodyEl = document.getElementById("modal-audit-body");
      if (!bodyEl) return;

      const settings = app.state.tournament?.settings || {};
      if (subtitleEl) {
        subtitleEl.textContent = `${settings.name || "Giải đấu"} • Trạng thái hiện tại: ${meta.label}`;
      }

      const pendingAuditCount =
        typeof DataService.getPendingAuditCount === "function" ? DataService.getPendingAuditCount() : 0;
      const auditWarn = DataService.lastAuditWarning;

      const warningBannerHtml =
        auditWarn || pendingAuditCount > 0
          ? `
            <div class="rounded-2xl bg-amber-50 border-2 border-amber-300 p-3.5 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
              <div>
                <div class="font-black text-amber-900">⚠️ Cảnh báo ghi Audit Log</div>
                <div class="mt-0.5">${
                  auditWarn
                    ? escapeHtml(`${auditWarn.errorMessage} (${auditWarn.errorCode})`)
                    : `Đang có ${pendingAuditCount} sự kiện Audit chờ đồng bộ lại lên máy chủ.`
                }</div>
              </div>
              <button type="button" onclick="App.retryPendingAuditLogs()" class="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-black transition shrink-0">
                ↻ Gửi lại Audit (${pendingAuditCount})
              </button>
            </div>
          `
          : "";

      const statusStepperHtml = RESULT_STATUSES.map((st, idx) => {
        const stMeta = RESULT_STATUS_META[st];
        const isCurrent = st === status;
        const arrow = idx < RESULT_STATUSES.length - 1 ? `<span class="text-slate-300 font-black hidden sm:inline">→</span>` : "";
        return `
          <button type="button" ${isCurrent ? "disabled" : ""} onclick="App.changeTournamentResultStatus('${st}')"
            class="px-3 py-2 rounded-xl border text-left transition ${
              isCurrent
                ? "border-emerald-600 bg-emerald-50 ring-2 ring-emerald-200 cursor-default"
                : "border-slate-200 bg-white hover:border-slate-400 hover:bg-slate-50 active:scale-95"
            }">
            <div class="flex items-center justify-between gap-1.5">
              <span class="text-[11px] font-black uppercase ${isCurrent ? "text-emerald-900" : "text-slate-800"}">${escapeHtml(st)}</span>
              ${isCurrent ? `<span class="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[9px] font-black">Hiện tại</span>` : ""}
            </div>
            <div class="text-[10px] text-slate-500 font-semibold mt-0.5">${escapeHtml(stMeta.shortLabel)}</div>
          </button>
          ${arrow}
        `;
      }).join("");

      const statusInfoHtml = `
        <div class="rounded-2xl bg-white border border-slate-200 p-4 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div class="text-xs font-black uppercase tracking-wide text-slate-800">🏁 Trạng Thái Kết Quả Giải Đấu</div>
              <div class="text-xs text-slate-500 mt-0.5">${escapeHtml(meta.description)}</div>
            </div>
            <div class="flex items-center gap-2 flex-wrap">
              <button type="button" onclick="App.openOfficialExportModal()" class="px-3 py-1 rounded-full bg-sky-700 hover:bg-sky-800 text-white text-xs font-extrabold shadow-xs transition active:scale-95">
                📄 Xem Trước &amp; Xuất Word
              </button>
              <span class="px-3 py-1 rounded-full border text-xs font-black ${meta.badgeCls}">${escapeHtml(meta.badgeText)}</span>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-2">${statusStepperHtml}</div>
          ${
            settings.resultStatusUpdatedAt
              ? `<div class="text-[11px] text-slate-500 pt-2 border-t border-slate-100">
                  Cập nhật trạng thái lúc <strong>${escapeHtml(formatAuditTimeVN(settings.resultStatusUpdatedAt))}</strong>
                  ${settings.resultStatusUpdatedBy ? ` bởi <strong>${escapeHtml(settings.resultStatusUpdatedBy)}</strong>` : ""}
                  ${settings.resultStatusReason ? ` • Lý do: <em>"${escapeHtml(settings.resultStatusReason)}"</em>` : ""}
                </div>`
              : ""
          }
        </div>
      `;

      const flights = app.state.tournament?.flights || [];
      const matches = app.state.tournament?.matches || [];
      const entityOptions = [
        `<option value="all" ${app.state.auditEntityFilter === "all" ? "selected" : ""}>Tất cả Flight / Trận / Giải đấu</option>`,
        `<option value="_tournament" ${app.state.auditEntityFilter === "_tournament" ? "selected" : ""}>Thao tác toàn giải (Chốt kết quả / Reset)</option>`,
        ...flights.map(
          (f) =>
            `<option value="${escapeHtml(f.id)}" ${app.state.auditEntityFilter === f.id ? "selected" : ""}>${escapeHtml(f.flightName || f.id)}</option>`
        ),
        ...matches.map(
          (m) =>
            `<option value="${escapeHtml(m.id)}" ${app.state.auditEntityFilter === m.id ? "selected" : ""}>Trận #${escapeHtml(String(m.matchNumber || m.id))}</option>`
        )
      ].join("");

      const logs = Array.isArray(app.state.auditLogs) ? app.state.auditLogs : [];
      const logsHtml = app.state.auditLoading
        ? `<div class="py-8 text-center text-xs font-bold text-slate-500">Đang tải lịch sử thay đổi điểm (Audit Log)...</div>`
        : logs.length === 0
          ? `<div class="rounded-2xl bg-white border border-dashed border-slate-300 p-6 text-center text-xs font-semibold text-slate-500">Chưa có sự kiện Audit Log nào khớp bộ lọc.</div>`
          : logs
              .map((ev) => {
                const playerNames = (ev.players || [])
                  .map((p) => p?.name)
                  .filter(Boolean)
                  .join(", ");
                const scopeText =
                  ev.scope === "result_status"
                    ? "Trạng thái kết quả"
                    : ev.scope === "reset_scores"
                      ? "Reset điểm toàn giải"
                      : ev.scope === "flight_bulk"
                        ? "Nhập/sửa nhiều hố"
                        : ev.holeNumber !== null && ev.holeNumber !== undefined
                          ? `Hố ${ev.holeNumber}`
                          : ev.scope || "Cập nhật";
                const roleBadgeCls =
                  ev.role === "admin"
                    ? "bg-indigo-100 text-indigo-900 border-indigo-200"
                    : "bg-emerald-100 text-emerald-900 border-emerald-200";
                const srcBadgeCls =
                  ev.source === "admin_correction"
                    ? "bg-amber-100 text-amber-950 border-amber-300"
                    : ev.source === "offline_queue" || ev.source === "retry"
                      ? "bg-sky-100 text-sky-900 border-sky-200"
                      : "bg-slate-100 text-slate-700 border-slate-200";

                return `
                  <div class="rounded-2xl bg-white border border-slate-200 p-3.5 space-y-1.5 text-xs">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <div class="flex flex-wrap items-center gap-1.5">
                        <span class="px-2 py-0.5 rounded-md border text-[10px] font-black ${roleBadgeCls}">${escapeHtml(formatRoleLabel(ev.role))}</span>
                        <span class="px-2 py-0.5 rounded-md border text-[10px] font-bold ${srcBadgeCls}">${escapeHtml(formatSourceLabel(ev.source))}</span>
                        <span class="font-black text-slate-900">${escapeHtml(ev.entityId)} • ${escapeHtml(scopeText)}</span>
                      </div>
                      <span class="text-[10px] font-semibold text-slate-500 tabular-nums">
                        Client: ${escapeHtml(formatAuditTimeVN(ev.clientTimestamp))}${
                          ev.serverTimestamp ? ` • Server: ${escapeHtml(formatAuditTimeVN(ev.serverTimestamp))}` : ""
                        }
                      </span>
                    </div>
                    ${playerNames ? `<div class="text-[11px] font-semibold text-slate-600">Golfer: ${escapeHtml(playerNames)}</div>` : ""}
                    <div class="rounded-xl bg-slate-50 border border-slate-200/80 px-3 py-1.5 flex flex-wrap items-center gap-2 text-[11px]">
                      <span class="text-slate-500">Cũ: <strong class="text-slate-800">${escapeHtml(formatAuditValue(ev.oldValue, ev.players, app?.state?.tournament?.settings))}</strong></span>
                      <span class="text-slate-400 font-black">→</span>
                      <span class="text-slate-500">Mới: <strong class="text-emerald-800">${escapeHtml(formatAuditValue(ev.newValue, ev.players, app?.state?.tournament?.settings))}</strong></span>
                    </div>
                    ${
                      ev.reason
                        ? `<div class="text-[11px] text-amber-900 bg-amber-50/70 border border-amber-200 rounded-lg px-2.5 py-1"><strong>Lý do:</strong> ${escapeHtml(ev.reason)}</div>`
                        : ""
                    }
                    <div class="text-[10px] text-slate-400 font-mono truncate">ID: ${escapeHtml(ev.eventId)} • UID: ${escapeHtml(ev.actorUid || "N/A")}</div>
                  </div>
                `;
              })
              .join("");

      bodyEl.innerHTML = `
        ${warningBannerHtml}
        ${statusInfoHtml}

        <div class="space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h4 class="text-xs font-black uppercase tracking-wide text-slate-800">📜 Nhật Ký Thay Đổi Điểm Bất Biến (${logs.length})</h4>
            <select onchange="App.setAuditEntityFilter(this.value)" class="px-3 py-1.5 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-800 outline-none">
              ${entityOptions}
            </select>
          </div>
          <div class="space-y-2">
            ${logsHtml}
          </div>
        </div>
      `;
    } catch (err) {
      log.logError(err, { details: { view: "audit-modal" } });
      try {
        const bodyEl = document.getElementById("modal-audit-body");
        if (bodyEl && app?.state?.auditModalOpen) {
          bodyEl.innerHTML = `<div class="rounded-2xl bg-rose-50 border border-rose-200 p-4 text-xs font-bold text-rose-800">Không thể hiển thị Audit Log lúc này.</div>`;
        }
      } catch (_) {}
    }
  }
};
