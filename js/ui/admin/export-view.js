/**
 * ============================================================================
 * GIAO DIỆN PREVIEW & TÙY CHỌN XUẤT FILE WORD CHÍNH THỨC (TASK P1.5)
 * ============================================================================
 */

import { isStrokePlayFormat, normalizeManualPrizes } from "../../engines/stroke-play-engine.js";
import { DataService } from "../../services/data-service.js";
import { escapeHtml, escapeJsStr } from "../../utils/dom.js";
import { createLogger } from "../../utils/logger.js";

const log = createLogger("export-view");

function buildProgressInnerHtml(progress) {
  const pct = Math.max(0, Math.min(100, Math.round(Number(progress?.pct) || 0)));
  const label = String(progress?.label || "Đang tạo tệp kết quả...");
  return `
    <div class="flex items-center justify-between gap-2 text-xs font-extrabold text-emerald-950">
      <span class="truncate">${escapeHtml(label)}</span>
      <span class="tabular-nums shrink-0">${pct}%</span>
    </div>
    <div class="w-full h-2 rounded-full bg-emerald-100 overflow-hidden mt-1.5">
      <div class="h-2 rounded-full bg-emerald-600 transition-all duration-150" style="width: ${pct}%"></div>
    </div>
  `;
}

export const adminExportMixin = {
  renderOfficialExportProgress(app) {
    try {
      const box = document.getElementById("official-export-progress");
      if (!box) return;
      const progress = app?.state?.officialExportProgress;
      if (!progress) {
        box.classList.add("hidden");
        box.innerHTML = "";
        return;
      }
      box.classList.remove("hidden");
      box.innerHTML = buildProgressInnerHtml(progress);
    } catch (_) {}
  },

  renderOfficialExportModal(app, exportSvc) {
    try {
      if (!app?.state?.officialExportModalOpen || !app?.state?.tournament || !exportSvc) return;
      const bodyEl = document.getElementById("modal-official-export-body");
      const subEl = document.getElementById("official-export-subtitle");
      if (!bodyEl) return;

      const tournament = app.state.tournament;
      const evaluation = app.state.evaluation;
      const isStroke = isStrokePlayFormat(tournament.settings?.formatType);
      const options = exportSvc.resolveExportOptions(tournament, app.state.officialExportOptions || {});
      app.state.officialExportOptions = options;

      const sourceEngine = app.state.connection?.engine || DataService.engine || "pocketbase";
      const model = exportSvc.buildOfficialExportModel(tournament, evaluation, {
        ...options,
        slug: app.state.currentSlug || app.state.slug || DataService.tournamentSlug || "",
        sourceEngine
      });
      if (subEl) {
        subEl.textContent = `${model.header.tournamentName} • ${model.header.formatLabel}`;
      }

      const statusBannerHtml = model.header.isOfficial
        ? `
          <div class="rounded-2xl bg-emerald-50 border border-emerald-300 px-4 py-2.5 text-xs text-emerald-950 flex flex-wrap items-center justify-between gap-2">
            <span>🏆 <strong>Trạng thái ${escapeHtml(model.header.resultStatus)}:</strong> Kết quả đã chốt chính thức lúc <strong>${escapeHtml(model.header.officialLockedAtText)}</strong>.</span>
            <span class="font-mono font-bold text-[11px] bg-white px-2 py-0.5 rounded-lg border border-emerald-200">${escapeHtml(model.fileName)}</span>
          </div>
        `
        : `
          <div class="rounded-2xl bg-amber-50 border border-amber-300 px-4 py-2.5 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
            <span>⏳ <strong>Lưu ý:</strong> Giải đang ở trạng thái <strong>${escapeHtml(model.header.resultStatusLabel)}</strong>. Bạn có thể xuất bản xem trước hoặc vào mục <em>Audit &amp; Chốt Kết Quả</em> để chốt <strong>OFFICIAL</strong> trước khi phát hành.</span>
            <span class="font-mono font-bold text-[11px] bg-white px-2 py-0.5 rounded-lg border border-amber-200">${escapeHtml(model.fileName)}</span>
          </div>
        `;

      const toggleItems = [
        {
          key: "includeTechnicalPrizes",
          label: "I. Giải kỹ thuật (để trống)",
          hint: "Giữ khung trống để BTC tự điền ngoài Word"
        },
        ...(isStroke
          ? [
              { key: "includeMainPrizes", label: "II. Giải thưởng chính", hint: "Best Gross/Net & Nhất/Nhì/Ba từng bảng" },
              { key: "includeGrossLeaderboard", label: "Bảng xếp hạng Gross", hint: "Toàn bộ golfer theo Gross" },
              { key: "includeNetLeaderboard", label: "Bảng xếp hạng Net / Điểm", hint: "Toàn bộ golfer theo Net/Stableford" },
              { key: "includeDivisionLeaderboards", label: "Chi tiết từng bảng đấu", hint: "Danh sách xếp hạng riêng từng bảng" },
              ...(tournament.settings?.teamCompetition?.enabled
                ? [
                    {
                      key: "includeTeamCompetition",
                      label: `🏆 ${tournament.settings.teamCompetition.title || "Giải Đồng Đội"}`,
                      hint: "Tổng sắp các CLB & chi tiết VĐV (đặt sau các bảng cá nhân)"
                    }
                  ]
                : [])
            ]
          : [
              { key: "includeMatchPlayByDay", label: "Kết quả Đối Kháng theo ngày", hint: "Tổng hợp đội & bảng trận từng ngày" }
            ]),
        { key: "includeScorecards", label: "Phiếu kết quả 18 hố", hint: "Thẻ điểm chi tiết từng golfer/trận" },
        { key: "includeMetadata", label: "Thông tin sân & giờ chốt", hint: "Tên sân, thể thức & mốc thời gian" },
        { key: "includeWatermark", label: "Logo & Watermark Dragon", hint: "Hình mờ Dragon Golf Links nền trang" }
      ];

      const togglesHtml = toggleItems
        .map((item) => {
          const checked = Boolean(options[item.key]);
          return `
            <label class="flex items-start gap-2 rounded-xl border ${
              checked ? "border-emerald-400 bg-emerald-50/70" : "border-slate-200 bg-white"
            } px-3 py-2 cursor-pointer transition hover:border-emerald-300">
              <input type="checkbox" ${checked ? "checked" : ""}
                onchange="App.toggleOfficialExportOption('${item.key}', this.checked)"
                class="mt-0.5 w-4 h-4 rounded text-emerald-700 focus:ring-emerald-500" />
              <div class="min-w-0">
                <div class="text-xs font-extrabold text-slate-900 leading-tight">${escapeHtml(item.label)}</div>
                <div class="text-[10.5px] text-slate-500 leading-snug mt-0.5">${escapeHtml(item.hint)}</div>
              </div>
            </label>
          `;
        })
        .join("");

      const manualPrizeOverrideCount = Object.keys(normalizeManualPrizes(tournament.settings?.manualPrizes)).length;
      const wordLangViActive = options.lang !== "en";
      const manualPrizeShortcutHtml = isStroke
        ? `<button type="button" onclick="App.openManualPrizeOverrideFromExport()" class="px-2.5 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 text-[11px] font-extrabold transition">🏆 Chỉ định giải đặc biệt${manualPrizeOverrideCount > 0 ? ` (${manualPrizeOverrideCount})` : ""}</button>`
        : "";
      const previewHtml = exportSvc.renderOfficialExportPreviewHtml(model, options);
      const manifest = model.manifest || {};
      const activeProgress = app.state.officialExportProgress || null;
      const progressBoxHtml = `
        <div id="official-export-progress" class="${
          activeProgress ? "" : "hidden "
        }rounded-2xl bg-emerald-50 border border-emerald-300 px-4 py-3">
          ${activeProgress ? buildProgressInnerHtml(activeProgress) : ""}
        </div>
      `;

      const manifestCardHtml = `
        <div class="rounded-2xl bg-white border border-slate-200 p-3.5 space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2 flex-wrap">
              <h4 class="text-xs font-black uppercase tracking-wide text-slate-800">🧾 Manifest &amp; Đối chiếu Export</h4>
              <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 border border-emerald-300 text-[10px] font-black">🔒 Không chứa mã PIN</span>
            </div>
            <div class="flex items-center gap-1.5 flex-wrap">
              ${manualPrizeShortcutHtml}
              <button type="button" onclick="App.printOfficialExportPreview()" class="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-[11px] font-extrabold transition">
                🖨 In / PDF
              </button>
              <button type="button" onclick="App.downloadOfficialExportWord()" class="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-extrabold transition">
                📥 Tải Word (.docx)
              </button>
              <button type="button" onclick="App.downloadOfficialCsvFallback()" class="px-2.5 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 text-[11px] font-extrabold transition">
                📄 Xuất CSV dự phòng
              </button>
            </div>
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-[11px]">
            <div class="rounded-xl bg-slate-50 border border-slate-200 px-2.5 py-1.5">
              <div class="text-[9.5px] font-bold uppercase text-slate-400">Checksum</div>
              <div class="font-mono font-black text-slate-900 truncate">#${escapeHtml(String(manifest.parityChecksum || "—"))}</div>
            </div>
            <div class="rounded-xl bg-slate-50 border border-slate-200 px-2.5 py-1.5">
              <div class="text-[9.5px] font-bold uppercase text-slate-400">Revision</div>
              <div class="font-mono font-extrabold text-slate-900 tabular-nums">${escapeHtml(String(manifest.revision ?? 0))}</div>
            </div>
            <div class="rounded-xl bg-slate-50 border border-slate-200 px-2.5 py-1.5">
              <div class="text-[9.5px] font-bold uppercase text-slate-400">Nguồn Engine</div>
              <div class="font-extrabold text-slate-900 uppercase truncate">${escapeHtml(String(manifest.sourceEngine || sourceEngine))}</div>
            </div>
            <div class="rounded-xl bg-slate-50 border border-slate-200 px-2.5 py-1.5">
              <div class="text-[9.5px] font-bold uppercase text-slate-400">Trạng thái</div>
              <div class="font-extrabold text-slate-900 uppercase truncate">${escapeHtml(String(manifest.officialStatus || model.header.resultStatus || "DRAFT"))}</div>
            </div>
            <div class="rounded-xl bg-slate-50 border border-slate-200 px-2.5 py-1.5">
              <div class="text-[9.5px] font-bold uppercase text-slate-400">Múi giờ</div>
              <div class="font-mono font-bold text-slate-800 truncate">${escapeHtml(String(manifest.timezone || "Asia/Ho_Chi_Minh"))}</div>
            </div>
            <div class="rounded-xl bg-slate-50 border border-slate-200 px-2.5 py-1.5">
              <div class="text-[9.5px] font-bold uppercase text-slate-400">Schema</div>
              <div class="font-mono font-bold text-slate-800">v${escapeHtml(String(manifest.schemaVersion ?? 1))}</div>
            </div>
          </div>
        </div>
      `;

      bodyEl.innerHTML = `
        <div class="space-y-4">
          ${statusBannerHtml}
          ${progressBoxHtml}
          ${manifestCardHtml}

          <div class="rounded-2xl bg-white border border-slate-200 p-3.5 space-y-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 class="text-xs font-black uppercase tracking-wide text-slate-800">⚙️ Ngôn ngữ &amp; Nội Dung Đưa Vào Bản Xem Trước &amp; File Word</h4>
                <span class="text-[11px] font-semibold text-slate-500">Khớp 100% với Bảng Xếp Hạng tại thời điểm hiện tại • Không xuất mã PIN</span>
              </div>
              <div class="inline-flex p-1 rounded-xl bg-slate-100 border border-slate-200 gap-1 shrink-0">
                <button type="button" onclick="App.setOfficialExportOption('lang', 'vi')"
                  class="px-3 py-1 rounded-lg text-xs font-extrabold transition ${
                    wordLangViActive ? "bg-emerald-700 text-white shadow-xs" : "text-slate-600 hover:text-slate-900"
                  }">
                  🇻🇳 Tiếng Việt
                </button>
                <button type="button" onclick="App.setOfficialExportOption('lang', 'en')"
                  class="px-3 py-1 rounded-lg text-xs font-extrabold transition ${
                    !wordLangViActive ? "bg-emerald-700 text-white shadow-xs" : "text-slate-600 hover:text-slate-900"
                  }">
                  🇬🇧 English
                </button>
              </div>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              ${togglesHtml}
            </div>
          </div>

          <div class="rounded-2xl bg-slate-200/80 border border-slate-300 p-3 sm:p-5 overflow-x-auto">
            <div class="text-[11px] font-bold text-slate-600 text-center mb-2.5">
              BẢN XEM TRƯỚC KHỔ A4 (Định dạng Times New Roman theo mẫu Dragon Golf Links)
            </div>
            <div id="official-export-preview-stage">
              ${previewHtml}
            </div>
          </div>
        </div>
      `;
    } catch (err) {
      log.logError(err, { details: { view: "official-export-modal" } });
      try {
        const bodyEl = document.getElementById("modal-official-export-body");
        if (bodyEl && app?.state?.officialExportModalOpen) {
          bodyEl.innerHTML = `<div class="rounded-2xl bg-rose-50 border border-rose-200 p-4 text-xs font-bold text-rose-800">Không thể tạo bản xem trước kết quả lúc này.</div>`;
        }
      } catch (_) {}
    }
  },

  renderHtmlExportModal(app, exportSvc) {
    try {
      if (!app?.state?.htmlExportModalOpen || !app?.state?.tournament || !exportSvc) return;
      const bodyEl = document.getElementById("modal-html-export-body");
      const subEl = document.getElementById("html-export-subtitle");
      if (!bodyEl) return;

      const tournament = app.state.tournament;
      const evaluation = app.state.evaluation;
      const isStroke = isStrokePlayFormat(tournament.settings?.formatType);
      const options = exportSvc.resolveHtmlReportOptions(tournament, evaluation, app.state.htmlExportOptions || {});
      app.state.htmlExportOptions = options;

      const built = exportSvc.buildHtmlResultReport(tournament, evaluation, {
        ...options,
        slug: app.state.currentSlug || app.state.slug || DataService.tournamentSlug || ""
      });

      if (subEl) {
        subEl.textContent = `${tournament.settings?.name || "Dragon Golf Links"} • ${built.fileName}`;
      }

      const langViActive = options.lang !== "en";
      const htmlManualOverrideCount = Object.keys(normalizeManualPrizes(tournament.settings?.manualPrizes)).length;
      const htmlManualShortcutBtn = isStroke
        ? `<button type="button" onclick="App.openManualPrizeOverrideFromExport()" class="px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 text-xs font-extrabold transition">🏆 Chỉ định giải đặc biệt${htmlManualOverrideCount > 0 ? ` (${htmlManualOverrideCount})` : ""}</button>`
        : "";
      const criteriaButtonsHtml = (built.criteriaList || [])
        .map((c) => {
          const active = c.id === options.criteria;
          return `
            <button type="button" onclick="App.setHtmlExportOption('criteria', '${escapeJsStr(c.id)}')"
              class="px-3 py-1.5 rounded-xl border text-xs font-extrabold transition ${
                active
                  ? "bg-emerald-700 border-emerald-700 text-white shadow-xs"
                  : "bg-white border-slate-300 text-slate-700 hover:border-emerald-400"
              }">
              ${escapeHtml(c.label)}
            </button>
          `;
        })
        .join("");

      const strokeCheckboxesHtml = isStroke
        ? `
          <div class="flex flex-wrap items-center gap-4 pt-1">
            <label class="inline-flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
              <input type="checkbox" ${options.showClub ? "checked" : ""}
                onchange="App.setHtmlExportOption('showClub', this.checked)"
                class="w-4 h-4 rounded accent-emerald-600" />
              <span>Hiển thị cột CLB / Đội</span>
            </label>
            <label class="inline-flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
              <input type="checkbox" ${options.groupEvery5 !== false ? "checked" : ""}
                onchange="App.setHtmlExportOption('groupEvery5', this.checked)"
                class="w-4 h-4 rounded accent-emerald-600" />
              <span>Cách dòng mỗi 5 hạng</span>
            </label>
            <label class="inline-flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
              <input type="checkbox" ${options.onlyScored ? "checked" : ""}
                onchange="App.setHtmlExportOption('onlyScored', this.checked)"
                class="w-4 h-4 rounded accent-emerald-600" />
              <span>Chỉ hiện Golfer đã có điểm</span>
            </label>
          </div>
        `
        : "";

      bodyEl.innerHTML = `
        <div class="space-y-4">
          <div class="rounded-2xl bg-white border border-slate-200 p-3.5 space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 class="text-xs font-black uppercase tracking-wide text-slate-800">🌐 Ngôn ngữ &amp; Tiêu chí Xuất Kết Quả HTML</h4>
                <p class="text-[11px] text-slate-500 mt-0.5">Giữ nguyên màu sắc, kẻ bảng và cột chú thích Giải Đạt Được khi mở file HTML hoặc copy dán trực tiếp vào Excel.</p>
              </div>
              <div class="inline-flex p-1 rounded-xl bg-slate-100 border border-slate-200 gap-1 shrink-0">
                <button type="button" onclick="App.setHtmlExportOption('lang', 'vi')"
                  class="px-3 py-1.5 rounded-lg text-xs font-extrabold transition ${
                    langViActive ? "bg-emerald-700 text-white shadow-xs" : "text-slate-600 hover:text-slate-900"
                  }">
                  🇻🇳 Tiếng Việt
                </button>
                <button type="button" onclick="App.setHtmlExportOption('lang', 'en')"
                  class="px-3 py-1.5 rounded-lg text-xs font-extrabold transition ${
                    !langViActive ? "bg-emerald-700 text-white shadow-xs" : "text-slate-600 hover:text-slate-900"
                  }">
                  🇬🇧 English
                </button>
              </div>
            </div>

            <div class="space-y-1.5">
              <div class="text-[11px] font-bold text-slate-600 uppercase">Chọn tiêu chí / bảng đấu cần xuất:</div>
              <div class="flex flex-wrap gap-1.5">
                ${criteriaButtonsHtml}
              </div>
            </div>

            ${strokeCheckboxesHtml}

            <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <span class="font-mono text-[11px] font-bold text-slate-600 truncate">${escapeHtml(built.fileName)}</span>
              <div class="flex items-center gap-2 flex-wrap">
                ${htmlManualShortcutBtn}
                <button type="button" onclick="App.copyHtmlResultForExcel()" class="px-3 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-black transition">
                  📋 Copy bảng (giữ màu) sang Excel
                </button>
                <button type="button" onclick="App.downloadHtmlResultReport()" class="px-3 py-1.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold transition">
                  📥 Tải HTML (.html)
                </button>
              </div>
            </div>
          </div>

          <div class="rounded-2xl bg-slate-200/80 border border-slate-300 p-3 sm:p-5 overflow-x-auto">
            <div id="html-export-preview-stage">
              ${built.fragment}
            </div>
          </div>
        </div>
      `;
    } catch (err) {
      log.logError(err, { details: { view: "html-export-modal" } });
      try {
        const bodyEl = document.getElementById("modal-html-export-body");
        if (bodyEl && app?.state?.htmlExportModalOpen) {
          bodyEl.innerHTML = `<div class="rounded-2xl bg-rose-50 border border-rose-200 p-4 text-xs font-bold text-rose-800">Không thể tạo báo cáo HTML lúc này.</div>`;
        }
      } catch (_) {}
    }
  }
};
