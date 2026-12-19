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

const FAILOVER_STATE_META_TOOLS = Object.freeze({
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
    label: "Chờ Failover (Pending)",
    badgeCls: "bg-orange-100 text-orange-950 border-orange-300",
    dotCls: "bg-orange-500 animate-pulse"
  },
  failed_over: {
    label: "Đang chạy dự phòng (Failed Over)",
    badgeCls: "bg-rose-100 text-rose-900 border-rose-300",
    dotCls: "bg-rose-500 animate-pulse"
  },
  recovering: {
    label: "Đang hồi phục (Recovering)",
    badgeCls: "bg-sky-100 text-sky-900 border-sky-300",
    dotCls: "bg-sky-500 animate-pulse"
  }
});

const PREFLIGHT_BANNER_META = Object.freeze({
  OK: {
    bannerCls: "bg-emerald-50 border-emerald-300 text-emerald-950",
    pillCls: "bg-emerald-600 text-white",
    headerBadgeCls: "bg-emerald-400 text-slate-950",
    title: "Sẵn sàng thi đấu (Đạt 10/10 hạng mục)",
    icon: "✅"
  },
  WARNING: {
    bannerCls: "bg-amber-50 border-amber-300 text-amber-950",
    pillCls: "bg-amber-500 text-slate-950",
    headerBadgeCls: "bg-amber-400 text-slate-950",
    title: "Có hạng mục cần lưu ý trước giờ xuất phát",
    icon: "⚠️"
  },
  BLOCKED: {
    bannerCls: "bg-rose-50 border-rose-300 text-rose-950",
    pillCls: "bg-rose-600 text-white",
    headerBadgeCls: "bg-rose-500 text-white",
    title: "Phát hiện lỗi nghiêm trọng cần xử lý trước giải",
    icon: "⛔"
  }
});

const PREFLIGHT_ITEM_META = Object.freeze({
  OK: {
    cardCls: "border-slate-200 bg-white",
    pillCls: "bg-emerald-100 text-emerald-900 border-emerald-300",
    label: "OK"
  },
  WARNING: {
    cardCls: "border-amber-300 bg-amber-50/40",
    pillCls: "bg-amber-100 text-amber-950 border-amber-300",
    label: "WARNING"
  },
  BLOCKED: {
    cardCls: "border-rose-300 bg-rose-50/50",
    pillCls: "bg-rose-100 text-rose-900 border-rose-300",
    label: "BLOCKED"
  }
});

function getToolsFailoverMeta(status) {
  const key = String(status || "").trim().toLowerCase();
  return (
    FAILOVER_STATE_META_TOOLS[key] || {
      label: "Chưa xác định",
      badgeCls: "bg-slate-100 text-slate-700 border-slate-300",
      dotCls: "bg-slate-400"
    }
  );
}

export const adminToolsMixin = {
  renderMarqueeCard(app, { skipBodyIfFocused = false } = {}) {
    if (!app?.state?.tournament) return;
    const s = app.state.tournament.settings || {};
    const enabled = Boolean(s.marqueeEnabled === true);
    const text = String(s.marqueeText || "").trim();
    const holeInOne = Boolean(s.marqueeHoleInOne === true);
    const isActive = enabled && text.length > 0;

    const badge = document.getElementById("acc-badge-marquee");
    if (badge) {
      if (isActive && holeInOne) {
        badge.className = "px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-400 text-slate-950 whitespace-nowrap shrink-0";
        badge.textContent = "✨ HIO Đang chạy";
      } else if (isActive) {
        badge.className = "px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-600 text-white whitespace-nowrap shrink-0";
        badge.textContent = "Đang chạy";
      } else {
        badge.className = "px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600 whitespace-nowrap shrink-0";
        badge.textContent = "Đang tắt";
      }
    }

    const body = document.getElementById("admin-marquee-body");
    if (!body) return;
    if (skipBodyIfFocused && isActiveInputInside("admin-marquee-body")) return;

    body.innerHTML = `
      <div class="space-y-3">
        <p class="text-xs text-slate-600 leading-relaxed">
          Hiển thị dòng chữ chạy ngang nổi bật ở đầu trang <strong>Live Score</strong> và <strong>TV Mode</strong> để mọi khán giả và golfer đều thấy ngay lập tức.
        </p>

        <label class="flex items-center gap-2.5 p-2.5 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer select-none">
          <input id="admin-marquee-enabled" type="checkbox" ${enabled ? "checked" : ""} onchange="App.previewMarqueeDraft()"
            class="w-4 h-4 accent-emerald-600 rounded shrink-0" />
          <span class="text-xs font-extrabold text-slate-800">Bật hiển thị dòng thông báo chạy ngang</span>
        </label>

        <div>
          <div class="flex items-center justify-between gap-2 mb-1">
            <label for="admin-marquee-text" class="text-xs font-bold text-slate-700">Nội dung thông báo</label>
            <button type="button" onclick="App.applyMarqueeHioTemplate()"
              class="px-2 py-0.5 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-950 text-[10px] font-extrabold transition">
              ⛳ Điền mẫu Hole-in-One
            </button>
          </div>
          <textarea id="admin-marquee-text" rows="2" maxlength="300" oninput="App.previewMarqueeDraft()"
            placeholder="VD: Chúc mừng Golfer Nguyễn Văn A xuất sắc ghi HOLE IN ONE tại Hố 12 Par 3!"
            class="w-full px-3 py-2 rounded-xl border border-slate-300 focus:border-emerald-500 outline-none text-xs sm:text-sm font-medium text-slate-900 resize-none">${escapeHtml(text)}</textarea>
          <div class="mt-0.5 text-[10px] text-slate-400 text-right">Tối đa 300 ký tự • Tự đồng bộ tức thì tới mọi thiết bị</div>
        </div>

        <label class="flex items-start gap-2.5 p-3 rounded-xl border-2 border-amber-300 bg-gradient-to-r from-amber-50 via-pink-50 to-sky-50 cursor-pointer select-none">
          <input id="admin-marquee-hio" type="checkbox" ${holeInOne ? "checked" : ""} onchange="App.previewMarqueeDraft()"
            class="w-4 h-4 mt-0.5 accent-amber-500 rounded shrink-0" />
          <div class="min-w-0">
            <div class="text-xs font-black text-slate-900">⛳ Thông báo Hole-in-One (Lấp lánh nhiều màu ✨)</div>
            <div class="text-[11px] text-slate-600 mt-0.5">Tích vào để bật hiệu ứng chữ và viền lấp lánh đa sắc ăn mừng cú đánh Hole-in-One.</div>
          </div>
        </label>

        <div>
          <div class="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mb-1">Xem trước trực tiếp</div>
          <div id="admin-marquee-preview" class="rounded-xl overflow-hidden border border-slate-200"></div>
        </div>

        <div class="flex flex-wrap items-center gap-2 pt-1">
          <button type="button" onclick="App.saveMarqueeSettings()"
            class="flex-1 py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold shadow-xs transition active:scale-[0.99]">
            📢 Lưu &amp; Áp dụng ngay
          </button>
          ${
            isActive
              ? `<button type="button" onclick="App.disableMarqueeSettings()"
                  class="py-2.5 px-3 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs font-extrabold transition active:scale-[0.99]">
                  Tắt nhanh
                </button>`
              : ""
          }
        </div>
      </div>
    `;

    this.renderMarqueePreview(text, holeInOne, enabled);
  },

  renderMarqueePreview(rawText, holeInOne, enabled = true) {
    const previewEl = document.getElementById("admin-marquee-preview");
    if (!previewEl) return;
    const cleanText = String(rawText || "").replace(/\s+/g, " ").trim();
    if (!cleanText) {
      previewEl.innerHTML = `<div class="px-3 py-2.5 bg-slate-50 text-[11px] text-slate-400 italic text-center">Nhập nội dung thông báo ở trên để xem trước...</div>`;
      return;
    }
    const safeText = escapeHtml(cleanText);
    const badgeHtml = holeInOne
      ? `<span class="dgl-marquee-badge">⛳ HOLE IN ONE ✨</span>`
      : `<span class="dgl-marquee-badge">📢 THÔNG BÁO</span>`;
    const itemInner = holeInOne
      ? `<span class="dgl-marquee-sparkle" aria-hidden="true">✦</span><span class="dgl-marquee-text--hio">${safeText}</span><span class="dgl-marquee-sparkle" aria-hidden="true">✨ ⛳ ✨</span>`
      : `<span>${safeText}</span><span class="dgl-marquee-sep" aria-hidden="true">•</span>`;
    const halfTrack = `<span class="dgl-marquee-item">${itemInner}</span><span class="dgl-marquee-item">${itemInner}</span>`;
    const dimCls = enabled ? "" : " opacity-50";
    previewEl.innerHTML = `
      <div class="dgl-marquee-bar${holeInOne ? " dgl-marquee-bar--hio" : ""}${dimCls}" style="--marquee-duration: 18s;">
        ${badgeHtml}
        <div class="dgl-marquee-viewport">
          <div class="dgl-marquee-track">
            ${halfTrack}
            ${halfTrack}
          </div>
        </div>
      </div>
    `;
  },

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
    if (app?._suppressExcelImportPreview) return;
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

  renderEngineControlUI(app, options = {}) {
    this.renderPresenceBadge(app);
    const modalBody = document.getElementById("modal-engine-body");
    const quickBtn = document.getElementById("btn-admin-quick-engine");

    const isRtdb = DataService.engine === "rtdb";
    const isPocketBase = DataService.engine === "pocketbase";
    const st = DataService.stats;
    const lastSyncText = st.lastSyncAt ? app.formatTimestampVN(st.lastSyncAt) : "Vừa khởi tạo";

    if (quickBtn) {
      quickBtn.innerHTML =
        DataService.mode === "firebase"
          ? `<span>⚡ Chuyển đổi DB (${isRtdb ? "RTDB" : "PocketBase"})</span>`
          : `<span>⚡ Chuyển đổi DB</span>`;
    }

    if (!modalBody) return;

    // Không ghi đè DOM khi người dùng đang gõ ô xác nhận XOA FIREBASE / thông tin đăng nhập PB từ tick nền
    const activeEl = typeof document !== "undefined" ? document.activeElement : null;
    if (
      !options.force &&
      activeEl &&
      modalBody.contains(activeEl) &&
      ["input-firebase-purge-confirm", "pb-admin-email", "pb-admin-password"].includes(activeEl.id)
    ) {
      return;
    }

    const oppositeEngine = isRtdb ? "pocketbase" : "rtdb";
    const oppositeLabel = isRtdb ? "PocketBase (VPS Chính)" : "Firebase Realtime DB (Dự Phòng)";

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
            <p class="leading-relaxed">Hệ thống vẫn giữ nguyên <strong>PocketBase (VPS)</strong> an toàn. Để dùng Firebase RTDB dự phòng chuẩn bảo mật, hãy dán nội dung file <code class="font-mono font-bold">database.rules.json</code> vào <strong>Firebase Console → Realtime Database → Rules</strong>:</p>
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
              <p class="leading-relaxed">Nâng cấp lên <strong>Sharded v2</strong> sẽ tách từng Flight ra bản ghi độc lập (chống nghẽn 36+ Caddie nhập cùng lúc) và ẩn hoàn toàn mã PIN khỏi dữ liệu công khai (giữ nguyên 100% điểm số hiện tại).</p>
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

    const pbModeLabel =
      DataService._pbTransportMode === "edge_rest"
        ? "Khán giả: Edge/REST (0 SSE)"
        : DataService._pbTransportMode === "tv_sse"
          ? "TV Mode: SSE Realtime (<1s)"
          : DataService._pbTransportMode === "caddie_sse"
            ? "Caddie: SSE nhánh hẹp"
            : "Admin: SSE Realtime toàn giải";

    const presence = DataService.presenceStats || { supported: true, total: 0, caddie: 0, admin: 0 };
    const wsNow = typeof presence.wsTotal === "number" ? presence.wsTotal : Number(presence.total) || 0;
    const wsPeak = Math.max(
      wsNow,
      Number(typeof presence.wsTotal === "number" ? presence.peakWsTotal : presence.peakTotal) || 0
    );
    const restCaddieNow = Math.max(0, Number(presence.restCaddie) || 0);
    const sseNow = Math.max(0, Number(presence.sseClients ?? presence.wsTotal) || 0);
    const presenceLineHtml =
      DataService.mode === "firebase" && isRtdb && DataService.isRtdbConfigured()
        ? presence.supported
          ? `<div class="text-[11px] font-bold ${wsPeak >= 80 ? "text-rose-700" : wsPeak >= 60 ? "text-amber-800" : "text-sky-900"}">📡 WebSocket RTDB: <strong class="tabular-nums">${wsNow}/100</strong> (Đỉnh: <strong class="tabular-nums">${wsPeak}/100</strong>) • Caddie REST (0 WS): <strong>${restCaddieNow}</strong> • Admin: <strong>${presence.admin}</strong></div>`
          : `<div class="text-[11px] text-slate-600">📡 Bộ đếm kết nối RTDB: <em>cần Publish file <code>database.rules.json</code> mới</em></div>`
        : "";

    const activeEngineDetailHtml = isPocketBase
      ? `
        <div class="rounded-xl bg-violet-50 border border-violet-200 p-3 space-y-1.5 text-xs text-violet-950">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <strong>🚀 Đang chạy CHÍNH trên PocketBase (VPS tự chủ)</strong>
            <span class="px-2 py-0.5 rounded-full bg-violet-600 text-white text-[10px] font-extrabold">${escapeHtml(pbModeLabel)}</span>
          </div>
          <div class="text-[11px] font-bold text-violet-900">📡 SSE Realtime: <strong class="tabular-nums">${sseNow}</strong> • Caddie: <strong>${presence.caddie || 0}</strong> • Admin: <strong>${presence.admin || 0}</strong></div>
          <p class="text-[11px] leading-relaxed text-violet-900/90">
            0 giới hạn kết nối đồng thời • Khán giả qua Cloudflare Edge Cache (0 SSE) • Tự động đồng bộ dự phòng ấm sang <strong>Firebase RTDB</strong> mỗi 5 phút và sẵn sàng chuyển nóng 1-click khi cần.
          </p>
        </div>
      `
      : `
        <div class="rounded-xl bg-sky-50 border border-sky-200 p-3 space-y-1.5 text-xs text-sky-950">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <strong>⚡ Đang chạy DỰ PHÒNG trên Firebase RTDB</strong>
            <span class="px-2 py-0.5 rounded-full bg-sky-600 text-white text-[10px] font-extrabold">${escapeHtml(rtdbModeLabel)}</span>
          </div>
          ${presenceLineHtml}
          <p class="text-[11px] leading-relaxed text-sky-900/90">
            Khán giả qua Cloudflare Edge/REST và <strong>Caddie qua HTTP REST (0 WebSocket đồng thời!)</strong> • Chỉ máy Admin giữ WebSocket trực tiếp. <strong>PocketBase (VPS)</strong> luôn sẵn sàng chuyển về chạy chính 1-click khi VPS ổn định.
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
        ? standby.error === "STANDBY_PURGED" && standby.targetEngine === "rtdb"
          ? `<div class="rounded-xl bg-slate-100 border border-slate-300 px-3 py-2 flex items-center justify-between gap-2 text-[11px] text-slate-900">
              <span>🧹 <strong>Dự phòng (${escapeHtml(standby.targetEngine.toUpperCase())}):</strong> Firebase đang trống (đã dọn sạch dữ liệu) — bấm &quot;Chép dự phòng&quot; khi cần</span>
              <span class="px-2 py-0.5 rounded-full bg-slate-600 text-white text-[10px] font-black shrink-0">Đã dọn sạch</span>
            </div>`
          : standby.readinessStatus === "READY_INSTANT"
            ? `<div class="rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2 flex items-center justify-between gap-2 text-[11px] text-emerald-950">
                <span>🟢 <strong>Dự phòng (${escapeHtml(standby.targetEngine.toUpperCase())}):</strong> Sẵn sàng chuyển tức thì • #${escapeHtml(standby.targetChecksum || standby.sourceChecksum)}</span>
                <span class="px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-black shrink-0">Khớp 100%</span>
              </div>`
            : standby.readinessStatus === "STANDBY_UNAVAILABLE"
              ? `<div class="rounded-xl bg-slate-100 border border-slate-200 px-3 py-2 text-[11px] text-slate-700 font-semibold">⚠️ Engine dự phòng chưa sẵn sàng trong cấu hình.</div>`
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

    const canShowRollbackBtn = Boolean(report?.lastSwitchRecord || isRtdb);
    const rollbackTargetLabel = report?.lastSwitchRecord?.fromEngine
      ? report.lastSwitchRecord.fromEngine.toUpperCase()
      : "POCKETBASE";

    const fm = report?.failover || DataService.failoverState || {};
    const fmStatus = String(fm.status || (fm.active ? "failed_over" : "healthy"));
    const fmMeta = getToolsFailoverMeta(fmStatus);
    const lkgChecksum = fm.lastKnownGoodChecksum ? `#${escapeHtml(String(fm.lastKnownGoodChecksum))}` : "Chưa ghi nhận";
    const lastDryRun = app?.state?.lastDryRunParity || null;
    const dryRunBannerHtml = lastDryRun
      ? `<div class="rounded-xl border px-3 py-2 text-[11px] ${
          lastDryRun.match
            ? "bg-emerald-50 border-emerald-200 text-emerald-950"
            : "bg-amber-50 border-amber-300 text-amber-950"
        }">
          <div class="font-extrabold">${lastDryRun.match ? "✅ Dry-run Parity khớp 100%" : "⚠️ Dry-run Parity chưa khớp"}</div>
          <div class="mt-0.5">${escapeHtml(String(lastDryRun.summary || ""))}</div>
          <div class="font-mono text-[10px] opacity-85 mt-0.5">Chính: #${escapeHtml(String(lastDryRun.primaryChecksum || "—"))} • Dự phòng: #${escapeHtml(String(lastDryRun.standbyChecksum || "—"))} • Lệch điểm: ${escapeHtml(String(lastDryRun.scoreLag ?? 0))}</div>
        </div>`
      : "";

    const failoverStateBoxHtml = `
      <div class="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-2 text-xs">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <span class="text-[11px] font-black uppercase text-slate-700">🛡️ Failover State Machine (P1.11)</span>
          <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[10.5px] font-black ${fmMeta.badgeCls}">
            <span class="w-1.5 h-1.5 rounded-full ${fmMeta.dotCls}"></span>
            <span>${escapeHtml(fmMeta.label)}</span>
          </span>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
          <span>Last Known Good: <strong class="font-mono text-slate-900">${lkgChecksum}</strong></span>
          <span class="tabular-nums">Lỗi liên tiếp: <strong>${escapeHtml(String(fm.consecutiveFailures || 0))}</strong> • Hồi phục: <strong>${escapeHtml(String(fm.consecutiveRecoverySuccesses || 0))}</strong></span>
        </div>
        ${dryRunBannerHtml}
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
          <button type="button" onclick="App.runFailoverDryRunParity()" class="py-1.5 px-2.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-300 text-slate-800 text-[11px] font-extrabold transition">
            🔍 Kiểm tra Parity (Dry-run)
          </button>
          <button type="button" onclick="App.syncStandbyBeforeFailback()" class="py-1.5 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-extrabold transition">
            🔄 Sync Standby trước Failback
          </button>
        </div>
      </div>
    `;

    const pbAuth = DataService.getPocketBaseAuthSummary?.() || { isAdmin: false, email: "" };
    const pbAuthBoxHtml = DataService.isPocketBaseConfigured()
      ? `<div class="rounded-xl border border-violet-200 bg-violet-50/70 p-2.5 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[11px] font-black text-violet-950">🔑 Phiên quản trị PocketBase (VPS)</span>
            <span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${
              pbAuth.isAdmin
                ? "bg-emerald-100 text-emerald-800 border border-emerald-200"
                : "bg-white text-violet-700 border border-violet-200"
            }">${pbAuth.isAdmin ? "Đã đăng nhập PB" : "Chưa đăng nhập PB"}</span>
          </div>
          ${
            pbAuth.isAdmin
              ? `<div class="text-[10px] text-violet-800 font-semibold truncate">✅ ${escapeHtml(pbAuth.email || "Admin PocketBase")}</div>`
              : `<div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  <input id="pb-admin-email" type="email" autocomplete="username" placeholder="Email Admin/Superuser PB" value="${escapeHtml(DataService.authStatus?.email || "")}" class="px-2.5 py-1.5 rounded-lg border border-violet-300 bg-white text-[11px] font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-violet-400" />
                  <div class="flex gap-1.5">
                    <input id="pb-admin-password" type="password" autocomplete="current-password" placeholder="Mật khẩu PB" class="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-violet-300 bg-white text-[11px] font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-violet-400" />
                    <button type="button" onclick="App.loginPocketBaseAdminUI()" class="px-2.5 py-1.5 rounded-lg bg-violet-700 hover:bg-violet-800 text-white text-[11px] font-extrabold shrink-0">Đăng nhập</button>
                  </div>
                </div>`
          }
        </div>`
      : "";

    const purgeDetailsEl = document.getElementById("admin-firebase-purge-details");
    const wasPurgeDetailsOpen =
      typeof app?.state?.firebasePurgeState?.open === "boolean"
        ? app.state.firebasePurgeState.open
        : Boolean(purgeDetailsEl?.open);
    const isSystemAdmin = Boolean(DataService.authStatus?.isSystemAdmin || pbAuth.isSystemAdmin);
    const purgeState = app?.state?.firebasePurgeState || {
      open: false,
      mode: "inactive_only",
      confirmText: "",
      loadingInspect: false,
      inFlight: false,
      inspectReport: null,
      lastResult: null,
      error: ""
    };
    const purgeMode = purgeState.mode === "all" ? "all" : "inactive_only";
    const purgeLockedByEngine = Boolean(isRtdb || fm.active);
    const purgeConfirmNormalized = String(purgeState.confirmText || "").trim().toUpperCase();
    const canExecutePurge = Boolean(
      !purgeLockedByEngine && !purgeState.inFlight && purgeConfirmNormalized === "XOA FIREBASE"
    );

    const inspectReport = purgeState.inspectReport;
    const inspectBoxHtml = purgeState.loadingInspect
      ? `<div class="rounded-lg bg-white border border-slate-200 p-2.5 text-[11px] text-slate-600 font-semibold">⏳ Đang quét nhanh các nhánh dữ liệu trên Firebase RTDB...</div>`
      : inspectReport
        ? `<div class="rounded-lg bg-white border border-slate-200 p-2.5 space-y-1.5 text-[11px] text-slate-800">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <span class="font-extrabold">Kết quả quét (${inspectReport.configuredOnVps ? "VPS RTDB_SECRET" : "Fallback Client SDK"}):</span>
              <span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[10px] font-bold">${escapeHtml(String((inspectReport.rtdbSlugs || []).length))} giải trên Firebase</span>
            </div>
            <div>• <strong>Giải LIVE / PROVISIONAL (giữ ở Chế độ 1):</strong> ${
              (inspectReport.activeLiveSlugs || []).length > 0
                ? escapeHtml(inspectReport.activeLiveSlugs.join(", "))
                : "Không có"
            }</div>
            <div>• <strong>Giải cũ / kết thúc / nháp / mồ côi:</strong> ${
              (inspectReport.inactiveOrOrphanSlugs || []).length > 0
                ? escapeHtml(inspectReport.inactiveOrOrphanSlugs.join(", "))
                : "Không có"
            }</div>
            <div>• <strong>Các nhánh đang có dữ liệu:</strong> ${
              (inspectReport.activeBranches || []).length > 0
                ? escapeHtml(inspectReport.activeBranches.join(", "))
                : "Trống (chỉ còn system_admins được bảo vệ)"
            }</div>
            ${
              Array.isArray(inspectReport.pausedLiveSlugs) && inspectReport.pausedLiveSlugs.length > 0
                ? `<div class="text-amber-800">• <strong>Đang tạm dừng mirror sau xóa trắng:</strong> ${escapeHtml(inspectReport.pausedLiveSlugs.join(", "))}</div>`
                : ""
            }
            ${
              inspectReport.note
                ? `<div class="text-amber-900 bg-amber-50 border border-amber-200 rounded-md px-2 py-1 text-[10.5px]">⚠️ ${escapeHtml(String(inspectReport.note))}</div>`
                : ""
            }
          </div>`
        : "";

    const purgeResultHtml = purgeState.error
      ? `<div class="rounded-lg bg-rose-100 border border-rose-300 px-2.5 py-2 text-[11px] text-rose-950 font-semibold">⚠️ ${escapeHtml(String(purgeState.error))}</div>`
      : purgeState.lastResult
        ? `<div class="rounded-lg bg-emerald-50 border border-emerald-300 px-2.5 py-2 text-[11px] text-emerald-950 space-y-1">
            <div class="font-extrabold">✅ Đã dọn dữ liệu Firebase RTDB thành công (${purgeState.lastResult.mode === "all" ? "Xóa trắng 100%" : "Chỉ xóa giải cũ"}).</div>
            <div>Nguồn thực thi: <strong>${purgeState.lastResult.source === "vps" ? "VPS (RTDB_SECRET)" : "Client SDK Fallback"}</strong> • Giữ nguyên: <code>system_admins</code></div>
            ${
              Array.isArray(purgeState.lastResult.purgedSlugs) && purgeState.lastResult.purgedSlugs.length > 0
                ? `<div>Đã xóa giải: ${escapeHtml(purgeState.lastResult.purgedSlugs.join(", "))}</div>`
                : ""
            }
            ${
              Array.isArray(purgeState.lastResult.skippedServerOnlyBranches) &&
              purgeState.lastResult.skippedServerOnlyBranches.length > 0
                ? `<div class="text-amber-900">Lưu ý: Chưa xóa được nhánh chỉ dành cho VPS (${escapeHtml(purgeState.lastResult.skippedServerOnlyBranches.join(", "))}). Vui lòng cấu hình <code>RTDB_SECRET</code> trên VPS để xóa triệt để.</div>`
                : ""
            }
          </div>`
        : "";

    const firebasePurgeDetailsHtml =
      DataService.mode === "firebase" && isSystemAdmin
        ? `<details id="admin-firebase-purge-details" ${wasPurgeDetailsOpen ? "open" : ""} ontoggle="App.onFirebasePurgeDetailsToggle(this.open)" class="rounded-xl border border-rose-200 bg-rose-50/40 p-3">
            <summary class="cursor-pointer select-none text-xs font-black text-rose-900 flex items-center justify-between gap-2">
              <span>🛡️ Quyền riêng tư &amp; Dọn sạch dữ liệu Firebase RTDB (Nâng cao)</span>
              <span class="px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-[10px] font-bold shrink-0">System Admin</span>
            </summary>
            <div class="mt-3 space-y-2.5 text-xs">
              ${
                purgeLockedByEngine
                  ? `<div class="rounded-lg bg-rose-100 border border-rose-300 px-3 py-2 text-[11px] font-bold text-rose-950">
                      🔒 Đang vận hành trực tiếp trên Firebase RTDB — Đã khóa chức năng xóa để bảo vệ giải đấu. Vui lòng chuyển hệ thống về PocketBase (VPS) trước.
                    </div>`
                  : `<div class="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-[11px] text-emerald-950">
                      Dữ liệu gốc trên VPS PocketBase tại Việt Nam và quyền đăng nhập <code>system_admins</code> luôn được giữ nguyên 100%.
                    </div>`
              }

              <div class="space-y-1.5">
                <button id="btn-inspect-firebase-purge" type="button" onclick="App.inspectFirebasePurgeTargets()" ${purgeState.loadingInspect || purgeState.inFlight ? "disabled" : ""} class="w-full py-2 px-3 rounded-lg bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-[11px] font-extrabold transition disabled:opacity-50 disabled:cursor-not-allowed">
                  ${purgeState.loadingInspect ? "⏳ Đang quét Firebase RTDB..." : "🔍 Quét dữ liệu đang lưu trên Firebase"}
                </button>
                ${inspectBoxHtml}
              </div>

              <div class="space-y-1.5">
                <label class="flex items-start gap-2 rounded-lg border border-slate-200 bg-white p-2 cursor-pointer">
                  <input type="radio" name="firebase-purge-mode" value="inactive_only" ${purgeMode === "inactive_only" ? "checked" : ""} ${purgeLockedByEngine || purgeState.inFlight ? "disabled" : ""} onchange="App.setFirebasePurgeMode('inactive_only')" class="mt-0.5 accent-rose-600" />
                  <span class="text-[11px] leading-snug text-slate-800">
                    <strong>Chỉ xóa giải cũ / đã kết thúc</strong><br />
                    <span class="text-slate-600">Giữ nguyên dự phòng nóng cho giải đang <code>LIVE</code> / <code>PROVISIONAL</code>.</span>
                  </span>
                </label>
                <label class="flex items-start gap-2 rounded-lg border border-rose-200 bg-white p-2 cursor-pointer">
                  <input type="radio" name="firebase-purge-mode" value="all" ${purgeMode === "all" ? "checked" : ""} ${purgeLockedByEngine || purgeState.inFlight ? "disabled" : ""} onchange="App.setFirebasePurgeMode('all')" class="mt-0.5 accent-rose-700" />
                  <span class="text-[11px] leading-snug text-rose-950">
                    <strong>Xóa TRẮNG 100% mọi giải đấu trên Firebase</strong><br />
                    <span class="text-rose-800">Làm sạch hoàn toàn Firebase (tạm dừng mirror giải hiện tại cho đến khi bấm &quot;🔄 Chép dự phòng sang RTDB&quot;).</span>
                  </span>
                </label>
              </div>

              <div class="space-y-1.5">
                <label for="input-firebase-purge-confirm" class="block text-[11px] font-bold text-slate-700">
                  Nhập chính xác <code>XOA FIREBASE</code> để mở khóa nút xóa:
                </label>
                <input id="input-firebase-purge-confirm" type="text" autocomplete="off" placeholder="XOA FIREBASE" value="${escapeHtml(String(purgeState.confirmText || ""))}" ${purgeLockedByEngine || purgeState.inFlight ? "disabled" : ""} oninput="App.onFirebasePurgeConfirmInput(this.value)" class="w-full px-3 py-2 rounded-lg border border-rose-300 bg-white text-xs font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-400 disabled:bg-slate-100 disabled:text-slate-400" />
                <button id="btn-execute-firebase-purge" type="button" onclick="App.executeFirebasePurge()" ${canExecutePurge ? "" : "disabled"} class="w-full py-2.5 px-3 rounded-xl text-xs font-black transition ${
                  canExecutePurge
                    ? "bg-rose-600 hover:bg-rose-700 text-white shadow-sm cursor-pointer"
                    : "bg-slate-200 text-slate-500 cursor-not-allowed"
                }">
                  ${purgeState.inFlight ? "⏳ Đang thực thi xóa dữ liệu Firebase..." : "🗑️ Thực thi xóa dữ liệu Firebase RTDB"}
                </button>
              </div>

              ${purgeResultHtml}
            </div>
          </details>`
        : "";

    const html = `
      <div class="space-y-3.5">
        <div class="flex items-start justify-between gap-2">
          <div>
            <div class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-black uppercase mb-1 ${
              isPocketBase ? "bg-violet-100 text-violet-900" : "bg-sky-100 text-sky-900"
            }">
              <span class="w-2 h-2 rounded-full ${isPocketBase ? "bg-violet-500" : "bg-sky-500"} live-dot"></span>
              <span>ĐANG CHẠY: ${isPocketBase ? "POCKETBASE VPS (CHÍNH)" : "FIREBASE RTDB (DỰ PHÒNG)"}</span>
            </div>
          </div>
          <span class="text-[10px] font-bold text-slate-400">Alt+D</span>
        </div>

        ${overrideBannerHtml}
        ${standbyBadgeHtml}
        ${failoverStateBoxHtml}
        ${schemaStatusHtml}
        ${errorAlertHtml}
        ${activeEngineDetailHtml}
        ${pbAuthBoxHtml}

        <div class="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-center text-[11px]">
          <div class="rounded-xl bg-slate-50 border border-slate-200 p-2">
            <div class="text-slate-500 font-semibold">PocketBase R / W</div>
            <div class="font-black text-violet-900 tabular-nums text-xs">${st.pbHits || 0} / ${st.pbWrites || 0} (${st.pbSseEvents || 0} SSE)</div>
          </div>
          <div class="rounded-xl bg-slate-50 border border-slate-200 p-2">
            <div class="text-slate-500 font-semibold">Peak RTDB (WS)</div>
            <div class="font-black text-slate-900 tabular-nums text-xs">${report ? `${report.connections.peakWsTotal}/${report.connections.sparkLimit}` : `${wsPeak}/100`}</div>
          </div>
          <div class="rounded-xl bg-slate-50 border border-slate-200 p-2">
            <div class="text-slate-500 font-semibold">Băng thông RTDB</div>
            <div class="font-black text-slate-900 tabular-nums text-xs">${report ? `${escapeHtml(report.rtdbBandwidth.formattedRead)} / ${escapeHtml(report.rtdbBandwidth.formattedWritten)}` : `${st.rtdbWrites}`}</div>
          </div>
          <div class="rounded-xl bg-slate-50 border border-slate-200 p-2">
            <div class="text-slate-500 font-semibold">Edge HIT / Rate</div>
            <div class="font-black text-emerald-700 tabular-nums text-xs">${st.edgeCacheHits || st.edgeHits || 0} • ${escapeHtml(edgeHitPctText)}</div>
          </div>
        </div>

        <div class="rounded-xl bg-slate-50 border border-slate-200 p-2.5 flex items-center justify-between text-[11px]">
          <span class="text-slate-500 font-semibold">Đồng bộ cuối (${st.pbHits || 0} PB • ${st.rtdbEvents || 0} RTDB / ${st.rtdbRestHits || 0} REST)</span>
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
            isPocketBase ? "bg-sky-600 hover:bg-sky-700" : "bg-violet-600 hover:bg-violet-700"
          } text-white text-xs sm:text-sm font-extrabold shadow-sm transition flex items-center justify-between gap-2 text-left">
            <div>
              <div>⇄ Chuyển Toàn Hệ Thống sang ${oppositeLabel}</div>
              <div class="text-[11px] font-normal opacity-90">Tự đồng bộ &amp; kiểm chứng checksum 100% điểm số trước khi chuyển</div>
            </div>
            <span class="px-2 py-1 rounded-lg bg-white/20 text-[11px] font-black shrink-0">Đổi ngay</span>
          </button>

          <div class="grid grid-cols-2 gap-2">
            <button type="button" onclick="App.syncStandbyNow()" class="py-2 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold transition">
              🔄 Chép dự phòng sang ${isPocketBase ? "RTDB" : "PocketBase"}
            </button>
            <button type="button" onclick="App.verifyEngineParityUI()" class="py-2 px-3 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-bold transition">
              🔍 Kiểm tra khớp 2 DB
            </button>
          </div>

          <div class="grid ${canShowRollbackBtn ? "grid-cols-3" : "grid-cols-2"} gap-2">
            <button type="button" onclick="App.switchDeviceOnlyEngine('${oppositeEngine}')" class="py-2 px-2.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-[11px] font-bold transition">
              📱 Thử máy này (${oppositeEngine === "rtdb" ? "RTDB" : "PB"})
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
        </div>
        ${firebasePurgeDetailsHtml}
      </div>
    `;

    modalBody.innerHTML = html;
  },

  renderEngineSwitchModal(app) {
    return this.renderEngineControlUI(app);
  },

  renderPreflightModal(app) {
    const bodyEl = document.getElementById("modal-preflight-body");
    const subEl = document.getElementById("preflight-modal-subtitle");
    const headerBadge = document.getElementById("btn-admin-preflight-badge");
    const report = app?.state?.preflightReport || null;
    const isLoading = Boolean(app?.state?.preflightLoading);

    if (headerBadge) {
      if (report && report.counts) {
        const meta = PREFLIGHT_BANNER_META[report.overall] || PREFLIGHT_BANNER_META.WARNING;
        headerBadge.classList.remove("hidden");
        headerBadge.className = `px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums ${meta.headerBadgeCls}`;
        if (report.counts.blocked > 0) {
          headerBadge.textContent = `${report.counts.blocked} chặn`;
        } else if (report.counts.warning > 0) {
          headerBadge.textContent = `${report.counts.warning} lưu ý`;
        } else {
          headerBadge.textContent = "OK";
        }
      } else {
        headerBadge.classList.add("hidden");
      }
    }

    if (!bodyEl) return;

    const tourName = app?.state?.tournament?.settings?.name || "Giải đấu hiện tại";
    if (isLoading) {
      if (subEl) subEl.textContent = `${tourName} • Đang rà soát 10 hạng mục...`;
      bodyEl.innerHTML = `
        <div class="rounded-2xl bg-white border border-slate-200 p-8 flex flex-col items-center justify-center gap-3 text-center">
          <svg class="w-7 h-7 animate-spin text-emerald-600" viewBox="0 0 24 24" fill="none">
            <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
            <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"></path>
          </svg>
          <div class="text-sm font-extrabold text-slate-800">Đang kiểm tra 10 hạng mục tiền khởi hành...</div>
          <div class="text-xs text-slate-500">Đang đối chiếu HDC, ID Golfer, Cụm sân, Mã PIN, Parity, Backup, Edge &amp; Service Worker.</div>
        </div>
      `;
      return;
    }

    if (!report || !Array.isArray(report.checks)) {
      if (subEl) subEl.textContent = `${tourName} • Chưa có kết quả kiểm tra`;
      bodyEl.innerHTML = `
        <div class="rounded-2xl bg-white border border-dashed border-slate-300 p-6 text-center space-y-2">
          <div class="text-sm font-extrabold text-slate-700">Chưa chạy kiểm tra trước giải.</div>
          <button type="button" onclick="App.runAdminPreflight()" class="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold transition">
            🩺 Chạy kiểm tra ngay
          </button>
        </div>
      `;
      return;
    }

    const overallMeta = PREFLIGHT_BANNER_META[report.overall] || PREFLIGHT_BANNER_META.WARNING;
    const counts = report.counts || { ok: 0, warning: 0, blocked: 0, total: report.checks.length };
    if (subEl) {
      const checkedTime = report.checkedAt ? app.formatTimestampVN?.(Date.parse(report.checkedAt)) || "" : "";
      subEl.textContent = `${tourName}${checkedTime ? ` • Kiểm tra lúc ${checkedTime}` : ""}`;
    }

    const checksHtml = report.checks
      .map((check, idx) => {
        const st = String(check.status || "WARNING").toUpperCase();
        const itemMeta = PREFLIGHT_ITEM_META[st] || PREFLIGHT_ITEM_META.WARNING;
        const details = Array.isArray(check.details) ? check.details : [];
        const visibleDetails = details.slice(0, 5);
        const extraCount = Math.max(0, details.length - visibleDetails.length);

        const detailsHtml =
          visibleDetails.length > 0
            ? `<ul class="mt-2 space-y-1 text-[11px] text-slate-700 list-disc pl-4">
                ${visibleDetails.map((d) => `<li>${escapeHtml(String(d))}</li>`).join("")}
                ${extraCount > 0 ? `<li class="font-bold text-slate-500 list-none -ml-4">+${extraCount} mục khác</li>` : ""}
              </ul>`
            : "";

        const hasAction = Boolean(check.jumpAction);
        const showActionBtn = hasAction && st !== "OK";
        const jumpActionSafe = escapeHtml(escapeJsStr(String(check.jumpAction || "")));
        const jumpArgSafe = escapeHtml(escapeJsStr(String(check.jumpArg || "")));
        const actionBtnHtml = showActionBtn
          ? `<button type="button" onclick="App.jumpToPreflightIssue('${jumpActionSafe}', '${jumpArgSafe}')" class="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-extrabold transition shrink-0">
              ${escapeHtml(check.actionLabel || "Mở tới phần sửa →")}
            </button>`
          : "";

        return `
          <div class="rounded-2xl border ${itemMeta.cardCls} p-3.5 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="text-[11px] font-mono font-bold text-slate-400">#${idx + 1}</span>
                <span class="px-2 py-0.5 rounded-full border text-[10px] font-black uppercase ${itemMeta.pillCls}">${escapeHtml(itemMeta.label)}</span>
                <span class="text-xs sm:text-sm font-black text-slate-900">${escapeHtml(String(check.title || ""))}</span>
              </div>
              <div class="text-xs text-slate-700 font-medium mt-1 leading-relaxed">${escapeHtml(String(check.summary || ""))}</div>
              ${detailsHtml}
            </div>
            ${actionBtnHtml}
          </div>
        `;
      })
      .join("");

    bodyEl.innerHTML = `
      <div class="rounded-2xl border-2 ${overallMeta.bannerCls} p-4 flex flex-wrap items-center justify-between gap-3">
        <div class="min-w-0">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="px-2.5 py-0.5 rounded-full text-[11px] font-black uppercase ${overallMeta.pillCls}">${escapeHtml(String(report.overall || "WARNING"))}</span>
            <h4 class="text-sm sm:text-base font-black">${overallMeta.icon} ${escapeHtml(overallMeta.title)}</h4>
          </div>
          <p class="text-xs opacity-90 mt-1">Đã kiểm tra ${escapeHtml(String(counts.total))} hạng mục an toàn trước giờ tee-off / phát hành kết quả.</p>
        </div>
        <div class="flex items-center gap-2 text-xs font-black tabular-nums shrink-0">
          <span class="px-2.5 py-1 rounded-xl bg-emerald-100 text-emerald-900 border border-emerald-300">OK: ${escapeHtml(String(counts.ok))}</span>
          <span class="px-2.5 py-1 rounded-xl bg-amber-100 text-amber-950 border border-amber-300">Cảnh báo: ${escapeHtml(String(counts.warning))}</span>
          <span class="px-2.5 py-1 rounded-xl bg-rose-100 text-rose-900 border border-rose-300">Chặn: ${escapeHtml(String(counts.blocked))}</span>
        </div>
      </div>

      <div class="space-y-2.5">
        ${checksHtml}
      </div>
    `;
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
