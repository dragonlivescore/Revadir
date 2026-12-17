/**
 * Dashboard quản lý danh sách giải đấu (System Admin) & Modal Khởi Tạo Giải Đấu Mới.
 */

import {
  listCourseCombinations,
  normalizeCourseComboId,
  normalizeActiveCourseCombos
} from "../../config/courses.js";
import {
  listMatchHandicapStrategies,
  normalizeMatchHandicapConfig,
  DEFAULT_AUTO_LOCK_DELAY_SECONDS
} from "../../engines/match-play-engine.js";
import {
  StrokePlayEngine,
  TOURNAMENT_FORMATS,
  MAX_SCORE_CAP_OPTIONS,
  COUNTBACK_RULE_OPTIONS,
  COUNTBACK_SHOTGUN_OPTIONS,
  getDefaultGuestConfig,
  isStrokePlayFormat,
  isPeoriaFormat,
  normalizePeoriaConfig
} from "../../engines/stroke-play-engine.js";
import {
  DataService,
  sanitizeTournamentSlug,
  sanitizeBannerThumbUrl,
  formatDateRangeVN
} from "../../services/data-service.js";
import { escapeHtml, escapeJsStr } from "../../utils/dom.js";
import {
  TEAM_COLOR_PRESETS,
  getFormatShortLabel,
  getTodayIsoDate,
  formatCourseHoleRange,
  renderMatchHandicapFormulaToolHTML,
  renderPeoriaConfigToolHTML
} from "./helpers.js";

export const adminDashboardCreateMixin = {
  renderDashboardList(app) {
    const listEl = document.getElementById("dashboard-tournaments-list");
    const pillsEl = document.getElementById("dashboard-stats-pills");
    if (!listEl) return;

    const list = Array.isArray(app.state.tournamentsIndex) ? app.state.tournamentsIndex : [];
    const loadError = String(app.state.dashboardLoadError || "").trim();
    const publicCount = list.filter((t) => t.isPublicOnPortal).length;

    if (pillsEl) {
      pillsEl.innerHTML = `
        <span class="px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[11px] font-extrabold">Tổng: ${list.length} giải</span>
        <span class="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[11px] font-extrabold">🌐 Công khai: ${publicCount}</span>
      `;
    }

    const errorBannerHtml = loadError
      ? `
        <div class="col-span-full bg-rose-50 border border-rose-300 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div class="text-xs sm:text-sm font-bold text-rose-800">
            ⚠️ ${escapeHtml(loadError)}
          </div>
          <button type="button" onclick="App.refreshSystemDashboard()" class="px-3.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold transition">
            ↻ Thử tải lại
          </button>
        </div>
      `
      : "";

    if (list.length === 0) {
      listEl.innerHTML = `
        ${errorBannerHtml}
        <div class="col-span-full bg-white rounded-3xl border-2 border-dashed border-slate-300 p-10 text-center space-y-3">
          <div class="w-14 h-14 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center mx-auto text-2xl">🏆</div>
          <h3 class="text-base sm:text-lg font-black text-slate-900">${loadError ? "Chưa tải được danh sách giải đấu" : "Chưa có giải đấu nào trong danh sách"}</h3>
          <p class="text-xs sm:text-sm text-slate-500 max-w-md mx-auto">
            Bấm <strong>"+ Tạo giải đấu mới"</strong> để khởi tạo giải đầu tiên, hoặc bấm <strong>"🔎 Khôi phục giải cũ"</strong> nếu giải của bạn vẫn mở được theo link nhưng bị ẩn khỏi danh sách.
          </p>
          <div class="pt-1 flex flex-wrap items-center justify-center gap-2">
            <button type="button" onclick="App.openCreateTournamentModal()" class="px-5 py-2.5 rounded-2xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-extrabold shadow-sm transition">
              + Tạo giải đấu mới
            </button>
            <button type="button" onclick="App.recoverDashboardTournaments()" class="px-4 py-2.5 rounded-2xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-900 text-sm font-extrabold transition">
              🔎 Khôi phục giải cũ
            </button>
          </div>
        </div>
      `;
      return;
    }

    listEl.innerHTML =
      errorBannerHtml +
      list
      .map((item) => {
        const safeSlug = escapeJsStr(item.slug);
        const combos = (item.activeCourseCombos || [item.courseCombo || "AB"]).map((c) => `Sân ${c}`).join(" + ");
        const fmtLabel = getFormatShortLabel(item.formatType);
        const dateText = formatDateRangeVN(item.startDate, item.endDate) || item.dateRangeText || "Chưa đặt ngày thi đấu";
        const isPub = Boolean(item.isPublicOnPortal);
        const coverUrl = sanitizeBannerThumbUrl(item.bannerThumbUrl, item.bannerUrl);
        const coverHtml = coverUrl
          ? `
            <div class="relative h-28 sm:h-32 w-full overflow-hidden rounded-2xl bg-slate-900 border border-slate-200/80">
              <img src="${escapeHtml(coverUrl)}" alt="" aria-hidden="true" class="absolute inset-0 w-full h-full object-cover scale-110 blur-lg opacity-45 pointer-events-none" />
              <img src="${escapeHtml(coverUrl)}" alt="${escapeHtml(item.name)}" loading="lazy"
                onerror="this.closest('.relative')?.remove()"
                class="relative z-10 w-full h-full object-contain" />
            </div>
          `
          : "";

        return `
          <article class="bg-white rounded-3xl border ${isPub ? "border-emerald-300 shadow-sm" : "border-slate-200 shadow-xs"} p-5 flex flex-col justify-between gap-4 transition hover:border-emerald-400">
            <div class="space-y-3">
              ${coverHtml}
              <!-- Top badges + Public Switch -->
              <div class="flex items-start justify-between gap-2 flex-wrap">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="px-2.5 py-0.5 rounded-full text-[11px] font-extrabold ${
                    isStrokePlayFormat(item.formatType)
                      ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                      : "bg-orange-50 text-orange-800 border border-orange-200"
                  }">
                    ${escapeHtml(fmtLabel)}
                  </span>
                  <span class="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-900 text-[11px] font-extrabold">
                    ⛳ ${escapeHtml(combos)}
                  </span>
                </div>

                <!-- Nút gạt Công khai trên Trang chủ -->
                <button type="button" onclick="App.toggleTournamentPublicOnPortal('${safeSlug}')" title="Bật/tắt hiển thị giải đấu này ở Trang chủ /"
                  class="inline-flex items-center gap-2 px-2.5 py-1 rounded-full border text-[11px] font-extrabold transition active:scale-95 ${
                    isPub
                      ? "bg-emerald-50 border-emerald-300 text-emerald-900"
                      : "bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100"
                  }">
                  <span>${isPub ? "Công khai Trang chủ" : "Đang ẩn Trang chủ"}</span>
                  <span class="relative inline-flex w-8 h-4.5 rounded-full transition-colors ${isPub ? "bg-emerald-600" : "bg-slate-300"} p-0.5">
                    <span class="inline-block w-3.5 h-3.5 rounded-full bg-white shadow transform transition-transform ${isPub ? "translate-x-3.5" : "translate-x-0"}"></span>
                  </span>
                </button>
              </div>

              <!-- Title & Date -->
              <div>
                <h3 class="text-base sm:text-lg font-black text-slate-900 leading-snug">${escapeHtml(item.name)}</h3>
                <div class="flex items-center gap-2 flex-wrap mt-1 text-xs text-slate-600 font-semibold">
                  <span>📅 ${escapeHtml(dateText)}</span>
                  ${item.subtitle ? `<span class="text-slate-300">•</span><span class="text-slate-500 font-normal truncate max-w-full">${escapeHtml(item.subtitle)}</span>` : ""}
                </div>
              </div>

              <!-- URL Slug + Copy Link -->
              <div class="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200">
                <div class="min-w-0 flex items-center gap-1.5 text-xs">
                  <span class="text-slate-400 font-bold shrink-0">URL:</span>
                  <code class="font-mono font-extrabold text-emerald-900 truncate">/${escapeHtml(item.slug)}</code>
                </div>
                <button type="button" onclick="App.copyTournamentLink('${safeSlug}')" class="px-2.5 py-1 rounded-lg bg-white hover:bg-emerald-50 border border-slate-300 hover:border-emerald-400 text-slate-700 hover:text-emerald-900 text-[11px] font-extrabold shrink-0 transition active:scale-95">
                  📋 Copy Link
                </button>
              </div>
            </div>

            <!-- 4 Nút thao tác: Xem Live Score | Quản lý | Nhân bản giải | Xóa -->
            <div class="pt-3 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-12 gap-2">
              <button type="button" onclick="App.openTournamentSlug('${safeSlug}')" class="sm:col-span-3 px-2.5 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold shadow-xs transition active:scale-95">
                👁 Xem Live Score
              </button>
              <button type="button" onclick="App.openTournamentAdminBySlug('${safeSlug}')" class="sm:col-span-4 px-2.5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-300 text-xs font-extrabold shadow-xs transition active:scale-95">
                ⚙️ Quản lý giải
              </button>
              <button type="button" onclick="App.openCloneTournamentModal('${safeSlug}')" title="Tạo bản sao giải đấu mới độc lập từ giải này (giữ nguyên giải gốc)" class="sm:col-span-3 px-2.5 py-2.5 rounded-xl bg-sky-50 hover:bg-sky-100 border border-sky-200 text-sky-900 text-xs font-extrabold transition active:scale-95">
                📋 Nhân bản giải
              </button>
              <button type="button" onclick="App.deleteTournamentBySlug('${safeSlug}')" class="sm:col-span-2 px-2.5 py-2.5 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 text-xs font-extrabold transition active:scale-95">
                🗑 Xóa
              </button>
            </div>
          </article>
        `;
      })
      .join("");
  },

  /**
   * Khởi tạo form "Tạo Giải Đấu Mới" hoàn toàn sạch sẽ (tuyệt đối không dính dữ liệu ICT cũ).
   */
  initCreateTournamentDraft(app) {
    const today = getTodayIsoDate();
    app.state.createTournamentDraft = {
      cloneSourceSlug: "",
      cloneSourceName: "",
      cloneSourceRosterCount: 0,
      cloneIncludeRoster: false,
      name: "",
      slug: "",
      slugManuallyEdited: false,
      startDate: today,
      endDate: today,
      subtitle: "",
      adminPin: String(Math.floor(100000 + Math.random() * 900000)),
      isPublicOnPortal: false,
      courseCombo: "AB",
      activeCourseCombos: ["AB"],
      day1CourseCombo: "AB",
      day2CourseCombo: "BC",
      day3CourseCombo: "CA",
      formatType: "stroke_net",
      maxScoreCap: "double_par",
      preferLowerHdcOnTie: true,
      preferLowerHdcOnTieDivision: true,
      preferLowerHdcOnTieBestNet: true,
      countbackRule: "9_6_3_1",
      countbackShotgunMode: "course_card",
      autoLockEnabled: true,
      autoLockDelaySeconds: DEFAULT_AUTO_LOCK_DELAY_SECONDS,
      sys36MaxHdc: 36,
      divisions: StrokePlayEngine.normalizeDivisions([]),
      noDivisions: false,
      noDivisionNegCutLimit: null,
      prizeConfig: {
        enableBestGross: true,
        enableBestNet: false,
        divisionPrizesCount: 3
      },
      matchHandicapRule: "up_headstart",
      matchHandicapConfig: normalizeMatchHandicapConfig(null),
      multiDayMatchPlay: false,
      matchDaysCount: 1,
      teamAName: "ĐỘI A",
      captainA: "",
      teamAColor: "#ea580c",
      teamALogoUrl: "",
      teamBName: "ĐỘI B",
      captainB: "",
      teamBColor: "#1e3a8a",
      teamBLogoUrl: "",
      tournamentLogoUrl: "",
      tournamentLogoUrls: [],
      bannerUrl: "",
      bannerThumbUrl: "",
      bannerAspectRatio: 0,
      bannerDisplayMode: "auto",
      bannerMetaPosition: "corners",
      bannerOverlaySize: "standard",
      bannerHideDefaultHeader: true,
      bannerTvInterlude: true,
      guestConfig: getDefaultGuestConfig(),
      clubs: [],
      peoriaConfig: normalizePeoriaConfig(null, "stroke_net")
    };
  },

  /**
   * Cập nhật phản hồi kiểm tra trùng Slug theo thời gian thực mà KHÔNG re-render toàn form (giữ nguyên con trỏ gõ).
   */
  updateCreateSlugValidationUI(app) {
    const d = app.state.createTournamentDraft;
    if (!d) return;
    const cleanSlug = sanitizeTournamentSlug(d.slug);
    const previewEl = document.getElementById("ct-slug-preview-text");
    const statusEl = document.getElementById("ct-slug-status-badge");
    const submitBtn = document.getElementById("btn-ct-submit");

    const sameAsCloneSource = Boolean(
      cleanSlug && d.cloneSourceSlug && cleanSlug === sanitizeTournamentSlug(d.cloneSourceSlug)
    );
    const exists = Boolean(
      cleanSlug &&
        (sameAsCloneSource || (app.state.tournamentsIndex || []).some((t) => t.slug === cleanSlug))
    );

    if (previewEl) {
      previewEl.textContent = cleanSlug ? `/${cleanSlug}` : "/ten-giai-dau";
    }
    if (statusEl) {
      if (!cleanSlug) {
        statusEl.className = "text-[11px] font-bold text-slate-400";
        statusEl.textContent = "Nhập tên giải để tự động tạo đường dẫn";
      } else if (sameAsCloneSource) {
        statusEl.className = "text-[11px] font-black text-rose-600";
        statusEl.textContent = `⚠️ Đường dẫn giải mới phải khác giải gốc "/${cleanSlug}" — hãy đổi slug khác!`;
      } else if (exists) {
        statusEl.className = "text-[11px] font-black text-rose-600";
        statusEl.textContent = `⚠️ Đường dẫn "/${cleanSlug}" đã tồn tại — hãy đổi sang slug khác!`;
      } else {
        statusEl.className = "text-[11px] font-extrabold text-emerald-700";
        statusEl.textContent = `✓ Đường dẫn hợp lệ và chưa bị trùng`;
      }
    }
    if (submitBtn) {
      submitBtn.disabled = exists;
    }
  },

  renderCreateTournamentModal(app) {
    const container = document.getElementById("create-tournament-modal-body");
    if (!container) return;

    if (!app.state.createTournamentDraft) {
      this.initCreateTournamentDraft(app);
    }
    const d = app.state.createTournamentDraft;
    const isStroke = isStrokePlayFormat(d.formatType);
    const combos = listCourseCombinations();
    const activeCombos = normalizeActiveCourseCombos(d.activeCourseCombos, d.courseCombo);

    const courseMultiSelectorHtml = combos
      .map((c) => {
        const checked = activeCombos.includes(c.id);
        return `
          <button type="button" onclick="App.toggleCreateCourseCombo('${c.id}')"
            class="rounded-xl border-2 p-2.5 text-left transition flex items-start gap-2 ${
              checked
                ? "border-emerald-600 bg-emerald-50/80 text-emerald-950 shadow-xs"
                : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
            }">
            <span class="w-4 h-4 mt-0.5 rounded flex items-center justify-center text-[10px] font-black shrink-0 ${
              checked ? "bg-emerald-600 text-white" : "border border-slate-300 bg-white text-transparent"
            }">✓</span>
            <div class="min-w-0">
              <div class="text-xs font-black leading-tight">${escapeHtml(c.name)}</div>
              <div class="text-[10px] font-semibold opacity-85 mt-0.5">${escapeHtml(formatCourseHoleRange(c))}</div>
            </div>
          </button>
        `;
      })
      .join("");

    const formatOptionsHtml = TOURNAMENT_FORMATS.map(
      (f) => `<option value="${f.id}" ${f.id === d.formatType ? "selected" : ""}>${escapeHtml(f.label)}</option>`
    ).join("");

    let modeSpecificHtml = "";

    if (isStroke) {
      const capOptionsHtml = MAX_SCORE_CAP_OPTIONS.map(
        (o) => `<option value="${o.id}" ${o.id === d.maxScoreCap ? "selected" : ""}>${escapeHtml(o.label)}</option>`
      ).join("");

      const cbOptionsHtml = COUNTBACK_RULE_OPTIONS.map(
        (o) => `<option value="${o.id}" ${o.id === d.countbackRule ? "selected" : ""}>${escapeHtml(o.label)}</option>`
      ).join("");

      const cbShotgunHtml = COUNTBACK_SHOTGUN_OPTIONS.map(
        (o) => `<option value="${o.id}" ${o.id === d.countbackShotgunMode ? "selected" : ""}>${escapeHtml(o.label)}</option>`
      ).join("");

      const cutChoices = [
        { v: "none", l: "Không cắt âm" },
        { v: "-1", l: "Cắt âm -1 gậy" },
        { v: "-2", l: "Cắt âm -2 gậy" },
        { v: "-3", l: "Cắt âm -3 gậy" },
        { v: "-4", l: "Cắt âm -4 gậy" },
        { v: "-5", l: "Cắt âm -5 gậy" },
        { v: "-6", l: "Cắt âm -6 gậy" }
      ];

      const divisionsHtml = d.divisions
        .map((div, idx) => {
          const cutVal = div.negCutLimit === null || div.negCutLimit === undefined ? "none" : String(div.negCutLimit);
          return `
            <div class="rounded-xl bg-white border border-slate-200 p-2.5 space-y-2">
              <div class="grid grid-cols-12 gap-2 items-center">
                <div class="col-span-5">
                  <label class="block text-[10px] font-bold text-slate-500 uppercase">Tên bảng</label>
                  <input type="text" value="${escapeHtml(div.name)}" oninput="App.updateCreateDivision(${idx}, 'name', this.value)"
                    class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-extrabold text-slate-900 outline-none focus:border-emerald-600" />
                </div>
                <div class="col-span-3">
                  <label class="block text-[10px] font-bold text-slate-500 uppercase">Min HDC</label>
                  <input type="number" value="${escapeHtml(div.minHdc)}" oninput="App.updateCreateDivision(${idx}, 'minHdc', this.value)"
                    class="w-full px-2 py-1.5 rounded-lg border border-slate-300 text-xs font-mono font-bold text-center outline-none focus:border-emerald-600" />
                </div>
                <div class="col-span-3">
                  <label class="block text-[10px] font-bold text-slate-500 uppercase">Max HDC</label>
                  <input type="number" value="${escapeHtml(div.maxHdc)}" oninput="App.updateCreateDivision(${idx}, 'maxHdc', this.value)"
                    class="w-full px-2 py-1.5 rounded-lg border border-slate-300 text-xs font-mono font-bold text-center outline-none focus:border-emerald-600" />
                </div>
                <div class="col-span-1 flex justify-end pt-4">
                  <button type="button" ${d.divisions.length <= 1 ? "disabled" : ""} onclick="App.removeCreateDivision(${idx})" title="Xóa bảng này"
                    class="w-7 h-7 rounded-lg text-rose-600 hover:bg-rose-50 font-black text-xs disabled:opacity-30">✕</button>
                </div>
              </div>
              <div class="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
                <span class="text-[11px] font-semibold text-slate-600">Cắt âm (Negative Net Cut):</span>
                <select onchange="App.updateCreateDivision(${idx}, 'negCutLimit', this.value)" ${d.formatType !== "stroke_net" && !isPeoriaFormat(d.formatType) ? "disabled" : ""}
                  class="px-2.5 py-1 rounded-lg border border-slate-300 bg-slate-50 text-xs font-bold text-slate-800 outline-none disabled:opacity-50">
                  ${cutChoices.map((c) => `<option value="${c.v}" ${c.v === cutVal ? "selected" : ""}>${c.l}</option>`).join("")}
                </select>
              </div>
            </div>
          `;
        })
        .join("");

      const isPeoria = isPeoriaFormat(d.formatType);
      const peoriaToolHtml = renderPeoriaConfigToolHTML({
        draftKey: "createTournamentDraft",
        formatType: d.formatType,
        peoriaConfig: d.peoriaConfig,
        activeCourseCombos: activeCombos,
        maxScoreCap: d.maxScoreCap,
        isExistingTournament: false
      });

      modeSpecificHtml = `
        <div class="rounded-2xl bg-slate-50 border border-slate-200 p-4 space-y-3.5">
          <div class="text-xs font-black uppercase tracking-wider text-emerald-800">2. Cấu Hình Đấu Gậy (Stroke Play)</div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            ${
              d.formatType !== "stroke_stableford"
                ? `
                  <div>
                    <label class="block text-xs font-bold text-slate-700 mb-1">Điểm trần từng hố (Max Score Cap)</label>
                    <select onchange="App.updateCreateDraftField('maxScoreCap', this.value, true)" class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-bold outline-none focus:border-emerald-600">
                      ${capOptionsHtml}
                    </select>
                    ${
                      isPeoria
                        ? `<p class="text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 mt-1.5">Với Peoria (Course HDC = 0), chọn Net Double Bogey sẽ chặn tại Par + 2 (Double Bogey).</p>`
                        : ""
                    }
                  </div>
                `
                : ""
            }
            ${
              d.formatType === "stroke_sys36"
                ? `
                  <div>
                    <label class="block text-xs font-bold text-slate-700 mb-1">Trần tối đa HDC System 36</label>
                    <input type="number" min="18" max="54" value="${escapeHtml(d.sys36MaxHdc)}" oninput="App.updateCreateDraftField('sys36MaxHdc', this.value, false)"
                      class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm font-mono font-bold outline-none focus:border-emerald-600" />
                  </div>
                `
                : ""
            }
          </div>

          ${peoriaToolHtml}

          <div class="rounded-xl bg-white border border-emerald-200 p-3 space-y-2.5">
            <div class="text-xs font-black uppercase tracking-wide text-emerald-900">⚖️ Phân xử hòa (Tie-breaker)</div>
            <div class="space-y-2">
              <label class="flex items-start gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                <input type="checkbox" ${d.preferLowerHdcOnTieDivision !== false ? "checked" : ""}
                  onchange="App.updateCreateDraftField('preferLowerHdcOnTieDivision', this.checked, false)"
                  class="w-4 h-4 mt-0.5 rounded accent-emerald-600 shrink-0" />
                <span>
                  Ưu tiên HDC thấp hơn khi hòa điểm tại <strong>Các Bảng Đấu</strong> (Nhất / Nhì / Ba bảng)
                  <span class="block text-[11px] font-normal text-slate-500">Bằng Net trong bảng xét người có HDC thấp hơn thắng trước; HDC bằng nhau mới xét Countback.</span>
                </span>
              </label>
              <label class="flex items-start gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                <input type="checkbox" ${d.preferLowerHdcOnTieBestNet !== false ? "checked" : ""}
                  onchange="App.updateCreateDraftField('preferLowerHdcOnTieBestNet', this.checked, false)"
                  class="w-4 h-4 mt-0.5 rounded accent-indigo-600 shrink-0" />
                <span>
                  Ưu tiên HDC thấp hơn khi hòa điểm tại <strong>Giải Best Net / Best Points</strong> (Toàn giải)
                  <span class="block text-[11px] font-normal text-slate-500">Bỏ tích nếu muốn hòa điểm Best Net thì xét Countback ngay (không so HDC trước). Không áp dụng cho Best Gross.</span>
                </span>
              </label>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label class="block text-[11px] font-bold text-slate-700 mb-1">Luật Countback</label>
                <select onchange="App.updateCreateDraftField('countbackRule', this.value, false)" class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold outline-none focus:border-emerald-600">
                  ${cbOptionsHtml}
                </select>
              </div>
              <div>
                <label class="block text-[11px] font-bold text-slate-700 mb-1">Đường 9 hố xét Countback</label>
                <select onchange="App.updateCreateDraftField('countbackShotgunMode', this.value, false)" class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold outline-none focus:border-emerald-600">
                  ${cbShotgunHtml}
                </select>
              </div>
            </div>
            <p class="text-[11px] text-slate-500">Giải nhiều cụm sân: 2 golfer cùng cụm xét theo đường đã chọn; khác cụm tự động xét đường 9 hố trùng nhau (VD: CA &amp; BC → đường C).</p>
          </div>

          <div class="space-y-2 pt-2 border-t border-slate-200">
            <div class="flex items-center justify-between gap-2">
              <label class="text-xs font-black uppercase text-slate-800">${
                d.noDivisions ? "Bảng đấu (Không chia bảng)" : `Bảng đấu (${d.divisions.length} bảng)`
              }</label>
              ${
                d.noDivisions
                  ? ""
                  : `<button type="button" onclick="App.addCreateDivision()" class="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold transition">
                      + Thêm Bảng
                    </button>`
              }
            </div>
            <label class="flex items-center gap-2 text-xs font-extrabold text-emerald-950 cursor-pointer bg-emerald-50/90 border border-emerald-200 rounded-xl px-3 py-2">
              <input type="checkbox" ${d.noDivisions ? "checked" : ""}
                onchange="App.updateCreateDraftField('noDivisions', this.checked, true)"
                class="w-4 h-4 rounded accent-emerald-600 shrink-0" />
              <span>Không chia bảng (Giải thưởng quy về Giải Nhất, Giải Nhì, Giải Ba toàn giải)</span>
            </label>
            ${
              d.noDivisions
                ? (() => {
                    const globalCutVal =
                      d.noDivisionNegCutLimit === null || d.noDivisionNegCutLimit === undefined
                        ? "none"
                        : String(d.noDivisionNegCutLimit);
                    return `
                      <div class="rounded-xl bg-white border border-slate-200 p-3 space-y-2">
                        <p class="text-[11px] font-semibold text-slate-600 leading-relaxed">
                          Toàn bộ Golfer thi đấu chung một bảng tổng và xét trao <strong>Giải Nhất, Giải Nhì, Giải Ba</strong> theo tùy chọn số giải bên dưới.
                        </p>
                        <div class="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-100">
                          <span class="text-[11px] font-semibold text-slate-600">Cắt âm toàn giải (Negative Net Cut):</span>
                          <select onchange="App.updateCreateDraftField('noDivisionNegCutLimit', this.value === 'none' ? null : Number(this.value), true)" ${d.formatType !== "stroke_net" && !isPeoriaFormat(d.formatType) ? "disabled" : ""}
                            class="px-2.5 py-1 rounded-lg border border-slate-300 bg-slate-50 text-xs font-bold text-slate-800 outline-none disabled:opacity-50">
                            ${cutChoices.map((c) => `<option value="${c.v}" ${c.v === globalCutVal ? "selected" : ""}>${c.l}</option>`).join("")}
                          </select>
                        </div>
                      </div>
                    `;
                  })()
                : `<div class="space-y-2">${divisionsHtml}</div>`
            }
          </div>

          <div class="space-y-2.5 pt-2 border-t border-slate-200">
            <div class="text-xs font-black uppercase text-slate-800">Cơ cấu Giải thưởng &amp; Chống trùng giải</div>
            <div class="flex flex-wrap items-center gap-4">
              <label class="inline-flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                <input type="checkbox" ${d.prizeConfig.enableBestGross ? "checked" : ""} onchange="App.updateCreatePrize('enableBestGross', this.checked)" class="w-4 h-4 rounded accent-emerald-600" />
                <span>🏆 Best Gross (Toàn giải)</span>
              </label>
              <label class="inline-flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                <input type="checkbox" ${d.prizeConfig.enableBestNet ? "checked" : ""} onchange="App.updateCreatePrize('enableBestNet', this.checked)" class="w-4 h-4 rounded accent-indigo-600" />
                <span>👑 Best Net (Toàn giải)</span>
              </label>
            </div>
            <div>
              <label class="block text-xs font-bold text-slate-700 mb-1">Số giải mỗi bảng đấu</label>
              <select onchange="App.updateCreatePrize('divisionPrizesCount', this.value)" class="w-full sm:w-72 px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-bold outline-none focus:border-emerald-600">
                <option value="2" ${Number(d.prizeConfig.divisionPrizesCount) === 2 ? "selected" : ""}>Top 2 mỗi bảng (Nhất, Nhì)</option>
                <option value="3" ${Number(d.prizeConfig.divisionPrizesCount) === 3 ? "selected" : ""}>Top 3 mỗi bảng (Nhất, Nhì, Ba)</option>
              </select>
            </div>
          </div>

          ${this._renderGuestConfigHTML("createTournamentDraft", d)}

          ${this._renderClubsConfigHTML("createTournamentDraft", d.clubs || [])}
        </div>
      `;
    } else {
      const strategies = listMatchHandicapStrategies();
      const activeStrat = d.formatType === "match_scratch" ? "scratch" : d.matchHandicapRule;
      const stratOptions = strategies
        .map((st) => `<option value="${st.id}" ${st.id === activeStrat ? "selected" : ""}>${escapeHtml(st.label)}</option>`)
        .join("");

      const renderSwatches = (sideKey, currentColor) =>
        TEAM_COLOR_PRESETS.map((c) => {
          const sel = c.hex.toLowerCase() === String(currentColor || "").toLowerCase();
          return `<button type="button" onclick="App.updateCreateDraftField('${sideKey}', '${c.hex}', true)" title="${escapeHtml(c.name)}"
            class="w-6 h-6 rounded-full transition transform hover:scale-110 ring-2 ring-offset-1 ${sel ? "ring-slate-900 scale-110" : "ring-transparent"}"
            style="background-color:${c.hex}"></button>`;
        }).join("");

      const daysCount = Number(d.matchDaysCount) || 1;

      modeSpecificHtml = `
        <div class="rounded-2xl bg-slate-50 border border-slate-200 p-4 space-y-3.5">
          <div class="text-xs font-black uppercase tracking-wider text-orange-800">2. Cấu Hình Đối Kháng (Match Play)</div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="block text-xs font-bold text-slate-700 mb-1">Kiểu chấp Đối kháng</label>
              <select onchange="App.onCreateMatchStrategyChange(this.value)" class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-bold outline-none focus:border-emerald-600">
                ${stratOptions}
              </select>
            </div>
            <div>
              <label class="block text-xs font-bold text-slate-700 mb-1">Số ngày thi đấu cộng dồn</label>
              <select onchange="App.onCreateMatchDaysChange(this.value)" class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-bold outline-none focus:border-emerald-600">
                <option value="1" ${daysCount === 1 ? "selected" : ""}>1 Ngày thi đấu</option>
                <option value="2" ${daysCount === 2 ? "selected" : ""}>2 Ngày thi đấu cộng dồn</option>
                <option value="3" ${daysCount === 3 ? "selected" : ""}>3 Ngày thi đấu cộng dồn</option>
              </select>
            </div>
          </div>

          ${
            activeStrat !== "scratch"
              ? renderMatchHandicapFormulaToolHTML({
                  draftKey: "createTournamentDraft",
                  config: d.matchHandicapConfig,
                  isExistingTournament: false
                })
              : ""
          }

          ${
            daysCount >= 2
              ? `
                <div class="grid ${daysCount === 3 ? "grid-cols-3" : "grid-cols-2"} gap-2">
                  <div>
                    <label class="block text-[11px] font-bold text-slate-600 mb-1">Sân Ngày 1</label>
                    <select onchange="App.updateCreateDraftField('day1CourseCombo', this.value, true)" class="w-full px-2 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold">
                      ${combos.map((c) => `<option value="${c.id}" ${c.id === d.day1CourseCombo ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}
                    </select>
                  </div>
                  <div>
                    <label class="block text-[11px] font-bold text-slate-600 mb-1">Sân Ngày 2</label>
                    <select onchange="App.updateCreateDraftField('day2CourseCombo', this.value, true)" class="w-full px-2 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold">
                      ${combos.map((c) => `<option value="${c.id}" ${c.id === d.day2CourseCombo ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}
                    </select>
                  </div>
                  ${
                    daysCount === 3
                      ? `
                        <div>
                          <label class="block text-[11px] font-bold text-slate-600 mb-1">Sân Ngày 3</label>
                          <select onchange="App.updateCreateDraftField('day3CourseCombo', this.value, true)" class="w-full px-2 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold">
                            ${combos.map((c) => `<option value="${c.id}" ${c.id === d.day3CourseCombo ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}
                          </select>
                        </div>
                      `
                      : ""
                  }
                </div>
              `
              : ""
          }

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div class="p-3 rounded-xl bg-orange-50/70 border border-orange-200 space-y-2">
              <label class="block text-[10px] font-bold text-slate-600 uppercase">Tên Đội 1 (Team A)</label>
              <input type="text" value="${escapeHtml(d.teamAName)}" oninput="App.updateCreateDraftField('teamAName', this.value, false)" placeholder="VD: ĐỘI ĐỎ / TEAM A"
                class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold" />
              <input type="text" value="${escapeHtml(d.captainA)}" oninput="App.updateCreateDraftField('captainA', this.value, false)" placeholder="Captain Đội 1 (tùy chọn)"
                class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs" />
              <div class="flex items-center gap-1.5 flex-wrap pt-0.5">${renderSwatches("teamAColor", d.teamAColor)}</div>
              ${this._renderLogoPickerHTML({
                draftKey: "createTournamentDraft",
                field: "teamALogoUrl",
                label: "Logo Đội 1 (tùy chọn)",
                currentUrl: d.teamALogoUrl || "",
                previewId: "ct-team-a-logo-preview",
                compact: true
              })}
            </div>

            <div class="p-3 rounded-xl bg-blue-50/70 border border-blue-200 space-y-2">
              <label class="block text-[10px] font-bold text-slate-600 uppercase">Tên Đội 2 (Team B)</label>
              <input type="text" value="${escapeHtml(d.teamBName)}" oninput="App.updateCreateDraftField('teamBName', this.value, false)" placeholder="VD: ĐỘI XANH / TEAM B"
                class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold" />
              <input type="text" value="${escapeHtml(d.captainB)}" oninput="App.updateCreateDraftField('captainB', this.value, false)" placeholder="Captain Đội 2 (tùy chọn)"
                class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs" />
              <div class="flex items-center gap-1.5 flex-wrap pt-0.5">${renderSwatches("teamBColor", d.teamBColor)}</div>
              ${this._renderLogoPickerHTML({
                draftKey: "createTournamentDraft",
                field: "teamBLogoUrl",
                label: "Logo Đội 2 (tùy chọn)",
                currentUrl: d.teamBLogoUrl || "",
                previewId: "ct-team-b-logo-preview",
                compact: true
              })}
            </div>
          </div>
        </div>
      `;
    }

    const isCloneMode = Boolean(d.cloneSourceSlug);
    const eyebrowEl = document.getElementById("ct-modal-eyebrow");
    const titleEl = document.getElementById("ct-modal-title");
    if (eyebrowEl) {
      eyebrowEl.textContent = isCloneMode
        ? "DRAGON GOLF LINKS • NHÂN BẢN GIẢI ĐẤU"
        : "DRAGON GOLF LINKS • KHỞI TẠO GIẢI MỚI";
    }
    if (titleEl) {
      titleEl.textContent = isCloneMode
        ? "Nhân bản thành giải đấu mới độc lập"
        : "Tạo giải đấu mới độc lập";
    }

    const cloneBannerHtml = isCloneMode
      ? `
        <div class="rounded-2xl bg-sky-50 border border-sky-200 p-3.5 space-y-2.5">
          <div class="text-xs font-extrabold text-sky-950">
            📋 Đang nhân bản cấu hình từ giải <span class="underline">${escapeHtml(d.cloneSourceName || d.cloneSourceSlug)}</span>
            (<code class="font-mono text-sky-800">/${escapeHtml(d.cloneSourceSlug)}</code>)
          </div>
          <p class="text-[11px] text-sky-800 leading-relaxed">
            Giải mới sẽ được tạo trên đường dẫn (slug) riêng biệt — <strong>giải gốc và tất cả các giải cũ được giữ nguyên 100%</strong>.
          </p>
          <label class="inline-flex items-start gap-2.5 px-3 py-2 rounded-xl bg-white border border-sky-200 cursor-pointer w-full">
            <input type="checkbox" ${d.cloneIncludeRoster ? "checked" : ""}
              onchange="App.updateCreateDraftField('cloneIncludeRoster', this.checked, false)"
              class="w-4 h-4 mt-0.5 rounded accent-sky-600 shrink-0" />
            <span class="text-xs font-bold text-slate-800 leading-snug">
              Sao chép danh sách ${isStroke ? "Flight & Golfer" : "Trận đấu & Golfer"} từ giải gốc (${Number(d.cloneSourceRosterCount) || 0} ${isStroke ? "Flight" : "trận"}) — tự động xóa trắng điểm số để thi đấu mới
            </span>
          </label>
        </div>
      `
      : "";

    container.innerHTML = `
      <form onsubmit="App.submitCreateTournament(event)" class="space-y-4">
        ${cloneBannerHtml}
        <div class="space-y-3">
          <div class="text-xs font-black uppercase tracking-wider text-slate-800">1. Thông Tin Giải Đấu, Đường Dẫn URL &amp; Cụm Sân</div>

          <div>
            <label for="ct-input-name" class="block text-xs font-bold text-slate-700 mb-1">Tên giải đấu <span class="text-rose-500">*</span></label>
            <input id="ct-input-name" type="text" required value="${escapeHtml(d.name)}" oninput="App.onCreateTournamentNameInput(this.value)" placeholder="VD: Giải CLB Tháng 12 Dragon Golf Links"
              class="w-full px-3.5 py-2.5 rounded-xl border-2 border-slate-300 focus:border-emerald-600 outline-none text-sm font-extrabold text-slate-900" />
          </div>

          <!-- Slug URL tự sinh & cho sửa tay -->
          <div class="rounded-xl bg-emerald-50/60 border border-emerald-200 p-3 space-y-1.5">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <label for="ct-input-slug" class="text-xs font-extrabold text-emerald-950">Đường dẫn giải (Slug URL) <span class="text-rose-500">*</span></label>
              <code id="ct-slug-preview-text" class="px-2 py-0.5 rounded bg-white border border-emerald-200 text-xs font-mono font-black text-emerald-800">/${escapeHtml(d.slug || "ten-giai-dau")}</code>
            </div>
            <input id="ct-input-slug" type="text" required value="${escapeHtml(d.slug)}" oninput="App.onCreateTournamentSlugInput(this.value)" placeholder="vd: giai-clb-thang-12"
              class="w-full px-3 py-2 rounded-lg border border-emerald-300 bg-white text-xs sm:text-sm font-mono font-bold text-slate-900 outline-none focus:border-emerald-600" />
            <div id="ct-slug-status-badge" class="text-[11px] font-bold text-slate-500"></div>
          </div>

          <!-- Ngày bắt đầu, Ngày kết thúc & Mã PIN Admin -->
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label class="block text-xs font-bold text-slate-700 mb-1">Ngày bắt đầu thi đấu</label>
              <input type="date" value="${escapeHtml(d.startDate)}" oninput="App.updateCreateDraftField('startDate', this.value, false)"
                class="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm font-bold text-slate-900 outline-none focus:border-emerald-600" />
            </div>
            <div>
              <label class="block text-xs font-bold text-slate-700 mb-1">Ngày kết thúc thi đấu</label>
              <input type="date" value="${escapeHtml(d.endDate)}" oninput="App.updateCreateDraftField('endDate', this.value, false)"
                class="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm font-bold text-slate-900 outline-none focus:border-emerald-600" />
            </div>
            <div>
              <label class="block text-xs font-bold text-slate-700 mb-1">Mã PIN Quản Trị Giải</label>
              <input type="text" autocomplete="off" value="${escapeHtml(d.adminPin)}" oninput="App.updateCreateDraftField('adminPin', this.value, false)" placeholder="Mã 6 số..."
                class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm font-mono font-black outline-none focus:border-emerald-600 pin-masked-input" />
            </div>
          </div>

          <!-- Cụm sân 18 hố -->
          <div>
            <div class="flex items-center justify-between gap-2 mb-1.5">
              <label class="text-xs font-bold text-slate-700">Cụm sân 18 hố thi đấu (chọn 1, 2 hoặc cả 3 cụm sân)</label>
              ${
                activeCombos.length < 3
                  ? `<button type="button" onclick="App.selectAllCreateCourses()" class="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-extrabold transition">Chọn cả 3 sân</button>`
                  : `<span class="text-[10px] font-extrabold text-emerald-700">✓ AB + BC + CA</span>`
              }
            </div>
            <div class="grid grid-cols-3 gap-2">
              ${courseMultiSelectorHtml}
            </div>
          </div>

          <!-- Thể thức thi đấu chính -->
          <div>
            <label class="block text-xs font-bold text-slate-700 mb-1">Thể thức thi đấu chính</label>
            <select onchange="App.onCreateFormatTypeChange(this.value)" class="w-full px-3 py-2.5 rounded-xl border-2 border-emerald-400 bg-emerald-50/40 focus:border-emerald-600 outline-none text-xs sm:text-sm font-extrabold text-slate-900">
              ${formatOptionsHtml}
            </select>
          </div>

          <!-- Banner Giải Đấu (mở Modal Thiết Kế riêng gọn gàng) -->
          ${this._renderBannerCompactCardHTML({
            draftKey: "createTournamentDraft",
            bannerUrl: d.bannerUrl || "",
            bannerAspectRatio: d.bannerAspectRatio || 0,
            bannerDisplayMode: d.bannerDisplayMode || "auto",
            bannerMetaPosition: d.bannerMetaPosition || "corners",
            bannerOverlaySize: d.bannerOverlaySize || "standard",
            bannerHideDefaultHeader: d.bannerHideDefaultHeader !== false,
            bannerTvInterlude: d.bannerTvInterlude !== false
          })}

          <!-- Logo Giải / CLB Tổ Chức (tối đa 4 logo) -->
          ${this._renderTournamentLogosPickerHTML({
            draftKey: "createTournamentDraft",
            logoUrls: d.tournamentLogoUrls,
            legacyUrl: d.tournamentLogoUrl || "",
            previewPrefix: "ct-tournament-logo-preview"
          })}

          <!-- Checkbox Công khai trên Trang chủ -->
          <label class="inline-flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer w-full">
            <input type="checkbox" ${d.isPublicOnPortal ? "checked" : ""} onchange="App.updateCreateDraftField('isPublicOnPortal', this.checked, false)" class="w-4 h-4 rounded accent-emerald-600" />
            <span class="text-xs font-bold text-slate-800">🌐 Hiển thị công khai giải đấu này ngay trên Trang Chủ (<code class="font-mono">/</code>)</span>
          </label>
        </div>

        ${modeSpecificHtml}

        ${
          isPeoriaFormat(d.formatType)
            ? ""
            : `
              <div class="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-2">
                <div class="flex items-center justify-between gap-2 flex-wrap">
                  <label class="inline-flex items-center gap-2 text-xs font-extrabold text-slate-800 cursor-pointer">
                    <input type="checkbox" ${d.autoLockEnabled !== false ? "checked" : ""}
                      onchange="App.updateCreateDraftField('autoLockEnabled', this.checked, true)"
                      class="w-4 h-4 rounded accent-rose-600" />
                    <span>🔒 Tự động khóa sửa điểm khi hoàn thành</span>
                  </label>
                  <div class="inline-flex items-center gap-1.5">
                    <span class="text-[11px] font-semibold text-slate-600">Chờ:</span>
                    <input type="number" min="0" max="3600" step="5" value="${escapeHtml(d.autoLockDelaySeconds)}"
                      ${d.autoLockEnabled === false ? "disabled" : ""}
                      oninput="App.updateCreateDraftField('autoLockDelaySeconds', this.value, false)"
                      class="w-20 px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs font-mono font-black text-center outline-none focus:border-emerald-600 disabled:opacity-40" />
                    <span class="text-[11px] font-bold text-slate-600">giây</span>
                  </div>
                </div>
                <p class="text-[11px] text-slate-500 leading-snug">
                  Mặc định 60 giây kiểm tra lại sau hố cuối trước khi tự động khóa (nhập 0 để khóa ngay lập tức).
                </p>
              </div>
            `
        }

        <div class="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-end gap-2.5">
          <button type="button" onclick="App.closeCreateTournamentModal()" class="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs sm:text-sm font-bold transition">
            Hủy bỏ
          </button>
          <button id="btn-ct-submit" type="submit" class="px-6 py-3 rounded-2xl bg-gradient-to-r from-emerald-700 to-emerald-600 hover:from-emerald-800 hover:to-emerald-700 text-white text-sm font-black shadow-lg shadow-emerald-900/20 disabled:opacity-45 disabled:cursor-not-allowed transition active:scale-[0.99]">
            ${isCloneMode ? "📋 Nhân bản thành giải mới" : "🚀 Khởi tạo giải đấu"}
          </button>
        </div>
      </form>
    `;

    this.updateCreateSlugValidationUI(app);
  }
};
