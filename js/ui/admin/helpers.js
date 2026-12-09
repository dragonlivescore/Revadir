/**
 * Hằng số màu sắc đội, hàm định dạng dùng chung & trình chọn/nén ảnh Logo/CLB cho Admin UI.
 */

import { TOURNAMENT_FORMATS } from "../../engines/stroke-play-engine.js";
import {
  MAX_TOURNAMENT_LOGOS,
  sanitizeLogoUrl,
  normalizeTournamentLogoUrls
} from "../../services/data-service.js";
import { escapeHtml, escapeJsStr } from "../../utils/dom.js";

export const TEAM_COLOR_PRESETS = [
  { name: "Cam Tiger", hex: "#ea580c" },
  { name: "Xanh Navy Lion", hex: "#1e3a8a" },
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
  const upper = clean.toUpperCase();
  if (upper.includes("TIGER")) return "Tiger";
  if (upper.includes("LION")) return "Lion";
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
   * thành chuỗi `data:image/...` siêu nhẹ để lưu Firestore và khớp CSP `img-src`.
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
