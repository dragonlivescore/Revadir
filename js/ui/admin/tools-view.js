/**
 * Công cụ vận hành Admin: Khóa điểm, Xem trước nhập Excel, Chuyển đổi DB + Bộ đếm RTDB & Sao lưu/Khôi phục.
 */

import {
  MatchPlayEngine,
  DEFAULT_AUTO_LOCK_DELAY_SECONDS,
  resolveAutoLockDelayMs
} from "../../engines/match-play-engine.js";
import {
  StrokePlayEngine,
  isStrokePlayFormat,
  isAutoSys36Hdc
} from "../../engines/stroke-play-engine.js";
import { DataService } from "../../services/data-service.js";
import { getResultStatusMeta, normalizeResultStatus } from "../../services/audit-service.js";
import { escapeHtml, escapeJsStr, isActiveInputInside } from "../../utils/dom.js";
import { formatPoints, formatDivShortLabel } from "./helpers.js";

export const adminToolsMixin = {
  renderScoringLockCard(app, { skipBodyIfFocused = false } = {}) {
    if (!app.state.tournament || !app.state.evaluation) return;
    const isGlobalLocked = Boolean(app.state.tournament.settings.scoringLocked);
    const isStroke = isStrokePlayFormat(app.state.tournament.settings.formatType);
    const list = isStroke ? app.state.evaluation.evaluatedFlights : app.state.evaluation.evaluatedMatches;
    const unitLabel = isStroke ? "Flight" : "trận";
    const now = DataService.nowServer();

    let lockedCount = 0;
    list.forEach((item) => {
      const st = isStroke
        ? StrokePlayEngine.getFlightLockState(item, item.stats, app.state.tournament.settings, now)
        : MatchPlayEngine.getMatchLockState(item, item.stats, app.state.tournament.settings, now);
      if (st.isLocked) lockedCount++;
    });

    const topBtn = document.getElementById("btn-admin-global-lock-top");
    if (topBtn) {
      topBtn.className = isGlobalLocked
        ? "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold border border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100 transition active:scale-95 whitespace-nowrap shrink-0"
        : "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 transition active:scale-95 whitespace-nowrap shrink-0";
      topBtn.title = isGlobalLocked
        ? "Đang khóa sửa điểm toàn giải — bấm để mở khóa"
        : "Đang mở sửa điểm — bấm để khóa sửa điểm toàn giải";
      topBtn.innerHTML = isGlobalLocked
        ? `<span>🔒 Đã khóa</span>`
        : `<span>🔓 Đang mở</span>`;
    }

    const accBadgeLock = document.getElementById("acc-badge-lock");
    if (accBadgeLock) {
      accBadgeLock.className = isGlobalLocked
        ? "px-2 py-0.5 rounded-full text-[10px] font-black bg-rose-600 text-white"
        : `px-2 py-0.5 rounded-full text-[10px] font-black ${lockedCount > 0 ? "bg-amber-100 text-amber-900" : "bg-emerald-100 text-emerald-900"}`;
      accBadgeLock.textContent = isGlobalLocked
        ? "🔒 Khóa toàn giải"
        : lockedCount > 0
          ? `🔒 ${lockedCount}/${list.length} ${unitLabel}`
          : "Đang mở";
    }

    const body = document.getElementById("admin-scoring-lock-body");
    if (!body) return;
    if (skipBodyIfFocused && isActiveInputInside(body)) return;

    const autoDelayMs = resolveAutoLockDelayMs(app.state.tournament.settings);
    const autoLockEnabled = autoDelayMs !== null;
    const autoLockSec = autoLockEnabled ? Math.round(autoDelayMs / 1000) : DEFAULT_AUTO_LOCK_DELAY_SECONDS;
    const autoDescHtml = !autoLockEnabled
      ? `Đang <strong>TẮT tự động khóa</strong> (chỉ khóa khi Caddie hoặc Admin bấm khóa thủ công).`
      : autoLockSec === 0
        ? `Khi Caddie nhập đủ 18 hố (hoặc kết thúc trận), hệ thống <strong>tự động khóa ngay lập tức (0 giây)</strong>.`
        : `Khi Caddie nhập đủ 18 hố (hoặc kết thúc trận), hệ thống đếm ngược <strong>${autoLockSec} giây</strong> kiểm tra lại rồi tự động khóa an toàn.`;

    const resultStatus = normalizeResultStatus(app.state.tournament.settings.resultStatus, "LIVE");
    const statusMeta = getResultStatusMeta(resultStatus);

    body.innerHTML = `
      <div class="space-y-3">
        <div class="flex items-center justify-between gap-2 flex-wrap rounded-xl bg-slate-50 border border-slate-200 p-2.5">
          <div class="text-xs font-bold text-slate-700">
            Trạng thái kết quả: <span class="ml-1 px-2 py-0.5 rounded-full border text-[11px] font-black ${statusMeta.badgeCls}">${escapeHtml(statusMeta.badgeText)}</span>
          </div>
          <button type="button" onclick="App.openAuditModal()" class="text-[11px] font-extrabold text-indigo-700 hover:underline">
            📜 Chốt kết quả &amp; Audit Log →
          </button>
        </div>
        <p class="text-xs text-slate-600 leading-relaxed">
          • Hiện có <strong>${lockedCount}/${list.length} ${unitLabel}</strong> đang ở trạng thái khóa.<br />
          • <strong>Cơ chế tự khóa:</strong> ${autoDescHtml}
        </p>

        <div class="rounded-xl bg-slate-50 border border-slate-200 p-2.5 flex items-center justify-between gap-2 flex-wrap">
          <label class="inline-flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
            <input id="quick-autolock-enabled" type="checkbox" ${autoLockEnabled ? "checked" : ""} class="w-4 h-4 rounded accent-rose-600" />
            <span>Tự khóa sau:</span>
          </label>
          <div class="inline-flex items-center gap-1.5">
            <input id="quick-autolock-seconds" type="number" min="0" max="3600" step="5" value="${autoLockSec}"
              class="w-20 px-2 py-1 rounded-lg border border-slate-300 bg-white text-xs font-mono font-black text-center outline-none focus:border-rose-500" />
            <span class="text-xs font-bold text-slate-600">giây</span>
            <button type="button" onclick="App.saveQuickAutoLockConfig()" class="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-extrabold transition">
              Lưu
            </button>
          </div>
        </div>

        <button type="button" onclick="App.toggleGlobalScoringLock()" class="w-full py-2.5 px-4 rounded-xl text-xs sm:text-sm font-extrabold shadow-sm transition ${
          isGlobalLocked ? "bg-amber-400 hover:bg-amber-500 text-slate-950" : "bg-rose-600 hover:bg-rose-700 text-white"
        }">
          ${isGlobalLocked ? "🔓 Mở Khóa Sửa Điểm Toàn Giải" : `🔒 Khóa Không Cho Sửa Điểm Toàn Giải (Tất Cả ${unitLabel})`}
        </button>
      </div>
    `;
  },

  renderExcelImportPreview(app) {
    const box = document.getElementById("excel-import-preview");
    const pending = app.state.pendingExcelImport;
    if (!box) return;

    if (!pending) {
      box.classList.add("hidden");
      box.innerHTML = "";
      return;
    }

    box.classList.remove("hidden");

    if (!pending.valid) {
      box.innerHTML = `
        <div class="rounded-xl bg-rose-50 border border-rose-200 p-3.5 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-black text-rose-800 uppercase">Lỗi kiểm tra file: ${escapeHtml(pending.fileName)}</span>
            <button type="button" onclick="App.cancelPendingExcelImport()" class="text-xs font-bold text-rose-600 hover:underline">Đóng</button>
          </div>
          <ul class="list-disc pl-4 space-y-1 text-xs text-rose-800 font-medium">
            ${(pending.errors || []).map((err) => `<li>${escapeHtml(err)}</li>`).join("")}
          </ul>
        </div>
      `;
      return;
    }

    const warningsHtml =
      pending.warnings && pending.warnings.length > 0
        ? `<div class="rounded-lg bg-amber-50 border border-amber-200 p-2 text-[11px] text-amber-900 space-y-0.5">${pending.warnings
            .map((w) => `<div>⚠️ ${escapeHtml(w)}</div>`)
            .join("")}</div>`
        : "";

    if (pending.importKind === "stroke_roster") {
      const divisions = StrokePlayEngine.normalizeDivisions(app.state.tournament?.settings?.divisions);
      const divCountsById = new Map(divisions.map((d) => [d.id, { name: d.name, count: 0 }]));
      let sys36NoHdcCount = 0;

      (pending.flights || []).forEach((fl) => {
        const list = fl.previewPlayers || fl.players || [];
        list.forEach((p) => {
          const isBlankHdc = isAutoSys36Hdc(p.hdc, p.useSystem36);
          if (isBlankHdc) {
            sys36NoHdcCount++;
          }

          const hasExplicitDiv = Boolean(p.divisionId) && p.divisionName !== "Sys36";
          if (!isBlankHdc || hasExplicitDiv) {
            let matchedId = null;
            if (p.divisionId && divCountsById.has(p.divisionId)) {
              matchedId = p.divisionId;
            } else if (p.divisionName && p.divisionName !== "Sys36") {
              const found = divisions.find(
                (d) => String(d.name).trim().toLowerCase() === String(p.divisionName).trim().toLowerCase()
              );
              if (found) matchedId = found.id;
            } else if (!isBlankHdc) {
              const resolved = StrokePlayEngine.resolveDivisionForPlayer("", Number(p.hdc) || 0, divisions);
              if (resolved?.division?.id && divCountsById.has(resolved.division.id)) {
                matchedId = resolved.division.id;
              }
            }
            if (matchedId) {
              divCountsById.get(matchedId).count++;
            }
          }
        });
      });

      const divisionBreakdownHtml = Array.from(divCountsById.values())
        .map(
          (item) =>
            `<span class="inline-flex items-center gap-1 text-xs text-slate-700"><strong class="text-slate-900">${escapeHtml(formatDivShortLabel(item.name))}:</strong> <span class="font-bold text-emerald-800 tabular-nums">${item.count} golfer</span></span>`
        )
        .join(`<span class="text-slate-300 mx-1">•</span>`);

      const trs = pending.teamRosterSummary;
      const teamPreviewHtml =
        trs && trs.totalAssigned > 0
          ? `
            <div class="pt-2 border-t border-slate-100 space-y-1.5 text-xs">
              <div class="flex items-center justify-between gap-2">
                <span class="text-[11px] font-black text-emerald-900 uppercase">🏆 Đội hình Giải Đồng Đội</span>
                <span class="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-900 font-extrabold tabular-nums">${trs.totalAssigned} VĐV đã đánh dấu</span>
              </div>
              <div class="space-y-1">
                ${trs.clubs
                  .map((c) => {
                    const exactAll =
                      c.total === trs.targetPerTeam &&
                      trs.divisions.every((code) => (c.byDiv[code] || 0) === trs.targetPerDiv);
                    const divStr = trs.divisions
                      .map((code) => `${code}(${c.byDiv[code] || 0}/${trs.targetPerDiv})`)
                      .join(" • ");
                    return `
                      <div class="flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg border ${
                        exactAll
                          ? "bg-emerald-50 border-emerald-200 text-emerald-950"
                          : "bg-amber-50 border-amber-200 text-amber-950"
                      }">
                        <span class="font-extrabold">${escapeHtml(c.club)}</span>
                        <span class="font-mono text-[11px] font-bold">${escapeHtml(divStr)} ${exactAll ? "✓" : "⚠️"}</span>
                      </div>
                    `;
                  })
                  .join("")}
              </div>
            </div>
          `
          : "";

      box.innerHTML = `
        <div class="rounded-xl bg-emerald-50 border border-emerald-300 p-3.5 space-y-3">
          <div class="text-xs font-black text-emerald-950 uppercase truncate">
            Xem Trước Danh Sách Đấu Gậy: ${escapeHtml(pending.fileName)}
          </div>
          ${warningsHtml}
          <div class="rounded-xl bg-white border border-emerald-200 p-3 space-y-2.5">
            <div class="grid grid-cols-2 gap-2">
              <div class="rounded-lg bg-emerald-50/70 border border-emerald-200/80 px-3 py-2">
                <div class="text-[10px] font-bold uppercase text-emerald-800">Tổng số Flight</div>
                <div class="text-base font-black text-emerald-950 tabular-nums">${pending.totalFlights} Flight</div>
              </div>
              <div class="rounded-lg bg-emerald-50/70 border border-emerald-200/80 px-3 py-2">
                <div class="text-[10px] font-bold uppercase text-emerald-800">Tổng số Golfer</div>
                <div class="text-base font-black text-emerald-950 tabular-nums">${pending.totalGolfers} Golfer</div>
              </div>
            </div>

            <div class="pt-2 border-t border-slate-100 space-y-1.5 text-xs">
              <div class="text-[11px] font-bold text-slate-500 uppercase">Phân bổ theo Bảng đấu</div>
              <div class="flex flex-wrap items-center gap-y-1 leading-relaxed">
                ${divisionBreakdownHtml}
              </div>
            </div>

            <div class="pt-2 border-t border-slate-100 flex items-center justify-between gap-2 text-xs">
              <span class="font-bold text-slate-700">Chưa có HDC (System 36):</span>
              <span class="px-2 py-0.5 rounded-md font-extrabold tabular-nums ${
                sys36NoHdcCount > 0
                  ? "bg-amber-100 text-amber-900 border border-amber-300"
                  : "bg-slate-100 text-slate-600"
              }">${sys36NoHdcCount} golfer</span>
            </div>
            ${teamPreviewHtml}
          </div>

          <div class="space-y-1.5">
            <button type="button" onclick="App.applyPendingExcelImport('replace')" class="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-extrabold shadow-sm transition">
              ✅ Xác Nhận Nạp Lên Server (Thay Danh Sách Flight)
            </button>
            ${
              (app.state.tournament?.flights?.length || 0) > 0
                ? `<button type="button" onclick="App.applyPendingExcelImport('append')" class="w-full py-2 rounded-xl bg-white hover:bg-emerald-100 border border-emerald-400 text-emerald-900 text-xs font-extrabold transition">➕ Nối Thêm Vào Danh Sách Đang Có (Giữ Nguyên Điểm Nhóm Cũ)</button>`
                : ""
            }
            <button type="button" onclick="App.cancelPendingExcelImport()" class="w-full py-1.5 text-xs font-bold text-slate-600 hover:text-slate-900">Hủy bỏ</button>
          </div>
        </div>
      `;
      return;
    }

    if (pending.importKind === "match_roster") {
      const matchesList = pending.matches || [];
      const count4B = matchesList.filter((m) => m.format === "4B").length;
      const countSM = matchesList.filter((m) => m.format !== "4B").length;

      const dayCounts = new Map();
      matchesList.forEach((m) => {
        const d = Number(m.day) || 1;
        dayCounts.set(d, (dayCounts.get(d) || 0) + 1);
      });
      const sortedDays = Array.from(dayCounts.entries()).sort((a, b) => a[0] - b[0]);
      const showDayBreakdown =
        sortedDays.length > 1 || Boolean(app.state.tournament?.settings?.multiDayMatchPlay);

      const dayBreakdownHtml = showDayBreakdown
        ? `
          <div class="pt-2 border-t border-slate-100 flex items-center justify-between gap-2 flex-wrap text-xs">
            <span class="font-bold text-slate-600">Theo ngày đấu:</span>
            <div class="flex flex-wrap items-center gap-1.5">
              ${sortedDays
                .map(
                  ([d, cnt]) =>
                    `<span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-800 font-extrabold tabular-nums">Ngày ${d}: ${cnt} trận</span>`
                )
                .join("")}
            </div>
          </div>
        `
        : "";

      box.innerHTML = `
        <div class="rounded-xl bg-emerald-50 border border-emerald-300 p-3.5 space-y-3">
          <div class="text-xs font-black text-emerald-950 uppercase truncate">
            Xem Trước Cặp Đấu Đối Kháng: ${escapeHtml(pending.fileName)}
          </div>
          ${warningsHtml}
          <div class="rounded-xl bg-white border border-emerald-200 p-3 space-y-2.5">
            <div class="grid grid-cols-2 gap-2">
              <div class="rounded-lg bg-emerald-50/70 border border-emerald-200/80 px-3 py-2">
                <div class="text-[10px] font-bold uppercase text-emerald-800">Tổng số Trận đấu</div>
                <div class="text-base font-black text-emerald-950 tabular-nums">${pending.totalMatches} trận</div>
              </div>
              <div class="rounded-lg bg-emerald-50/70 border border-emerald-200/80 px-3 py-2">
                <div class="text-[10px] font-bold uppercase text-emerald-800">Tổng số Golfer</div>
                <div class="text-base font-black text-emerald-950 tabular-nums">${pending.totalGolfers} golfer</div>
              </div>
            </div>

            <div class="pt-2 border-t border-slate-100 flex items-center justify-between gap-2 flex-wrap text-xs">
              <span class="font-bold text-slate-600">Phân loại thể thức:</span>
              <div class="flex items-center gap-2 font-extrabold tabular-nums">
                <span class="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-900">4B: ${count4B} trận</span>
                <span class="px-2 py-0.5 rounded-md bg-blue-50 border border-blue-200 text-blue-900">SM: ${countSM} trận</span>
              </div>
            </div>
            ${dayBreakdownHtml}
          </div>

          <div class="space-y-1.5">
            <button type="button" onclick="App.applyPendingExcelImport('replace')" class="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-extrabold shadow-sm transition">
              ✅ Xác Nhận Nạp Lên Server
            </button>
            <button type="button" onclick="App.cancelPendingExcelImport()" class="w-full py-1.5 text-xs font-bold text-slate-600 hover:text-slate-900">Hủy bỏ</button>
          </div>
        </div>
      `;
      return;
    }

    box.innerHTML = `
      <div class="rounded-xl bg-emerald-50 border border-emerald-300 p-3.5 space-y-3">
        <div class="text-xs font-black text-emerald-950 uppercase">Cập nhật Mã PIN hàng loạt (${pending.changes.length} mục • ${pending.changedCount} mã đổi)</div>
        <div class="flex items-center gap-2">
          <button type="button" onclick="App.applyPendingExcelImport('pins')" class="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold">Áp Dụng Mã PIN</button>
          <button type="button" onclick="App.cancelPendingExcelImport()" class="px-4 py-2.5 rounded-xl bg-white border border-slate-300 text-xs font-bold">Hủy</button>
        </div>
      </div>
    `;
  },

  renderPresenceBadge() {
    const pill = document.getElementById("admin-rtdb-presence-pill");
    if (!pill) return;

    if (DataService.engine === "pocketbase" && DataService.isPocketBaseConfigured()) {
      const p = DataService.presenceStats || { sseClients: 0, caddie: 0, admin: 0 };
      const sse = Math.max(0, Number(p.sseClients ?? p.wsTotal) || 0);
      const caddie = Math.max(0, Number(p.caddie) || 0);
      const admin = Math.max(0, Number(p.admin) || 0);
      pill.classList.remove("hidden");
      pill.className =
        "inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold tabular-nums border border-violet-300 bg-violet-50 text-violet-900 transition hover:brightness-95 active:scale-95";
      pill.title = `PocketBase VPS Realtime: ${sse} SSE đang mở (${caddie} Caddie • ${admin} Admin). Khán giả xem qua Cloudflare Edge Cache (0 SSE).`;
      pill.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-violet-500 live-dot"></span><span>${sse} SSE • PB</span>`;
      return;
    }

    if (DataService.mode !== "firebase" || !DataService.isRtdbConfigured()) {
      pill.classList.add("hidden");
      return;
    }

    const p = DataService.presenceStats || { supported: true, total: 0, caddie: 0, admin: 0 };
    pill.classList.remove("hidden");

    if (!p.supported) {
      pill.className =
        "inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold tabular-nums border border-slate-300 bg-slate-100 text-slate-600 transition hover:brightness-95 active:scale-95";
      pill.title = "Cần Publish database.rules.json mới trên Firebase Console để bật bộ đếm kết nối RTDB trực tiếp";
      pill.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-slate-400"></span><span>—/100 RTDB</span>`;
      return;
    }

    const total = Number(p.total) || 0;
    const caddie = Number(p.caddie) || 0;
    const admin = Number(p.admin) || 0;
    const hasWsField = typeof p.wsTotal === "number";
    const wsTotal = hasWsField ? Math.max(0, Number(p.wsTotal) || 0) : total;
    const restCaddie = Math.max(0, Number(p.restCaddie) || 0);
    const peakWs = Math.max(wsTotal, Number(hasWsField ? p.peakWsTotal : p.peakTotal) || 0);
    const loadRef = Math.max(wsTotal, peakWs);

    let styleCls = "border-emerald-300 bg-emerald-50 text-emerald-900";
    let dotCls = "bg-emerald-500 live-dot";
    let warnSuffix = "";
    if (loadRef >= 80) {
      styleCls = "border-rose-400 bg-rose-50 text-rose-900";
      dotCls = "bg-rose-500 animate-pulse";
      warnSuffix = " • Gần trần";
    } else if (loadRef >= 60) {
      styleCls = "border-amber-400 bg-amber-50 text-amber-950";
      dotCls = "bg-amber-500 live-dot";
    }

    const peakTag = peakWs > wsTotal ? ` (Đỉnh ${peakWs})` : "";
    const labelText =
      restCaddie > 0
        ? `${wsTotal}/100 WS${peakTag} • ${caddie} Caddie`
        : `${wsTotal}/100 RTDB${peakTag}${warnSuffix}`;

    pill.className = `inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold tabular-nums border transition hover:brightness-95 active:scale-95 ${styleCls}`;
    pill.title = `WebSocket RTDB thực tế: ${wsTotal}/100 (Đỉnh phiên: ${peakWs}/100) • Caddie HTTP REST (0 WS): ${restCaddie} • Tổng Caddie: ${caddie} • Admin: ${admin} • Khán giả qua Edge/REST = 0 WS. Bấm để mở chuyển đổi DB.`;
    pill.innerHTML = `<span class="w-1.5 h-1.5 rounded-full ${dotCls}"></span><span>${escapeHtml(labelText)}</span>`;
  },

  renderEngineControlUI(app) {
    this.renderPresenceBadge(app);
    const modalBody = document.getElementById("modal-engine-body");
    const quickBtn = document.getElementById("btn-admin-quick-engine");

    const isRtdb = DataService.engine === "rtdb";
    const isFirestore = DataService.engine === "firestore";
    const isEco = DataService.firestoreSyncMode === "eco";
    const st = DataService.stats;
    const lastSyncText = st.lastSyncAt ? app.formatTimestampVN(st.lastSyncAt) : "Vừa khởi tạo";

    if (quickBtn) {
      quickBtn.innerHTML =
        DataService.mode === "firebase"
          ? `<span>⚡ Chuyển đổi DB (${isRtdb ? "RTDB" : "Firestore"})</span>`
          : `<span>⚡ Chuyển đổi DB</span>`;
    }

    if (!modalBody) return;

    const oppositeEngine = isRtdb ? "firestore" : "rtdb";
    const oppositeLabel = isRtdb ? "Cloud Firestore" : "Firebase Realtime DB (RTDB)";

    const overrideBannerHtml = DataService.deviceOverrideEngine
      ? `
        <div class="rounded-xl bg-amber-50 border border-amber-300 px-3 py-2 flex items-center justify-between gap-2 text-[11px] text-amber-950 font-semibold">
          <span>📱 Đang ghim thử riêng máy này: <strong>${escapeHtml(DataService.deviceOverrideEngine.toUpperCase())}</strong></span>
          <button type="button" onclick="App.clearDeviceEnginePin()" class="px-2 py-1 rounded-md bg-amber-200 hover:bg-amber-300 font-extrabold shrink-0">Bỏ ghim</button>
        </div>
      `
      : "";

    const errorAlertHtml =
      app.state.lastEngineErrorDetail === "PERMISSION_DENIED_RTDB"
        ? `
          <div class="rounded-xl bg-rose-50 border border-rose-300 p-3 text-xs text-rose-900 space-y-2">
            <div class="font-black uppercase text-rose-800">⚠️ Realtime Database đang khóa quyền (Rules)</div>
            <p class="leading-relaxed">Hệ thống vẫn giữ nguyên <strong>Cloud Firestore</strong> an toàn. Để dùng Realtime Database chuẩn bảo mật, hãy dán nội dung file <code class="font-mono font-bold">database.rules.json</code> vào <strong>Firebase Console → Realtime Database → Rules</strong>:</p>
            <button type="button" onclick="App.copyRtdbRules()" class="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-amber-300 text-xs font-extrabold transition">📋 Copy Rules RTDB Bảo Mật</button>
          </div>
        `
        : app.state.lastEngineErrorDetail
          ? `<div class="rounded-xl bg-rose-50 border border-rose-200 p-2.5 text-xs text-rose-800 font-semibold">⚠️ ${escapeHtml(app.state.lastEngineErrorDetail)}</div>`
          : "";

    const isShardedV2 = DataService.storageLayout === "sharded_v2";
    const schemaStatusHtml =
      DataService.mode === "firebase"
        ? isShardedV2
          ? `
            <div class="rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2 flex items-center justify-between gap-2 text-xs text-emerald-950">
              <span>🛡️ <strong>Chuẩn dữ liệu Sharded v2:</strong> Đã tách riêng từng Flight/Trận & giấu kín mã PIN</span>
              <span class="px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-black shrink-0">Đạt chuẩn</span>
            </div>
          `
          : `
            <div class="rounded-xl bg-amber-50 border-2 border-amber-400 p-3 space-y-2 text-xs text-amber-950">
              <div class="font-black text-amber-900">⚠️ Giải đấu này đang ở định dạng cũ (Legacy v1)</div>
              <p class="leading-relaxed">Nâng cấp lên <strong>Sharded v2</strong> sẽ tách từng Flight ra document độc lập (chống nghẽn 36 Caddie nhập cùng lúc) và ẩn hoàn toàn mã PIN khỏi dữ liệu công khai (giữ nguyên 100% điểm số hiện tại).</p>
              <button type="button" onclick="App.upgradeCurrentTournamentToV2()" class="w-full py-2 px-3 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-black transition">
                🛡️ Nâng Cấp Giải Này Lên Sharded v2 Ngay (Giữ 100% Điểm)
              </button>
            </div>
          `
        : "";

    const rtdbModeLabel =
      DataService._rtdbTransportMode === "edge_rest"
        ? "Khán giả: Edge/REST (0 WebSocket)"
        : DataService._rtdbTransportMode === "caddie_rest"
          ? "Caddie: HTTP REST (0 WebSocket)"
          : DataService._rtdbTransportMode === "caddie_narrow"
            ? "Caddie: Nhánh hẹp (-95% băng thông)"
            : "Admin: Realtime trực tiếp";

    const presence = DataService.presenceStats || { supported: true, total: 0, caddie: 0, admin: 0 };
    const wsNow = typeof presence.wsTotal === "number" ? presence.wsTotal : Number(presence.total) || 0;
    const wsPeak = Math.max(
      wsNow,
      Number(typeof presence.wsTotal === "number" ? presence.peakWsTotal : presence.peakTotal) || 0
    );
    const restCaddieNow = Math.max(0, Number(presence.restCaddie) || 0);
    const presenceLineHtml =
      DataService.mode === "firebase" && DataService.isRtdbConfigured()
        ? presence.supported
          ? `<div class="text-[11px] font-bold ${wsPeak >= 80 ? "text-rose-700" : wsPeak >= 60 ? "text-amber-800" : "text-sky-900"}">📡 WebSocket RTDB: <strong class="tabular-nums">${wsNow}/100</strong> (Đỉnh: <strong class="tabular-nums">${wsPeak}/100</strong>) • Caddie REST (0 WS): <strong>${restCaddieNow}</strong> • Admin: <strong>${presence.admin}</strong></div>`
          : `<div class="text-[11px] text-slate-600">📡 Bộ đếm kết nối RTDB: <em>cần Publish file <code>database.rules.json</code> mới</em></div>`
        : "";

    const firestoreQuotaControlsHtml = isFirestore
      ? `
        <div class="rounded-xl bg-emerald-50/70 border border-emerald-200 p-3 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[11px] font-black uppercase tracking-wide text-emerald-900">Eco Read-Saver (Firestore Dự Phòng)</span>
            <span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold ${isEco ? "bg-emerald-600 text-white" : "bg-amber-500 text-white"}">
              ${isEco ? "Siêu Tiết Kiệm (-90% Read)" : "Realtime (onSnapshot)"}
            </span>
          </div>
          <div class="grid grid-cols-2 gap-2">
            <button type="button" onclick="App.setFirestoreSyncModeUI('eco')" class="px-2.5 py-2 rounded-xl text-xs font-extrabold border transition text-left ${
              isEco ? "bg-emerald-700 text-white border-emerald-800" : "bg-white text-slate-700 border-slate-300"
            }">
              <div>🌱 Siêu Tiết Kiệm</div>
              <div class="text-[10px] font-normal opacity-85">Caddie 0 read • Ẩn tab 0 read</div>
            </button>
            <button type="button" onclick="App.setFirestoreSyncModeUI('realtime')" class="px-2.5 py-2 rounded-xl text-xs font-extrabold border transition text-left ${
              !isEco ? "bg-amber-500 text-slate-950 border-amber-600" : "bg-white text-slate-700 border-slate-300"
            }">
              <div>⚡ Realtime</div>
              <div class="text-[10px] font-normal opacity-85">Nhảy tức thì • Tốn read hơn</div>
            </button>
          </div>
        </div>
      `
      : `
        <div class="rounded-xl bg-sky-50 border border-sky-200 p-3 space-y-1.5 text-xs text-sky-950">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <strong>⚡ Đang chạy chính trên Firebase RTDB</strong>
            <span class="px-2 py-0.5 rounded-full bg-sky-600 text-white text-[10px] font-extrabold">${escapeHtml(rtdbModeLabel)}</span>
          </div>
          ${presenceLineHtml}
          <p class="text-[11px] leading-relaxed text-sky-900/90">
            Không giới hạn lượt đọc/ngày • Khán giả qua Cloudflare Edge/REST và <strong>Caddie qua HTTP REST (0 WebSocket đồng thời!)</strong> • Chỉ máy Admin giữ WebSocket trực tiếp. <strong>Cloud Firestore</strong> luôn sẵn sàng chuyển nóng dự phòng 1-click khi cần.
          </p>
        </div>
      `;

    const report =
      typeof DataService.getEngineTelemetryReport === "function"
        ? DataService.getEngineTelemetryReport()
        : null;
    const edgeHitPctText =
      report && report.edgeCache.hitRatePct !== null
        ? `${report.edgeCache.hitRatePct}%`
        : "—";
    const standby = report?.standby;
    const standbyBadgeHtml =
      DataService.mode === "firebase" && standby
        ? standby.readinessStatus === "READY_INSTANT"
          ? `<div class="rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2 flex items-center justify-between gap-2 text-[11px] text-emerald-950">
              <span>🟢 <strong>Dự phòng (${escapeHtml(standby.targetEngine.toUpperCase())}):</strong> Sẵn sàng chuyển tức thì • #${escapeHtml(standby.targetChecksum || standby.sourceChecksum)}</span>
              <span class="px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-black shrink-0">Khớp 100%</span>
            </div>`
          : standby.readinessStatus === "STANDBY_UNAVAILABLE"
            ? `<div class="rounded-xl bg-slate-100 border border-slate-200 px-3 py-2 text-[11px] text-slate-700 font-semibold">⚠️ Engine dự phòng chưa sẵn sàng trong cấu hình Firebase.</div>`
            : `<div class="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 flex items-center justify-between gap-2 text-[11px] text-amber-950">
                <span>🟡 <strong>Dự phòng (${escapeHtml(standby.targetEngine.toUpperCase())}):</strong> ${standby.scoreLag > 0 ? `Lệch ~${standby.scoreLag} thao tác mới` : "Chưa kiểm chứng đồng bộ mới nhất"}</span>
                <span class="px-2 py-0.5 rounded-full bg-amber-500 text-slate-950 text-[10px] font-black shrink-0">Nên chép bù</span>
              </div>`
        : "";

    const mirrorMatrixRowsHtml = Array.isArray(report?.mirrorMatrix)
      ? report.mirrorMatrix
          .slice(0, 4)
          .map(
            (m) => `
              <div class="flex items-center justify-between gap-2 text-[10px] py-0.5 border-b border-slate-100 last:border-0">
                <span class="font-bold text-slate-700">${escapeHtml(m.label)}</span>
                <span class="font-mono text-slate-500 shrink-0">${escapeHtml(m.primaryEngine.toUpperCase())} → ${escapeHtml(m.standbyEngine.toUpperCase())}</span>
              </div>
            `
          )
          .join("")
      : "";

    const canShowRollbackBtn = Boolean(report?.lastSwitchRecord || isFirestore);
    const rollbackTargetLabel = report?.lastSwitchRecord?.fromEngine
      ? report.lastSwitchRecord.fromEngine.toUpperCase()
      : "RTDB";

    const html = `
      <div class="space-y-3.5">
        <div class="flex items-start justify-between gap-2">
          <div>
            <div class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-black uppercase mb-1 ${
              isRtdb ? "bg-sky-100 text-sky-900" : "bg-emerald-100 text-emerald-900"
            }">
              <span class="w-2 h-2 rounded-full ${isRtdb ? "bg-sky-500" : "bg-emerald-500"} live-dot"></span>
              <span>ĐANG CHẠY: ${isRtdb ? "FIREBASE RTDB (CHÍNH)" : "CLOUD FIRESTORE (DỰ PHÒNG)"}</span>
            </div>
          </div>
          <span class="text-[10px] font-bold text-slate-400">Alt+D</span>
        </div>

        ${overrideBannerHtml}
        ${standbyBadgeHtml}
        ${schemaStatusHtml}
        ${errorAlertHtml}
        ${firestoreQuotaControlsHtml}

        <div class="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-center text-[11px]">
          <div class="rounded-xl bg-slate-50 border border-slate-200 p-2">
            <div class="text-slate-500 font-semibold">Peak RTDB (WS)</div>
            <div class="font-black text-slate-900 tabular-nums text-xs">${report ? `${report.connections.peakWsTotal}/${report.connections.sparkLimit}` : `${wsPeak}/100`}</div>
          </div>
          <div class="rounded-xl bg-slate-50 border border-slate-200 p-2">
            <div class="text-slate-500 font-semibold">Băng thông RTDB</div>
            <div class="font-black text-slate-900 tabular-nums text-xs">${report ? `${escapeHtml(report.rtdbBandwidth.formattedRead)} / ${escapeHtml(report.rtdbBandwidth.formattedWritten)}` : `${st.rtdbWrites}`}</div>
          </div>
          <div class="rounded-xl bg-slate-50 border border-slate-200 p-2">
            <div class="text-slate-500 font-semibold">Firestore R / W</div>
            <div class="font-black text-slate-900 tabular-nums text-xs">${st.firestoreReads} / ${st.firestoreWrites}</div>
          </div>
          <div class="rounded-xl bg-slate-50 border border-slate-200 p-2">
            <div class="text-slate-500 font-semibold">Edge HIT / Rate</div>
            <div class="font-black text-emerald-700 tabular-nums text-xs">${st.edgeCacheHits || st.edgeHits || 0} • ${escapeHtml(edgeHitPctText)}</div>
          </div>
        </div>

        <div class="rounded-xl bg-slate-50 border border-slate-200 p-2.5 flex items-center justify-between text-[11px]">
          <span class="text-slate-500 font-semibold">Đồng bộ cuối (${st.rtdbEvents || 0} evt / ${st.rtdbRestHits || 0} REST)</span>
          <span class="font-extrabold text-emerald-700 tabular-nums">${escapeHtml(lastSyncText.split(" • ")[0])}</span>
        </div>

        ${
          mirrorMatrixRowsHtml
            ? `<div class="rounded-xl bg-white border border-slate-200 p-2.5 space-y-1">
                <div class="text-[10px] font-black uppercase tracking-wide text-slate-500">Ma trận dữ liệu song song (Primary → Standby)</div>
                ${mirrorMatrixRowsHtml}
              </div>`
            : ""
        }

        <div class="space-y-2">
          <button type="button" onclick="App.switchGlobalEngine('${oppositeEngine}')" class="w-full py-3 px-4 rounded-xl ${
            isRtdb ? "bg-emerald-600 hover:bg-emerald-700" : "bg-sky-600 hover:bg-sky-700"
          } text-white text-xs sm:text-sm font-extrabold shadow-sm transition flex items-center justify-between gap-2 text-left">
            <div>
              <div>⇄ Chuyển Toàn Hệ Thống sang ${oppositeLabel}</div>
              <div class="text-[11px] font-normal opacity-90">Tự đồng bộ &amp; kiểm chứng checksum 100% điểm số trước khi chuyển</div>
            </div>
            <span class="px-2 py-1 rounded-lg bg-white/20 text-[11px] font-black shrink-0">Đổi ngay</span>
          </button>

          <div class="grid grid-cols-2 gap-2">
            <button type="button" onclick="App.syncStandbyNow()" class="py-2 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold transition">
              🔄 Chép dự phòng sang ${isRtdb ? "Firestore" : "RTDB"}
            </button>
            <button type="button" onclick="App.verifyEngineParityUI()" class="py-2 px-3 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-bold transition">
              🔍 Kiểm tra khớp 2 DB
            </button>
          </div>

          <div class="grid ${canShowRollbackBtn ? "grid-cols-3" : "grid-cols-2"} gap-2">
            <button type="button" onclick="App.switchDeviceOnlyEngine('${oppositeEngine}')" class="py-2 px-2.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-[11px] font-bold transition">
              📱 Thử máy này
            </button>
            <button type="button" onclick="App.exportEngineTelemetryReport()" class="py-2 px-2.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-[11px] font-bold transition">
              📊 Xuất số liệu
            </button>
            ${
              canShowRollbackBtn
                ? `<button type="button" onclick="App.rollbackEngineSwitchUI()" class="py-2 px-2.5 rounded-xl bg-amber-100 hover:bg-amber-200 border border-amber-300 text-amber-950 text-[11px] font-extrabold transition">↩️ Rollback ${escapeHtml(rollbackTargetLabel)}</button>`
                : ""
            }
          </div>
          ${
            DataService.isPocketBaseConfigured()
              ? (() => {
                  const pbAuth = DataService.getPocketBaseAuthSummary?.() || { isAdmin: false, email: "" };
                  return `<div class="rounded-xl border border-violet-200 bg-violet-50/70 p-2.5 space-y-2 mt-1">
                    <div class="flex items-center justify-between gap-2">
                      <span class="text-[11px] font-black text-violet-950">🚀 PocketBase (VPS tự chủ)</span>
                      <span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        DataService.engine === "pocketbase"
                          ? "bg-violet-600 text-white"
                          : pbAuth.isAdmin
                            ? "bg-emerald-100 text-emerald-800 border border-emerald-200"
                            : "bg-white text-violet-700 border border-violet-200"
                      }">${
                        DataService.engine === "pocketbase"
                          ? "ĐANG CHẠY"
                          : pbAuth.isAdmin
                            ? `Đã login PB`
                            : "Chưa login PB"
                      }</span>
                    </div>
                    ${
                      pbAuth.isAdmin
                        ? `<div class="text-[10px] text-violet-800 font-semibold truncate">🔑 ${escapeHtml(pbAuth.email || "Admin PocketBase")}</div>`
                        : `<div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                            <input id="pb-admin-email" type="email" autocomplete="username" placeholder="Email Admin/Superuser PB" value="${escapeHtml(DataService.authStatus?.email || "")}" class="px-2.5 py-1.5 rounded-lg border border-violet-300 bg-white text-[11px] font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-violet-400" />
                            <div class="flex gap-1.5">
                              <input id="pb-admin-password" type="password" autocomplete="current-password" placeholder="Mật khẩu PB" class="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-violet-300 bg-white text-[11px] font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-violet-400" />
                              <button type="button" onclick="App.loginPocketBaseAdminUI()" class="px-2.5 py-1.5 rounded-lg bg-violet-700 hover:bg-violet-800 text-white text-[11px] font-extrabold shrink-0">Đăng nhập</button>
                            </div>
                          </div>`
                    }
                    <div class="grid grid-cols-2 gap-1.5">
                      <button type="button" onclick="App.syncToPocketBaseNow()" class="py-1.5 px-2.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-[11px] font-extrabold transition">
                        ⬆️ Chép giải → PocketBase
                      </button>
                      <button type="button" onclick="App.switchDeviceOnlyEngine('${DataService.engine === "pocketbase" ? "rtdb" : "pocketbase"}')" class="py-1.5 px-2.5 rounded-lg bg-white hover:bg-violet-100 border border-violet-300 text-violet-900 text-[11px] font-extrabold transition">
                        ${DataService.engine === "pocketbase" ? "↩️ Về RTDB máy này" : "📱 Thử máy này (PB)"}
                      </button>
                    </div>
                  </div>`;
                })()
              : ""
          }
        </div>
      </div>
    `;

    modalBody.innerHTML = html;
  },

  _formatSummaryLine(s = {}) {
    if (s.mode === "stroke") {
      return `${s.totalFlights || 0} Flight (${s.totalGolfers || 0} Golfer) • ${s.totalHolesScored || 0} lượt hố có điểm`;
    }
    return `N1: ${s.day1Matches || 0} • N2: ${s.day2Matches || 0}${s.day3Matches ? ` • N3: ${s.day3Matches}` : ""} • ${s.totalHolesScored || 0} hố có điểm • Chốt ${formatPoints(s.confirmedA || 0)}–${formatPoints(s.confirmedB || 0)}`;
  },

  renderBackupRestorePreview(app) {
    const box = document.getElementById("backup-restore-preview");
    const pending = app.state.pendingBackupRestore;
    if (!box) return;

    if (!pending) {
      box.classList.add("hidden");
      box.innerHTML = "";
      return;
    }

    box.classList.remove("hidden");
    if (!pending.valid) {
      box.innerHTML = `
        <div class="rounded-xl bg-rose-50 border border-rose-200 p-3.5 flex items-start justify-between gap-2">
          <div class="text-xs text-rose-800 font-semibold">${escapeHtml(pending.error)}</div>
          <button type="button" onclick="App.cancelBackupRestore()" class="text-xs font-bold text-rose-600">Đóng</button>
        </div>
      `;
      return;
    }

    box.innerHTML = `
      <div class="rounded-xl bg-indigo-50 border border-indigo-300 p-3.5 space-y-2.5">
        <div class="text-xs font-black text-indigo-950 uppercase">File khôi phục: ${escapeHtml(pending.fileName)}</div>
        <div class="text-[11px] text-indigo-900">${escapeHtml(this._formatSummaryLine(pending.summary))}</div>
        <div class="space-y-1.5">
          <button type="button" onclick="App.applyBackupRestore('full')" class="w-full py-2.5 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold">Khôi Phục Toàn Bộ Giải & Điểm</button>
          <button type="button" onclick="App.applyBackupRestore('scores')" class="w-full py-2 px-3 rounded-xl bg-white border border-indigo-300 text-indigo-950 text-xs font-extrabold">Chỉ Khôi Phục Điểm Các Hố (Giữ Danh Sách & PIN)</button>
          <button type="button" onclick="App.cancelBackupRestore()" class="w-full py-1 text-xs font-bold text-slate-500">Hủy</button>
        </div>
      </div>
    `;
  },

  renderServerBackupsList(app) {
    const listEl = document.getElementById("admin-server-backups-list");
    const countEl = document.getElementById("server-backup-count");
    if (!listEl || !countEl) return;

    const list = Array.isArray(app.state.serverBackups) ? app.state.serverBackups : [];
    countEl.textContent = list.length;

    if (list.length === 0) {
      listEl.innerHTML = `<div class="text-center py-4 text-xs text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">Chưa có bản lưu nào trên Server.</div>`;
      return;
    }

    listEl.innerHTML = list
      .map(
        (item) => `
          <div class="rounded-xl border ${item.isAuto ? "border-emerald-200 bg-emerald-50/40" : "border-indigo-200 bg-indigo-50/40"} p-2.5 flex flex-col gap-1.5">
            <div>
              <div class="text-xs font-extrabold text-slate-900 truncate">${item.isAuto ? "☁️ " : "⭐ "}${escapeHtml(item.label || "Bản lưu Server")}</div>
              <div class="text-[10px] text-slate-600 font-semibold mt-0.5 tabular-nums">${escapeHtml(app.formatTimestampVN(item.createdAt))} • ${escapeHtml(this._formatSummaryLine(item.summary))}</div>
            </div>
            <div class="flex items-center justify-end gap-1.5">
              <button type="button" onclick="App.restoreFromServerBackup('${escapeJsStr(item.id)}')" class="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-extrabold">Khôi phục</button>
              <button type="button" onclick="App.exportServerBackup('${escapeJsStr(item.id)}')" class="px-2 py-1 rounded-lg bg-white border border-slate-300 text-slate-700 text-[11px] font-bold">Tải .json</button>
            </div>
          </div>
        `
      )
      .join("");
  },

  renderSnapshotsList(app) {
    const listEl = document.getElementById("admin-snapshots-list");
    const countEl = document.getElementById("snapshot-count");
    if (!listEl || !countEl) return;

    const list = app.loadLocalSnapshots();
    countEl.textContent = list.length;

    if (list.length === 0) {
      listEl.innerHTML = `<div class="text-center py-4 text-xs text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">Chưa có mốc lưu trên trình duyệt này.</div>`;
      return;
    }

    listEl.innerHTML = list
      .map(
        (snap) => `
          <div class="rounded-xl border ${snap.isAuto ? "border-amber-200 bg-amber-50/40" : "border-slate-200 bg-slate-50/70"} p-2.5 flex flex-col gap-1.5">
            <div>
              <div class="text-xs font-extrabold text-slate-900 truncate">${snap.isAuto ? "⚡ " : "📌 "}${escapeHtml(snap.label)}</div>
              <div class="text-[10px] text-slate-500 font-semibold mt-0.5 tabular-nums">${escapeHtml(app.formatTimestampVN(snap.createdAt))} • ${escapeHtml(this._formatSummaryLine(snap.summary))}</div>
            </div>
            <div class="flex items-center justify-end gap-1.5">
              <button type="button" onclick="App.restoreFromSnapshot('${escapeJsStr(snap.id)}')" class="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-extrabold">Khôi phục</button>
              <button type="button" onclick="App.exportTournamentBackup('${escapeJsStr(snap.id)}')" class="px-2 py-1 rounded-lg bg-white border border-slate-300 text-slate-700 text-[11px] font-bold">Tải .json</button>
              <button type="button" onclick="App.deleteLocalSnapshot('${escapeJsStr(snap.id)}')" class="px-2 py-1 rounded-lg text-rose-600 hover:bg-rose-50 text-[11px] font-bold">Xóa</button>
            </div>
          </div>
        `
      )
      .join("");
  },

  // ==========================================================================
  // 5. TRANG QUẢN TRỊ DANH SÁCH GIẢI ĐẤU (`VIEW-DASHBOARD`) & TẠO GIẢI MỚI
  // ==========================================================================
};
