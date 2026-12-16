/**
 * Giao diện Dashboard giám sát vận hành giải đấu (BTC / Admin — Task P0.1).
 * Mọi lỗi render được cô lập trong try/catch để không bao giờ ảnh hưởng luồng nhập điểm.
 */

import { DataService } from "../../services/data-service.js";
import {
  UNKNOWN_LABEL,
  buildOpsMonitorSnapshot,
  formatRelativeAgeVN
} from "../../services/ops-monitor.js";
import { escapeHtml } from "../../utils/dom.js";
import { createLogger } from "../../utils/logger.js";

const log = createLogger("ops-view");

function formatClockTimeVN(ts) {
  const ms = Number(ts);
  if (!Number.isFinite(ms) || ms <= 0) return UNKNOWN_LABEL;
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatAgeWithClock(ts, now) {
  const ms = Number(ts);
  if (!Number.isFinite(ms) || ms <= 0) return UNKNOWN_LABEL;
  return `${formatRelativeAgeVN(ms, now)} • ${formatClockTimeVN(ms)}`;
}

function formatMsValue(val) {
  if (val === null || val === undefined) return "—";
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return "—";
  return `${Math.round(n * 10) / 10} ms`;
}

function formatDurationVN(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return "0s";
  const sec = Math.round(n / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (min < 60) return remSec > 0 ? `${min}p ${remSec}s` : `${min}p`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return remMin > 0 ? `${hr}g ${remMin}p` : `${hr}g`;
}

const FAILOVER_STATE_META = Object.freeze({
  healthy: {
    label: "Ổn định (Healthy)",
    badgeCls: "bg-emerald-100 text-emerald-900 border-emerald-300",
    dotCls: "bg-emerald-500"
  },
  degraded: {
    label: "Suy giảm (Degraded)",
    badgeCls: "bg-amber-100 text-amber-950 border-amber-300",
    dotCls: "bg-amber-500"
  },
  failover_pending: {
    label: "Chờ chuyển dự phòng (Pending)",
    badgeCls: "bg-orange-100 text-orange-950 border-orange-300",
    dotCls: "bg-orange-500 animate-pulse"
  },
  failed_over: {
    label: "Đã chuyển dự phòng (Failed Over)",
    badgeCls: "bg-rose-100 text-rose-900 border-rose-300",
    dotCls: "bg-rose-500 animate-pulse"
  },
  recovering: {
    label: "Đang hồi phục (Recovering)",
    badgeCls: "bg-sky-100 text-sky-900 border-sky-300",
    dotCls: "bg-sky-500 animate-pulse"
  }
});

function getFailoverStateMeta(status) {
  const key = String(status || "").trim().toLowerCase();
  return (
    FAILOVER_STATE_META[key] || {
      label: "Chưa xác định",
      badgeCls: "bg-slate-100 text-slate-700 border-slate-300",
      dotCls: "bg-slate-400"
    }
  );
}

function renderStatusBadge(row) {
  if (row.onlineStatus === "online") {
    const devSuffix = row.deviceCount > 1 ? ` (${row.deviceCount} máy)` : "";
    return `<span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 border border-emerald-300 text-[11px] font-extrabold"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500 live-dot"></span><span>Online${escapeHtml(devSuffix)}</span></span>`;
  }
  if (row.onlineStatus === "stale") {
    return `<span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-amber-100 text-amber-950 border border-amber-300 text-[11px] font-extrabold"><span class="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse"></span><span>Chậm nhịp</span></span>`;
  }
  if (row.onlineStatus === "offline") {
    return `<span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-slate-200 text-slate-800 border border-slate-300 text-[11px] font-bold"><span class="w-1.5 h-1.5 rounded-full bg-slate-500"></span><span>${escapeHtml(row.onlineLabel)}</span></span>`;
  }
  return `<span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 text-[11px] font-bold">${escapeHtml(UNKNOWN_LABEL)}</span>`;
}

function renderLockBadge(lockState) {
  if (!lockState || lockState.reason === "unknown") {
    return `<span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[11px] font-bold">${escapeHtml(UNKNOWN_LABEL)}</span>`;
  }
  if (lockState.isLocked) {
    return `<span class="px-2 py-0.5 rounded-md bg-rose-100 text-rose-900 border border-rose-200 text-[11px] font-extrabold">🔒 Đã khóa</span>`;
  }
  if (lockState.reason === "grace_period") {
    const sec = Math.ceil((Number(lockState.remainingMs) || 0) / 1000);
    return `<span class="px-2 py-0.5 rounded-md bg-amber-100 text-amber-950 border border-amber-300 text-[11px] font-extrabold">⏳ Tự khóa ${sec}s</span>`;
  }
  if (lockState.reason === "admin_unlocked") {
    return `<span class="px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-900 border border-indigo-200 text-[11px] font-extrabold">🔓 Mở ngoại lệ</span>`;
  }
  return `<span class="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-bold">Đang mở</span>`;
}

function filterCaddieRows(rows, filterKey) {
  if (filterKey === "online") {
    return rows.filter((r) => r.onlineStatus === "online" || r.onlineStatus === "stale");
  }
  if (filterKey === "offline") {
    return rows.filter((r) => r.onlineStatus === "offline");
  }
  if (filterKey === "incomplete") {
    return rows.filter((r) => !r.unassigned && r.isIncomplete);
  }
  if (filterKey === "issues") {
    return rows.filter(
      (r) =>
        (r.pendingQueueCount || 0) > 0 ||
        (r.rejectedCount || 0) > 0 ||
        r.onlineStatus === "stale" ||
        r.hasPartialHoleGap ||
        r.lockState?.reason === "grace_period"
    );
  }
  return rows;
}

export const adminOpsMixin = {
  _updateOpsHeaderBadge(snapshot) {
    const badge = document.getElementById("btn-admin-ops-badge");
    if (!badge) return;

    if (!snapshot || !snapshot.hasTournament) {
      badge.classList.add("hidden");
      return;
    }

    const alertCount = Number(snapshot.alertsCount) || 0;
    const onlineCaddies = snapshot.presence?.onlineCaddieCount;

    if (alertCount > 0) {
      badge.classList.remove("hidden");
      badge.className =
        "px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums bg-amber-400 text-slate-950";
      badge.textContent = `${alertCount} cảnh báo`;
      return;
    }

    if (typeof onlineCaddies === "number") {
      badge.classList.remove("hidden");
      badge.className =
        "px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums bg-emerald-400 text-slate-950";
      badge.textContent = `${onlineCaddies} online`;
      return;
    }

    badge.classList.add("hidden");
  },

  renderOpsDashboard(app) {
    try {
      const monitorInput =
        typeof DataService.getOpsMonitorInput === "function" ? DataService.getOpsMonitorInput() : {};
      const snapshot = buildOpsMonitorSnapshot({
        tournament: app?.state?.tournament || null,
        evaluation: app?.state?.evaluation || null,
        ...monitorInput
      });

      this._updateOpsHeaderBadge(snapshot);

      if (!app?.state?.opsDashboardOpen) return;

      const subtitleEl = document.getElementById("ops-modal-subtitle");
      const bodyEl = document.getElementById("modal-ops-body");
      if (!bodyEl) return;

      if (subtitleEl) {
        subtitleEl.textContent = `${snapshot.tournamentName} • Cập nhật bảng lúc ${formatClockTimeVN(snapshot.generatedAt)}`;
      }

      const activeFilter = app.state.opsDashboardFilter || "all";
      const { connection, failover, failoverMachine, performance, presence, progress, queue, rejected, locks } = snapshot;
      const now = snapshot.generatedAt;
      const perf = performance || {};
      const fm = failoverMachine || {};
      const fmMeta = getFailoverStateMeta(fm.status);
      const cooldownRemSec =
        fm.inCooldown && Number(fm.cooldownUntil) > now
          ? Math.ceil((Number(fm.cooldownUntil) - now) / 1000)
          : 0;
      const fmHistory = Array.isArray(fm.history) ? fm.history.slice(0, 4) : [];
      const dimEntries = Object.values(perf.byDimension || {});
      const lastDryRun = app?.state?.lastDryRunParity || null;

      const dimensionRowsHtml =
        dimEntries.length === 0
          ? `<div class="text-[11px] text-slate-500">Chưa có mẫu phân chiều trong phiên hiện tại.</div>`
          : `<div class="overflow-x-auto">
              <table class="w-full text-left text-[11px] border-collapse">
                <thead>
                  <tr class="border-b border-slate-200 text-[10px] font-black uppercase text-slate-500">
                    <th class="py-1.5 pr-2">Engine • Transport • View • Visibility</th>
                    <th class="py-1.5 px-2 text-right">Số lần</th>
                    <th class="py-1.5 px-2 text-right">p50 / p95</th>
                    <th class="py-1.5 pl-2 text-right">Lỗi</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  ${dimEntries
                    .slice(0, 8)
                    .map(
                      (d) => `
                        <tr>
                          <td class="py-1.5 pr-2 font-mono text-[10.5px] font-bold text-slate-800">${escapeHtml(d.engine)} • ${escapeHtml(d.transport)} • ${escapeHtml(d.view)} • ${escapeHtml(d.visibility)}</td>
                          <td class="py-1.5 px-2 text-right font-bold tabular-nums text-slate-900">${escapeHtml(String(d.count || 0))}</td>
                          <td class="py-1.5 px-2 text-right font-mono tabular-nums text-slate-700">${escapeHtml(formatMsValue(d.p50Ms))} / ${escapeHtml(formatMsValue(d.p95Ms))}</td>
                          <td class="py-1.5 pl-2 text-right font-extrabold tabular-nums ${(d.errorCount || 0) > 0 ? "text-rose-700" : "text-slate-400"}">${escapeHtml(String(d.errorCount || 0))}</td>
                        </tr>
                      `
                    )
                    .join("")}
                </tbody>
              </table>
            </div>`;

      const failoverHistoryHtml =
        fmHistory.length === 0
          ? `<div class="text-[11px] text-slate-500">Chưa ghi nhận chuyển trạng thái failover nào trong phiên.</div>`
          : `<div class="space-y-1">
              ${fmHistory
                .map((h) => {
                  const fromTxt = h.from || "—";
                  const toTxt = h.to || "—";
                  const reasonTxt = h.reason || h.error || UNKNOWN_LABEL;
                  return `<div class="rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-1.5 text-[11px] flex flex-wrap items-center justify-between gap-2">
                    <span class="font-mono font-bold text-slate-800">${escapeHtml(String(fromTxt))} → ${escapeHtml(String(toTxt))}</span>
                    <span class="text-slate-600 flex-1 min-w-0 truncate">${escapeHtml(String(reasonTxt))}</span>
                    <span class="text-[10px] font-bold text-slate-400 tabular-nums shrink-0">${escapeHtml(formatClockTimeVN(h.at))}</span>
                  </div>`;
                })
                .join("")}
            </div>`;

      const dryRunResultHtml = lastDryRun
        ? `<div class="rounded-xl border px-3 py-2 text-[11px] ${
            lastDryRun.match
              ? "bg-emerald-50 border-emerald-200 text-emerald-950"
              : "bg-amber-50 border-amber-300 text-amber-950"
          }">
            <div class="font-extrabold">${lastDryRun.match ? "✅ Dry-run Parity khớp 100%" : "⚠️ Dry-run Parity phát hiện sai khác / lỗi đọc"}</div>
            <div class="mt-0.5">${escapeHtml(String(lastDryRun.summary || ""))}</div>
            <div class="mt-0.5 font-mono text-[10px] opacity-85">
              Chính (${escapeHtml(String(lastDryRun.primaryEngine || "").toUpperCase())}): #${escapeHtml(String(lastDryRun.primaryChecksum || "—"))} • Dự phòng (${escapeHtml(String(lastDryRun.standbyEngine || "").toUpperCase())}): #${escapeHtml(String(lastDryRun.standbyChecksum || "—"))} • Lệch điểm: ${escapeHtml(String(lastDryRun.scoreLag ?? 0))}
            </div>
          </div>`
        : "";

      const onlineCaddieText =
        presence.onlineCaddieCount === null ? UNKNOWN_LABEL : String(presence.onlineCaddieCount);
      const offlineCaddieText =
        presence.offlineCaddieCount === null ? UNKNOWN_LABEL : String(presence.offlineCaddieCount);
      const onlineAdminText =
        presence.onlineAdminCount === null ? UNKNOWN_LABEL : String(presence.onlineAdminCount);

      const pendingTotalText =
        queue.totalPendingCount === null
          ? UNKNOWN_LABEL
          : queue.remoteUnknown && queue.localPendingCount > 0
            ? `${queue.localPendingCount} (máy này)`
            : String(queue.totalPendingCount);

      const rejectedTotalText =
        rejected.totalRejectedCount === null
          ? UNKNOWN_LABEL
          : rejected.remoteUnknown && rejected.localRejectedCount > 0
            ? `${rejected.localRejectedCount} (máy này)`
            : String(rejected.totalRejectedCount);

      const lastDataText = formatAgeWithClock(connection.lastDataUpdatedAt, now);
      const lastSyncText = formatAgeWithClock(connection.lastSyncAt, now);
      const lastPresenceText = formatAgeWithClock(connection.lastPresenceAt, now);

      // Alert banners
      const alertBanners = [];
      if (failover.severity === "critical") {
        alertBanners.push(`
          <div class="rounded-2xl bg-rose-50 border-2 border-rose-300 p-3.5 text-xs text-rose-950">
            <div class="font-black uppercase text-rose-800">🚨 ${escapeHtml(failover.statusLabel)}</div>
            <div class="mt-1 font-semibold">Lỗi: ${escapeHtml(failover.error || UNKNOWN_LABEL)}</div>
          </div>
        `);
      } else if (failover.severity === "warning") {
        alertBanners.push(`
          <div class="rounded-2xl bg-amber-50 border-2 border-amber-300 p-3.5 text-xs text-amber-950">
            <div class="font-black uppercase text-amber-900">⚡ ${escapeHtml(failover.statusLabel)}</div>
            <div class="mt-1">Lý do: ${escapeHtml(failover.reason || UNKNOWN_LABEL)} • Lúc ${escapeHtml(formatClockTimeVN(failover.at))}</div>
          </div>
        `);
      }

      locks.warnings.forEach((w) => {
        const isCrit = w.level === "critical";
        alertBanners.push(`
          <div class="rounded-2xl ${isCrit ? "bg-rose-50 border-2 border-rose-300 text-rose-950" : "bg-amber-50 border border-amber-300 text-amber-950"} p-3 text-xs">
            <div class="font-black">${isCrit ? "🔒" : "⚠️"} ${escapeHtml(w.title)}</div>
            <div class="mt-0.5 opacity-90">${escapeHtml(w.detail)}</div>
          </div>
        `);
      });

      const alertsHtml = alertBanners.length > 0 ? `<div class="space-y-2">${alertBanners.join("")}</div>` : "";

      // Filter counts & filtered rows
      const allRows = presence.caddieRows || [];
      const countAll = allRows.length;
      const countOnline = filterCaddieRows(allRows, "online").length;
      const countOffline = filterCaddieRows(allRows, "offline").length;
      const countIncomplete = filterCaddieRows(allRows, "incomplete").length;
      const countIssues = filterCaddieRows(allRows, "issues").length;
      const filteredRows = filterCaddieRows(allRows, activeFilter);

      const filterButtons = [
        { id: "all", label: `Tất cả (${countAll})` },
        { id: "online", label: `Online (${countOnline})` },
        { id: "offline", label: `Offline (${countOffline})` },
        { id: "incomplete", label: `Chưa đủ hố (${countIncomplete})` },
        { id: "issues", label: `Có queue / lỗi (${countIssues})` }
      ];

      const filterTabsHtml = filterButtons
        .map((btn) => {
          const isActive = activeFilter === btn.id;
          return `<button type="button" onclick="App.setOpsDashboardFilter('${btn.id}')" class="px-2.5 py-1.5 rounded-lg text-xs font-extrabold transition ${
            isActive
              ? "bg-slate-900 text-white shadow-xs"
              : "bg-white text-slate-700 border border-slate-200 hover:bg-slate-100"
          }">${escapeHtml(btn.label)}</button>`;
        })
        .join("");

      const rowsHtml =
        filteredRows.length === 0
          ? `<div class="rounded-2xl bg-white border border-dashed border-slate-300 p-6 text-center text-xs font-semibold text-slate-500">Không có ${escapeHtml(snapshot.unitLabel)} nào khớp bộ lọc hiện tại.</div>`
          : filteredRows
              .map((row) => {
                const pendingText =
                  row.pendingQueueCount === null
                    ? UNKNOWN_LABEL
                    : row.pendingQueueCount > 0
                      ? `${row.pendingQueueCount} chờ gửi${
                          row.localPendingHoles?.length
                            ? ` (H${row.localPendingHoles.join(", H")})`
                            : ""
                        }`
                      : "0";
                const rejectedText =
                  row.rejectedCount === null ? UNKNOWN_LABEL : String(row.rejectedCount);
                const viewNote =
                  row.activeView && row.activeView !== "caddie"
                    ? `Đang ở màn hình ${row.activeView}`
                    : "";

                return `
                  <div class="rounded-2xl bg-white border ${
                    (row.rejectedCount || 0) > 0
                      ? "border-rose-300"
                      : (row.pendingQueueCount || 0) > 0 || row.onlineStatus === "stale"
                        ? "border-amber-300"
                        : "border-slate-200"
                  } p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div class="min-w-0 space-y-1">
                      <div class="flex items-center gap-2 flex-wrap">
                        <span class="text-sm font-black text-slate-900">${escapeHtml(row.label)}</span>
                        ${renderStatusBadge(row)}
                        ${renderLockBadge(row.lockState)}
                        ${
                          row.hasPartialHoleGap
                            ? `<span class="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-900 text-[10px] font-extrabold">Thiếu điểm vài golfer</span>`
                            : ""
                        }
                      </div>
                      <div class="text-xs text-slate-500 font-medium flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span>${escapeHtml(row.subLabel)}</span>
                        <span>•</span>
                        <span class="font-bold text-slate-700">${escapeHtml(row.progressLabel)}</span>
                        ${viewNote ? `<span>•</span><span class="text-amber-700 font-semibold">${escapeHtml(viewNote)}</span>` : ""}
                      </div>
                    </div>

                    <div class="grid grid-cols-2 sm:flex sm:items-center gap-2 sm:gap-3 text-[11px] shrink-0">
                      <div class="rounded-xl bg-slate-50 border border-slate-200 px-2.5 py-1.5">
                        <div class="text-slate-400 font-bold uppercase text-[9.5px]">Heartbeat / Sync</div>
                        <div class="font-bold text-slate-800 tabular-nums">${escapeHtml(formatRelativeAgeVN(row.lastHeartbeatAt, now))}</div>
                        <div class="text-[10px] text-slate-500 tabular-nums">Sync: ${escapeHtml(formatRelativeAgeVN(row.lastSyncAt, now))}</div>
                      </div>

                      <div class="rounded-xl bg-slate-50 border border-slate-200 px-2.5 py-1.5">
                        <div class="text-slate-400 font-bold uppercase text-[9.5px]">Queue / Reject</div>
                        <div class="font-extrabold tabular-nums ${
                          (row.pendingQueueCount || 0) > 0 ? "text-amber-700" : "text-slate-800"
                        }">Pending: ${escapeHtml(pendingText)}</div>
                        <div class="font-extrabold tabular-nums ${
                          (row.rejectedCount || 0) > 0 ? "text-rose-700" : "text-slate-500"
                        }">Reject: ${escapeHtml(rejectedText)}</div>
                      </div>
                    </div>
                  </div>
                `;
              })
              .join("");

      const pendingEntitiesHtml =
        queue.entitiesWithPending.length === 0
          ? `<div class="text-xs text-slate-500">${
              queue.remoteUnknown
                ? "Không thể đọc queue từ thiết bị Caddie khác khi RTDB presence chưa sẵn sàng."
                : "Không có Flight/Trận nào đang tồn đọng queue offline."
            }</div>`
          : `<div class="flex flex-wrap gap-1.5">${queue.entitiesWithPending
              .map(
                (r) =>
                  `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-100 text-amber-950 border border-amber-300 text-xs font-extrabold">${escapeHtml(r.label)}: ${escapeHtml(String(r.pendingQueueCount))}</span>`
              )
              .join("")}</div>`;

      const rejectedDetailsHtml =
        rejected.recentLocalItems.length === 0
          ? `<div class="text-xs text-slate-500">Không có mutation bị reject trên máy hiện tại.</div>`
          : `<div class="space-y-1.5">
              ${rejected.recentLocalItems
                .map(
                  (item) => `
                  <div class="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-950 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span class="font-black">${escapeHtml(item.entityId || UNKNOWN_LABEL)}${item.holeNumber !== null ? ` • Hố ${escapeHtml(String(item.holeNumber))}` : ""}</span>
                      <span class="ml-1.5 px-1.5 py-0.5 rounded bg-rose-200 text-rose-900 font-mono text-[10px] font-bold">${escapeHtml(item.errorCode)}</span>
                      <div class="text-[11px] text-rose-800 mt-0.5">${escapeHtml(item.errorMessage)}</div>
                    </div>
                    <span class="text-[10px] font-bold text-rose-700 tabular-nums">${escapeHtml(formatAgeWithClock(item.rejectedAt, now))}</span>
                  </div>
                `
                )
                .join("")}
            </div>`;

      const incompleteSummaryHtml =
        progress.incompleteEntities.length === 0
          ? `<span class="text-emerald-700 font-bold">Tất cả ${progress.totalEntities} ${escapeHtml(snapshot.unitLabel)} đã hoàn thành đủ hố.</span>`
          : `<div class="flex flex-wrap gap-1.5">${progress.incompleteEntities
              .slice(0, 18)
              .map(
                (e) =>
                  `<span class="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-[11px] font-bold text-slate-800">${escapeHtml(e.label)} (${escapeHtml(e.progressLabel)})</span>`
              )
              .join("")}${
              progress.incompleteEntities.length > 18
                ? `<span class="text-[11px] font-bold text-slate-500">+${progress.incompleteEntities.length - 18} mục khác</span>`
                : ""
            }</div>`;

      bodyEl.innerHTML = `
        ${alertsHtml}

        <!-- 6 KPI Summary Cards -->
        <div class="grid grid-cols-2 lg:grid-cols-6 gap-2.5">
          <div class="rounded-2xl bg-white border border-slate-200 p-3">
            <div class="text-[10px] font-black uppercase text-slate-500">Caddie Online</div>
            <div class="text-xl font-black text-emerald-700 tabular-nums mt-1">${escapeHtml(onlineCaddieText)}</div>
            <div class="text-[11px] text-slate-500 mt-0.5">Offline: <strong>${escapeHtml(offlineCaddieText)}</strong> • Admin: <strong>${escapeHtml(onlineAdminText)}</strong></div>
          </div>

          <div class="rounded-2xl bg-white border border-slate-200 p-3">
            <div class="text-[10px] font-black uppercase text-slate-500">Chưa Đủ Hố</div>
            <div class="text-xl font-black text-slate-900 tabular-nums mt-1">${progress.incompleteCount}/${progress.totalEntities}</div>
            <div class="text-[11px] text-slate-500 mt-0.5">Đang chơi: <strong>${progress.inProgressCount}</strong> • Chưa đấu: <strong>${progress.notStartedCount}</strong></div>
          </div>

          <div class="rounded-2xl bg-white border ${(queue.totalPendingCount || 0) > 0 ? "border-amber-300 bg-amber-50/40" : "border-slate-200"} p-3">
            <div class="text-[10px] font-black uppercase text-slate-500">Queue Pending</div>
            <div class="text-xl font-black ${(queue.totalPendingCount || 0) > 0 ? "text-amber-700" : "text-slate-900"} tabular-nums mt-1">${escapeHtml(pendingTotalText)}</div>
            <div class="text-[11px] text-slate-500 mt-0.5">${
              queue.remoteUnknown ? "Thiết bị khác: Chưa xác định" : `Máy này: ${queue.localPendingCount}`
            }</div>
          </div>

          <div class="rounded-2xl bg-white border ${(rejected.totalRejectedCount || 0) > 0 ? "border-rose-300 bg-rose-50/40" : "border-slate-200"} p-3">
            <div class="text-[10px] font-black uppercase text-slate-500">Mutation Reject</div>
            <div class="text-xl font-black ${(rejected.totalRejectedCount || 0) > 0 ? "text-rose-700" : "text-slate-900"} tabular-nums mt-1">${escapeHtml(rejectedTotalText)}</div>
            <div class="text-[11px] text-slate-500 mt-0.5">${
              rejected.remoteUnknown ? "Thiết bị khác: Chưa xác định" : `Máy này: ${rejected.localRejectedCount}`
            }</div>
          </div>

          <div class="rounded-2xl bg-white border border-slate-200 p-3">
            <div class="text-[10px] font-black uppercase text-slate-500">Engine &amp; Kết Nối</div>
            <div class="text-sm font-black text-slate-900 mt-1 truncate">${escapeHtml(connection.engineLabel)}</div>
            <div class="text-[11px] font-bold ${connection.connected === false ? "text-rose-700" : "text-emerald-700"} mt-0.5">${escapeHtml(connection.connectedLabel)} • ${escapeHtml(connection.transportLabel)}</div>
          </div>

          <div class="rounded-2xl bg-white border border-slate-200 p-3">
            <div class="text-[10px] font-black uppercase text-slate-500">Cập Nhật &amp; Failover</div>
            <div class="text-xs font-black text-slate-900 mt-1 tabular-nums">${escapeHtml(lastDataText)}</div>
            <div class="text-[11px] ${failover.severity !== "none" ? "text-amber-800 font-bold" : "text-slate-500"} mt-0.5 truncate">${escapeHtml(failover.active ? "Đã failover" : failover.attempted ? "Failover lỗi" : "Không failover")}</div>
          </div>
        </div>

        <!-- 2-Column System Health & Scoring Lock Panel -->
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
          <div class="rounded-2xl bg-white border border-slate-200 p-4 space-y-2.5">
            <div class="flex items-center justify-between gap-2">
              <h4 class="text-xs font-black uppercase tracking-wide text-slate-800">⚡ Trạng Thái Đồng Bộ &amp; Failover</h4>
              <button type="button" onclick="App.openEngineModal()" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-extrabold text-slate-800">Chuyển đổi DB</button>
            </div>
            <div class="grid grid-cols-2 gap-2 text-xs">
              <div class="rounded-xl bg-slate-50 p-2.5">
                <div class="text-[10px] font-bold text-slate-400 uppercase">Engine / Layout</div>
                <div class="font-extrabold text-slate-900 mt-0.5">${escapeHtml(connection.engineLabel)} • ${escapeHtml(connection.storageLayoutLabel)}</div>
              </div>
              <div class="rounded-xl bg-slate-50 p-2.5">
                <div class="text-[10px] font-bold text-slate-400 uppercase">WebSocket RTDB (Đỉnh)</div>
                <div class="font-extrabold text-slate-900 mt-0.5 tabular-nums">${
                  presence.wsConnections === null
                    ? UNKNOWN_LABEL
                    : `${presence.wsConnections}/100 (Đỉnh ${presence.peakWsConnections ?? presence.wsConnections})`
                }</div>
                ${
                  (presence.restCaddieCount || 0) > 0
                    ? `<div class="text-[10px] text-emerald-700 font-bold tabular-nums">Caddie REST (0 WS): ${presence.restCaddieCount}</div>`
                    : ""
                }
              </div>
              <div class="rounded-xl bg-slate-50 p-2.5">
                <div class="text-[10px] font-bold text-slate-400 uppercase">Dữ liệu giải cập nhật cuối</div>
                <div class="font-bold text-slate-800 mt-0.5 tabular-nums">${escapeHtml(lastDataText)}</div>
              </div>
              <div class="rounded-xl bg-slate-50 p-2.5">
                <div class="text-[10px] font-bold text-slate-400 uppercase">Heartbeat / Sync gần nhất</div>
                <div class="font-bold text-slate-800 mt-0.5 tabular-nums">${escapeHtml(lastPresenceText)}</div>
                <div class="text-[10px] text-slate-500 tabular-nums">Sync: ${escapeHtml(lastSyncText)}</div>
              </div>
            </div>
            <div class="text-xs text-slate-600">
              <strong>Failover:</strong> ${escapeHtml(failover.statusLabel)}
              ${connection.lastError ? `<div class="mt-1 text-rose-700 font-semibold">Lỗi gần nhất: ${escapeHtml(connection.lastError)}</div>` : ""}
            </div>
          </div>

          <div class="rounded-2xl bg-white border border-slate-200 p-4 space-y-2.5">
            <div class="flex items-center justify-between gap-2">
              <h4 class="text-xs font-black uppercase tracking-wide text-slate-800">🔒 Cảnh Báo Khóa Điểm &amp; Auto-Lock</h4>
              <button type="button" onclick="App.toggleGlobalScoringLock()" class="px-2.5 py-1 rounded-lg ${
                locks.globalScoringLocked ? "bg-amber-400 text-slate-950" : "bg-rose-600 text-white"
              } text-[11px] font-extrabold">${
                locks.globalScoringLocked ? "🔓 Mở khóa giải" : "🔒 Khóa toàn giải"
              }</button>
            </div>
            <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center text-xs">
              <div class="rounded-xl bg-slate-50 p-2">
                <div class="text-[10px] font-bold text-slate-400 uppercase">Đã khóa</div>
                <div class="font-black text-rose-700 tabular-nums text-base">${locks.lockedCount}</div>
              </div>
              <div class="rounded-xl bg-slate-50 p-2">
                <div class="text-[10px] font-bold text-slate-400 uppercase">Đếm ngược</div>
                <div class="font-black text-amber-700 tabular-nums text-base">${locks.gracePeriodCount}</div>
              </div>
              <div class="rounded-xl bg-slate-50 p-2">
                <div class="text-[10px] font-bold text-slate-400 uppercase">Mở ngoại lệ</div>
                <div class="font-black text-indigo-700 tabular-nums text-base">${locks.adminOverrideCount}</div>
              </div>
              <div class="rounded-xl bg-slate-50 p-2">
                <div class="text-[10px] font-bold text-slate-400 uppercase">Auto-lock</div>
                <div class="font-black text-slate-900 text-xs mt-1">${
                  locks.autoLockEnabled === null
                    ? UNKNOWN_LABEL
                    : locks.autoLockEnabled
                      ? `${locks.autoLockDelaySeconds}s`
                      : "Đang TẮT"
                }</div>
              </div>
            </div>
            <div class="text-xs text-slate-600">
              ${
                locks.warnings.length === 0
                  ? `<span class="text-emerald-700 font-bold">Không có cảnh báo khóa điểm bất thường.</span>`
                  : locks.warnings.map((w) => `<div>• <strong>${escapeHtml(w.title)}:</strong> ${escapeHtml(w.detail)}</div>`).join("")
              }
            </div>
          </div>
        </div>

        <!-- P1.2 Performance Telemetry & P1.11 Failover State Machine -->
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
          <div class="rounded-2xl bg-white border border-slate-200 p-4 space-y-3">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <h4 class="text-xs font-black uppercase tracking-wide text-slate-800">📈 Hiệu năng Realtime &amp; Render (P1.2)</h4>
              <span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200 tabular-nums">
                Freshness: ${escapeHtml(formatMsValue(perf.leaderboardFreshnessMs))}
              </span>
            </div>

            <div class="grid grid-cols-2 gap-2 text-xs">
              <div class="rounded-xl bg-slate-50 border border-slate-200 p-2.5">
                <div class="text-[10px] font-bold text-slate-400 uppercase">Fetch Latency (p50 / p95)</div>
                <div class="font-mono font-black text-slate-900 mt-0.5 tabular-nums">${escapeHtml(formatMsValue(perf.fetchLatencyMs?.p50))} / ${escapeHtml(formatMsValue(perf.fetchLatencyMs?.p95))}</div>
                <div class="text-[10px] text-slate-500 mt-0.5 tabular-nums">Edge HIT/MISS/BYPASS: <strong>${escapeHtml(String(perf.edgeHitCount || 0))} / ${escapeHtml(String(perf.edgeMissCount || 0))} / ${escapeHtml(String(perf.edgeBypassCount || 0))}</strong> • Fallback: <strong>${escapeHtml(String(perf.fallbackCount || 0))}</strong></div>
              </div>

              <div class="rounded-xl bg-slate-50 border border-slate-200 p-2.5">
                <div class="text-[10px] font-bold text-slate-400 uppercase">Kênh SSE &amp; Sự Kiện</div>
                <div class="font-extrabold text-slate-900 mt-0.5 tabular-nums">Reconnects: ${escapeHtml(String(perf.sseReconnectCount || 0))} • ${escapeHtml(formatDurationVN(perf.sseConnectedDurationMs))}</div>
                <div class="text-[10px] text-slate-500 mt-0.5 tabular-nums">Last Event: ${escapeHtml(formatClockTimeVN(perf.lastEventAt))}</div>
              </div>

              <div class="rounded-xl bg-slate-50 border border-slate-200 p-2.5">
                <div class="text-[10px] font-bold text-slate-400 uppercase">Render (Incremental / Full)</div>
                <div class="font-extrabold text-slate-900 mt-0.5 tabular-nums">${escapeHtml(String(perf.incrementalRenderCount || 0))} / ${escapeHtml(String(perf.fullRenderCount || 0))}</div>
                <div class="text-[10px] text-slate-500 mt-0.5 font-mono tabular-nums">p50 / p95: ${escapeHtml(formatMsValue(perf.renderDurationMs?.p50))} / ${escapeHtml(formatMsValue(perf.renderDurationMs?.p95))}</div>
              </div>

              <div class="rounded-xl bg-slate-50 border border-slate-200 p-2.5">
                <div class="text-[10px] font-bold text-slate-400 uppercase">Offline Queue Telemetry</div>
                <div class="font-extrabold text-slate-900 mt-0.5 tabular-nums">Tuổi lâu nhất: ${escapeHtml(formatDurationVN(perf.offlineQueueOldestAgeMs))}</div>
                <div class="text-[10px] text-slate-500 mt-0.5 tabular-nums">Retry: <strong>${escapeHtml(String(perf.offlineQueueRetryCount || 0))}</strong> • Kế tiếp: ${escapeHtml(formatClockTimeVN(perf.offlineQueueNextRetryAt))}</div>
              </div>
            </div>

            <div class="pt-2 border-t border-slate-100 space-y-1.5">
              <div class="text-[10px] font-black uppercase text-slate-500">Phân rã theo chiều vận hành</div>
              ${dimensionRowsHtml}
            </div>
          </div>

          <div class="rounded-2xl bg-white border border-slate-200 p-4 space-y-3">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <h4 class="text-xs font-black uppercase tracking-wide text-slate-800">🛡️ Trạng thái Failover State Machine (P1.11)</h4>
              <span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] font-black ${fmMeta.badgeCls}">
                <span class="w-1.5 h-1.5 rounded-full ${fmMeta.dotCls}"></span>
                <span>${escapeHtml(fmMeta.label)}</span>
              </span>
            </div>

            <div class="grid grid-cols-3 gap-2 text-xs">
              <div class="rounded-xl bg-slate-50 border border-slate-200 p-2.5">
                <div class="text-[10px] font-bold text-slate-400 uppercase">Last Known Good</div>
                <div class="font-mono font-black text-slate-900 mt-0.5 truncate">${fm.lastKnownGoodChecksum ? `#${escapeHtml(String(fm.lastKnownGoodChecksum))}` : "Chưa có"}</div>
                <div class="text-[10px] text-slate-500 mt-0.5 tabular-nums">${escapeHtml(formatClockTimeVN(fm.lastKnownGoodAt))}</div>
              </div>

              <div class="rounded-xl bg-slate-50 border border-slate-200 p-2.5">
                <div class="text-[10px] font-bold text-slate-400 uppercase">Cooldown</div>
                <div class="font-black ${cooldownRemSec > 0 ? "text-amber-700" : "text-slate-900"} mt-0.5 tabular-nums">${cooldownRemSec > 0 ? `${cooldownRemSec}s` : "Sẵn sàng"}</div>
                <div class="text-[10px] text-slate-500 mt-0.5">${fm.inCooldown ? "Chống flapping" : "Không chặn"}</div>
              </div>

              <div class="rounded-xl bg-slate-50 border border-slate-200 p-2.5">
                <div class="text-[10px] font-bold text-slate-400 uppercase">Lỗi / Hồi phục</div>
                <div class="font-black text-slate-900 mt-0.5 tabular-nums">${escapeHtml(String(fm.consecutiveFailures || 0))} lỗi / ${escapeHtml(String(fm.consecutiveRecoverySuccesses || 0))} đạt</div>
                <div class="text-[10px] text-slate-500 mt-0.5">Chuyển: ${escapeHtml(formatClockTimeVN(fm.lastTransitionAt))}</div>
              </div>
            </div>

            ${dryRunResultHtml}

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button type="button" onclick="App.runFailoverDryRunParity()" class="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-900 text-xs font-extrabold transition">
                🔍 Kiểm tra Parity (Dry-run)
              </button>
              <button type="button" onclick="App.syncStandbyBeforeFailback()" class="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold transition">
                🔄 Đồng bộ Standby trước Failback
              </button>
            </div>

            <div class="pt-2 border-t border-slate-100 space-y-1.5">
              <div class="text-[10px] font-black uppercase text-slate-500">Lý do chuyển trạng thái gần nhất</div>
              ${failoverHistoryHtml}
            </div>
          </div>
        </div>

        <!-- Queue Pending, Rejected & Incomplete Flights/Matches -->
        <div class="rounded-2xl bg-white border border-slate-200 p-4 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h4 class="text-xs font-black uppercase tracking-wide text-slate-800">📦 Queue Pending, Mutation Reject &amp; ${escapeHtml(snapshot.unitLabel)} Chưa Đủ Hố</h4>
            ${
              rejected.recentLocalItems.length > 0
                ? `<button type="button" onclick="App.clearLocalRejectedOps()" class="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-800 text-[11px] font-extrabold">Xóa log lỗi máy này</button>`
                : ""
            }
          </div>
          <div class="space-y-1">
            <div class="text-[11px] font-extrabold text-slate-600">Đang có queue pending:</div>
            ${pendingEntitiesHtml}
          </div>
          <div class="space-y-1 pt-2 border-t border-slate-100">
            <div class="text-[11px] font-extrabold text-slate-600">Chưa nhập đủ 18 hố / chưa kết thúc (${progress.incompleteCount}):</div>
            ${incompleteSummaryHtml}
          </div>
          <div class="space-y-1 pt-2 border-t border-slate-100">
            <div class="text-[11px] font-extrabold text-slate-600">Chi tiết mutation bị server từ chối:</div>
            ${rejectedDetailsHtml}
          </div>
        </div>

        <!-- Per-Entity Caddie Operations List -->
        <div class="space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h4 class="text-xs font-black uppercase tracking-wide text-slate-800">📋 Danh Sách Caddie &amp; ${escapeHtml(snapshot.unitLabel)}</h4>
            <div class="flex flex-wrap items-center gap-1.5">
              ${filterTabsHtml}
            </div>
          </div>
          <div class="space-y-2">
            ${rowsHtml}
          </div>
        </div>
      `;
    } catch (err) {
      log.logError(err, { details: { view: "ops-dashboard" } });
      try {
        const bodyEl = document.getElementById("modal-ops-body");
        if (bodyEl && app?.state?.opsDashboardOpen) {
          bodyEl.innerHTML = `<div class="rounded-2xl bg-rose-50 border border-rose-200 p-4 text-xs font-bold text-rose-800">Không thể hiển thị bảng giám sát lúc này. Luồng nhập điểm của Caddie vẫn hoạt động bình thường.</div>`;
        }
      } catch (_) {}
    }
  }
};
