/**
 * ============================================================================
 * GIAO DIỆN PREVIEW & TÙY CHỌN XUẤT FILE WORD CHÍNH THỨC (TASK P1.5)
 * ============================================================================
 */

import { isStrokePlayFormat } from "../../engines/stroke-play-engine.js";
import { escapeHtml } from "../../utils/dom.js";
import { createLogger } from "../../utils/logger.js";

const log = createLogger("export-view");

export const adminExportMixin = {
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

      const model = exportSvc.buildOfficialExportModel(tournament, evaluation, {
        ...options,
        slug: app.state.currentSlug || ""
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

      const previewHtml = exportSvc.renderOfficialExportPreviewHtml(model, options);

      bodyEl.innerHTML = `
        <div class="space-y-4">
          ${statusBannerHtml}

          <div class="rounded-2xl bg-white border border-slate-200 p-3.5 space-y-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h4 class="text-xs font-black uppercase tracking-wide text-slate-800">⚙️ Chọn Nội Dung Đưa Vào Bản Xem Trước &amp; File Word</h4>
              <span class="text-[11px] font-semibold text-slate-500">Khớp 100% với Bảng Xếp Hạng tại thời điểm hiện tại • Không xuất mã PIN</span>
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
  }
};
