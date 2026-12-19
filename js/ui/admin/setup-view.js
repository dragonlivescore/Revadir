/**
 * Cấu hình giải đấu (Thể thức, Cụm sân, Chia bảng, Cơ cấu giải thưởng, Logo/CLB & Tự khóa).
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
  normalizeGuestConfig,
  isGuestAutoExcluded,
  resolvePreferLowerHdcOnTie,
  normalizeTeamCompetitionConfig,
  isStrokePlayFormat,
  isPeoriaFormat,
  normalizePeoriaConfig
} from "../../engines/stroke-play-engine.js";
import {
  sanitizeLogoUrl,
  sanitizeBannerUrl,
  sanitizeBannerThumbUrl,
  normalizeBannerDisplayMode,
  normalizeBannerMetaPosition,
  normalizeBannerOverlaySize,
  normalizeBannerAspectRatio,
  normalizeTournamentLogoUrls
} from "../../services/data-service.js";
import { escapeHtml, escapeJsStr } from "../../utils/dom.js";
import {
  TEAM_COLOR_PRESETS,
  formatCourseHoleRange,
  formatDivShortLabel,
  renderMatchHandicapFormulaToolHTML,
  renderPeoriaConfigToolHTML
} from "./helpers.js";

export const adminSetupMixin = {
  initSetupDraftFromCurrent(app) {
    const s = app.state.tournament?.settings || {};
    const primary = normalizeCourseComboId(s.courseCombo || "AB");
    const activeCourseCombos = normalizeActiveCourseCombos(s.activeCourseCombos, primary);
    const matchDaysCount = Math.min(3, Math.max(1, Number(s.matchDaysCount) || (s.multiDayMatchPlay ? 2 : 1)));
    const rawDelay =
      s.autoLockDelaySeconds !== undefined ? s.autoLockDelaySeconds : s.prizeConfig?.autoLockDelaySeconds;
    const rawEnabled =
      s.autoLockEnabled !== undefined ? s.autoLockEnabled : s.prizeConfig?.autoLockEnabled;
    const preferLowerHdcDivision = resolvePreferLowerHdcOnTie(s, "division");
    const preferLowerHdcBestNet = resolvePreferLowerHdcOnTie(s, "best_net");

    const parsedDelay =
      rawDelay !== undefined && rawDelay !== null && rawDelay !== ""
        ? Number(rawDelay)
        : DEFAULT_AUTO_LOCK_DELAY_SECONDS;
    const autoLockEnabled = rawEnabled !== false && !(Number.isFinite(parsedDelay) && parsedDelay < 0);
    const autoLockDelaySeconds =
      Number.isFinite(parsedDelay) && parsedDelay >= 0
        ? Math.round(parsedDelay)
        : DEFAULT_AUTO_LOCK_DELAY_SECONDS;

    app.state.setupDraft = JSON.parse(
      JSON.stringify({
        name: s.name || "",
        subtitle: s.subtitle || "",
        startDate: String(s.startDate || "").trim(),
        endDate: String(s.endDate || "").trim(),
        adminPin: s.adminPin || "",
        courseCombo: activeCourseCombos[0],
        activeCourseCombos,
        day1CourseCombo: normalizeCourseComboId(s.day1CourseCombo || activeCourseCombos[0]),
        day2CourseCombo: normalizeCourseComboId(s.day2CourseCombo || "BC"),
        day3CourseCombo: normalizeCourseComboId(s.day3CourseCombo || "CA"),
        formatType: s.formatType || "stroke_net",
        maxScoreCap: s.maxScoreCap || (isPeoriaFormat(s.formatType) ? "peoria_nsi" : "none"),
        preferLowerHdcOnTie: preferLowerHdcDivision,
        preferLowerHdcOnTieDivision: preferLowerHdcDivision,
        preferLowerHdcOnTieBestNet: preferLowerHdcBestNet,
        countbackRule: s.countbackRule || "9_6_3_1",
        countbackShotgunMode: s.countbackShotgunMode || "course_card",
        caddieScoringMode: s.caddieScoringMode === "single_player" ? "single_player" : "flight",
        autoLockEnabled,
        autoLockDelaySeconds,
        sys36MaxHdc: Number(s.sys36MaxHdc) || 36,
        divisions: StrokePlayEngine.normalizeDivisions(s.divisions),
        noDivisions: Boolean(s.noDivisions === true),
        noDivisionNegCutLimit:
          s.noDivisionNegCutLimit === null || s.noDivisionNegCutLimit === undefined
            ? null
            : Number(s.noDivisionNegCutLimit),
        prizeConfig: {
          enableBestGross: s.prizeConfig?.enableBestGross !== false,
          enableBestNet: Boolean(s.prizeConfig?.enableBestNet),
          divisionPrizesCount: Number(s.prizeConfig?.divisionPrizesCount) === 2 ? 2 : 3
        },
        matchHandicapRule: s.matchHandicapRule || "up_headstart",
        matchHandicapConfig: normalizeMatchHandicapConfig(s.matchHandicapConfig),
        multiDayMatchPlay: matchDaysCount >= 2,
        matchDaysCount,
        teamAName: s.teamAName || "ĐỘI A",
        captainA: s.captainA || "",
        teamAColor: s.teamAColor || "#ea580c",
        teamALogoUrl: sanitizeLogoUrl(s.teamALogoUrl),
        teamBName: s.teamBName || "ĐỘI B",
        captainB: s.captainB || "",
        teamBColor: s.teamBColor || "#1e3a8a",
        teamBLogoUrl: sanitizeLogoUrl(s.teamBLogoUrl),
        tournamentLogoUrls: normalizeTournamentLogoUrls(s.tournamentLogoUrls, s.tournamentLogoUrl),
        tournamentLogoUrl: normalizeTournamentLogoUrls(s.tournamentLogoUrls, s.tournamentLogoUrl)[0] || "",
        bannerUrl: sanitizeBannerUrl(s.bannerUrl),
        bannerThumbUrl: sanitizeBannerThumbUrl(s.bannerThumbUrl, s.bannerUrl),
        bannerAspectRatio: normalizeBannerAspectRatio(s.bannerAspectRatio),
        bannerDisplayMode: normalizeBannerDisplayMode(s.bannerDisplayMode),
        bannerMetaPosition: normalizeBannerMetaPosition(s.bannerMetaPosition),
        bannerOverlaySize: normalizeBannerOverlaySize(s.bannerOverlaySize),
        bannerHideDefaultHeader: s.bannerHideDefaultHeader !== false,
        bannerTvInterlude: s.bannerTvInterlude !== false,
        clubs: Array.isArray(s.clubs)
          ? s.clubs.map((c, idx) => ({
              id: String(c?.id || `club_${idx + 1}`),
              name: String(c?.name || ""),
              logoUrl: sanitizeLogoUrl(c?.logoUrl)
            }))
          : [],
        guestConfig: normalizeGuestConfig(s.guestConfig),
        teamCompetition: normalizeTeamCompetitionConfig(s.teamCompetition),
        peoriaConfig: normalizePeoriaConfig(s.peoriaConfig, s.formatType)
      })
    );
  },

  renderTournamentSetupPanel(app) {
    const container = document.getElementById("admin-setup-wizard-body");
    const badgeEl = document.getElementById("acc-badge-setup");
    if (!container) return;

    if (!app.state.setupDraft) {
      this.initSetupDraftFromCurrent(app);
    }
    const d = app.state.setupDraft;
    const isStroke = isStrokePlayFormat(d.formatType);
    const combos = listCourseCombinations();
    const activeCombos = normalizeActiveCourseCombos(d.activeCourseCombos, d.courseCombo);

    if (badgeEl) {
      const curFmt = TOURNAMENT_FORMATS.find((f) => f.id === app.state.tournament?.settings?.formatType);
      badgeEl.textContent = curFmt ? curFmt.shortLabel.split("•")[0].trim() : "Cấu hình";
    }

    // Bộ chọn 1, 2 hoặc cả 3 cụm sân (chỉ hiển thị gọn tên sân & dải hố)
    const courseMultiSelectorHtml = combos
      .map((c) => {
        const checked = activeCombos.includes(c.id);
        return `
          <button type="button" onclick="App.toggleSetupCourseCombo('${c.id}')"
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

      const divisionsRowsHtml = d.divisions
        .map((div, idx) => {
          const cutVal = div.negCutLimit === null || div.negCutLimit === undefined ? "none" : String(div.negCutLimit);
          const cutChoices = [
            { v: "none", l: "Không cắt âm" },
            { v: "-1", l: "Cắt âm -1 gậy" },
            { v: "-2", l: "Cắt âm -2 gậy" },
            { v: "-3", l: "Cắt âm -3 gậy" },
            { v: "-4", l: "Cắt âm -4 gậy" },
            { v: "-5", l: "Cắt âm -5 gậy" },
            { v: "-6", l: "Cắt âm -6 gậy" }
          ];
          return `
            <div class="rounded-xl bg-white border border-slate-200 p-2.5 space-y-2">
              <div class="grid grid-cols-12 gap-2 items-center">
                <div class="col-span-5">
                  <label class="block text-[10px] font-bold text-slate-500 uppercase">Tên bảng</label>
                  <input type="text" value="${escapeHtml(div.name)}" oninput="App.updateSetupDivision(${idx}, 'name', this.value)"
                    class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-extrabold text-slate-900 outline-none focus:border-orange-500" />
                </div>
                <div class="col-span-3">
                  <label class="block text-[10px] font-bold text-slate-500 uppercase">Min HDC</label>
                  <input type="number" value="${escapeHtml(div.minHdc)}" oninput="App.updateSetupDivision(${idx}, 'minHdc', this.value)"
                    class="w-full px-2 py-1.5 rounded-lg border border-slate-300 text-xs font-mono font-bold text-center outline-none focus:border-orange-500" />
                </div>
                <div class="col-span-3">
                  <label class="block text-[10px] font-bold text-slate-500 uppercase">Max HDC</label>
                  <input type="number" value="${escapeHtml(div.maxHdc)}" oninput="App.updateSetupDivision(${idx}, 'maxHdc', this.value)"
                    class="w-full px-2 py-1.5 rounded-lg border border-slate-300 text-xs font-mono font-bold text-center outline-none focus:border-orange-500" />
                </div>
                <div class="col-span-1 flex justify-end pt-4">
                  <button type="button" ${d.divisions.length <= 1 ? "disabled" : ""} onclick="App.removeSetupDivision(${idx})" title="Xóa bảng này"
                    class="w-7 h-7 rounded-lg text-rose-600 hover:bg-rose-50 font-black text-xs disabled:opacity-30">✕</button>
                </div>
              </div>
              <div class="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
                <span class="text-[11px] font-semibold text-slate-600">Cắt âm (Negative Net Cut):</span>
                <select onchange="App.updateSetupDivision(${idx}, 'negCutLimit', this.value)" ${d.formatType !== "stroke_net" && !isPeoriaFormat(d.formatType) ? "disabled" : ""}
                  class="px-2.5 py-1 rounded-lg border border-slate-300 bg-slate-50 text-xs font-bold text-slate-800 outline-none disabled:opacity-50">
                  ${cutChoices.map((c) => `<option value="${c.v}" ${c.v === cutVal ? "selected" : ""}>${c.l}</option>`).join("")}
                </select>
              </div>
            </div>
          `;
        })
        .join("");

      const isPeoria = isPeoriaFormat(d.formatType);
      const caddieModeBlockHtml = isPeoria
        ? ""
        : `
          <div class="rounded-xl bg-white border border-emerald-200 p-3 space-y-2">
            <div class="text-xs font-black uppercase tracking-wide text-emerald-900">📱 Chế Độ Nhập Điểm Caddie</div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button type="button" onclick="App.updateSetupField('caddieScoringMode', 'flight')"
                class="rounded-xl border-2 p-2.5 text-left transition flex items-start gap-2 ${
                  d.caddieScoringMode !== "single_player"
                    ? "border-emerald-600 bg-emerald-50/80 text-emerald-950 shadow-xs"
                    : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
                }">
                <span class="w-4 h-4 mt-0.5 rounded-full flex items-center justify-center text-[10px] font-black shrink-0 ${
                  d.caddieScoringMode !== "single_player" ? "bg-emerald-600 text-white" : "border border-slate-300 bg-white text-transparent"
                }">✓</span>
                <div class="min-w-0">
                  <div class="text-xs font-black leading-tight">👥 Nhập cả Flight (Mặc định)</div>
                  <div class="text-[11px] font-medium opacity-85 mt-0.5">1 caddie nhập điểm cho cả nhóm 1–4 golfer trên 1 màn hình.</div>
                </div>
              </button>
              <button type="button" onclick="App.updateSetupField('caddieScoringMode', 'single_player')"
                class="rounded-xl border-2 p-2.5 text-left transition flex items-start gap-2 ${
                  d.caddieScoringMode === "single_player"
                    ? "border-orange-600 bg-orange-50/80 text-orange-950 shadow-xs"
                    : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
                }">
                <span class="w-4 h-4 mt-0.5 rounded-full flex items-center justify-center text-[10px] font-black shrink-0 ${
                  d.caddieScoringMode === "single_player" ? "bg-orange-600 text-white" : "border border-slate-300 bg-white text-transparent"
                }">✓</span>
                <div class="min-w-0">
                  <div class="text-xs font-black leading-tight">👤 Nhập riêng từng Golfer</div>
                  <div class="text-[11px] font-medium opacity-85 mt-0.5">Chung mã PIN Flight, mỗi caddie chọn 1–2 khách để nhập riêng trên thẻ 18 hố (Gross + Over).</div>
                </div>
              </button>
            </div>
          </div>
        `;

      const peoriaToolHtml = renderPeoriaConfigToolHTML({
        draftKey: "setupDraft",
        formatType: d.formatType,
        peoriaConfig: d.peoriaConfig,
        activeCourseCombos: activeCombos,
        maxScoreCap: d.maxScoreCap,
        isExistingTournament: true
      });

      modeSpecificHtml = `
        <div class="rounded-2xl bg-slate-50 border border-slate-200 p-3.5 space-y-3.5">
          <div class="text-xs font-black uppercase tracking-wider text-emerald-800">2. Cấu Hình Chi Tiết Đấu Gậy (Stroke Play)</div>

          ${caddieModeBlockHtml}

          ${
            d.formatType !== "stroke_stableford"
              ? `
                <div>
                  <label class="block text-xs font-bold text-slate-700 mb-1">Xử lý điểm trần từng hố (Over / Max Score Cap)</label>
                  <select onchange="App.updateSetupField('maxScoreCap', this.value)" class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-bold outline-none focus:border-orange-500">
                    ${capOptionsHtml}
                  </select>
                  <p class="text-[11px] text-slate-500 mt-1">Bảng xếp hạng sẽ hiển thị minh bạch cả điểm Gross thực tế lẫn điểm Gross sau trần.</p>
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
                  <input type="number" min="18" max="54" value="${escapeHtml(d.sys36MaxHdc)}" oninput="App.updateSetupField('sys36MaxHdc', this.value, false)"
                    class="w-32 px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm font-mono font-bold outline-none focus:border-orange-500" />
                  <span class="text-xs text-slate-500 ml-2">(Mặc định: 36)</span>
                </div>
              `
              : ""
          }

          ${peoriaToolHtml}

          <div class="rounded-xl bg-white border border-emerald-200 p-3 space-y-2.5">
            <div class="text-xs font-black uppercase tracking-wide text-emerald-900">⚖️ Phân xử hòa (Tie-breaker)</div>
            <div class="space-y-2">
              <label class="flex items-start gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                <input type="checkbox" ${d.preferLowerHdcOnTieDivision !== false ? "checked" : ""}
                  onchange="App.updateSetupField('preferLowerHdcOnTieDivision', this.checked, false)"
                  class="w-4 h-4 mt-0.5 rounded accent-emerald-600 shrink-0" />
                <span>
                  Ưu tiên HDC thấp hơn khi hòa điểm tại <strong>Các Bảng Đấu</strong> (Nhất / Nhì / Ba bảng)
                  <span class="block text-[11px] font-normal text-slate-500">Bằng Net trong bảng xét người có HDC thấp hơn thắng trước; HDC bằng nhau mới xét Countback.</span>
                </span>
              </label>
              <label class="flex items-start gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                <input type="checkbox" ${d.preferLowerHdcOnTieBestNet !== false ? "checked" : ""}
                  onchange="App.updateSetupField('preferLowerHdcOnTieBestNet', this.checked, false)"
                  class="w-4 h-4 mt-0.5 rounded accent-indigo-600 shrink-0" />
                <span>
                  Ưu tiên HDC thấp hơn khi hòa điểm tại <strong>Giải Best Net / Best Points</strong> (Toàn giải)
                  <span class="block text-[11px] font-normal text-slate-500">Bỏ tích nếu muốn hòa điểm Best Net thì xét Countback ngay (không so HDC trước). Không áp dụng cho Best Gross.</span>
                </span>
              </label>
            </div>
            <div>
              <label class="block text-[11px] font-bold text-slate-700 mb-1">Luật Countback</label>
              <select onchange="App.updateSetupField('countbackRule', this.value, false)" class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-bold outline-none focus:border-orange-500">
                ${cbOptionsHtml}
              </select>
            </div>
            <div>
              <label class="block text-[11px] font-bold text-slate-700 mb-1">Đường 9 hố xét Countback</label>
              <select onchange="App.updateSetupField('countbackShotgunMode', this.value, false)" class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-bold outline-none focus:border-orange-500">
                ${cbShotgunHtml}
              </select>
              <p class="text-[11px] text-slate-500 mt-1">Giải nhiều cụm sân: 2 golfer cùng cụm xét theo đường đã chọn; khác cụm tự động xét đường 9 hố trùng nhau (VD: CA &amp; BC → đường C).</p>
            </div>
          </div>

          <div class="space-y-2 pt-2 border-t border-slate-200">
            <div class="flex items-center justify-between gap-2">
              <label class="text-xs font-black uppercase text-slate-800">${
                d.noDivisions ? "Quản lý Bảng đấu (Không chia bảng)" : `Quản lý Bảng đấu (${d.divisions.length} bảng)`
              }</label>
              ${
                d.noDivisions
                  ? ""
                  : `<button type="button" onclick="App.addSetupDivision()" class="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold transition">
                      + Thêm Bảng
                    </button>`
              }
            </div>
            <label class="flex items-center gap-2 text-xs font-extrabold text-emerald-950 cursor-pointer bg-emerald-50/90 border border-emerald-200 rounded-xl px-3 py-2">
              <input type="checkbox" ${d.noDivisions ? "checked" : ""}
                onchange="App.updateSetupField('noDivisions', this.checked, true)"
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
                    const cutChoices = [
                      { v: "none", l: "Không cắt âm" },
                      { v: "-1", l: "Cắt âm -1 gậy" },
                      { v: "-2", l: "Cắt âm -2 gậy" },
                      { v: "-3", l: "Cắt âm -3 gậy" },
                      { v: "-4", l: "Cắt âm -4 gậy" },
                      { v: "-5", l: "Cắt âm -5 gậy" },
                      { v: "-6", l: "Cắt âm -6 gậy" }
                    ];
                    return `
                      <div class="rounded-xl bg-white border border-slate-200 p-3 space-y-2">
                        <p class="text-[11px] font-semibold text-slate-600 leading-relaxed">
                          Toàn bộ Golfer thi đấu chung một bảng tổng và xét trao <strong>Giải Nhất, Giải Nhì, Giải Ba</strong> theo tùy chọn số giải bên dưới.
                        </p>
                        <div class="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-100">
                          <span class="text-[11px] font-semibold text-slate-600">Cắt âm toàn giải (Negative Net Cut):</span>
                          <select onchange="App.updateSetupField('noDivisionNegCutLimit', this.value === 'none' ? null : Number(this.value), true)" ${d.formatType !== "stroke_net" && !isPeoriaFormat(d.formatType) ? "disabled" : ""}
                            class="px-2.5 py-1 rounded-lg border border-slate-300 bg-slate-50 text-xs font-bold text-slate-800 outline-none disabled:opacity-50">
                            ${cutChoices.map((c) => `<option value="${c.v}" ${c.v === globalCutVal ? "selected" : ""}>${c.l}</option>`).join("")}
                          </select>
                        </div>
                      </div>
                    `;
                  })()
                : `<div class="space-y-2">${divisionsRowsHtml}</div>`
            }
          </div>

          <div class="space-y-2.5 pt-2 border-t border-slate-200">
            <div class="text-xs font-black uppercase text-slate-800">Cơ cấu Giải thưởng & Chống trùng giải</div>
            <div class="flex flex-wrap items-center gap-4">
              <label class="inline-flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                <input type="checkbox" ${d.prizeConfig.enableBestGross ? "checked" : ""} onchange="App.updateSetupPrize('enableBestGross', this.checked)" class="w-4 h-4 rounded accent-orange-600" />
                <span>🏆 Giải Best Gross (Toàn giải)</span>
              </label>
              <label class="inline-flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                <input type="checkbox" ${d.prizeConfig.enableBestNet ? "checked" : ""} onchange="App.updateSetupPrize('enableBestNet', this.checked)" class="w-4 h-4 rounded accent-indigo-600" />
                <span>👑 Giải Best Net / Points (Toàn giải)</span>
              </label>
            </div>
            <div>
              <label class="block text-xs font-bold text-slate-700 mb-1">Số lượng giải mỗi bảng đấu</label>
              <select onchange="App.updateSetupPrize('divisionPrizesCount', this.value)" class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-bold outline-none focus:border-orange-500">
                <option value="2" ${Number(d.prizeConfig.divisionPrizesCount) === 2 ? "selected" : ""}>Top 2 mỗi bảng (Nhất, Nhì)</option>
                <option value="3" ${Number(d.prizeConfig.divisionPrizesCount) === 3 ? "selected" : ""}>Top 3 mỗi bảng (Nhất, Nhì, Ba)</option>
              </select>
            </div>
          </div>

          ${this._renderGuestConfigHTML("setupDraft", d)}

          ${this._renderClubsConfigHTML("setupDraft", d.clubs || [])}

          ${this._renderTeamCompetitionConfigHTML(d)}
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
          return `<button type="button" onclick="App.updateSetupField('${sideKey}', '${c.hex}')" title="${escapeHtml(c.name)}"
            class="w-6 h-6 rounded-full transition transform hover:scale-110 ring-2 ring-offset-1 ${sel ? "ring-slate-900 scale-110" : "ring-transparent"}"
            style="background-color:${c.hex}"></button>`;
        }).join("");

      const daysCount = Number(d.matchDaysCount) || 1;

      modeSpecificHtml = `
        <div class="rounded-2xl bg-slate-50 border border-slate-200 p-3.5 space-y-3.5">
          <div class="text-xs font-black uppercase tracking-wider text-orange-800">2. Cấu Hình Chi Tiết Đối Kháng (Match Play)</div>

          <div>
            <label class="block text-xs font-bold text-slate-700 mb-1">Kiểu chấp Đối kháng (Handicap Strategy)</label>
            <select onchange="App.onSetupMatchStrategyChange(this.value)" class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-bold outline-none focus:border-orange-500">
              ${stratOptions}
            </select>
          </div>

          ${
            activeStrat !== "scratch"
              ? renderMatchHandicapFormulaToolHTML({
                  draftKey: "setupDraft",
                  config: d.matchHandicapConfig,
                  isExistingTournament: true,
                  matchesCount: Array.isArray(app.state.tournament?.matches) ? app.state.tournament.matches.length : 0,
                  confirmPending: Boolean(app.state.confirmRecalcUpPending)
                })
              : ""
          }

          <div class="space-y-2">
            <label class="block text-xs font-bold text-slate-700">Số ngày / vòng thi đấu cộng dồn</label>
            <select onchange="App.onSetupMatchDaysChange(this.value)" class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-bold outline-none focus:border-orange-500">
              <option value="1" ${daysCount === 1 ? "selected" : ""}>1 Ngày thi đấu (Có thể chia nhiều cụm sân AB, BC, CA cùng lúc)</option>
              <option value="2" ${daysCount === 2 ? "selected" : ""}>2 Ngày thi đấu cộng dồn (VD: Ngày 1 AB + Ngày 2 BC)</option>
              <option value="3" ${daysCount === 3 ? "selected" : ""}>3 Ngày / Vòng thi đấu cộng dồn (VD: AB + BC + CA)</option>
            </select>
            ${
              daysCount >= 2
                ? `
                  <div class="grid ${daysCount === 3 ? "grid-cols-3" : "grid-cols-2"} gap-2 pt-1">
                    <div>
                      <label class="block text-[11px] font-bold text-slate-600 mb-1">Mặc định Ngày 1</label>
                      <select onchange="App.updateSetupField('day1CourseCombo', this.value)" class="w-full px-2 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold">
                        ${combos.map((c) => `<option value="${c.id}" ${c.id === d.day1CourseCombo ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}
                      </select>
                    </div>
                    <div>
                      <label class="block text-[11px] font-bold text-slate-600 mb-1">Mặc định Ngày 2</label>
                      <select onchange="App.updateSetupField('day2CourseCombo', this.value)" class="w-full px-2 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold">
                        ${combos.map((c) => `<option value="${c.id}" ${c.id === d.day2CourseCombo ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}
                      </select>
                    </div>
                    ${
                      daysCount === 3
                        ? `
                          <div>
                            <label class="block text-[11px] font-bold text-slate-600 mb-1">Mặc định Ngày 3</label>
                            <select onchange="App.updateSetupField('day3CourseCombo', this.value)" class="w-full px-2 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold">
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
          </div>

          <div class="p-3 rounded-xl bg-orange-50/70 border border-orange-200 space-y-2">
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label class="block text-[10px] font-bold text-slate-600 uppercase">Tên Đội 1 (Team A)</label>
                <input type="text" value="${escapeHtml(d.teamAName)}" oninput="App.updateSetupField('teamAName', this.value, false)"
                  class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold" />
              </div>
              <div>
                <label class="block text-[10px] font-bold text-slate-600 uppercase">Captain Đội 1</label>
                <input type="text" value="${escapeHtml(d.captainA)}" oninput="App.updateSetupField('captainA', this.value, false)"
                  class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs" />
              </div>
            </div>
            <div class="flex items-center gap-2 flex-wrap pt-0.5">${renderSwatches("teamAColor", d.teamAColor)}</div>
            ${this._renderLogoPickerHTML({
              draftKey: "setupDraft",
              field: "teamALogoUrl",
              label: "Logo Đội 1 (tùy chọn)",
              currentUrl: d.teamALogoUrl || "",
              previewId: "setup-team-a-logo-preview",
              compact: true
            })}
          </div>

          <div class="p-3 rounded-xl bg-blue-50/70 border border-blue-200 space-y-2">
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label class="block text-[10px] font-bold text-slate-600 uppercase">Tên Đội 2 (Team B)</label>
                <input type="text" value="${escapeHtml(d.teamBName)}" oninput="App.updateSetupField('teamBName', this.value, false)"
                  class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold" />
              </div>
              <div>
                <label class="block text-[10px] font-bold text-slate-600 uppercase">Captain Đội 2</label>
                <input type="text" value="${escapeHtml(d.captainB)}" oninput="App.updateSetupField('captainB', this.value, false)"
                  class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs" />
              </div>
            </div>
            <div class="flex items-center gap-2 flex-wrap pt-0.5">${renderSwatches("teamBColor", d.teamBColor)}</div>
            ${this._renderLogoPickerHTML({
              draftKey: "setupDraft",
              field: "teamBLogoUrl",
              label: "Logo Đội 2 (tùy chọn)",
              currentUrl: d.teamBLogoUrl || "",
              previewId: "setup-team-b-logo-preview",
              compact: true
            })}
          </div>
        </div>
      `;
    }

    const autoLockConfigHtml = `
      <div class="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-2">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <label class="inline-flex items-center gap-2 text-xs font-extrabold text-slate-800 cursor-pointer">
            <input type="checkbox" ${d.autoLockEnabled !== false ? "checked" : ""}
              onchange="App.updateSetupField('autoLockEnabled', this.checked, true)"
              class="w-4 h-4 rounded accent-rose-600" />
            <span>🔒 Tự động khóa sửa điểm khi hoàn thành</span>
          </label>
          <div class="inline-flex items-center gap-1.5">
            <span class="text-[11px] font-semibold text-slate-600">Chờ:</span>
            <input type="number" min="0" max="3600" step="5" value="${escapeHtml(d.autoLockDelaySeconds)}"
              ${d.autoLockEnabled === false ? "disabled" : ""}
              oninput="App.updateSetupField('autoLockDelaySeconds', this.value, false)"
              class="w-20 px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs font-mono font-black text-center outline-none focus:border-orange-500 disabled:opacity-40" />
            <span class="text-[11px] font-bold text-slate-600">giây</span>
          </div>
        </div>
        <p class="text-[11px] text-slate-500 leading-snug">
          Thời gian cho phép Caddie kiểm tra lại sau hố cuối trước khi hệ thống tự khóa (mặc định 60 giây, đặt 0 để khóa ngay).
        </p>
      </div>
    `;

    container.innerHTML = `
      <div class="space-y-4">
        <div class="space-y-3">
          <div class="text-xs font-black uppercase tracking-wider text-slate-800">1. Thông Tin Chung, Cụm Sân Thi Đấu & Thể Thức</div>
          <div>
            <label class="block text-xs font-bold text-slate-600 mb-1">Tên giải đấu</label>
            <input type="text" value="${escapeHtml(d.name)}" oninput="App.updateSetupField('name', this.value, false)" placeholder="VD: GIẢI GOLF MÙA THU 2026"
              class="w-full px-3 py-2 rounded-xl border border-slate-300 focus:border-orange-500 outline-none text-sm font-extrabold" />
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label for="setup-input-start-date" class="block text-xs font-bold text-slate-600 mb-1">Ngày bắt đầu thi đấu</label>
              <input id="setup-input-start-date" type="date" value="${escapeHtml(d.startDate || "")}" oninput="App.updateSetupField('startDate', this.value, false)"
                class="w-full px-3 py-2 rounded-xl border border-slate-300 focus:border-orange-500 outline-none text-xs sm:text-sm font-bold text-slate-900" />
            </div>
            <div>
              <label for="setup-input-end-date" class="block text-xs font-bold text-slate-600 mb-1">Ngày kết thúc thi đấu</label>
              <input id="setup-input-end-date" type="date" value="${escapeHtml(d.endDate || "")}" oninput="App.updateSetupField('endDate', this.value, false)"
                class="w-full px-3 py-2 rounded-xl border border-slate-300 focus:border-orange-500 outline-none text-xs sm:text-sm font-bold text-slate-900" />
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div class="sm:col-span-2">
              <label class="block text-xs font-bold text-slate-600 mb-1">Phụ đề / Mô tả giải</label>
              <input type="text" value="${escapeHtml(d.subtitle)}" oninput="App.updateSetupField('subtitle', this.value, false)" placeholder="VD: Dragon Golf Links • 15/12/2026"
                class="w-full px-3 py-2 rounded-xl border border-slate-300 focus:border-orange-500 outline-none text-xs sm:text-sm" />
            </div>
            <div>
              <label class="block text-xs font-bold text-slate-600 mb-1">Mã PIN Admin</label>
              <input type="text" autocomplete="off" value="${escapeHtml(d.adminPin)}" placeholder="Giữ nguyên nếu để trống" oninput="App.updateSetupField('adminPin', this.value, false)"
                class="w-full px-3 py-2 rounded-xl border border-slate-300 focus:border-orange-500 outline-none text-sm font-mono font-black ${app.state.showAdminPins ? "" : "pin-masked-input"}" />
            </div>
          </div>

          <div>
            <div class="flex items-center justify-between gap-2 mb-1.5">
              <label class="text-xs font-bold text-slate-700">Cụm sân 18 hố sử dụng trong giải (chọn 1, 2 hoặc cả 3)</label>
              ${
                activeCombos.length < 3
                  ? `<button type="button" onclick="App.selectAllSetupCourses()" class="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-extrabold transition">Chọn cả 3 sân</button>`
                  : `<span class="text-[10px] font-extrabold text-emerald-700">✓ AB + BC + CA</span>`
              }
            </div>
            <div class="grid grid-cols-3 gap-2">
              ${courseMultiSelectorHtml}
            </div>
          </div>

          <div>
            <label class="block text-xs font-bold text-slate-700 mb-1">Thể thức thi đấu chính</label>
            <select onchange="App.onSetupFormatTypeChange(this.value)" class="w-full px-3 py-2.5 rounded-xl border-2 border-orange-300 bg-orange-50/40 focus:border-orange-500 outline-none text-xs sm:text-sm font-extrabold text-slate-900">
              ${formatOptionsHtml}
            </select>
          </div>

          ${this._renderBannerCompactCardHTML({
            draftKey: "setupDraft",
            bannerUrl: d.bannerUrl || "",
            bannerAspectRatio: d.bannerAspectRatio || 0,
            bannerDisplayMode: d.bannerDisplayMode || "auto",
            bannerMetaPosition: d.bannerMetaPosition || "corners",
            bannerOverlaySize: d.bannerOverlaySize || "standard",
            bannerHideDefaultHeader: d.bannerHideDefaultHeader !== false,
            bannerTvInterlude: d.bannerTvInterlude !== false
          })}

          ${this._renderTournamentLogosPickerHTML({
            draftKey: "setupDraft",
            logoUrls: d.tournamentLogoUrls,
            legacyUrl: d.tournamentLogoUrl || "",
            previewPrefix: "setup-tournament-logo-preview"
          })}
        </div>

        ${modeSpecificHtml}

        ${isPeoriaFormat(d.formatType) ? "" : autoLockConfigHtml}

        <div class="space-y-2 pt-2 border-t border-slate-200">
          <button type="button" onclick="App.saveSetupToCurrentTournament()" class="w-full py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-extrabold shadow-sm transition active:scale-[0.99]">
            💾 Lưu cập nhật cấu hình cho giải hiện tại (giữ nguyên điểm)
          </button>

          <button type="button" onclick="App.createNewTournamentFromWizard()" class="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-orange-600 to-amber-600 hover:from-orange-700 hover:to-amber-700 text-white text-xs sm:text-sm font-black shadow-md transition active:scale-[0.99]">
            📋 Nhân bản thành giải mới từ cấu hình này (giữ nguyên giải cũ)
          </button>
        </div>
      </div>
    `;
  },

  _renderTeamCompetitionConfigHTML(d) {
    const tc = normalizeTeamCompetitionConfig(d.teamCompetition);
    const configuredClubs = Array.isArray(d.clubs)
      ? d.clubs.map((c) => String(c?.name || "").trim()).filter(Boolean)
      : [];
    const selectedClubKeys = new Set(
      (tc.participatingClubs || []).map((cn) => String(cn).trim().toLowerCase())
    );

    const teamDivsRowsHtml = (tc.divisions || [])
      .map(
        (td, idx) => `
          <div class="rounded-lg bg-white border border-emerald-200/80 p-2 grid grid-cols-12 gap-1.5 items-end">
            <div class="col-span-2">
              <label class="block text-[9.5px] font-bold text-slate-500 uppercase">Mã</label>
              <input type="text" maxlength="8" value="${escapeHtml(td.code)}"
                oninput="App.updateSetupTeamDivision(${idx}, 'code', this.value)"
                class="w-full px-1.5 py-1 rounded-md border border-slate-300 text-xs font-black uppercase text-center outline-none focus:border-emerald-600" />
            </div>
            <div class="col-span-4">
              <label class="block text-[9.5px] font-bold text-slate-500 uppercase">Tên bảng ĐĐ</label>
              <input type="text" value="${escapeHtml(td.name)}"
                oninput="App.updateSetupTeamDivision(${idx}, 'name', this.value)"
                class="w-full px-2 py-1 rounded-md border border-slate-300 text-xs font-bold text-slate-900 outline-none focus:border-emerald-600" />
            </div>
            <div class="col-span-2">
              <label class="block text-[9.5px] font-bold text-slate-500 uppercase">Min</label>
              <input type="number" value="${escapeHtml(td.minHdc)}"
                oninput="App.updateSetupTeamDivision(${idx}, 'minHdc', this.value)"
                class="w-full px-1 py-1 rounded-md border border-slate-300 text-xs font-mono font-bold text-center outline-none focus:border-emerald-600" />
            </div>
            <div class="col-span-3">
              <label class="block text-[9.5px] font-bold text-slate-500 uppercase">Max (Trần)</label>
              <input type="number" value="${escapeHtml(td.maxHdc)}"
                oninput="App.updateSetupTeamDivision(${idx}, 'maxHdc', this.value)"
                class="w-full px-1 py-1 rounded-md border border-slate-300 text-xs font-mono font-bold text-center outline-none focus:border-emerald-600" />
            </div>
            <div class="col-span-1 flex justify-end">
              <button type="button" ${tc.divisions.length <= 1 ? "disabled" : ""} onclick="App.removeSetupTeamDivision(${idx})" title="Xóa bảng đồng đội"
                class="w-6 h-6 rounded text-rose-600 hover:bg-rose-50 font-black text-xs disabled:opacity-30">✕</button>
            </div>
          </div>
        `
      )
      .join("");

    const clubsCheckboxesHtml =
      configuredClubs.length > 0
        ? `
          <div class="space-y-1.5">
            <div class="text-[11px] font-bold text-slate-700">CLB tham gia Giải Đồng Đội <span class="font-normal text-slate-500">(bỏ trống tất cả = tự lấy mọi CLB đã khai báo)</span></div>
            <div class="flex flex-wrap gap-1.5">
              ${configuredClubs
                .map((cn) => {
                  const isSel = selectedClubKeys.has(cn.toLowerCase());
                  return `
                    <button type="button" onclick="App.toggleSetupTeamClub('${escapeJsStr(cn)}')"
                      class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-bold transition ${
                        isSel
                          ? "bg-emerald-700 border-emerald-700 text-white shadow-xs"
                          : "bg-white border-slate-300 text-slate-700 hover:border-emerald-400"
                      }">
                      <span>${isSel ? "✓" : "+"}</span>
                      <span>${escapeHtml(cn)}</span>
                    </button>
                  `;
                })
                .join("")}
            </div>
          </div>
        `
        : `
          <div class="rounded-lg bg-amber-50 border border-amber-200 p-2.5 text-[11px] text-amber-950 space-y-1.5">
            <div>Chưa khai báo danh sách CLB ở mục <strong>Logo CLB</strong> phía trên. Hãy thêm các CLB (VD: Hải Phòng, Hà Nội, Quảng Ninh) để hiện logo &amp; lọc đội hình nhanh!</div>
            <button type="button" onclick="App.applyPresetThreeLadiesClubs()" class="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 text-[11px] font-extrabold transition">
              ✨ Tạo nhanh 3 CLB Nữ (Hải Phòng • Hà Nội • Quảng Ninh)
            </button>
          </div>
        `;

    const totalRoster = tc.divisions.length * tc.rosterSizePerDivision;
    const totalCounted = tc.divisions.length * tc.countBestPerDivision;

    return `
      <div class="rounded-xl bg-emerald-50/60 border-2 ${tc.enabled ? "border-emerald-500" : "border-slate-200"} p-3 space-y-3">
        <div class="flex items-start justify-between gap-2">
          <label class="inline-flex items-start gap-2 cursor-pointer">
            <input type="checkbox" ${tc.enabled ? "checked" : ""}
              onchange="App.updateSetupTeamCompetitionField('enabled', this.checked, true)"
              class="w-4 h-4 mt-0.5 rounded accent-emerald-600 shrink-0" />
            <div>
              <div class="text-xs font-black uppercase tracking-wide text-emerald-950">🏆 Kích hoạt Giải Đồng Đội (Tab bên cạnh Giải Cá Nhân)</div>
              <div class="text-[11px] text-slate-600 mt-0.5">
                Tách biệt hoàn toàn với bảng cá nhân — lấy điểm Top ${tc.countBestPerDivision}/${tc.rosterSizePerDivision} mỗi bảng (tổng ${totalCounted}/${totalRoster} VĐV/đội), không ảnh hưởng bảng cá nhân.
              </div>
            </div>
          </label>
        </div>

        ${
          tc.enabled
            ? `
              <div class="space-y-3 pt-2 border-t border-emerald-200/80">
                <div class="grid grid-cols-12 gap-2">
                  <div class="col-span-12 sm:col-span-6">
                    <label class="block text-[10.5px] font-bold text-slate-700 mb-1">Tên Tab Đồng Đội</label>
                    <input type="text" value="${escapeHtml(tc.title)}"
                      oninput="App.updateSetupTeamCompetitionField('title', this.value, false)"
                      placeholder="Giải Đồng Đội"
                      class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-extrabold outline-none focus:border-emerald-600" />
                  </div>
                  <div class="col-span-6 sm:col-span-3">
                    <label class="block text-[10.5px] font-bold text-slate-700 mb-1">VĐV/Bảng</label>
                    <input type="number" min="1" max="20" value="${escapeHtml(tc.rosterSizePerDivision)}"
                      onchange="App.updateSetupTeamCompetitionField('rosterSizePerDivision', this.value, true)"
                      class="w-full px-2 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-mono font-bold text-center outline-none focus:border-emerald-600" />
                  </div>
                  <div class="col-span-6 sm:col-span-3">
                    <label class="block text-[10.5px] font-bold text-slate-700 mb-1">Lấy tốt nhất</label>
                    <input type="number" min="1" max="${escapeHtml(tc.rosterSizePerDivision)}" value="${escapeHtml(tc.countBestPerDivision)}"
                      onchange="App.updateSetupTeamCompetitionField('countBestPerDivision', this.value, true)"
                      class="w-full px-2 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-mono font-bold text-center outline-none focus:border-emerald-600" />
                  </div>
                </div>

                <div class="space-y-1.5">
                  <label class="flex items-start gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                    <input type="checkbox" ${tc.capHdcToDivisionMax !== false ? "checked" : ""}
                      onchange="App.updateSetupTeamCompetitionField('capHdcToDivisionMax', this.checked, false)"
                      class="w-4 h-4 mt-0.5 rounded accent-emerald-600 shrink-0" />
                    <span>
                      Áp trần HDC tối đa của bảng khi VĐV đánh vượt bảng (Điều lệ II.1.3)
                      <span class="block text-[10.5px] font-normal text-slate-500">VD: Golfer HDC 20 đăng ký Bảng A đồng đội (0–14) sẽ tính HDC = 14 riêng trên bảng Đồng Đội.</span>
                    </span>
                  </label>
                  <div class="text-[11px] font-semibold text-emerald-900 bg-white/80 rounded-lg px-2.5 py-1.5 border border-emerald-200/70">
                    ⚖️ Luật Đồng Đội: <strong>Không cắt âm</strong> • Xếp theo Tổng Net ${totalCounted} VĐV thấp nhất → Bằng Net xét Tổng HDC ${totalCounted} VĐV thấp hơn → Bốc thăm.
                  </div>
                </div>

                <div class="space-y-1.5">
                  <div class="flex items-center justify-between gap-2 flex-wrap">
                    <span class="text-[11px] font-black uppercase text-slate-800">Bảng Đồng Đội (${tc.divisions.length} bảng • ${totalRoster} VĐV/đội)</span>
                    <div class="flex items-center gap-1.5">
                      <button type="button" onclick="App.resetSetupTeamDivisionsDefault()" class="px-2 py-0.5 rounded bg-slate-200 hover:bg-slate-300 text-slate-800 text-[10px] font-bold">↺ Mẫu A/B/C</button>
                      <button type="button" onclick="App.addSetupTeamDivision()" class="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-extrabold">+ Thêm bảng</button>
                    </div>
                  </div>
                  <div class="space-y-1.5">
                    ${teamDivsRowsHtml}
                  </div>
                </div>

                ${clubsCheckboxesHtml}
              </div>
            `
            : ""
        }
      </div>
    `;
  },

  _renderGuestConfigHTML(draftKey, d) {
    const isSetup = draftKey === "setupDraft";
    const updateFn = isSetup ? "App.updateSetupGuestConfig" : "App.updateCreateGuestConfig";
    const toggleDivFn = isSetup ? "App.toggleSetupGuestDivision" : "App.toggleCreateGuestDivision";
    const gc = normalizeGuestConfig(d?.guestConfig);
    const pc = d?.prizeConfig || {};
    const divisions = Array.isArray(d?.divisions) ? d.divisions : [];
    const bestGrossOn = pc.enableBestGross !== false;
    const bestNetOn = Boolean(pc.enableBestNet);
    const hasDiv3 = Number(pc.divisionPrizesCount) !== 2;
    const isAutoOB = isGuestAutoExcluded(gc, pc);
    const hasAnyDivSlot = Boolean(gc.allowDivisionFirst || gc.allowDivisionSecond || (gc.allowDivisionThird && hasDiv3));
    const allowedDivIds = Array.isArray(gc.allowedDivisionIds) ? gc.allowedDivisionIds : [];
    const validAllowedDivs = divisions.filter((dv) => allowedDivIds.includes(dv.id));

    const allowedPrizeLabels = [];
    if (gc.allowBestGross && bestGrossOn) allowedPrizeLabels.push("Best Gross");
    if (gc.allowBestNet && bestNetOn) allowedPrizeLabels.push(d?.formatType === "stroke_stableford" ? "Best Points" : "Best Net");
    const divSlotLabels = [];
    if (gc.allowDivisionFirst) divSlotLabels.push("Nhất");
    if (gc.allowDivisionSecond) divSlotLabels.push("Nhì");
    if (gc.allowDivisionThird && hasDiv3) divSlotLabels.push("Ba");
    if (divSlotLabels.length > 0) {
      const scopeTxt = d?.noDivisions
        ? "toàn giải"
        : validAllowedDivs.length > 0
          ? validAllowedDivs.map((dv) => formatDivShortLabel(dv.name)).join(", ")
          : "tất cả bảng";
      allowedPrizeLabels.push(`Giải ${divSlotLabels.join(", ")} (${scopeTxt})`);
    }

    const divScopeHtml =
      hasAnyDivSlot && divisions.length > 0 && !d?.noDivisions
        ? `
          <div class="pt-2 border-t border-amber-200/70 space-y-1.5">
            <div class="text-[11px] font-bold text-slate-700">Phạm vi bảng đấu Khách mời được xét giải bảng:</div>
            <div class="flex flex-wrap items-center gap-1.5">
              <button type="button" onclick="${toggleDivFn}('')"
                class="px-2.5 py-1 rounded-lg border text-[11px] font-extrabold transition ${
                  validAllowedDivs.length === 0
                    ? "bg-amber-600 border-amber-700 text-white shadow-xs"
                    : "bg-white border-slate-300 text-slate-600 hover:bg-slate-50"
                }">
                Tất cả các bảng
              </button>
              ${divisions
                .map((dv) => {
                  const selected = allowedDivIds.includes(dv.id);
                  return `
                    <button type="button" onclick="${toggleDivFn}('${escapeJsStr(dv.id)}')"
                      class="px-2.5 py-1 rounded-lg border text-[11px] font-extrabold transition ${
                        selected
                          ? "bg-emerald-600 border-emerald-700 text-white shadow-xs"
                          : "bg-white border-slate-300 text-slate-700 hover:border-amber-400"
                      }">
                      ${selected ? "✓ " : ""}${escapeHtml(formatDivShortLabel(dv.name))}
                    </button>
                  `;
                })
                .join("")}
            </div>
          </div>
        `
        : "";

    const statusBannerHtml = isAutoOB
      ? `
        <div class="rounded-lg bg-rose-50 border border-rose-200 px-2.5 py-2 text-[11px] font-bold text-rose-900">
          🚫 <strong>Tự động đánh dấu OB:</strong> ${
            gc.mode === "exclude_all"
              ? "Đang chọn Khách mời không tính điểm."
              : "Chưa tích chọn giải thưởng nào cho Khách mời."
          } Mọi Golfer ghi <code>KM</code> (hoặc <code>Khách mời</code>) ở cột <strong>CLB / Đội</strong> sẽ tự động đánh dấu <strong>OB</strong> — ẩn khỏi BXH chính và không xét giải.
        </div>
      `
      : `
        <div class="rounded-lg bg-emerald-50 border border-emerald-200 px-2.5 py-2 text-[11px] font-semibold text-emerald-950">
          ✅ <strong>Khách mời (CLB/Đội = <code>KM</code>)</strong> vẫn lên BXH và được xét: <strong>${escapeHtml(allowedPrizeLabels.join(" · "))}</strong>. Các giải còn lại tự động dành cho Hội viên chính thức.
        </div>
      `;

    return `
      <div class="rounded-xl bg-amber-50/50 border border-amber-200 p-3 space-y-2.5">
        <label class="flex items-start gap-2.5 cursor-pointer">
          <input type="checkbox" ${gc.enabled ? "checked" : ""}
            onchange="${updateFn}('enabled', this.checked)"
            class="w-4 h-4 mt-0.5 rounded accent-amber-600 shrink-0" />
          <div>
            <div class="text-xs font-black uppercase tracking-wide text-amber-950">🎫 Phân chia Khách mời (KM) &amp; Giải thưởng được nhận</div>
            <div class="text-[11px] text-slate-600 mt-0.5">
              Tự nhận diện Golfer ghi <strong>KM</strong> (hoặc <strong>Khách mời</strong>) tại cột <strong>CLB / Đội</strong>. Nếu chọn không tính điểm hoặc không tích giải nào, hệ thống tự động đánh dấu <strong>OB</strong>.
            </div>
          </div>
        </label>

        ${
          gc.enabled
            ? `
              <div class="space-y-2.5 pt-2 border-t border-amber-200/80">
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button type="button" onclick="${updateFn}('mode', 'limited_prizes')"
                    class="px-3 py-2 rounded-xl border-2 text-left transition ${
                      gc.mode !== "exclude_all"
                        ? "border-amber-600 bg-white text-amber-950 shadow-xs"
                        : "border-slate-200 bg-white/70 text-slate-600 hover:border-slate-300"
                    }">
                    <div class="text-xs font-black">🏆 Tính điểm &amp; Chọn giải được nhận</div>
                    <div class="text-[10.5px] font-medium opacity-80 mt-0.5">Lên bảng xếp hạng, chỉ xét các giải được tích bên dưới</div>
                  </button>
                  <button type="button" onclick="${updateFn}('mode', 'exclude_all')"
                    class="px-3 py-2 rounded-xl border-2 text-left transition ${
                      gc.mode === "exclude_all"
                        ? "border-rose-600 bg-rose-50 text-rose-950 shadow-xs"
                        : "border-slate-200 bg-white/70 text-slate-600 hover:border-slate-300"
                    }">
                    <div class="text-xs font-black">🚫 Khách mời không tính điểm (Tự động OB)</div>
                    <div class="text-[10.5px] font-medium opacity-80 mt-0.5">Tự đánh dấu OB toàn bộ cột CLB/Đội ghi KM</div>
                  </button>
                </div>

                ${
                  gc.mode !== "exclude_all"
                    ? `
                      <div class="rounded-xl bg-white border border-amber-200/90 p-2.5 space-y-2">
                        <div class="text-[11px] font-black uppercase text-slate-700">Các giải thưởng Khách mời (KM) ĐƯỢC PHÉP nhận:</div>
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <label class="inline-flex items-center gap-2 text-xs font-bold ${bestGrossOn ? "text-slate-800 cursor-pointer" : "text-slate-400 cursor-not-allowed"}">
                            <input type="checkbox" ${gc.allowBestGross && bestGrossOn ? "checked" : ""} ${bestGrossOn ? "" : "disabled"}
                              onchange="${updateFn}('allowBestGross', this.checked)"
                              class="w-4 h-4 rounded accent-amber-600" />
                            <span>🏆 Giải Best Gross${bestGrossOn ? "" : " (đang tắt)"}</span>
                          </label>
                          <label class="inline-flex items-center gap-2 text-xs font-bold ${bestNetOn ? "text-slate-800 cursor-pointer" : "text-slate-400 cursor-not-allowed"}">
                            <input type="checkbox" ${gc.allowBestNet && bestNetOn ? "checked" : ""} ${bestNetOn ? "" : "disabled"}
                              onchange="${updateFn}('allowBestNet', this.checked)"
                              class="w-4 h-4 rounded accent-indigo-600" />
                            <span>👑 Giải Best Net / Points${bestNetOn ? "" : " (đang tắt)"}</span>
                          </label>
                          <label class="inline-flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                            <input type="checkbox" ${gc.allowDivisionFirst ? "checked" : ""}
                              onchange="${updateFn}('allowDivisionFirst', this.checked)"
                              class="w-4 h-4 rounded accent-amber-600" />
                            <span>🥇 Giải Nhất các bảng</span>
                          </label>
                          <label class="inline-flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                            <input type="checkbox" ${gc.allowDivisionSecond ? "checked" : ""}
                              onchange="${updateFn}('allowDivisionSecond', this.checked)"
                              class="w-4 h-4 rounded accent-emerald-600" />
                            <span>🥈 Giải Nhì các bảng</span>
                          </label>
                          <label class="inline-flex items-center gap-2 text-xs font-bold ${hasDiv3 ? "text-slate-800 cursor-pointer" : "text-slate-400 cursor-not-allowed"}">
                            <input type="checkbox" ${gc.allowDivisionThird && hasDiv3 ? "checked" : ""} ${hasDiv3 ? "" : "disabled"}
                              onchange="${updateFn}('allowDivisionThird', this.checked)"
                              class="w-4 h-4 rounded accent-emerald-600" />
                            <span>🥉 Giải Ba các bảng${hasDiv3 ? "" : " (đang chọn Top 2)"}</span>
                          </label>
                        </div>
                        ${divScopeHtml}
                        <p class="text-[10.5px] text-slate-500">ℹ️ Các giải kỹ thuật (Longest Drive, Nearest to the Pin) do BTC xét độc lập ngoài bảng điểm gậy.</p>
                      </div>
                    `
                    : ""
                }

                ${statusBannerHtml}
              </div>
            `
            : ""
        }
      </div>
    `;
  },

  // ==========================================================================
  // 2. FORM THÊM / SỬA FLIGHT ĐẤU GẬY (CHỌN RIÊNG CỤM SÂN AB / BC / CA)
  // ==========================================================================
};
