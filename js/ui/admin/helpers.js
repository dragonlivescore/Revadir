/**
 * Hằng số màu sắc đội, hàm định dạng dùng chung & trình chọn/nén ảnh Logo/CLB cho Admin UI.
 */

import {
  TOURNAMENT_FORMATS,
  isStrokePlayFormat,
  isPeoriaFormat,
  normalizePeoriaConfig,
  PEORIA_ROUNDING_OPTIONS,
  PEORIA_CAP_SCOPE_OPTIONS,
  roundPeoriaValue,
  formatPeoriaNumber
} from "../../engines/stroke-play-engine.js";
import { getCourseData, normalizeActiveCourseCombos } from "../../config/courses.js";
import {
  MatchPlayEngine,
  MATCH_UP_ROUNDING_OPTIONS,
  MATCH_UP_PRESETS,
  normalizeMatchHandicapConfig,
  formatMatchHandicapSummary
} from "../../engines/match-play-engine.js";
import {
  MAX_TOURNAMENT_LOGOS,
  MAX_BANNER_URL_LENGTH,
  MAX_BANNER_THUMB_LENGTH,
  BANNER_WIDE_RATIO_THRESHOLD,
  sanitizeLogoUrl,
  sanitizeBannerUrl,
  normalizeBannerDisplayMode,
  normalizeBannerMetaPosition,
  normalizeBannerOverlaySize,
  normalizeBannerAspectRatio,
  resolveEffectiveBannerLayout,
  normalizeTournamentLogoUrls
} from "../../services/data-service.js";
import { escapeHtml, escapeJsStr } from "../../utils/dom.js";

const PREVIEW_HDC_DIFFS = [1, 2, 3, 4, 5, 6, 8, 10];

export function buildMatchFormulaPreviewRowsHtml(rawConfig) {
  const cfg = normalizeMatchHandicapConfig(rawConfig);
  return PREVIEW_HDC_DIFFS.map((diff) => {
    const res4B = MatchPlayEngine.calculateStartingUp("4B", [{ hdc: diff }, { hdc: 0 }], [{ hdc: 0 }, { hdc: 0 }], "up_headstart", cfg);
    const resSM = MatchPlayEngine.calculateStartingUp("SM", [{ hdc: diff }], [{ hdc: 0 }], "up_headstart", cfg);
    const fmt = (n) => (Number.isInteger(n) ? `${n} UP` : `${n.toFixed(1)} UP`);
    return `
      <tr class="border-t border-amber-200/70">
        <td class="py-1 px-2 text-center font-mono font-bold text-slate-700">${diff}</td>
        <td class="py-1 px-2 text-center font-mono font-black text-orange-800">${fmt(res4B.upAmount)}</td>
        <td class="py-1 px-2 text-center font-mono font-black text-blue-900">${fmt(resSM.upAmount)}</td>
      </tr>
    `;
  }).join("");
}

export function updateMatchFormulaPreviewDOM(prefix, rawConfig) {
  if (typeof document === "undefined") return;
  const cfg = normalizeMatchHandicapConfig(rawConfig);
  const pill = document.getElementById(`${prefix}-up-summary-pill`);
  if (pill) pill.textContent = formatMatchHandicapSummary(cfg);
  const tbody = document.getElementById(`${prefix}-up-preview-tbody`);
  if (tbody) tbody.innerHTML = buildMatchFormulaPreviewRowsHtml(cfg);
}

export function renderMatchHandicapFormulaToolHTML({
  draftKey = "setupDraft",
  config = null,
  isExistingTournament = false,
  matchesCount = 0,
  confirmPending = false
} = {}) {
  const isSetup = draftKey === "setupDraft";
  const prefix = isSetup ? "setup" : "ct";
  const fieldFn = isSetup ? "updateSetupMatchHandicapField" : "updateCreateMatchHandicapField";
  const presetFn = isSetup ? "applySetupMatchHandicapPreset" : "applyCreateMatchHandicapPreset";
  const cfg = normalizeMatchHandicapConfig(config);
  const summaryText = formatMatchHandicapSummary(cfg);
  const isBtcMode = cfg.roundingMode === "btc_half_first";
  const capVal = cfg.maxUpCap !== null && cfg.maxUpCap !== undefined ? String(cfg.maxUpCap) : "";

  const presetBtnsHtml = MATCH_UP_PRESETS.map((p) => {
    const isActive =
      Math.abs(cfg.fourballFactor - p.config.fourballFactor) < 1e-6 &&
      Math.abs(cfg.singleFactor - p.config.singleFactor) < 1e-6 &&
      cfg.roundingMode === p.config.roundingMode &&
      (cfg.maxUpCap ?? null) === (p.config.maxUpCap ?? null);
    return `
      <button type="button" onclick="App.${presetFn}('${p.id}')"
        class="px-2.5 py-1 rounded-lg border text-[11px] font-extrabold transition ${
          isActive
            ? "bg-orange-600 border-orange-600 text-white shadow-xs"
            : "bg-white border-amber-300 text-amber-950 hover:bg-amber-50"
        }">
        ${escapeHtml(p.label)}
      </button>
    `;
  }).join("");

  const roundingOptionsHtml = MATCH_UP_ROUNDING_OPTIONS.map(
    (opt) => `<option value="${opt.id}" ${opt.id === cfg.roundingMode ? "selected" : ""}>${escapeHtml(opt.label)}</option>`
  ).join("");

  const recalcSectionHtml =
    isExistingTournament && matchesCount > 0
      ? confirmPending
        ? `
          <div class="rounded-xl bg-amber-100 border border-amber-400 p-2.5 flex flex-wrap items-center justify-between gap-2">
            <span class="text-[11px] font-extrabold text-amber-950">Xác nhận lưu công thức &amp; tính lại UP chấp đầu trận cho ${matchesCount} trận (giữ nguyên điểm từng hố)?</span>
            <div class="flex items-center gap-1.5">
              <button type="button" onclick="App.recalculateMatchesStartingUp(true)" class="px-2.5 py-1 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-[11px] font-black transition">
                ✓ Xác nhận tính lại
              </button>
              <button type="button" onclick="App.cancelRecalculateMatchesStartingUp()" class="px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-slate-700 text-[11px] font-bold hover:bg-slate-50 transition">
                Hủy
              </button>
            </div>
          </div>
        `
        : `
          <button type="button" onclick="App.recalculateMatchesStartingUp(false)"
            class="w-full py-2 px-3 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-black transition shadow-xs">
            ↻ Lưu &amp; Tính lại UP cho toàn bộ ${matchesCount} trận đấu
          </button>
        `
      : "";

  return `
    <div class="rounded-xl bg-white border border-amber-300 p-3 space-y-3">
      <div class="flex items-center justify-between gap-2 flex-wrap">
        <div class="text-xs font-black text-amber-950">⚙️ Công Thức &amp; Tỉ Lệ Chấp UP Riêng</div>
        <span id="${prefix}-up-summary-pill" class="px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-[10.5px] font-black text-amber-950 tabular-nums">${escapeHtml(summaryText)}</span>
      </div>

      <div class="space-y-1">
        <div class="text-[10.5px] font-bold text-slate-500 uppercase">Mẫu nhanh (Preset)</div>
        <div class="flex flex-wrap gap-1.5">${presetBtnsHtml}</div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <div>
          <label class="block text-[10.5px] font-bold text-slate-600 mb-1">Hệ số Fourball (4B)</label>
          <input type="number" step="0.05" min="0" max="2" value="${escapeHtml(cfg.fourballFactor)}"
            oninput="App.${fieldFn}('fourballFactor', this.value, false)"
            onchange="App.${fieldFn}('fourballFactor', this.value, true)"
            class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-mono font-black text-center outline-none focus:border-orange-500" />
        </div>
        <div>
          <label class="block text-[10.5px] font-bold text-slate-600 mb-1">Hệ số Single Match (SM)</label>
          <input type="number" step="0.05" min="0" max="2" value="${escapeHtml(cfg.singleFactor)}"
            oninput="App.${fieldFn}('singleFactor', this.value, false)"
            onchange="App.${fieldFn}('singleFactor', this.value, true)"
            class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-mono font-black text-center outline-none focus:border-orange-500" />
        </div>
        <div>
          <label class="block text-[10.5px] font-bold text-slate-600 mb-1">Trần chấp tối đa (Max UP)</label>
          <input type="number" step="0.5" min="0" max="18" value="${escapeHtml(capVal)}" placeholder="Không giới hạn"
            oninput="App.${fieldFn}('maxUpCap', this.value, false)"
            onchange="App.${fieldFn}('maxUpCap', this.value, true)"
            class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-mono font-bold text-center outline-none focus:border-orange-500" />
        </div>
      </div>

      <div>
        <label class="block text-[10.5px] font-bold text-slate-600 mb-1">Quy tắc làm tròn UP</label>
        <select onchange="App.${fieldFn}('roundingMode', this.value, true)"
          class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-800 outline-none focus:border-orange-500">
          ${roundingOptionsHtml}
        </select>
      </div>

      ${
        isBtcMode
          ? `
            <div class="grid grid-cols-2 gap-2 pt-0.5">
              <div>
                <label class="block text-[10.5px] font-bold text-slate-600 mb-1">Ngưỡng tối thiểu lên 0.5 UP</label>
                <input type="number" step="0.05" min="0" max="1" value="${escapeHtml(cfg.halfMinThreshold)}"
                  oninput="App.${fieldFn}('halfMinThreshold', this.value, false)"
                  onchange="App.${fieldFn}('halfMinThreshold', this.value, true)"
                  class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-mono font-bold text-center outline-none focus:border-orange-500" />
              </div>
              <div>
                <label class="block text-[10.5px] font-bold text-slate-600 mb-1">Ngưỡng làm tròn nguyên UP</label>
                <input type="number" step="0.05" min="0" max="1" value="${escapeHtml(cfg.intMinThreshold)}"
                  oninput="App.${fieldFn}('intMinThreshold', this.value, false)"
                  onchange="App.${fieldFn}('intMinThreshold', this.value, true)"
                  class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-mono font-bold text-center outline-none focus:border-orange-500" />
              </div>
            </div>
          `
          : ""
      }

      <div class="rounded-lg bg-amber-50/70 border border-amber-200 overflow-hidden">
        <div class="px-2.5 py-1.5 bg-amber-100/70 text-[10.5px] font-black text-amber-950">
          📊 Bảng quy đổi nhanh theo công thức đang chọn
        </div>
        <table class="w-full text-[11px]">
          <thead>
            <tr class="bg-amber-50 text-slate-600">
              <th class="py-1 px-2 text-center font-bold">Chênh HDC</th>
              <th class="py-1 px-2 text-center font-bold">4B (UP)</th>
              <th class="py-1 px-2 text-center font-bold">SM (UP)</th>
            </tr>
          </thead>
          <tbody id="${prefix}-up-preview-tbody">
            ${buildMatchFormulaPreviewRowsHtml(cfg)}
          </tbody>
        </table>
      </div>

      ${recalcSectionHtml}
    </div>
  `;
}

function buildPeoriaPreviewText(formatType, rawConfig) {
  const cfg = normalizePeoriaConfig(rawConfig, formatType);
  const mult = cfg.autoMultiplier ? 18 / cfg.hiddenHoleCount : cfg.multiplier;
  const multText = Number.isInteger(mult) ? String(mult) : mult.toFixed(2).replace(/\.?0+$/, "");
  const sampleOver = 10;
  const rawHdc = sampleOver * mult * (cfg.allowancePct / 100);
  const rounded = roundPeoriaValue(rawHdc, cfg.roundingMode);
  const clamped = Math.min(cfg.maxHdc, Math.max(cfg.minHdc, rounded ?? 0));
  const formatted = formatPeoriaNumber(clamped, cfg.roundingMode);
  return `Ví dụ minh họa: Tổng Over các hố ẩn = +${sampleOver} → (+${sampleOver} × ${multText} × ${cfg.allowancePct}%) = ${formatted} HDC (chặn [${cfg.minHdc}..${cfg.maxHdc}])`;
}

function formatPeoriaFormulaSummary(cfg) {
  const mult = cfg.autoMultiplier ? 18 / cfg.hiddenHoleCount : cfg.multiplier;
  const multText = Number.isInteger(mult) ? `${mult}.0` : mult.toFixed(2).replace(/0+$/, "").replace(/\.$/, ".0");
  return `${cfg.hiddenHoleCount} hố ẩn × ${multText} × ${cfg.allowancePct}%`;
}

export function updatePeoriaPreviewDOM(prefix, formatType, rawConfig) {
  if (typeof document === "undefined") return;
  const cfg = normalizePeoriaConfig(rawConfig, formatType);
  const pill = document.getElementById(`${prefix}-peoria-summary-pill`);
  if (pill) pill.textContent = formatPeoriaFormulaSummary(cfg);
  const multInput = document.getElementById(`${prefix}-peoria-multiplier-input`);
  if (multInput && cfg.autoMultiplier) {
    multInput.value = String(cfg.multiplier);
  }
  const previewEl = document.getElementById(`${prefix}-peoria-preview`);
  if (previewEl) {
    previewEl.textContent = buildPeoriaPreviewText(formatType, cfg);
  }
}

const MAX_SCORE_CAP_SHORT_LABELS = Object.freeze({
  none: "Không giới hạn",
  peoria_nsi: "Peoria NSI (+3/+3/+4)",
  triple_bogey: "Triple Bogey +3",
  double_par: "Double Par",
  quadruple_bogey: "Quadruple Bogey +4",
  net_double_bogey: "Net Double Bogey"
});

export function renderPeoriaConfigToolHTML({
  draftKey = "setupDraft",
  formatType = "stroke_net",
  peoriaConfig = null,
  activeCourseCombos = ["AB"],
  maxScoreCap = "none",
  isExistingTournament = false
} = {}) {
  if (!isPeoriaFormat(formatType)) return "";

  const isSetup = draftKey === "setupDraft";
  const prefix = isSetup ? "setup" : "ct";
  const fieldMethod = isSetup ? "updateSetupPeoriaField" : "updateCreatePeoriaField";
  const toggleMethod = isSetup ? "toggleSetupPeoriaHole" : "toggleCreatePeoriaHole";
  const drawMethod = isSetup ? "drawSetupPeoriaHoles" : "drawCreatePeoriaHoles";
  const clearMethod = isSetup ? "clearSetupPeoriaHoles" : "clearCreatePeoriaHoles";

  const cfg = normalizePeoriaConfig(peoriaConfig, formatType);
  const combos = normalizeActiveCourseCombos(activeCourseCombos, "AB");
  const isModified = formatType === "stroke_modified_peoria";
  const summaryText = formatPeoriaFormulaSummary(cfg);

  const roundingOptionsHtml = PEORIA_ROUNDING_OPTIONS.map(
    (opt) => `<option value="${opt.id}" ${opt.id === cfg.roundingMode ? "selected" : ""}>${escapeHtml(opt.label)}</option>`
  ).join("");

  const capScopeOptionsHtml = PEORIA_CAP_SCOPE_OPTIONS.map(
    (opt) => `<option value="${opt.id}" ${opt.id === cfg.holeCapScope ? "selected" : ""}>${escapeHtml(opt.label)}</option>`
  ).join("");

  const modifiedControlsHtml = isModified
    ? `
      <div class="space-y-2.5">
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <div>
            <label class="block text-[10.5px] font-bold text-slate-600 mb-1">Số hố ẩn (1–18)</label>
            <input type="number" min="1" max="18" step="1" value="${escapeHtml(cfg.hiddenHoleCount)}"
              oninput="App.${fieldMethod}('hiddenHoleCount', this.value, false)"
              onchange="App.${fieldMethod}('hiddenHoleCount', this.value, true)"
              class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-mono font-black text-center outline-none focus:border-amber-500" />
            <div class="flex items-center gap-1 mt-1">
              ${[6, 9, 12]
                .map(
                  (presetCount) => `
                    <button type="button" onclick="App.${fieldMethod}('hiddenHoleCount', ${presetCount}, true)"
                      class="flex-1 px-1.5 py-0.5 rounded border text-[10px] font-extrabold transition ${
                        cfg.hiddenHoleCount === presetCount
                          ? "bg-amber-600 border-amber-600 text-white"
                          : "bg-white border-amber-300 text-amber-950 hover:bg-amber-50"
                      }">${presetCount} hố</button>
                  `
                )
                .join("")}
            </div>
          </div>
          <div>
            <label class="block text-[10.5px] font-bold text-slate-600 mb-1">Hệ số nhân (Multiplier)</label>
            <input id="${prefix}-peoria-multiplier-input" type="number" step="0.1" min="0.1" max="6" value="${escapeHtml(cfg.multiplier)}"
              ${cfg.autoMultiplier ? "disabled readonly" : ""}
              oninput="App.${fieldMethod}('multiplier', this.value, false)"
              onchange="App.${fieldMethod}('multiplier', this.value, true)"
              class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-mono font-black text-center outline-none focus:border-amber-500 disabled:bg-slate-100 disabled:text-slate-500" />
            <label class="inline-flex items-center gap-1.5 mt-1 text-[10.5px] font-bold text-slate-700 cursor-pointer">
              <input type="checkbox" ${cfg.autoMultiplier ? "checked" : ""}
                onchange="App.${fieldMethod}('autoMultiplier', this.checked, true)"
                class="w-3.5 h-3.5 rounded accent-amber-600" />
              <span>Tự động (18 / số hố)</span>
            </label>
          </div>
          <div>
            <label class="block text-[10.5px] font-bold text-slate-600 mb-1">Hệ số % Allowance</label>
            <input type="number" min="10" max="150" step="5" value="${escapeHtml(cfg.allowancePct)}"
              oninput="App.${fieldMethod}('allowancePct', this.value, false)"
              onchange="App.${fieldMethod}('allowancePct', this.value, true)"
              class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-mono font-black text-center outline-none focus:border-amber-500" />
            <div class="text-[10px] text-slate-500 mt-1">Mặc định chuẩn: 80%</div>
          </div>
        </div>
      </div>
    `
    : `
      <div class="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 flex items-center justify-between gap-2 flex-wrap">
        <span class="text-[11px] font-bold text-amber-950">Công thức chuẩn áp dụng:</span>
        <span class="px-2.5 py-0.5 rounded-full bg-white border border-amber-300 text-xs font-black text-amber-900 tabular-nums">${escapeHtml(summaryText)}</span>
      </div>
    `;

  const combosHtml = combos
    .map((comboId) => {
      const course = getCourseData(comboId);
      const selectedSet = new Set(cfg.hiddenHolesByCombo[comboId] || []);
      const selectedCount = selectedSet.size;
      const hiddenParTotal = course.holes.reduce(
        (sum, h) => sum + (selectedSet.has(h.holeNumber) ? h.par : 0),
        0
      );
      const isComplete = selectedCount === cfg.hiddenHoleCount;

      const renderNineGrid = (title, holes) => `
        <div class="space-y-1">
          <div class="text-[10px] font-black uppercase tracking-wide text-slate-500">${escapeHtml(title)}</div>
          <div class="grid grid-cols-3 sm:grid-cols-9 gap-1.5">
            ${holes
              .map((h) => {
                const active = selectedSet.has(h.holeNumber);
                return `
                  <button type="button" onclick="App.${toggleMethod}('${comboId}', ${h.holeNumber})"
                    class="px-1.5 py-1.5 rounded-lg border text-center transition ${
                      active
                        ? "bg-amber-500 border-amber-600 text-slate-950 shadow-xs"
                        : "bg-white border-slate-300 text-slate-700 hover:border-amber-400 hover:bg-amber-50/60"
                    }">
                    <div class="text-[11px] font-black leading-tight tabular-nums">Hố #${h.holeNumber}</div>
                    <div class="text-[9.5px] font-bold opacity-80 leading-tight">Par ${h.par}</div>
                  </button>
                `;
              })
              .join("")}
          </div>
        </div>
      `;

      return `
        <div class="rounded-xl bg-slate-50/80 border border-slate-200 p-2.5 space-y-2.5">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <span class="px-2.5 py-0.5 rounded-full border text-[11px] font-black tabular-nums ${
              isComplete
                ? "bg-emerald-100 border-emerald-300 text-emerald-900"
                : "bg-amber-100 border-amber-300 text-amber-950"
            }">
              Sân ${escapeHtml(comboId)}: Đã chọn ${selectedCount}/${cfg.hiddenHoleCount} hố • Tổng Par ẩn: ${hiddenParTotal}
            </span>
            <div class="flex items-center gap-1.5">
              <button type="button" onclick="App.${drawMethod}('${comboId}')"
                class="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-extrabold transition">
                🎲 Rút ngẫu nhiên cân bằng Par
              </button>
              <button type="button" onclick="App.${clearMethod}('${comboId}')"
                class="px-2 py-1 rounded-lg bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 text-[11px] font-bold transition">
                Xóa chọn
              </button>
            </div>
          </div>

          ${renderNineGrid(`9 Hố Đầu (${course.frontNine.shortLabel})`, course.frontNine.holes)}
          ${renderNineGrid(`9 Hố Sau (${course.backNine.shortLabel})`, course.backNine.holes)}
        </div>
      `;
    })
    .join("");

  return `
    <div class="rounded-xl bg-white border border-amber-300 p-3 space-y-3">
      <div class="flex items-center justify-between gap-2 flex-wrap">
        <div class="text-xs font-black text-amber-950">🎯 Cấu Hình Hố Ẩn &amp; Công Thức Peoria</div>
        <span id="${prefix}-peoria-summary-pill" class="px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-[10.5px] font-black text-amber-950 tabular-nums">${escapeHtml(summaryText)}</span>
      </div>

      <div class="rounded-xl bg-sky-50 border border-sky-200 px-3 py-2 text-[11.5px] font-bold text-sky-950 leading-snug">
        📋 Chế độ tính điểm sau trận (Không cần Live Score / Caddie) — BTC nhập thẻ điểm 18 hố tại màn Nhập Điểm Tay.
      </div>

      ${modifiedControlsHtml}

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div>
          <label class="block text-[10.5px] font-bold text-slate-600 mb-1">Làm tròn Peoria HDC</label>
          <select onchange="App.${fieldMethod}('roundingMode', this.value, true)"
            class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-800 outline-none focus:border-amber-500">
            ${roundingOptionsHtml}
          </select>
        </div>
        <div>
          <label class="block text-[10.5px] font-bold text-slate-600 mb-1">Phạm vi áp dụng trần hố (${escapeHtml(MAX_SCORE_CAP_SHORT_LABELS[maxScoreCap] || "Không giới hạn")})</label>
          <select onchange="App.${fieldMethod}('holeCapScope', this.value, true)"
            class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-800 outline-none focus:border-amber-500">
            ${capScopeOptionsHtml}
          </select>
        </div>
      </div>

      <div class="grid grid-cols-2 gap-2">
        <div>
          <label class="block text-[10.5px] font-bold text-slate-600 mb-1">HDC tối thiểu (Min HDC)</label>
          <input type="number" min="-18" max="36" step="0.5" value="${escapeHtml(cfg.minHdc)}"
            oninput="App.${fieldMethod}('minHdc', this.value, false)"
            onchange="App.${fieldMethod}('minHdc', this.value, true)"
            class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-mono font-bold text-center outline-none focus:border-amber-500" />
        </div>
        <div>
          <label class="block text-[10.5px] font-bold text-slate-600 mb-1">HDC tối đa (Max HDC)</label>
          <input type="number" min="0" max="54" step="0.5" value="${escapeHtml(cfg.maxHdc)}"
            oninput="App.${fieldMethod}('maxHdc', this.value, false)"
            onchange="App.${fieldMethod}('maxHdc', this.value, true)"
            class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-mono font-bold text-center outline-none focus:border-amber-500" />
        </div>
      </div>

      <div class="space-y-1.5">
        <label class="flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
          <input type="checkbox" ${cfg.autoAssignDivision !== false ? "checked" : ""}
            onchange="App.${fieldMethod}('autoAssignDivision', this.checked, true)"
            class="w-4 h-4 rounded accent-emerald-600 shrink-0" />
          <span>Tự động chia bảng theo Peoria HDC sau khi đủ 18 hố</span>
        </label>
        ${
          isExistingTournament
            ? `
              <label class="flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                <input type="checkbox" ${cfg.revealPublic ? "checked" : ""}
                  onchange="App.${fieldMethod}('revealPublic', this.checked, true)"
                  class="w-4 h-4 rounded accent-amber-600 shrink-0" />
                <span>Công bố kết quả &amp; Hố ẩn công khai</span>
              </label>
            `
            : ""
        }
      </div>

      <div id="${prefix}-peoria-preview" class="rounded-lg bg-amber-50/70 border border-amber-200 px-3 py-2 text-[11px] font-bold text-amber-950 tabular-nums">
        ${escapeHtml(buildPeoriaPreviewText(formatType, cfg))}
      </div>

      <div class="space-y-2.5 pt-1 border-t border-slate-200">
        <div class="text-[11px] font-black uppercase text-slate-700">Chọn danh sách Hố Ẩn theo từng cụm sân</div>
        ${combosHtml}
      </div>
    </div>
  `;
}

export const TEAM_COLOR_PRESETS = [
  { name: "Cam Đậm", hex: "#ea580c" },
  { name: "Xanh Navy", hex: "#1e3a8a" },
  { name: "Đen Carbon", hex: "#111827" },
  { name: "Vàng Gold", hex: "#b45309" },
  { name: "Đỏ Crimson", hex: "#dc2626" },
  { name: "Xanh Augusta", hex: "#047857" },
  { name: "Xanh Royal", hex: "#1d4ed8" },
  { name: "Tím Hoàng Gia", hex: "#6d28d9" }
];

export function formatPoints(num) {
  const rounded = Math.round((Number(num) || 0) * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function getTeamShort(teamName, fallback) {
  const clean = String(teamName || "").trim();
  if (!clean) return fallback;
  return clean.length > 14 ? clean.split(/\s+/).slice(-2).join(" ") : clean;
}

export function getFormatShortLabel(formatType) {
  const found = TOURNAMENT_FORMATS.find((f) => f.id === formatType);
  return found ? found.shortLabel : "Live Score";
}

export function getTodayIsoDate() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function formatCourseHoleRange(courseObj) {
  return String(courseObj?.shortRangeLabel || "").replace(/\s*[–-]\s*/g, " → ");
}

export function formatDivShortLabel(divName) {
  const raw = String(divName || "").trim();
  if (!raw) return "Bảng A";
  if (raw === "Sys36") return "Sys36 (Tự chia)";
  return /^bảng\b/i.test(raw) ? raw : `Bảng ${raw}`;
}

export const adminBrandingMixin = {
  /**
   * Nén & thu nhỏ ảnh logo tải từ máy xuống tối đa 160x160px (WebP/JPEG chất lượng 0.82)
   * thành chuỗi `data:image/...` siêu nhẹ để lưu cấu hình giải và khớp CSP `img-src`.
   */
  compressImageFileToDataUrl(file, maxDim = 160, quality = 0.82) {
    return new Promise((resolve, reject) => {
      if (!file) {
        reject(new Error("Chưa chọn tệp ảnh."));
        return;
      }
      if (file.type && !file.type.startsWith("image/")) {
        reject(new Error("Vui lòng chọn tệp hình ảnh hợp lệ (PNG, JPG, WebP...)."));
        return;
      }
      if (file.size > 10 * 1024 * 1024) {
        reject(new Error("Ảnh quá lớn (tối đa 10 MB)."));
        return;
      }

      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Không đọc được tệp ảnh."));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Không thể giải mã tệp ảnh này."));
        img.onload = () => {
          try {
            const origW = img.naturalWidth || img.width || maxDim;
            const origH = img.naturalHeight || img.height || maxDim;
            const scale = Math.min(1, maxDim / Math.max(origW, origH));
            const targetW = Math.max(1, Math.round(origW * scale));
            const targetH = Math.max(1, Math.round(origH * scale));

            const canvas = document.createElement("canvas");
            canvas.width = targetW;
            canvas.height = targetH;
            const ctx = canvas.getContext("2d");
            if (!ctx) {
              reject(new Error("Trình duyệt không hỗ trợ nén ảnh Canvas."));
              return;
            }
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = "high";
            ctx.drawImage(img, 0, 0, targetW, targetH);

            // Ưu tiên WebP (giữ trong suốt nền logo PNG & siêu nhẹ); fallback JPEG nền trắng
            let dataUrl = "";
            try {
              const webpUrl = canvas.toDataURL("image/webp", quality);
              if (webpUrl && webpUrl.startsWith("data:image/webp")) {
                dataUrl = webpUrl;
              }
            } catch (e) {}

            if (!dataUrl) {
              const jpgCanvas = document.createElement("canvas");
              jpgCanvas.width = targetW;
              jpgCanvas.height = targetH;
              const jctx = jpgCanvas.getContext("2d");
              jctx.fillStyle = "#ffffff";
              jctx.fillRect(0, 0, targetW, targetH);
              jctx.imageSmoothingEnabled = true;
              jctx.imageSmoothingQuality = "high";
              jctx.drawImage(img, 0, 0, targetW, targetH);
              dataUrl = jpgCanvas.toDataURL("image/jpeg", quality);
            }

            if (!dataUrl || !dataUrl.startsWith("data:image/")) {
              reject(new Error("Không thể xuất ảnh đã nén."));
              return;
            }
            resolve(dataUrl);
          } catch (err) {
            reject(err);
          }
        };
        img.src = String(reader.result || "");
      };
      reader.readAsDataURL(file);
    });
  },

  /**
   * Nén ảnh Banner giải đấu thành 2 phiên bản:
   * - `bannerUrl`: HD rộng tối đa 1280px (WebP ~70–140KB) cho Leaderboard & TV Mode
   * - `bannerThumbUrl`: Ảnh bìa nhỏ rộng tối đa 480px (WebP ~12–25KB) cho Trang chủ Portal
   * Đồng thời trả về tỷ lệ khung hình (`aspectRatio`) để tự động chọn layout 2 cột hay toàn chiều rộng.
   */
  compressBannerFileToDataUrls(file) {
    return new Promise((resolve, reject) => {
      if (!file) {
        reject(new Error("Chưa chọn tệp ảnh banner."));
        return;
      }
      if (file.type && !file.type.startsWith("image/")) {
        reject(new Error("Vui lòng chọn tệp hình ảnh hợp lệ (PNG, JPG, WebP...)."));
        return;
      }
      if (file.size > 15 * 1024 * 1024) {
        reject(new Error("Ảnh banner quá lớn (tối đa 15 MB)."));
        return;
      }

      const renderScaled = (img, maxW, maxH, quality) => {
        const origW = img.naturalWidth || img.width || maxW;
        const origH = img.naturalHeight || img.height || maxH;
        const scale = Math.min(1, maxW / origW, maxH / origH);
        const targetW = Math.max(1, Math.round(origW * scale));
        const targetH = Math.max(1, Math.round(origH * scale));
        const canvas = document.createElement("canvas");
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Trình duyệt không hỗ trợ nén ảnh Canvas.");
        ctx.fillStyle = "#0b192c";
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, 0, 0, targetW, targetH);

        let url = "";
        try {
          const webp = canvas.toDataURL("image/webp", quality);
          if (webp && webp.startsWith("data:image/webp")) url = webp;
        } catch (e) {}
        if (!url) {
          url = canvas.toDataURL("image/jpeg", quality);
        }
        return { url, width: targetW, height: targetH };
      };

      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Không đọc được tệp ảnh banner."));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Không thể giải mã tệp ảnh banner này."));
        img.onload = () => {
          try {
            const origW = img.naturalWidth || img.width || 1280;
            const origH = img.naturalHeight || img.height || 720;
            const aspectRatio = normalizeBannerAspectRatio(origW / Math.max(1, origH));

            // 1. Bản HD cho Leaderboard & TV Mode (giữ gọn nhẹ dưới ngưỡng lưu trữ)
            const hdAttempts = [
              { maxW: 1280, maxH: 900, q: 0.8 },
              { maxW: 1280, maxH: 900, q: 0.72 },
              { maxW: 1080, maxH: 760, q: 0.7 },
              { maxW: 960, maxH: 680, q: 0.62 }
            ];
            let hd = null;
            for (const attempt of hdAttempts) {
              hd = renderScaled(img, attempt.maxW, attempt.maxH, attempt.q);
              if (hd.url.length <= Math.min(280000, MAX_BANNER_URL_LENGTH)) break;
            }
            if (!hd || !hd.url || hd.url.length > MAX_BANNER_URL_LENGTH) {
              reject(new Error("Ảnh banner sau khi nén vẫn vượt giới hạn dung lượng. Hãy dùng ảnh nhẹ hơn hoặc dán URL ảnh!"));
              return;
            }

            // 2. Bản Thumbnail gọn nhẹ (~12–25KB) cho thẻ giải trên Trang chủ Portal
            const thumbAttempts = [
              { maxW: 480, maxH: 320, q: 0.72 },
              { maxW: 400, maxH: 260, q: 0.62 },
              { maxW: 320, maxH: 220, q: 0.56 }
            ];
            let thumb = null;
            for (const attempt of thumbAttempts) {
              thumb = renderScaled(img, attempt.maxW, attempt.maxH, attempt.q);
              if (thumb.url.length <= Math.min(48000, MAX_BANNER_THUMB_LENGTH)) break;
            }
            const bannerThumbUrl =
              thumb && thumb.url && thumb.url.length <= MAX_BANNER_THUMB_LENGTH ? thumb.url : "";

            const approxKb = Math.max(1, Math.round((hd.url.length * 0.75) / 1024));
            resolve({
              bannerUrl: hd.url,
              bannerThumbUrl,
              aspectRatio,
              width: hd.width,
              height: hd.height,
              approxKb
            });
          } catch (err) {
            reject(err);
          }
        };
        img.src = String(reader.result || "");
      };
      reader.readAsDataURL(file);
    });
  },

  _renderBannerCompactCardHTML({
    draftKey,
    bannerUrl = "",
    bannerAspectRatio = 0,
    bannerDisplayMode = "auto",
    bannerMetaPosition = "corners",
    bannerOverlaySize = "standard",
    bannerHideDefaultHeader = true,
    bannerTvInterlude = true
  }) {
    const safeUrl = sanitizeBannerUrl(bannerUrl);
    const safeDraftKey = escapeJsStr(draftKey);
    const mode = normalizeBannerDisplayMode(bannerDisplayMode);
    const metaPos = normalizeBannerMetaPosition(bannerMetaPosition);
    const overlaySize = normalizeBannerOverlaySize(bannerOverlaySize);
    const ratio = normalizeBannerAspectRatio(bannerAspectRatio);
    const effLayout = resolveEffectiveBannerLayout(mode, ratio);

    const modeLabels = {
      overlay: "Banner lớn phủ thẻ đáy",
      split: "2 cột song song (PC)",
      full: "Ngang toàn khung",
      auto: effLayout === "full" ? "Tự động (Toàn khung)" : "Tự động (2 cột)"
    };
    const metaLabels = {
      corners: "Thông tin 2 góc",
      top_left: "Thông tin góc trái",
      top_right: "Thông tin góc phải",
      bar: "Thanh thông tin riêng"
    };
    const sizeLabels = {
      compact: "Cao vừa",
      standard: "Cao lớn",
      tall: "Trọn 16:9"
    };

    const summaryParts = safeUrl
      ? [
          modeLabels[mode] || modeLabels.auto,
          ...(effLayout === "overlay" || effLayout === "full" ? [metaLabels[metaPos]] : []),
          ...(effLayout === "overlay" ? [sizeLabels[overlaySize]] : []),
          bannerTvInterlude !== false ? "TV Slide" : null
        ].filter(Boolean)
      : [];

    return `
      <div class="rounded-xl bg-white border ${safeUrl ? "border-emerald-300 shadow-xs" : "border-slate-200"} p-2.5 flex items-center justify-between gap-3 flex-wrap sm:flex-nowrap">
        <div class="flex items-center gap-2.5 min-w-0 flex-1">
          <div class="w-20 h-12 rounded-xl overflow-hidden border border-slate-200 bg-slate-900/90 flex items-center justify-center shrink-0 relative">
            ${
              safeUrl
                ? `
                  <img src="${escapeHtml(safeUrl)}" alt="" aria-hidden="true" class="absolute inset-0 w-full h-full object-cover scale-110 blur-md opacity-45" />
                  <img src="${escapeHtml(safeUrl)}" alt="Banner" onerror="this.style.display='none'" class="relative z-10 w-full h-full object-contain" />
                `
                : `<span class="text-lg select-none">🎬</span>`
            }
          </div>
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="text-xs font-extrabold text-slate-800">Banner Giải Đấu</span>
              ${
                safeUrl
                  ? `<span class="px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[9.5px] font-black">✓ Đang bật</span>`
                  : `<span class="px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-500 text-[9.5px] font-bold">Tùy chọn</span>`
              }
            </div>
            <p class="text-[11px] text-slate-500 truncate mt-0.5">
              ${
                safeUrl
                  ? escapeHtml(summaryParts.join(" • "))
                  : "Thiết kế hiển thị Leaderboard, TV Mode & ảnh bìa Trang Chủ"
              }
            </p>
          </div>
        </div>
        <div class="flex items-center gap-1.5 shrink-0 w-full sm:w-auto justify-end">
          <button type="button" onclick="App.openBannerDesignerModal('${safeDraftKey}')"
            class="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold shadow-xs transition active:scale-95">
            <span>🎨</span>
            <span>${safeUrl ? "Thiết kế Banner" : "Thêm Banner"}</span>
          </button>
          ${
            safeUrl
              ? `
                <button type="button" onclick="App.clearDraftBanner('${safeDraftKey}')" title="Gỡ banner giải đấu"
                  class="px-2.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 text-xs font-extrabold transition">
                  Xóa
                </button>
              `
              : ""
          }
        </div>
      </div>
    `;
  },

  _renderBannerLivePreviewHTML(draft) {
    const safeUrl = sanitizeBannerUrl(draft?.bannerUrl);
    if (!safeUrl) {
      return `
        <div class="rounded-2xl bg-slate-900/95 border border-dashed border-emerald-400/35 px-5 py-8 text-center space-y-2 text-slate-200">
          <div class="text-3xl">🖼️</div>
          <div class="text-sm font-black text-white">Chưa có ảnh Banner giải đấu</div>
          <p class="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
            Bấm <strong>📁 Tải ảnh Banner</strong> hoặc dán đường dẫn URL bên dưới để xem trước trực tiếp bố cục <strong>Banner lớn phủ thẻ dẫn đầu</strong>, <strong>2 cột</strong> hoặc <strong>Toàn chiều rộng</strong>.
          </p>
        </div>
      `;
    }

    const mode = normalizeBannerDisplayMode(draft.bannerDisplayMode);
    const metaPos = normalizeBannerMetaPosition(draft.bannerMetaPosition);
    const overlaySize = normalizeBannerOverlaySize(draft.bannerOverlaySize);
    const ratio = normalizeBannerAspectRatio(draft.bannerAspectRatio);
    const effLayout = resolveEffectiveBannerLayout(mode, ratio);
    const hideHeader = draft.bannerHideDefaultHeader !== false;
    const isStroke = isStrokePlayFormat(draft.formatType || "stroke_net");
    const fmtLabel = getFormatShortLabel(draft.formatType || "stroke_net");

    const venuePill = `
      <div class="inline-flex items-center gap-1.5 px-2 py-1 rounded-xl bg-slate-950/75 border border-white/20 backdrop-blur-md text-[9px] font-black text-emerald-300 tracking-wider uppercase shadow">
        <img src="/logo-dragon.jpg" alt="" class="w-3.5 h-3.5 rounded bg-white p-0.5 object-contain" />
        <span class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
        <span>DRAGON GOLF LINKS • LIVE</span>
      </div>
    `;
    const formatPills = `
      <div class="inline-flex items-center gap-1 flex-wrap justify-end">
        <span class="px-2 py-0.5 rounded-full bg-slate-950/75 border border-emerald-400/35 text-emerald-200 text-[9px] font-extrabold backdrop-blur-md">⛳ Sân AB • Par 72</span>
        <span class="px-2 py-0.5 rounded-full bg-slate-950/75 border border-amber-400/35 text-amber-200 text-[9px] font-extrabold backdrop-blur-md">🏅 ${escapeHtml(fmtLabel)}</span>
      </div>
    `;

    const mockCards = isStroke
      ? `
        <div class="grid grid-cols-4 gap-1.5">
          <div class="rounded-xl border border-amber-400/50 bg-slate-950/70 backdrop-blur-md px-2 py-1.5">
            <div class="text-[7.5px] font-black text-amber-300 truncate">🏆 DẪN ĐẦU BEST GROSS</div>
            <div class="text-[10px] font-black text-white truncate mt-0.5">Nguyễn Văn A</div>
            <div class="text-[8.5px] font-bold text-amber-200">74 (+2)</div>
          </div>
          <div class="rounded-xl border border-emerald-400/35 bg-slate-950/65 backdrop-blur-md px-2 py-1.5">
            <div class="text-[7.5px] font-black text-emerald-200 truncate">🥇 BẢNG A</div>
            <div class="text-[10px] font-black text-white truncate mt-0.5">Trần Minh B</div>
            <div class="text-[8.5px] font-bold text-amber-200">Net 69 (-3)</div>
          </div>
          <div class="rounded-xl border border-emerald-400/35 bg-slate-950/65 backdrop-blur-md px-2 py-1.5">
            <div class="text-[7.5px] font-black text-emerald-200 truncate">🥇 BẢNG B</div>
            <div class="text-[10px] font-black text-white truncate mt-0.5">Lê Hoàng C</div>
            <div class="text-[8.5px] font-bold text-amber-200">Net 70 (-2)</div>
          </div>
          <div class="rounded-xl border border-emerald-400/35 bg-slate-950/65 backdrop-blur-md px-2 py-1.5">
            <div class="text-[7.5px] font-black text-emerald-200 truncate">🥇 BẢNG C</div>
            <div class="text-[10px] font-black text-white truncate mt-0.5">Phạm Quang D</div>
            <div class="text-[8.5px] font-bold text-amber-200">Net 71 (-1)</div>
          </div>
        </div>
      `
      : `
        <div class="rounded-xl bg-slate-950/72 backdrop-blur-md border border-white/20 px-3 py-2 flex items-center justify-between text-white">
          <span class="text-[10px] font-black text-orange-300">${escapeHtml(draft.teamAName || "ĐỘI A")}</span>
          <span class="text-base font-black tabular-nums"><span class="text-orange-400">6.5</span> – <span class="text-amber-300">5.5</span></span>
          <span class="text-[10px] font-black text-amber-200">${escapeHtml(draft.teamBName || "ĐỘI B")}</span>
        </div>
      `;

    if (effLayout === "overlay") {
      const stageHeightCls =
        overlaySize === "compact"
          ? "h-56 sm:h-64"
          : overlaySize === "tall"
            ? "aspect-[16/9]"
            : "h-64 sm:h-80";

      let topOverlayHtml = "";
      if (hideHeader && metaPos === "corners") {
        topOverlayHtml = `
          <div class="absolute top-2.5 inset-x-2.5 z-20 flex items-start justify-between gap-2 pointer-events-none">
            <div>${venuePill}</div>
            <div>${formatPills}</div>
          </div>
        `;
      } else if (hideHeader && metaPos === "top_left") {
        topOverlayHtml = `
          <div class="absolute top-2.5 left-2.5 z-20 flex flex-col items-start gap-1 max-w-[75%] pointer-events-none">
            ${venuePill}
            ${formatPills}
          </div>
        `;
      } else if (hideHeader && metaPos === "top_right") {
        topOverlayHtml = `
          <div class="absolute top-2.5 right-2.5 z-20 flex flex-col items-end gap-1 max-w-[75%] pointer-events-none">
            ${venuePill}
            ${formatPills}
          </div>
        `;
      }

      const externalBarHtml =
        hideHeader && metaPos === "bar"
          ? `
            <div class="mt-2 rounded-xl bg-black/45 border border-white/15 px-2.5 py-1.5 flex items-center justify-between gap-2 flex-wrap">
              ${venuePill}
              ${formatPills}
            </div>
          `
          : "";

      return `
        <div class="rounded-2xl hero-broadcast p-2.5 sm:p-3 border border-emerald-400/30 shadow-lg">
          <div class="relative w-full ${stageHeightCls} rounded-xl overflow-hidden border border-white/20 bg-slate-950 shadow-xl">
            <img src="${escapeHtml(safeUrl)}" alt="Xem trước Banner lớn"
              onload="App.onDraftBannerPreviewLoad('${escapeJsStr(draft.__draftKey || "")}', this, 'banner-designer-preview')"
              class="w-full h-full object-cover object-top" />
            <div class="pointer-events-none absolute inset-x-0 bottom-0 h-[52%] bg-gradient-to-t from-slate-950/92 via-slate-950/55 to-transparent"></div>
            ${topOverlayHtml}
            <div class="absolute inset-x-2.5 bottom-2.5 z-20 space-y-1.5">
              ${mockCards}
            </div>
          </div>
          ${externalBarHtml}
        </div>
      `;
    }

    if (effLayout === "split") {
      return `
        <div class="rounded-2xl hero-broadcast p-2.5 sm:p-3 border border-emerald-400/30 shadow-lg">
          <div class="grid grid-cols-12 gap-2.5 items-stretch">
            <div class="col-span-5 relative rounded-xl overflow-hidden border border-white/20 bg-slate-950 min-h-[140px]">
              <img src="${escapeHtml(safeUrl)}" alt="" aria-hidden="true" class="absolute inset-0 w-full h-full object-cover scale-110 blur-xl opacity-45" />
              <img src="${escapeHtml(safeUrl)}" alt="Xem trước Banner 2 cột"
                onload="App.onDraftBannerPreviewLoad('${escapeJsStr(draft.__draftKey || "")}', this, 'banner-designer-preview')"
                class="relative z-10 w-full h-full object-contain" />
            </div>
            <div class="col-span-7 flex flex-col justify-between gap-2">
              <div class="rounded-xl bg-black/40 border border-white/15 px-2 py-1.5 flex items-center justify-between gap-1 flex-wrap">
                ${venuePill}
                ${formatPills}
              </div>
              <div class="grid grid-cols-2 gap-1.5">
                <div class="rounded-lg border border-amber-400/50 bg-amber-500/15 px-2 py-1.5 text-[9px] font-black text-amber-200">🏆 Best Gross</div>
                <div class="rounded-lg border border-emerald-400/35 bg-white/5 px-2 py-1.5 text-[9px] font-black text-emerald-200">🥇 Bảng A</div>
                <div class="rounded-lg border border-emerald-400/35 bg-white/5 px-2 py-1.5 text-[9px] font-black text-emerald-200">🥇 Bảng B</div>
                <div class="rounded-lg border border-emerald-400/35 bg-white/5 px-2 py-1.5 text-[9px] font-black text-emerald-200">🥇 Bảng C</div>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    // Full-width + Ambient blur preview
    let fullCornerHtml = "";
    if (hideHeader && metaPos === "corners") {
      fullCornerHtml = `
        <div class="absolute top-2 inset-x-2 z-20 flex items-start justify-between gap-2 pointer-events-none">
          <div>${venuePill}</div>
          <div>${formatPills}</div>
        </div>
      `;
    } else if (hideHeader && metaPos === "top_left") {
      fullCornerHtml = `<div class="absolute top-2 left-2 z-20 flex flex-col items-start gap-1 pointer-events-none">${venuePill}${formatPills}</div>`;
    } else if (hideHeader && metaPos === "top_right") {
      fullCornerHtml = `<div class="absolute top-2 right-2 z-20 flex flex-col items-end gap-1 pointer-events-none">${venuePill}${formatPills}</div>`;
    }

    return `
      <div class="rounded-2xl hero-broadcast p-2.5 sm:p-3 border border-emerald-400/30 shadow-lg space-y-2">
        <div class="relative h-36 sm:h-40 rounded-xl overflow-hidden border border-white/20 bg-slate-950">
          <img src="${escapeHtml(safeUrl)}" alt="" aria-hidden="true" class="absolute inset-0 w-full h-full object-cover scale-110 blur-xl opacity-45" />
          <img src="${escapeHtml(safeUrl)}" alt="Xem trước Banner toàn khung"
            onload="App.onDraftBannerPreviewLoad('${escapeJsStr(draft.__draftKey || "")}', this, 'banner-designer-preview')"
            class="relative z-10 w-auto max-w-full h-full object-contain mx-auto" />
          ${fullCornerHtml}
        </div>
        ${
          hideHeader && metaPos === "bar"
            ? `<div class="rounded-xl bg-black/40 border border-white/15 px-2.5 py-1.5 flex items-center justify-between gap-2 flex-wrap">${venuePill}${formatPills}</div>`
            : ""
        }
        ${mockCards}
      </div>
    `;
  },

  renderBannerDesignerModal(app) {
    const container = document.getElementById("banner-designer-modal-body");
    const draftKey = app.state.bannerDesignerDraftKey;
    if (!container || !draftKey) return;
    const draft = app._getLogoDraftByKey?.(draftKey);
    if (!draft) return;

    const safeUrl = sanitizeBannerUrl(draft.bannerUrl);
    const isDataUrl = safeUrl.startsWith("data:image/");
    const textInputVal = isDataUrl ? "" : String(draft.bannerUrl || "");
    const mode = normalizeBannerDisplayMode(draft.bannerDisplayMode);
    const metaPos = normalizeBannerMetaPosition(draft.bannerMetaPosition);
    const overlaySize = normalizeBannerOverlaySize(draft.bannerOverlaySize);
    const ratio = normalizeBannerAspectRatio(draft.bannerAspectRatio);
    const effLayout = resolveEffectiveBannerLayout(mode, ratio);
    const hideHeader = draft.bannerHideDefaultHeader !== false;
    const tvInterlude = draft.bannerTvInterlude !== false;
    const safeDraftKey = escapeJsStr(draftKey);

    const layoutCards = [
      {
        id: "overlay",
        icon: "🎬",
        title: "Banner lớn + Phủ thẻ ở đáy",
        desc: "Banner to toàn chiều rộng, thẻ Dẫn đầu / Tỷ số phủ đẹp lên khoảng trống phía dưới"
      },
      {
        id: "auto",
        icon: "✨",
        title: "Tự động theo tỷ lệ ảnh",
        desc: `Ảnh ≤ ${BANNER_WIDE_RATIO_THRESHOLD}:1 xếp 2 cột • Ảnh dài > ${BANNER_WIDE_RATIO_THRESHOLD}:1 xếp ngang`
      },
      {
        id: "split",
        icon: "◫",
        title: "2 cột song song (PC)",
        desc: "Banner 16:9 bên trái • Thông tin & Thẻ Dẫn đầu / Tỷ số bên phải"
      },
      {
        id: "full",
        icon: "▬",
        title: "Ngang toàn khung + Nền mờ",
        desc: "Banner gọn phía trên, không cắt chữ, các thẻ Dẫn đầu xếp ngay bên dưới"
      }
    ];

    const metaPosOptions = [
      { id: "corners", icon: "◰", label: "Góc trái + Góc phải", desc: "Dragon Golf góc trái • Sân & Thể thức góc phải" },
      { id: "top_left", icon: "◱", label: "Gom góc trên trái", desc: "Tất cả nhãn thông tin đặt gọn góc trái" },
      { id: "top_right", icon: "◲", label: "Gom góc trên phải", desc: "Tất cả nhãn thông tin đặt gọn góc phải" },
      { id: "bar", icon: "▬", label: "Thanh ngang riêng", desc: "Tách riêng dưới banner, không đè lên ảnh" }
    ];

    const sizeOptions = [
      { id: "compact", label: "Vừa (gọn ~440px)" },
      { id: "standard", label: "Lớn (~530px • Khuyên dùng)" },
      { id: "tall", label: "Trọn khung 16:9" }
    ];

    const showMetaPosConfig = Boolean(safeUrl && hideHeader && (effLayout === "overlay" || effLayout === "full"));
    const showOverlaySizeConfig = Boolean(safeUrl && effLayout === "overlay");
    const isSetupContext = draftKey === "setupDraft";

    const previewDraft = { ...draft, __draftKey: draftKey };

    container.innerHTML = `
      <div class="space-y-4">
        <!-- 1. Xem trước trực quan -->
        <div class="space-y-1.5">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <span class="text-xs font-black uppercase tracking-wider text-slate-700">👁 Xem trước bố cục trên Leaderboard (PC)</span>
            <div class="flex items-center gap-1.5">
              <span id="banner-designer-preview-badge" class="${isDataUrl ? "" : "hidden"} px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-extrabold">✓ Ảnh đã nén WebP</span>
              <span id="banner-designer-preview-ratio" class="${ratio ? "" : "hidden"} px-2 py-0.5 rounded-full bg-slate-200 text-slate-700 text-[10px] font-bold">Tỷ lệ ${ratio ? ratio.toFixed(2) : "—"}:1</span>
            </div>
          </div>
          <div id="banner-designer-preview">
            ${this._renderBannerLivePreviewHTML(previewDraft)}
          </div>
        </div>

        <!-- 2. Tải ảnh / Dán URL -->
        <div class="rounded-2xl bg-white border border-slate-200 p-3.5 space-y-2.5">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <span class="text-xs font-extrabold text-slate-800">1. Chọn ảnh Banner từ máy hoặc dán URL</span>
            <div class="flex items-center gap-1.5">
              <label class="cursor-pointer inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold transition shadow-xs">
                <span>📁 ${safeUrl ? "Đổi ảnh Banner" : "Tải ảnh Banner"}</span>
                <input type="file" accept="image/*" class="hidden" onchange="App.handleDraftBannerFileChange('${safeDraftKey}', this)" />
              </label>
              <button id="banner-designer-preview-clear" type="button" onclick="App.clearDraftBanner('${safeDraftKey}')"
                class="${safeUrl ? "" : "hidden"} px-2.5 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 text-xs font-extrabold transition">
                Xóa banner
              </button>
            </div>
          </div>
          <input type="text" value="${escapeHtml(textInputVal)}"
            placeholder="${isDataUrl ? "Đã dùng ảnh banner từ máy (dán URL mới để thay thế)..." : "Hoặc dán URL ảnh banner (https://... hoặc /banner.jpg)"}"
            oninput="App.updateDraftBannerUrl('${safeDraftKey}', this.value, 'banner-designer-preview')"
            class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50/60 focus:bg-white text-xs font-medium text-slate-800 outline-none focus:border-emerald-500" />
          <p class="text-[10.5px] text-slate-500">
            Hệ thống tự nén sắc nét (HD 1280px WebP ~70–130KB) cho Leaderboard &amp; TV Mode, đồng thời tạo ảnh bìa nhỏ gọn cho Trang Chủ.
          </p>
        </div>

        <!-- 3. Chọn kiểu bố cục -->
        <div class="${safeUrl ? "" : "opacity-55 pointer-events-none"} rounded-2xl bg-white border border-slate-200 p-3.5 space-y-3">
          <div class="text-xs font-extrabold text-slate-800">2. Kiểu hiển thị Banner trên Leaderboard</div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            ${layoutCards
              .map(
                (c) => `
                  <button type="button" onclick="App.updateDraftBannerOption('${safeDraftKey}', 'bannerDisplayMode', '${c.id}', true)"
                    class="rounded-xl border-2 p-2.5 text-left transition flex items-start gap-2.5 ${
                      mode === c.id
                        ? "border-emerald-600 bg-emerald-50/80 shadow-xs"
                        : "border-slate-200 bg-slate-50/40 hover:border-emerald-300"
                    }">
                    <span class="w-8 h-8 rounded-lg flex items-center justify-center text-base shrink-0 ${
                      mode === c.id ? "bg-emerald-600 text-white" : "bg-white border border-slate-200 text-slate-700"
                    }">${c.icon}</span>
                    <div class="min-w-0">
                      <div class="text-xs font-black ${mode === c.id ? "text-emerald-950" : "text-slate-800"}">${escapeHtml(c.title)}</div>
                      <div class="text-[10.5px] text-slate-500 leading-snug mt-0.5">${escapeHtml(c.desc)}</div>
                    </div>
                  </button>
                `
              )
              .join("")}
          </div>

          ${
            showMetaPosConfig
              ? `
                <div class="pt-3 border-t border-slate-100 space-y-2">
                  <div class="text-xs font-extrabold text-slate-800">3. Vị trí thông tin giải, cụm sân &amp; thể thức</div>
                  <div class="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                    ${metaPosOptions
                      .map(
                        (opt) => `
                          <button type="button" onclick="App.updateDraftBannerOption('${safeDraftKey}', 'bannerMetaPosition', '${opt.id}', true)"
                            class="rounded-xl border-2 px-2.5 py-2 text-left transition ${
                              metaPos === opt.id
                                ? "border-emerald-600 bg-emerald-50 text-emerald-950 shadow-xs"
                                : "border-slate-200 bg-white text-slate-700 hover:border-emerald-300"
                            }">
                            <div class="text-[11px] font-black leading-tight">${opt.icon} ${escapeHtml(opt.label)}</div>
                            <div class="text-[9.5px] text-slate-500 leading-tight mt-0.5">${escapeHtml(opt.desc)}</div>
                          </button>
                        `
                      )
                      .join("")}
                  </div>
                </div>
              `
              : ""
          }

          ${
            showOverlaySizeConfig
              ? `
                <div class="pt-3 border-t border-slate-100 space-y-2">
                  <div class="text-xs font-extrabold text-slate-800">4. Kích thước chiều cao Banner lớn (PC / Laptop)</div>
                  <div class="grid grid-cols-3 gap-2">
                    ${sizeOptions
                      .map(
                        (opt) => `
                          <button type="button" onclick="App.updateDraftBannerOption('${safeDraftKey}', 'bannerOverlaySize', '${opt.id}', true)"
                            class="px-2.5 py-2 rounded-xl border-2 text-xs font-extrabold transition text-center ${
                              overlaySize === opt.id
                                ? "border-emerald-600 bg-emerald-700 text-white shadow-xs"
                                : "border-slate-200 bg-white text-slate-700 hover:border-emerald-300"
                            }">
                            ${escapeHtml(opt.label)}
                          </button>
                        `
                      )
                      .join("")}
                  </div>
                  <p class="text-[10.5px] text-slate-500">
                    Trên điện thoại màn hình nhỏ, hệ thống tự xếp thẻ Dẫn đầu xuống ngay dưới banner để không bao giờ che chữ trên banner.
                  </p>
                </div>
              `
              : ""
          }

          <div class="pt-3 border-t border-slate-100 space-y-2">
            <label class="flex items-start gap-2.5 text-xs font-bold text-slate-800 cursor-pointer">
              <input type="checkbox" ${hideHeader ? "checked" : ""}
                onchange="App.updateDraftBannerOption('${safeDraftKey}', 'bannerHideDefaultHeader', this.checked, true)"
                class="w-4 h-4 mt-0.5 rounded accent-emerald-600 shrink-0" />
              <span>
                Ẩn tiêu đề chữ &amp; logo mặc định ở đầu trang (vì banner đã có tên giải &amp; logo)
                <span class="block text-[10.5px] font-normal text-slate-500">Bỏ tick nếu banner chỉ là ảnh phong cảnh không có chữ.</span>
              </span>
            </label>

            <label class="flex items-start gap-2.5 text-xs font-bold text-slate-800 cursor-pointer">
              <input type="checkbox" ${tvInterlude ? "checked" : ""}
                onchange="App.updateDraftBannerOption('${safeDraftKey}', 'bannerTvInterlude', this.checked, false)"
                class="w-4 h-4 mt-0.5 rounded accent-emerald-600 shrink-0" />
              <span>
                📺 Chiếu slide Banner toàn màn hình xen kẽ (6.5 giây) sau mỗi vòng xoay trên TV Mode
              </span>
            </label>
          </div>
        </div>

        <!-- Footer Modal -->
        <div class="pt-2 border-t border-slate-200 flex flex-wrap items-center justify-end gap-2">
          ${
            isSetupContext
              ? `
                <button type="button" onclick="App.closeBannerDesignerModal()"
                  class="px-4 py-2.5 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs sm:text-sm font-bold transition">
                  Đóng (giữ trong nháp)
                </button>
                <button type="button" onclick="App.saveBannerDesignerAndApply()"
                  class="px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-700 to-emerald-600 hover:from-emerald-800 hover:to-emerald-700 text-white text-xs sm:text-sm font-black shadow-md transition active:scale-[0.99]">
                  💾 Áp dụng &amp; Lưu cấu hình ngay
                </button>
              `
              : `
                <button type="button" onclick="App.closeBannerDesignerModal()"
                  class="px-5 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-sm font-black shadow-md transition active:scale-[0.99]">
                  ✓ Xong &amp; Quay lại form tạo giải
                </button>
              `
          }
        </div>
      </div>
    `;
  },

  _renderLogoPickerHTML({
    draftKey,
    field,
    clubIdx = null,
    label,
    hint = "",
    currentUrl = "",
    previewId,
    compact = false
  }) {
    const safeUrl = sanitizeLogoUrl(currentUrl);
    const isDataUrl = safeUrl.startsWith("data:image/");
    const textInputVal = isDataUrl ? "" : safeUrl;
    const clubArg = clubIdx === null || clubIdx === undefined ? "null" : String(clubIdx);
    const safeDraftKey = escapeJsStr(draftKey);
    const safeField = escapeJsStr(field);
    const safePreviewId = escapeHtml(previewId);
    const safePreviewJs = escapeJsStr(previewId);
    const boxSizeCls = compact ? "w-11 h-11 rounded-lg" : "w-14 h-14 rounded-xl";

    return `
      <div class="rounded-xl bg-white border border-slate-200 ${compact ? "p-2" : "p-2.5"} space-y-2">
        <div class="flex items-center gap-2.5">
          <div id="${safePreviewId}" class="${boxSizeCls} bg-slate-50 border border-slate-200 p-1 flex items-center justify-center overflow-hidden shrink-0">
            ${
              safeUrl
                ? `<img src="${escapeHtml(safeUrl)}" alt="Logo" onerror="this.style.display='none'" class="w-full h-full object-contain" />`
                : `<span class="text-slate-300 text-base select-none">🖼️</span>`
            }
          </div>
          <div class="min-w-0 flex-1 space-y-1.5">
            <div class="flex items-center justify-between gap-1.5 flex-wrap">
              <span class="text-[11px] font-extrabold text-slate-700 leading-tight">${escapeHtml(label)}</span>
              <span id="${safePreviewId}-badge" class="${isDataUrl ? "" : "hidden"} px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[9.5px] font-extrabold">✓ Ảnh đã nén</span>
            </div>
            <div class="flex items-center gap-1.5 flex-wrap">
              <label class="cursor-pointer inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-emerald-900 text-[11px] font-extrabold transition">
                <span>📁 Chọn ảnh</span>
                <input type="file" accept="image/*" class="hidden" onchange="App.handleDraftLogoFileChange('${safeDraftKey}', '${safeField}', this, ${clubArg})" />
              </label>
              <button id="${safePreviewId}-clear" type="button" onclick="App.clearDraftLogo('${safeDraftKey}', '${safeField}', ${clubArg})"
                class="${safeUrl ? "" : "hidden"} px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 text-[11px] font-bold transition">
                Xóa logo
              </button>
            </div>
          </div>
        </div>
        <input type="text" value="${escapeHtml(textInputVal)}"
          placeholder="${isDataUrl ? "Đã dùng ảnh từ máy (dán URL mới để thay thế)..." : "Hoặc dán URL ảnh logo (https://...)"}"
          oninput="App.updateDraftLogoUrl('${safeDraftKey}', '${safeField}', this.value, ${clubArg}, '${safePreviewJs}')"
          class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-slate-50/50 focus:bg-white text-[11px] font-medium text-slate-800 outline-none focus:border-emerald-500" />
        ${hint ? `<p class="text-[10px] text-slate-500 leading-snug">${escapeHtml(hint)}</p>` : ""}
      </div>
    `;
  },

  _renderTournamentLogosPickerHTML({
    draftKey,
    logoUrls = [],
    legacyUrl = "",
    previewPrefix = "tour-logo"
  }) {
    const rawList = Array.isArray(logoUrls)
      ? logoUrls
      : normalizeTournamentLogoUrls(undefined, legacyUrl);
    const list = rawList.slice(0, MAX_TOURNAMENT_LOGOS);
    const validCount = list.filter((u) => Boolean(sanitizeLogoUrl(u))).length;
    const canAddMore = list.length < MAX_TOURNAMENT_LOGOS;
    const safeDraftKey = escapeJsStr(draftKey);

    const slotsHtml =
      list.length === 0
        ? `
          <div class="rounded-lg bg-slate-50 border border-dashed border-slate-300 px-3 py-2.5 text-[11px] text-slate-500 leading-relaxed">
            Chưa gắn logo nào (tùy chọn). Bấm <strong>📁 Chọn 1–${MAX_TOURNAMENT_LOGOS} ảnh</strong> để tải nhiều logo cùng lúc (VD: HP, HN, QN) hoặc bấm <strong>+ Thêm ô URL</strong>.
          </div>
        `
        : list
            .map((rawUrl, idx) => {
              const safeUrl = sanitizeLogoUrl(rawUrl);
              const isDataUrl = safeUrl.startsWith("data:image/");
              const textInputVal = isDataUrl ? "" : String(rawUrl || "");
              const previewId = `${previewPrefix}-${idx}`;
              const safePreviewId = escapeHtml(previewId);
              const safePreviewJs = escapeJsStr(previewId);
              const canMoveUp = idx > 0;
              const canMoveDown = idx < list.length - 1;
              return `
                <div class="rounded-xl bg-slate-50/70 border border-slate-200 p-2 space-y-1.5">
                  <div class="flex items-center gap-2">
                    <div id="${safePreviewId}" class="w-12 h-12 rounded-xl bg-white border border-slate-200 p-1 flex items-center justify-center overflow-hidden shrink-0 shadow-xs">
                      ${
                        safeUrl
                          ? `<img src="${escapeHtml(safeUrl)}" alt="Logo #${idx + 1}" onerror="this.style.display='none'" class="w-full h-full object-contain" />`
                          : `<span class="text-slate-300 text-base select-none">🖼️</span>`
                      }
                    </div>
                    <div class="min-w-0 flex-1 space-y-1">
                      <div class="flex items-center justify-between gap-1">
                        <div class="flex items-center gap-1.5 min-w-0">
                          <span class="text-[11px] font-extrabold text-slate-800">Logo #${idx + 1}</span>
                          <span id="${safePreviewId}-badge" class="${isDataUrl ? "" : "hidden"} px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[9px] font-extrabold">✓ Đã nén</span>
                        </div>
                        <div class="flex items-center gap-1 shrink-0">
                          <button type="button" onclick="App.moveDraftTournamentLogo('${safeDraftKey}', ${idx}, -1)" ${canMoveUp ? "" : "disabled"}
                            title="Chuyển lên trước (sang trái)"
                            class="w-6 h-6 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-[11px] font-black disabled:opacity-30 transition">↑</button>
                          <button type="button" onclick="App.moveDraftTournamentLogo('${safeDraftKey}', ${idx}, 1)" ${canMoveDown ? "" : "disabled"}
                            title="Chuyển xuống sau (sang phải)"
                            class="w-6 h-6 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-[11px] font-black disabled:opacity-30 transition">↓</button>
                          <button type="button" onclick="App.removeDraftTournamentLogo('${safeDraftKey}', ${idx})"
                            title="Xóa ô logo này"
                            class="w-6 h-6 rounded-md border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-black transition">✕</button>
                        </div>
                      </div>
                      <div class="flex items-center gap-1.5 flex-wrap">
                        <label class="cursor-pointer inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-emerald-900 text-[10.5px] font-extrabold transition">
                          <span>📁 ${safeUrl ? "Đổi ảnh" : "Chọn ảnh"}</span>
                          <input type="file" accept="image/*" class="hidden" onchange="App.handleDraftLogoFileChange('${safeDraftKey}', 'tournamentLogoUrls', this, ${idx})" />
                        </label>
                        <button id="${safePreviewId}-clear" type="button" onclick="App.clearDraftLogo('${safeDraftKey}', 'tournamentLogoUrls', ${idx})"
                          class="${safeUrl ? "" : "hidden"} px-2 py-0.5 rounded-lg bg-white hover:bg-rose-50 border border-slate-200 text-slate-600 hover:text-rose-700 text-[10.5px] font-bold transition">
                          Bỏ ảnh
                        </button>
                      </div>
                    </div>
                  </div>
                  <input type="text" value="${escapeHtml(textInputVal)}"
                    placeholder="${isDataUrl ? "Đã dùng ảnh từ máy (dán URL mới để thay thế)..." : "Hoặc dán URL ảnh logo (https://... hoặc /logo.png)"}"
                    oninput="App.updateDraftLogoUrl('${safeDraftKey}', 'tournamentLogoUrls', this.value, ${idx}, '${safePreviewJs}')"
                    class="w-full px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-[11px] font-medium text-slate-800 outline-none focus:border-emerald-500" />
                </div>
              `;
            })
            .join("");

    return `
      <div class="rounded-xl bg-white border border-slate-200 p-2.5 space-y-2">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-1.5">
            <span class="text-[11px] font-extrabold text-slate-800">🖼️ Logo Giải / CLB Tổ Chức</span>
            <span class="px-1.5 py-0.5 rounded-full text-[10px] font-black ${validCount > 0 ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600"}">${validCount}/${MAX_TOURNAMENT_LOGOS}</span>
          </div>
          <div class="flex items-center gap-1.5 flex-wrap">
            ${
              canAddMore || validCount < MAX_TOURNAMENT_LOGOS
                ? `
                  <label class="cursor-pointer inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-extrabold transition shadow-xs">
                    <span>📁 Chọn ảnh (tối đa ${MAX_TOURNAMENT_LOGOS})</span>
                    <input type="file" accept="image/*" multiple class="hidden" onchange="App.handleDraftTournamentLogosMultiUpload('${safeDraftKey}', this)" />
                  </label>
                `
                : ""
            }
            ${
              canAddMore
                ? `
                  <button type="button" onclick="App.addDraftTournamentLogo('${safeDraftKey}')"
                    class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-800 text-[11px] font-extrabold transition">
                    + Thêm ô URL
                  </button>
                `
                : ""
            }
          </div>
        </div>
        <div class="space-y-1.5">
          ${slotsHtml}
        </div>
        <p class="text-[10px] text-slate-500 leading-snug">
          Hỗ trợ <strong>1–${MAX_TOURNAMENT_LOGOS} logo</strong> đối diện logo Dragon Golf Links (2–3 logo xếp hàng ngang • 4 logo tự xếp hình hộp 2×2 cân xứng • mỗi ảnh tự nén 200×200px, dùng ↑/↓ để đổi thứ tự).
        </p>
      </div>
    `;
  },

  _renderClubsConfigHTML(draftKey, clubs = []) {
    const list = Array.isArray(clubs) ? clubs : [];
    const safeDraftKey = escapeJsStr(draftKey);
    const itemsHtml =
      list.length === 0
        ? `<div class="rounded-xl bg-white border border-dashed border-slate-300 px-3 py-2.5 text-[11px] text-slate-500 leading-relaxed">Chưa khai báo CLB nào (không bắt buộc). Nếu tổ chức giải giao lưu nhiều CLB, bấm <strong>+ Thêm CLB / Đội</strong> và gắn logo tương ứng.</div>`
        : list
            .map((club, idx) => {
              const previewId = `${draftKey}-club-logo-${idx}`;
              return `
                <div class="rounded-xl bg-white border border-slate-200 p-2.5 space-y-2">
                  <div class="flex items-center gap-2">
                    <input type="text" value="${escapeHtml(club?.name || "")}" placeholder="Tên CLB / Đội (VD: CLB Golf Hải Phòng)"
                      oninput="App.updateDraftClubName('${safeDraftKey}', ${idx}, this.value)"
                      class="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-extrabold text-slate-900 outline-none focus:border-emerald-500" />
                    <button type="button" onclick="App.removeDraftClub('${safeDraftKey}', ${idx})" title="Xóa CLB này"
                      class="w-7 h-7 rounded-lg text-rose-600 hover:bg-rose-50 font-black text-xs shrink-0">✕</button>
                  </div>
                  ${this._renderLogoPickerHTML({
                    draftKey,
                    field: "clubs",
                    clubIdx: idx,
                    label: `Logo CLB #${idx + 1} (tùy chọn)`,
                    currentUrl: club?.logoUrl || "",
                    previewId,
                    compact: true
                  })}
                </div>
              `;
            })
            .join("");

    return `
      <div class="space-y-2 pt-2 border-t border-slate-200">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <label class="text-xs font-black uppercase text-slate-800">🏷️ Logo các CLB / Đội giao lưu (không bắt buộc)</label>
          <button type="button" onclick="App.addDraftClub('${safeDraftKey}')" class="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold transition">
            + Thêm CLB / Đội
          </button>
        </div>
        <div class="space-y-2">
          ${itemsHtml}
        </div>
      </div>
    `;
  },

};
