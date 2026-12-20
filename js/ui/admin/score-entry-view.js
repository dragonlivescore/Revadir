/**
 * ============================================================================
 * ADMIN NHẬP ĐIỂM TAY — TRANG TOÀN MÀN HÌNH (ĐẤU GẬY TRÊN MÁY TÍNH)
 * ============================================================================
 * Bố cục 2 cột tối ưu cho tốc độ nhập liệu bằng bàn phím:
 * - Cột trái: Ô tìm nhanh tên Golfer / Số nhóm (gõ đến đâu lọc tức thì đến đấy,
 *   KHÔNG vẽ lại input nên gõ Telex/VNI mượt 100%) + lọc trạng thái / cụm sân + danh sách Flight.
 * - Cột phải: Thẻ nhập điểm 2 hàng 9 hố (1/10..9/18 theo cụm sân AB/BC/CA) + OUT/IN + Gross/HC/Net.
 * - Tối ưu hiệu năng: Mỗi lần gõ phím chỉ patch trực tiếp ô & tổng của đúng golfer vừa sửa,
 *   KHÔNG thay thế toàn bộ 72 ô DOM để giữ focus mượt ở tốc độ gõ cao.
 * - Chống XSS: Toàn bộ mục động dùng thuộc tính `data-se-*` + Event Delegation (không dùng `onclick` chứa chuỗi động).
 */

import { getCourseData, normalizeActiveCourseCombos, normalizeCourseComboId } from "../../config/courses.js";
import {
  StrokePlayEngine,
  isAutoSys36Hdc,
  isPeoriaFormat,
  normalizePeoriaConfig
} from "../../engines/stroke-play-engine.js";
import { DataService } from "../../services/data-service.js";
import { escapeHtml } from "../../utils/dom.js";
import { formatDivShortLabel } from "./helpers.js";
import {
  classifyCell,
  computeDisplayMetrics,
  computeFlightProgress,
  countMissing,
  getFormatDisplayMeta,
  halfTotals,
  searchFlightsAndGolfers
} from "./score-entry-model.js";

function pad3(n) {
  return String(Number(n) || 0).padStart(3, "0");
}

function cellClass(symbol, isActive, isReadOnly, isChanged, isPending = false) {
  const base =
    "se-cell w-10 h-9 text-center text-sm font-black tabular-nums rounded-[4px] outline-none transition-colors caret-transparent select-none ";
  let tone = "border border-slate-400 bg-white text-slate-900";
  if (symbol === "birdie") tone = "border-2 border-blue-600 bg-white text-slate-900";
  else if (symbol === "eagle") tone = "border-2 border-red-600 bg-white text-slate-900";
  else if (symbol === "double") tone = "border border-slate-400 bg-amber-50 text-amber-950";
  if (isChanged && !isActive) tone += " shadow-[inset_0_0_0_1px_rgba(16,185,129,0.55)]";
  if (isReadOnly) tone += " opacity-65 cursor-not-allowed bg-slate-100";
  const active = isActive
    ? isPending
      ? " ring-2 ring-amber-500 !bg-amber-100 border-amber-600"
      : " ring-2 ring-emerald-600 !bg-yellow-100 border-emerald-700"
    : "";
  return base + tone + active;
}

function formatCellDisplay(v, isPending, pendingOrigin = "") {
  if (isPending) {
    return pendingOrigin === "0" ? "1·" : v === 1 ? "1_" : "1·";
  }
  return v ? String(v) : "";
}

function statBoxHtml(label, value, dataAttr, title = "") {
  return `
    <div class="flex items-center gap-1.5">
      <span class="w-[3.4rem] text-right text-[11px] font-bold text-slate-600 leading-none">${escapeHtml(label)}</span>
      <span ${dataAttr} title="${escapeHtml(title)}" class="min-w-[3.5rem] px-1.5 py-1 text-center text-sm font-black tabular-nums bg-white border border-slate-400 rounded-[4px] text-slate-900">${escapeHtml(value)}</span>
    </div>`;
}

export const adminScoreEntryMixin = {
  /** Danh sách Flight đã sắp theo số nhóm. */
  getScoreEntryFlights(app) {
    const flights = Array.isArray(app?.state?.tournament?.flights) ? [...app.state.tournament.flights] : [];
    return flights.sort((a, b) => (Number(a.flightNumber) || 0) - (Number(b.flightNumber) || 0));
  },

  /** Tính trạng thái khóa theo đồng hồ server (`DataService.nowServer()`). */
  getScoreEntryLock(app, flight) {
    try {
      const settings = app.state.tournament?.settings || {};
      const ev = StrokePlayEngine.evaluateSingleFlight(flight, settings);
      const now = typeof DataService.nowServer === "function" ? DataService.nowServer() : Date.now();
      const lock = StrokePlayEngine.getFlightLockState(flight, ev.stats, settings, now);
      // Admin được phép nhập khi giải đang ở trạng thái cấu hình (DRAFT)
      if (lock.isLocked && lock.reason === "draft") return { ...lock, isLocked: false };
      return lock;
    } catch {
      return { isLocked: false, reason: "", label: "" };
    }
  },

  /** Vẽ toàn bộ nội dung trang Nhập Điểm Tay (giữ nguyên `#se-search-input` nếu đang mở). */
  renderScoreEntryPage(app) {
    this.ensureMounted();
    const st = app.state.scoreEntry;
    if (!st) return;

    this.renderScoreEntryTopbar(app);
    this.renderScoreEntrySidebarFilters(app);
    this.renderScoreEntrySidebarList(app);
    this.renderScoreEntryMainHeader(app);
    this.renderScoreEntryLockBanner(app);
    this.renderScoreEntryHelp(app);
    this.renderScoreEntryGrid(app);
    this.renderScoreEntryReasonBar(app);
    this.renderScoreEntryFooter(app);
  },

  /** Thanh đỉnh cố định: tên giải, thể thức, tổng tiến độ toàn giải, trạng thái DB. */
  renderScoreEntryTopbar(app) {
    const settings = app.state.tournament?.settings || {};
    const flights = this.getScoreEntryFlights(app);
    const meta = getFormatDisplayMeta(settings.formatType);

    const titleEl = document.getElementById("se-topbar-title");
    const fmtEl = document.getElementById("se-topbar-format");
    const progEl = document.getElementById("se-topbar-progress");
    const connEl = document.getElementById("se-topbar-conn");

    if (titleEl) titleEl.textContent = `${settings.name || "Giải đấu"} — ${meta.titleSuffix}`;
    if (fmtEl) fmtEl.textContent = meta.badge;

    let completeCount = 0;
    for (const fl of flights) {
      if (computeFlightProgress(fl, settings).isComplete) completeCount++;
    }
    if (progEl) {
      progEl.textContent = `${completeCount}/${flights.length} nhóm đủ 18 hố`;
      progEl.className =
        completeCount === flights.length && flights.length > 0
          ? "px-2.5 py-1 rounded-full text-[11px] font-black tabular-nums bg-emerald-500/25 text-emerald-200 border border-emerald-400/40"
          : "px-2.5 py-1 rounded-full text-[11px] font-black tabular-nums bg-white/10 text-amber-200 border border-white/15";
    }

    if (connEl) {
      const conn = app.state.connection || {};
      const isFb = conn.mode === "firebase";
      const label = !isFb
        ? "Local"
        : conn.connected
          ? conn.engine === "rtdb"
            ? "RTDB Online"
            : "PocketBase Online"
          : "Mất kết nối";
      const dotCls = !isFb
        ? "bg-amber-400"
        : conn.connected
          ? "bg-emerald-400 live-dot"
          : "bg-rose-400";
      connEl.innerHTML = `<span class="w-1.5 h-1.5 rounded-full ${dotCls}"></span><span>${escapeHtml(label)}</span>`;
    }
  },

  /** Thanh bộ lọc trạng thái & cụm sân trên sidebar (không đụng tới `#se-search-input`). */
  renderScoreEntrySidebarFilters(app) {
    const st = app.state.scoreEntry;
    const host = document.getElementById("se-sidebar-filters");
    if (!st || !host) return;

    const settings = app.state.tournament?.settings || {};
    const flights = this.getScoreEntryFlights(app);
    const activeCombos = normalizeActiveCourseCombos(settings.activeCourseCombos, settings.courseCombo);

    let incompleteCount = 0;
    let completeCount = 0;
    for (const fl of flights) {
      if (computeFlightProgress(fl, settings).isComplete) completeCount++;
      else incompleteCount++;
    }

    const statusTabs = [
      { id: "all", label: `Tất cả (${flights.length})` },
      { id: "incomplete", label: `Thiếu (${incompleteCount})` },
      { id: "complete", label: `Đủ (${completeCount})` }
    ];

    const statusHtml = statusTabs
      .map((t) => {
        const active = (st.statusFilter || "all") === t.id;
        return `<button type="button" data-se-status-filter="${t.id}" class="flex-1 px-2 py-1 rounded-lg text-[11px] font-extrabold transition ${
          active
            ? "bg-emerald-700 text-white shadow-xs"
            : "bg-slate-100 hover:bg-slate-200 text-slate-700"
        }">${escapeHtml(t.label)}</button>`;
      })
      .join("");

    const courseHtml =
      activeCombos.length > 1
        ? `<div class="flex items-center gap-1 pt-1">
            ${["all", ...activeCombos]
              .map((c) => {
                const active = (st.courseFilter || "all") === c;
                return `<button type="button" data-se-course-filter="${c}" class="flex-1 px-2 py-1 rounded-md text-[10px] font-black transition ${
                  active
                    ? "bg-amber-500 text-slate-950"
                    : "bg-slate-100 hover:bg-slate-200 text-slate-600"
                }">${c === "all" ? "Mọi sân" : `Sân ${c}`}</button>`;
              })
              .join("")}
          </div>`
        : "";

    host.innerHTML = `
      <div class="flex items-center gap-1">${statusHtml}</div>
      ${courseHtml}
    `;

    // Đồng bộ nút xóa từ khóa
    const clearBtn = document.getElementById("se-search-clear");
    if (clearBtn) clearBtn.classList.toggle("hidden", !(st.searchQuery || "").trim());
  },

  /**
   * Vẽ RIÊNG danh sách kết quả tìm kiếm / danh sách Flight trên sidebar.
   * Gọi tức thời khi Admin gõ từng chữ vào `#se-search-input` mà không chạm vào ô input.
   */
  renderScoreEntrySidebarList(app) {
    const st = app.state.scoreEntry;
    const host = document.getElementById("se-sidebar-list");
    if (!st || !host) return;

    const settings = app.state.tournament?.settings || {};
    const flights = this.getScoreEntryFlights(app);
    const res = searchFlightsAndGolfers(flights, st.searchQuery || "", {
      settings,
      statusFilter: st.statusFilter || "all",
      courseFilter: st.courseFilter || "all"
    });

    const parts = [];

    // 1. Khi đang gõ từ khóa -> hiển thị danh sách Golfer khớp ngay trên đầu (Enter để chọn ngay người đầu tiên)
    if (res.query) {
      if (res.matchedGolfers.length > 0) {
        const golferRows = res.matchedGolfers
          .slice(0, 30)
          .map((g, idx) => {
            const isCurrentFlight = g.flightId === st.flightId;
            const badge =
              g.missingHoles === 0
                ? `<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-black">18/18 ✓</span>`
                : `<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-black">${g.filledHoles}/18</span>`;
            return `
              <button type="button" data-se-pick-golfer="1" data-flight-id="${escapeHtml(g.flightId)}" data-player-id="${escapeHtml(g.playerId)}"
                class="w-full text-left px-2.5 py-2 rounded-xl border transition flex items-center justify-between gap-2 ${
                  idx === 0
                    ? "border-emerald-400 bg-emerald-50/90 hover:bg-emerald-100/80"
                    : isCurrentFlight
                      ? "border-sky-300 bg-sky-50/60 hover:bg-sky-100/60"
                      : "border-slate-200 bg-white hover:border-emerald-300 hover:bg-emerald-50/40"
                }">
                <div class="min-w-0">
                  <div class="text-xs font-black text-slate-900 truncate flex items-center gap-1">
                    <span class="truncate">${escapeHtml(g.name)}</span>
                    ${g.excluded ? `<span class="px-1 py-0.2 rounded bg-rose-600 text-white text-[9px] font-black shrink-0">OB</span>` : ""}
                  </div>
                  <div class="text-[10px] font-bold text-slate-500 truncate mt-0.5">
                    Nhóm ${pad3(g.flightNumber)}${g.teeTime ? ` · ${escapeHtml(g.teeTime)}` : ""} · Sân ${escapeHtml(g.courseCombo)}${
              g.vga ? ` · ${escapeHtml(g.vga)}` : ""
            }
                  </div>
                </div>
                <div class="shrink-0 flex flex-col items-end gap-0.5">
                  ${badge}
                  ${idx === 0 ? `<span class="text-[9px] font-extrabold text-emerald-700">Enter ↵</span>` : ""}
                </div>
              </button>`;
          })
          .join("");
        parts.push(`
          <div class="space-y-1.5 pb-2 border-b border-slate-200">
            <div class="flex items-center justify-between px-1">
              <span class="text-[10px] font-black uppercase tracking-wide text-emerald-800">Golfer khớp (${res.matchedGolfers.length})</span>
              <span class="text-[10px] font-semibold text-slate-400">Bấm chọn hoặc Enter</span>
            </div>
            <div class="space-y-1">${golferRows}</div>
          </div>`);
      } else {
        parts.push(
          `<div class="px-3 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs font-bold text-amber-900">Không tìm thấy golfer khớp "${escapeHtml(st.searchQuery)}".</div>`
        );
      }
    }

    // 2. Danh sách các Flight đã lọc
    if (res.filteredFlights.length === 0) {
      if (!res.query) {
        parts.push(
          `<div class="px-3 py-6 text-center text-xs font-bold text-slate-500">Không có nhóm nào khớp bộ lọc hiện tại.</div>`
        );
      }
    } else {
      const flightItems = res.filteredFlights
        .map(({ flight, progress }) => {
          const isSelected = flight.id === st.flightId;
          const lock = this.getScoreEntryLock(app, flight);
          const namesLine = (flight.players || [])
            .map((p) => p.name)
            .filter(Boolean)
            .join(", ");
          const statusChip = progress.isComplete
            ? `<span class="px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-900 text-[10px] font-black tabular-nums">18/18 ✓</span>`
            : progress.hasAnyScore
              ? `<span class="px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-900 text-[10px] font-black tabular-nums">${progress.completedHoles}/18</span>`
              : `<span class="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-500 text-[10px] font-bold tabular-nums">0/18</span>`;

          return `
            <button type="button" data-se-select-flight="${escapeHtml(flight.id)}"
              class="w-full text-left px-2.5 py-2 rounded-xl border transition space-y-1 ${
                isSelected
                  ? "border-emerald-600 bg-emerald-50 ring-2 ring-emerald-200 shadow-xs"
                  : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50"
              }">
              <div class="flex items-center justify-between gap-1.5">
                <div class="flex items-center gap-1.5 min-w-0">
                  <span class="px-1.5 py-0.5 rounded bg-slate-900 text-amber-300 text-[11px] font-black tabular-nums shrink-0">${pad3(flight.flightNumber)}</span>
                  <span class="text-[11px] font-bold text-slate-600 truncate">${escapeHtml(flight.teeTime || "--:--")}</span>
                  <span class="text-[10px] font-extrabold text-amber-800 bg-amber-50 px-1 rounded shrink-0">${escapeHtml(progress.courseCombo)}</span>
                </div>
                <div class="flex items-center gap-1 shrink-0">
                  ${lock.isLocked ? `<span class="text-[11px]" title="${escapeHtml(lock.label)}">🔒</span>` : ""}
                  ${isSelected && st.dirty ? `<span class="w-2 h-2 rounded-full bg-amber-500 animate-pulse" title="Có thay đổi chưa lưu"></span>` : ""}
                  ${statusChip}
                </div>
              </div>
              <div class="text-[11px] font-semibold text-slate-600 truncate" title="${escapeHtml(namesLine)}">${escapeHtml(namesLine || "Chưa có golfer")}</div>
            </button>`;
        })
        .join("");

      parts.push(`
        <div class="space-y-1.5">
          ${res.query ? `<div class="px-1 text-[10px] font-black uppercase tracking-wide text-slate-500">Nhóm liên quan (${res.filteredFlights.length})</div>` : ""}
          <div class="space-y-1.5">${flightItems}</div>
        </div>`);
    }

    host.innerHTML = parts.join("");
  },

  /** Header của khu vực nhập điểm nhóm đang chọn. */
  renderScoreEntryMainHeader(app) {
    const st = app.state.scoreEntry;
    const host = document.getElementById("se-flight-header");
    if (!st || !host) return;

    const flights = this.getScoreEntryFlights(app);
    const idx = flights.findIndex((f) => f.id === st.flightId);
    const flight = flights[idx];
    if (!flight) {
      host.innerHTML = `<div class="text-sm font-bold text-slate-600">Chưa có Flight nào trong giải đấu.</div>`;
      return;
    }

    const settings = app.state.tournament?.settings || {};
    const comboId = normalizeCourseComboId(flight.courseCombo || settings.courseCombo);
    const course = getCourseData(comboId);

    const options = flights
      .map((f) => {
        const prog = computeFlightProgress(f, settings);
        const mark = prog.isComplete ? " ✓" : prog.hasAnyScore ? ` (${prog.completedHoles}/18)` : "";
        return `<option value="${escapeHtml(f.id)}" ${f.id === st.flightId ? "selected" : ""}>${pad3(f.flightNumber)}${
          f.teeTime ? " · " + escapeHtml(f.teeTime) : ""
        }${mark}</option>`;
      })
      .join("");

    host.innerHTML = `
      <div class="flex items-end gap-3 flex-wrap">
        <div>
          <div class="text-[11px] font-extrabold text-slate-600 mb-0.5">Nhóm (Group)</div>
          <select id="se-flight-select" onchange="App.scoreEntryGoToFlight(this.value)"
            class="px-2.5 py-1.5 rounded-lg border border-slate-400 bg-white text-sm font-black text-slate-900 outline-none focus:ring-2 focus:ring-emerald-500">${options}</select>
        </div>
        <div>
          <div class="text-[11px] font-extrabold text-slate-600 mb-0.5">Giờ tee</div>
          <div class="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-slate-100 text-sm font-bold text-slate-800 min-w-[4.75rem] text-center tabular-nums">${escapeHtml(flight.teeTime || "--:--")}</div>
        </div>
        <div class="pb-1.5 flex items-center gap-2 flex-wrap text-xs font-bold text-slate-600">
          <span class="px-2 py-0.5 rounded-md bg-amber-100 text-amber-950 font-black">⛳ ${escapeHtml(course.fullLabel)}</span>
          <span>Nhóm <strong class="text-slate-900">${idx + 1}/${flights.length}</strong></span>
          <span id="se-dirty-badge" class="${st.dirty ? "" : "hidden"} px-2 py-0.5 rounded-full bg-amber-200 text-amber-950 text-[11px] font-black">● Có điểm chưa lưu</span>
        </div>
        <div class="ml-auto flex items-center gap-3 pb-1">
          <label class="inline-flex items-center gap-1.5 text-xs font-extrabold text-slate-800 cursor-pointer select-none" title="Gõ 2–9 tự nhảy ô kế; gõ 1 (hoặc 0) giữ ô chờ số thứ 2 cho 10–19 (Hole-in-One: gõ 1 rồi bấm sang ô khác)">
            <input type="checkbox" ${st.quick ? "checked" : ""} onchange="App.scoreEntrySetQuick(this.checked)" class="w-4 h-4 accent-emerald-600" />
            Tự nhảy ô
          </label>
          <button type="button" id="se-btn-reset-top" onclick="App.scoreEntryResetDraft()" ${!st.dirty || st.saving ? "disabled" : ""}
            class="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-extrabold transition disabled:opacity-40 disabled:cursor-not-allowed">
            ↩ Hoàn tác nháp
          </button>
        </div>
      </div>`;
  },

  /** Banner khóa của nhóm đang chọn. */
  renderScoreEntryLockBanner(app) {
    const st = app.state.scoreEntry;
    const host = document.getElementById("se-lock-banner");
    if (!st || !host) return;

    const flight = this.getScoreEntryFlights(app).find((f) => f.id === st.flightId);
    if (!flight) {
      host.innerHTML = "";
      return;
    }

    const lock = this.getScoreEntryLock(app, flight);
    if (!lock.isLocked) {
      host.innerHTML = "";
      return;
    }

    let actionBtn = "";
    if (lock.reason === "official" || lock.reason === "archived") {
      actionBtn = `<button type="button" onclick="App.scoreEntryOpenAuditModal()" class="px-3 py-1 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white font-extrabold transition">📜 Mở Chốt Kết Quả để mở lại</button>`;
    } else if (lock.reason === "global") {
      actionBtn = `<button type="button" onclick="App.scoreEntryUnlock()" class="px-3 py-1 rounded-lg bg-amber-400 hover:bg-amber-500 text-slate-950 font-extrabold transition">🔓 Mở ngoại lệ riêng nhóm này</button>`;
    } else if (lock.reason !== "draft") {
      actionBtn = `<button type="button" onclick="App.scoreEntryUnlock()" class="px-3 py-1 rounded-lg bg-amber-400 hover:bg-amber-500 text-slate-950 font-extrabold transition">🔓 Mở khóa nhóm này</button>`;
    }

    host.innerHTML = `
      <div class="flex items-center justify-between gap-2 flex-wrap px-3.5 py-2.5 rounded-xl bg-rose-100 border border-rose-300 text-rose-950 text-xs font-bold">
        <span>🔒 ${escapeHtml(lock.label)} — hiện chỉ xem, chưa thể nhập/sửa điểm.</span>
        ${actionBtn}
      </div>`;
  },

  /** Bảng hướng dẫn phím tắt đóng/mở. */
  renderScoreEntryHelp(app) {
    const st = app.state.scoreEntry;
    const host = document.getElementById("se-help-panel");
    if (!st || !host) return;
    if (!st.helpOpen) {
      host.innerHTML = "";
      return;
    }
    host.innerHTML = `
      <div class="px-4 py-3 rounded-xl bg-sky-50 border border-sky-300 text-xs leading-relaxed text-slate-800">
        <div class="flex items-center justify-between mb-1.5">
          <span class="font-black text-sky-950">⌨️ Hướng dẫn phím tắt nhập điểm siêu tốc</span>
          <button type="button" onclick="App.scoreEntryToggleHelp()" class="text-slate-500 hover:text-slate-900 font-black">✕</button>
        </div>
        <ul class="grid md:grid-cols-2 gap-x-6 gap-y-1">
          <li><b>2–9</b>: nhập điểm và tự nhảy sang ô kế</li>
          <li><b>1 rồi 0–9</b>: nhập 10–19 (vd <b>1</b>,<b>3</b> = 13); Hole-in-One: gõ <b>1</b> rồi bấm chuột / Enter sang ô kế</li>
          <li><b>0 rồi 0–9</b>: cũng hỗ trợ nhập 10–19 (vd <b>0</b>,<b>3</b> = 13)</li>
          <li><b>Enter / Tab</b>: sang ô kế (hết hố 18 tự dừng, không nhảy sang golfer khác)</li>
          <li><b>← → ↑ ↓</b>: di chuyển 4 hướng (<b>↑/↓</b> để chuyển giữa các golfer)</li>
          <li><b>Delete / Backspace</b>: xóa ô (ô trống bấm Backspace lùi về ô trước trong cùng golfer)</li>
          <li><b>- hoặc X</b>: bỏ trống (nhặt bóng / chưa chơi) &amp; đi tiếp</li>
          <li><b>Ctrl+S</b>: lưu nhóm · <b>Ctrl+→ / Ctrl+←</b>: lưu &amp; sang nhóm sau / trước · <b>Ctrl+K / F2</b>: tìm tên</li>
        </ul>
        <p class="mt-1.5 text-[11px] text-slate-600">
          Tắt <b>Tự nhảy ô</b> để gõ số 2 chữ số (1–25), chuyển ô bằng Enter/Tab.
          Viền <span class="text-blue-700 font-bold">xanh</span> = Birdie · viền <span class="text-red-700 font-bold">đỏ</span> = Eagle trở lên · nền vàng nhạt = Double Bogey+.
        </p>
      </div>`;
  },

  /** Vẽ toàn bộ lưới điểm của nhóm hiện tại (gọi khi đổi nhóm / lưu / reset / live sync). */
  renderScoreEntryGrid(app) {
    const st = app.state.scoreEntry;
    const host = document.getElementById("se-grid");
    if (!st || !host) return;
    const flight = this.getScoreEntryFlights(app).find((f) => f.id === st.flightId);
    if (!flight) {
      host.innerHTML = `<div class="rounded-xl bg-white border border-slate-200 p-8 text-center text-sm font-bold text-slate-500">Chưa có Flight nào để nhập điểm.</div>`;
      return;
    }

    const settings = app.state.tournament?.settings || {};
    const divisions = StrokePlayEngine.normalizeDivisions(settings.divisions);
    const comboId = normalizeCourseComboId(flight.courseCombo || settings.courseCombo);
    const course = getCourseData(comboId);
    const lock = this.getScoreEntryLock(app, flight);
    const readOnly = lock.isLocked || st.saving;
    const metaLocked = lock.reason === "official" || lock.reason === "archived" || st.saving;
    const players = Array.isArray(st.playerDrafts) && st.playerDrafts.length > 0 ? st.playerDrafts : flight.players || [];

    let evaluated = [];
    try {
      evaluated = StrokePlayEngine.evaluateSingleFlight({ ...flight, players, scores: st.draft }, settings).players;
    } catch {
      evaluated = [];
    }
    const missing = countMissing(st.draft, course, players);

    const front = course.holes.slice(0, 9);
    const back = course.holes.slice(9, 18);
    const isPeoria = isPeoriaFormat(settings.formatType);
    const peoriaCfg = isPeoria ? normalizePeoriaConfig(settings.peoriaConfig, settings.formatType) : null;
    const hiddenHoleSet = isPeoria ? new Set(peoriaCfg.hiddenHolesByCombo[comboId] || []) : new Set();

    const holeLabelHtml = (h) => {
      const star = hiddenHoleSet.has(h.holeNumber)
        ? `<span class="text-amber-600" title="Hố ẩn Peoria">★</span>`
        : "";
      return `<div class="w-10 h-4 text-center text-[11px] font-black text-slate-800 leading-4 tabular-nums whitespace-nowrap">${h.holeNumber}${star}</div>`;
    };
    const frontHeaderCols = front.map(holeLabelHtml).join("");
    const backHeaderCols = back.map(holeLabelHtml).join("");

    const peoriaWarningHtml =
      isPeoria && (hiddenHoleSet.size === 0 || hiddenHoleSet.size !== peoriaCfg.hiddenHoleCount)
        ? `
          <div class="rounded-xl bg-amber-50 border border-amber-300 px-3.5 py-2.5 flex items-center justify-between gap-2 flex-wrap">
            <span class="text-xs font-bold text-amber-950">
              ⚠️ ${
                hiddenHoleSet.size === 0
                  ? `Sân ${escapeHtml(comboId)} chưa chọn hố ẩn Peoria (cần ${peoriaCfg.hiddenHoleCount} hố) nên chưa tính được Peoria HDC.`
                  : `Sân ${escapeHtml(comboId)} mới chọn ${hiddenHoleSet.size}/${peoriaCfg.hiddenHoleCount} hố ẩn Peoria.`
              }
            </span>
            <button type="button" onclick="App.scoreEntryOpenSetup()"
              class="px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-black transition shrink-0">
              ⚙️ Chọn hố ẩn ngay
            </button>
          </div>
        `
        : "";

    const blocks = players
      .map((p, pIdx) => {
        const ev = evaluated.find((e) => e.id === p.id) || {};
        const sc = st.draft[p.id] || {};
        const baseSc = st.baseline?.[p.id] || {};
        const totals = halfTotals(sc, course);
        const metrics = computeDisplayMetrics(ev, settings.formatType);
        const m = missing[p.id] || 0;
        const isGuestAutoOB = Boolean(ev.excludedByGuestPolicy);
        const isOB = Boolean(p.excluded === true) || isGuestAutoOB;
        const obLocked = metaLocked || (isGuestAutoOB && p.excluded !== true);

        const blankSys36 = isAutoSys36Hdc(p.hdc, p.useSystem36);
        const hdcInputVal = isPeoria ? "" : blankSys36 ? "" : String(Math.round(Number(p.hdc) || 0));
        const autoDivName = isPeoria
          ? peoriaCfg.autoAssignDivision !== false
            ? ev.peoriaReady && ev.peoriaHdc !== null && ev.peoriaHdc !== undefined
              ? StrokePlayEngine.resolveDivisionForPlayer("", ev.peoriaHdc, divisions).division.name
              : "Peoria"
            : StrokePlayEngine.resolveDivisionForPlayer("", Number(p.hdc) > -900 ? Number(p.hdc) || 0 : 0, divisions).division.name
          : blankSys36
            ? ev.played > 0 && ev.sys36Hdc !== null && ev.sys36Hdc !== undefined
              ? StrokePlayEngine.resolveDivisionForPlayer("", ev.sys36Hdc, divisions).division.name
              : "Sys36"
            : StrokePlayEngine.resolveDivisionForPlayer("", Number(p.hdc) || 0, divisions).division.name;
        const currentDivId = String(p.divisionId || "").trim();

        const divOptionsHtml = [
          `<option value="" data-se-autodiv-opt="${pIdx}" ${currentDivId === "" ? "selected" : ""}>Tự động (${escapeHtml(autoDivName)})</option>`,
          ...divisions.map(
            (d) => `<option value="${escapeHtml(d.id)}" ${currentDivId === d.id ? "selected" : ""}>${escapeHtml(formatDivShortLabel(d.name))}</option>`
          )
        ].join("");

        const rowHtml = (holes, offset) =>
          holes
            .map((h, c) => {
              const i = offset + c;
              const hk = String(h.holeNumber);
              const v = sc[hk] ?? null;
              const baseV = baseSc[hk] ?? null;
              const isActive = st.active && st.active.p === pIdx && st.active.i === i;
              const pending = isActive && st.pendingTens;
              const symbol = classifyCell(v, h.par);
              const shown = formatCellDisplay(v, pending, st.pendingOrigin);
              return `<input type="text" readonly inputmode="numeric" autocomplete="off" tabindex="${isActive ? 0 : -1}"
                data-se-cell="1" data-p="${pIdx}" data-i="${i}" value="${shown}"
                aria-label="${escapeHtml(p.name)} hố ${h.holeNumber}"
                class="${cellClass(symbol, isActive, readOnly, v !== baseV, pending)}" />`;
            })
            .join("");

        const missingText = isGuestAutoOB
          ? "OB tự động (Khách mời)"
          : isOB
            ? "OB · Không tính điểm"
            : m === 0
              ? "đủ 18 hố ✓"
              : m < 18
                ? `thiếu ${m} hố`
                : "chưa nhập";
        const missingCls = isOB
          ? "text-rose-700 font-black"
          : m === 0
            ? "text-emerald-700"
            : m < 18
              ? "text-amber-700"
              : "text-slate-400";

        return `
          <div data-se-player-card="${pIdx}" class="flex flex-wrap xl:flex-nowrap items-center gap-x-3.5 gap-y-2.5 rounded-xl border p-3 shadow-xs transition ${
          isOB ? "border-rose-300 bg-rose-50/70 opacity-80" : "border-slate-300 bg-[#f5f3ee]"
        }">
            <div class="w-full xl:w-64 shrink-0 space-y-1.5">
              <div class="flex items-center gap-1.5">
                <span class="text-xs font-black text-slate-400 shrink-0 w-4">${pIdx + 1}.</span>
                <input type="text" data-se-meta-name="${pIdx}" value="${escapeHtml(p.name)}" ${metaLocked ? "disabled" : ""}
                  placeholder="Họ và tên Golfer" title="Sửa trực tiếp tên Golfer"
                  class="flex-1 min-w-0 px-2 py-1 bg-white border border-slate-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100 rounded-[4px] text-[13px] font-black text-slate-900 outline-none disabled:opacity-65 disabled:cursor-not-allowed ${
                    isOB ? "line-through text-rose-900" : ""
                  }" />
              </div>

              <div class="flex items-center gap-1.5 flex-wrap pl-5">
                <label class="inline-flex items-center gap-1 text-[11px] font-bold text-slate-600" title="${isPeoria ? "Peoria tự tính HDC" : "Sửa HDC (để trống = System 36)"}">
                  <span>HDC</span>
                  <input type="number" step="1" min="-10" max="60" data-se-meta-hdc="${pIdx}" value="${escapeHtml(hdcInputVal)}" ${metaLocked || isPeoria ? "disabled" : ""}
                    ${isPeoria ? 'readonly title="Peoria tự tính HDC"' : ""}
                    placeholder="${isPeoria ? "Peoria" : "S36"}"
                    class="w-12 px-1 py-0.5 text-center bg-white border border-slate-400 focus:border-emerald-600 rounded-[4px] text-xs font-black tabular-nums text-slate-900 outline-none disabled:opacity-65 disabled:cursor-not-allowed" />
                </label>

                <select data-se-meta-div="${pIdx}" ${metaLocked ? "disabled" : ""} title="Tự động phân bảng theo HDC hoặc chọn cứng bảng thủ công"
                  class="px-1.5 py-0.5 bg-white border border-slate-400 focus:border-emerald-600 rounded-[4px] text-[11px] font-extrabold text-slate-900 outline-none max-w-[7.5rem] disabled:opacity-65 disabled:cursor-not-allowed">
                  ${divOptionsHtml}
                </select>

                <label class="ml-auto inline-flex items-center gap-1 px-1.5 py-0.5 rounded border select-none text-[11px] font-black transition ${
                  obLocked ? "opacity-75 cursor-not-allowed " : "cursor-pointer "
                }${
                  isOB
                    ? "bg-rose-600 border-rose-700 text-white"
                    : "bg-white border-slate-300 text-slate-600 hover:border-rose-400 hover:text-rose-700"
                }" title="${
                  isGuestAutoOB && p.excluded !== true
                    ? "Tự động OB theo cấu hình Khách mời (KM) — thay đổi ở mục Cấu hình giải đấu"
                    : "Tích OB để ẩn Golfer khỏi BXH chính (vẫn giữ nguyên điểm đã nhập)"
                }">
                  <input type="checkbox" data-se-meta-ob="${pIdx}" ${isOB ? "checked" : ""} ${obLocked ? "disabled" : ""} class="w-3.5 h-3.5 accent-rose-600 cursor-pointer" />
                  <span>${isGuestAutoOB && p.excluded !== true ? "OB·KM" : "OB"}</span>
                </label>
              </div>

              <div class="flex items-center gap-2 text-[11px] font-bold text-slate-500 pl-5 flex-wrap">
                ${p.vga ? `<span class="text-[10px] font-mono text-slate-500">${escapeHtml(p.vga)}</span>` : ""}
                <span data-se-missing="${pIdx}" class="${missingCls}">${missingText}</span>
                <button type="button"
                  data-flight-id="${escapeHtml(flight.id)}"
                  data-player-id="${escapeHtml(p.id)}"
                  onclick="App.scoreScanTogglePlayerPaperVerified(this.dataset.flightId, this.dataset.playerId)"
                  title="${Number(p.paperVerifiedAt) > 0 ? "Đã đối chiếu thẻ giấy — bấm để bỏ dấu" : "Bấm để đánh dấu đã đối chiếu thẻ giấy"}"
                  class="px-1.5 py-0.5 rounded border text-[10px] font-black transition ${
                    Number(p.paperVerifiedAt) > 0
                      ? "bg-emerald-100 border-emerald-300 text-emerald-800 hover:bg-emerald-200"
                      : "bg-white border-slate-300 text-slate-500 hover:border-emerald-400 hover:text-emerald-700"
                  }">${Number(p.paperVerifiedAt) > 0 ? "✓ Giấy" : "Chưa đối chiếu"}</button>
              </div>
            </div>

            <div class="shrink-0">
              <div class="flex gap-[4px] mb-1">${frontHeaderCols}</div>
              <div class="flex gap-[4px] mb-[4px]">${rowHtml(front, 0)}</div>
              <div class="flex gap-[4px]">${rowHtml(back, 9)}</div>
              <div class="flex gap-[4px] mt-1">${backHeaderCols}</div>
            </div>

            <div class="flex flex-col gap-[4px] shrink-0">
              <span data-se-out="${pIdx}" class="w-12 h-9 flex items-center justify-center text-sm font-black tabular-nums bg-white border border-slate-400 rounded-[4px] ${
          totals.outN ? "text-slate-900" : "text-slate-300"
        }" title="Tổng 9 hố đầu (OUT)">${totals.outN ? totals.out : "–"}</span>
              <span data-se-in="${pIdx}" class="w-12 h-9 flex items-center justify-center text-sm font-black tabular-nums bg-white border border-slate-400 rounded-[4px] ${
          totals.inN ? "text-slate-900" : "text-slate-300"
        }" title="Tổng 9 hố sau (IN)">${totals.inN ? totals.inn : "–"}</span>
            </div>

            <div class="flex flex-col gap-1 shrink-0 xl:ml-auto">
              ${statBoxHtml("Gross", metrics.grossText, `data-se-gross="${pIdx}"`)}
              ${statBoxHtml("HC", metrics.hcText, `data-se-hc="${pIdx}"`)}
              ${statBoxHtml(
                metrics.netLabel,
                metrics.isProvisionalNet ? `${metrics.netText}*` : metrics.netText,
                `data-se-net="${pIdx}"`,
                metrics.isProvisionalNet ? "Điểm Net System 36 tạm tính (chưa đủ 18 hố)" : ""
              )}
            </div>
          </div>`;
      })
      .join("");

    host.innerHTML = `<div class="space-y-2.5">${peoriaWarningHtml}${blocks || `<p class="text-sm font-bold text-slate-600 p-4">Flight này chưa có golfer.</p>`}</div>`;
    host.dataset.readonly = readOnly ? "1" : "0";
  },

  /**
   * Cập nhật DOM cục bộ siêu nhanh sau mỗi phím gõ:
   * - Chỉ cập nhật 1–2 ô bị đổi focus/giá trị + dòng tổng của đúng golfer vừa sửa.
   * - Giữ nguyên toàn bộ DOM các ô khác nên gõ liên tục không giật, không trượt focus.
   */
  patchScoreEntryAfterKey(app, prevPos, nextPos, editedPlayerIdx = -1) {
    const st = app.state.scoreEntry;
    const host = document.getElementById("se-grid");
    if (!st || !host) return false;

    const flight = this.getScoreEntryFlights(app).find((f) => f.id === st.flightId);
    if (!flight) return false;
    const settings = app.state.tournament?.settings || {};
    const divisions = StrokePlayEngine.normalizeDivisions(settings.divisions);
    const course = getCourseData(normalizeCourseComboId(flight.courseCombo || settings.courseCombo));
    const readOnly = host.dataset.readonly === "1" || st.saving;
    const players = Array.isArray(st.playerDrafts) && st.playerDrafts.length > 0 ? st.playerDrafts : flight.players || [];

    const updateCellEl = (pos) => {
      if (!pos) return;
      const el = host.querySelector(`[data-se-cell][data-p="${pos.p}"][data-i="${pos.i}"]`);
      const player = players[pos.p];
      const hole = course.holes[pos.i];
      if (!el || !player || !hole) return;

      const hk = String(hole.holeNumber);
      const v = st.draft[player.id]?.[hk] ?? null;
      const baseV = st.baseline?.[player.id]?.[hk] ?? null;
      const isActive = st.active && st.active.p === pos.p && st.active.i === pos.i;
      const pending = isActive && st.pendingTens;
      const symbol = classifyCell(v, hole.par);

      el.value = formatCellDisplay(v, pending, st.pendingOrigin);
      el.tabIndex = isActive ? 0 : -1;
      el.className = cellClass(symbol, isActive, readOnly, v !== baseV, pending);
    };

    updateCellEl(prevPos);
    if (nextPos && (!prevPos || nextPos.p !== prevPos.p || nextPos.i !== prevPos.i)) {
      updateCellEl(nextPos);
    }

    if (editedPlayerIdx >= 0 && players[editedPlayerIdx]) {
      this._patchSinglePlayerSummary(host, flight, players, editedPlayerIdx, st, course, settings, divisions);
    }

    this._syncScoreEntryDirtyChrome(app);
    return true;
  },

  /** Cập nhật cục bộ thông số của 1 golfer khi sửa Tên / HDC / Bảng (giữ nguyên focus ô đang gõ). */
  patchScoreEntryPlayerMeta(app, pIdx) {
    const st = app.state.scoreEntry;
    const host = document.getElementById("se-grid");
    if (!st || !host) return;
    const flight = this.getScoreEntryFlights(app).find((f) => f.id === st.flightId);
    if (!flight) return;
    const settings = app.state.tournament?.settings || {};
    const divisions = StrokePlayEngine.normalizeDivisions(settings.divisions);
    const course = getCourseData(normalizeCourseComboId(flight.courseCombo || settings.courseCombo));
    const players = Array.isArray(st.playerDrafts) && st.playerDrafts.length > 0 ? st.playerDrafts : flight.players || [];
    if (!players[pIdx]) return;

    this._patchSinglePlayerSummary(host, flight, players, pIdx, st, course, settings, divisions);
    this._syncScoreEntryDirtyChrome(app);
  },

  _patchSinglePlayerSummary(host, flight, players, pIdx, st, course, settings, divisions) {
    const player = players[pIdx];
    const sc = st.draft[player.id] || {};
    const totals = halfTotals(sc, course);
    const missingMap = countMissing(st.draft, course, [player]);
    const m = missingMap[player.id] || 0;

    let ev = null;
    try {
      const evalRes = StrokePlayEngine.evaluateSingleFlight({ ...flight, players, scores: st.draft }, settings);
      ev = evalRes.players.find((e) => e.id === player.id) || null;
    } catch {
      ev = null;
    }
    const isGuestAutoOB = Boolean(ev?.excludedByGuestPolicy);
    const isOB = Boolean(player.excluded === true) || isGuestAutoOB;
    const metrics = computeDisplayMetrics(ev, settings.formatType);

    const outEl = host.querySelector(`[data-se-out="${pIdx}"]`);
    if (outEl) {
      outEl.textContent = totals.outN ? String(totals.out) : "–";
      outEl.className = `w-12 h-9 flex items-center justify-center text-sm font-black tabular-nums bg-white border border-slate-400 rounded-[4px] ${
        totals.outN ? "text-slate-900" : "text-slate-300"
      }`;
    }
    const inEl = host.querySelector(`[data-se-in="${pIdx}"]`);
    if (inEl) {
      inEl.textContent = totals.inN ? String(totals.inn) : "–";
      inEl.className = `w-12 h-9 flex items-center justify-center text-sm font-black tabular-nums bg-white border border-slate-400 rounded-[4px] ${
        totals.inN ? "text-slate-900" : "text-slate-300"
      }`;
    }
    const grossEl = host.querySelector(`[data-se-gross="${pIdx}"]`);
    if (grossEl) grossEl.textContent = metrics.grossText;
    const hcEl = host.querySelector(`[data-se-hc="${pIdx}"]`);
    if (hcEl) hcEl.textContent = metrics.hcText;
    const netEl = host.querySelector(`[data-se-net="${pIdx}"]`);
    if (netEl) {
      netEl.textContent = metrics.isProvisionalNet ? `${metrics.netText}*` : metrics.netText;
      netEl.title = metrics.isProvisionalNet ? "Điểm Net System 36 tạm tính (chưa đủ 18 hố)" : "";
    }
    const missEl = host.querySelector(`[data-se-missing="${pIdx}"]`);
    if (missEl) {
      missEl.textContent = isGuestAutoOB
        ? "OB tự động (Khách mời)"
        : isOB
          ? "OB · Không tính điểm"
          : m === 0
            ? "đủ 18 hố ✓"
            : m < 18
              ? `thiếu ${m} hố`
              : "chưa nhập";
      missEl.className = isOB
        ? "text-rose-700 font-black"
        : m === 0
          ? "text-emerald-700"
          : m < 18
            ? "text-amber-700"
            : "text-slate-400";
    }
    const autoDivOpt = host.querySelector(`[data-se-autodiv-opt="${pIdx}"]`);
    if (autoDivOpt) {
      const isPeoria = isPeoriaFormat(settings.formatType);
      const peoriaCfg = isPeoria ? normalizePeoriaConfig(settings.peoriaConfig, settings.formatType) : null;
      const blankSys36 = isAutoSys36Hdc(player.hdc, player.useSystem36);
      const autoDivName = isPeoria
        ? peoriaCfg.autoAssignDivision !== false
          ? ev && ev.peoriaReady && ev.peoriaHdc !== null && ev.peoriaHdc !== undefined
            ? StrokePlayEngine.resolveDivisionForPlayer("", ev.peoriaHdc, divisions).division.name
            : "Peoria"
          : StrokePlayEngine.resolveDivisionForPlayer("", Number(player.hdc) > -900 ? Number(player.hdc) || 0 : 0, divisions).division.name
        : blankSys36
          ? ev && ev.played > 0 && ev.sys36Hdc !== null && ev.sys36Hdc !== undefined
            ? StrokePlayEngine.resolveDivisionForPlayer("", ev.sys36Hdc, divisions).division.name
            : "Sys36"
          : StrokePlayEngine.resolveDivisionForPlayer("", Number(player.hdc) || 0, divisions).division.name;
      autoDivOpt.textContent = `Tự động (${autoDivName})`;
    }
  },

  _syncScoreEntryDirtyChrome(app) {
    const st = app.state.scoreEntry;
    if (!st) return;
    const dirtyBadge = document.getElementById("se-dirty-badge");
    if (dirtyBadge) dirtyBadge.classList.toggle("hidden", !st.dirty);
    const resetTopBtn = document.getElementById("se-btn-reset-top");
    if (resetTopBtn) resetTopBtn.disabled = !st.dirty || st.saving;
    this.renderScoreEntryFooter(app);
  },

  /** Thanh nhập lý do sửa điểm đã lưu (riêng biệt để không mất focus khi đang gõ). */
  renderScoreEntryReasonBar(app) {
    const st = app.state.scoreEntry;
    const host = document.getElementById("se-reason-bar");
    if (!st || !host) return;
    if (!st.needReason) {
      host.innerHTML = "";
      return;
    }
    const existingInput = document.getElementById("se-reason");
    if (existingInput) return; // giữ nguyên DOM nếu đang hiện để tránh gãy gõ tiếng Việt

    host.innerHTML = `
      <div class="flex items-center gap-2.5 flex-wrap px-3.5 py-2.5 rounded-xl bg-amber-100 border-2 border-amber-400">
        <label for="se-reason" class="text-xs font-extrabold text-amber-950">⚠️ Bạn đang sửa/xóa điểm ĐÃ LƯU — nhập lý do (bắt buộc, lưu Audit):</label>
        <input id="se-reason" type="text" maxlength="200" value="${escapeHtml(st.reason || "")}"
          oninput="App.scoreEntrySetReason(this.value)"
          onkeydown="if(event.key==='Enter'){event.preventDefault();App.scoreEntrySave();}"
          class="flex-1 min-w-[14rem] px-2.5 py-1.5 rounded-lg border border-slate-400 bg-white text-sm font-semibold outline-none focus:ring-2 focus:ring-amber-500"
          placeholder="vd: Đối chiếu lại phiếu giấy hố 7" />
      </div>`;
  },

  /** Thanh nút hành động cố định đáy khu vực nhập điểm. */
  renderScoreEntryFooter(app) {
    const st = app.state.scoreEntry;
    const host = document.getElementById("se-footer");
    if (!st || !host) return;

    const flights = this.getScoreEntryFlights(app);
    const idx = flights.findIndex((f) => f.id === st.flightId);
    const flight = flights[idx];
    const lock = flight ? this.getScoreEntryLock(app, flight) : { isLocked: false };

    const btn =
      "inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs sm:text-sm font-extrabold text-white shadow-sm transition active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed";
    const dirtyDot = st.dirty
      ? `<span class="w-2 h-2 rounded-full bg-amber-300 animate-pulse" title="Có thay đổi chưa lưu"></span>`
      : "";

    const isResultFinalized = lock.reason === "official" || lock.reason === "archived";
    const saveDisabled = st.saving || isResultFinalized || (lock.isLocked && !st.hasMetaChanges);
    host.innerHTML = `
      <div class="flex items-center gap-2 flex-wrap">
        <button type="button" onclick="App.scoreEntryStep(-1)" ${idx <= 0 || st.saving ? "disabled" : ""} class="${btn} bg-slate-700 hover:bg-slate-800">◀ Nhóm trước</button>
        <button type="button" onclick="App.scoreEntryStep(1)" ${idx < 0 || idx >= flights.length - 1 || st.saving ? "disabled" : ""} class="${btn} bg-slate-700 hover:bg-slate-800">Nhóm sau ▶</button>
        <button type="button" onclick="App.scoreEntryNextIncomplete()" ${st.saving ? "disabled" : ""} class="${btn} bg-amber-600 hover:bg-amber-700">→ Nhóm thiếu tiếp</button>
      </div>
      <div class="flex items-center gap-2 flex-wrap ml-auto">
        <button type="button" onclick="App.scoreEntryFocusSearch()" class="${btn} bg-slate-600 hover:bg-slate-700">🔎 Tìm tên <span class="text-[10px] opacity-75 font-mono">(Ctrl+K)</span></button>
        <button type="button" onclick="App.scoreEntrySave()" ${saveDisabled ? "disabled" : ""} class="${btn} bg-emerald-700 hover:bg-emerald-800 min-w-[9rem]">
          ${st.saving ? `<span class="w-4 h-4 rounded-full border-2 border-white/40 border-t-white animate-spin"></span> Đang lưu…` : `✔ Lưu nhóm`} ${dirtyDot}
        </button>
      </div>`;
  },

  /** Đưa focus bàn phím về ô đang chọn. */
  focusScoreEntryCell(app) {
    const st = app.state.scoreEntry;
    if (!st?.active) return;
    const el = document.querySelector(`#se-grid [data-se-cell][data-p="${st.active.p}"][data-i="${st.active.i}"]`);
    if (el) el.focus({ preventScroll: false });
  }
};
