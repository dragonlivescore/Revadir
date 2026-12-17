/**
 * ============================================================================
 * MODAL XEM TRƯỚC "UPLOAD DANH SÁCH GOLFER" (ÁNH XẠ CỘT, THỐNG KÊ & DANH SÁCH FLIGHT)
 * ============================================================================
 */

import { isAutoSys36Hdc } from "../../engines/stroke-play-engine.js";
import { escapeHtml } from "../../utils/dom.js";
import { formatDivShortLabel } from "./helpers.js";

const MAX_PREVIEW_ITEMS = 120;

function renderSheetBar(st) {
  const options = st.sheetOptions || [];
  const headerLine = st.headerRowIdx >= 0 ? `Dòng tiêu đề: <strong class="text-slate-900">${st.headerRowIdx + 1}</strong>` : "Chưa tìm thấy dòng tiêu đề";
  const sheetSelect =
    options.length >= 2
      ? `<label class="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700">
          <span>Sheet:</span>
          <select onchange="App.selectSmartRosterSheet(this.value)" class="px-2 py-1 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-900 outline-none focus:border-emerald-600">
            ${options
              .map(
                (o) =>
                  `<option value="${o.index}" ${o.index === st.sheetIdx ? "selected" : ""}>${escapeHtml(o.name)}${o.valid ? "" : " (không thấy tiêu đề)"}</option>`
              )
              .join("")}
          </select>
        </label>`
      : options.length === 1
        ? `<span class="text-xs font-bold text-slate-700">Sheet: <strong class="text-slate-900">${escapeHtml(options[0].name)}</strong></span>`
        : "";
  return `
    <div class="rounded-xl bg-white border border-slate-200 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
      <div class="min-w-0 text-xs font-black text-slate-900 truncate">📄 ${escapeHtml(st.fileName || "")}</div>
      <div class="flex flex-wrap items-center gap-3 text-xs text-slate-600">
        ${sheetSelect}
        <span>${headerLine}</span>
      </div>
    </div>
  `;
}

function fieldHint(fieldKey, smart) {
  if (!smart) return "";
  const fills = smart.mergeFillCounts || {};
  if (fieldKey === "flight") {
    const parts = [];
    if (fills.flight > 0) parts.push(`đã đọc ${fills.flight} ô gộp`);
    if (smart.ffillCount > 0) parts.push(`kế thừa ${smart.ffillCount} dòng trống`);
    return parts.join(" • ");
  }
  if (fieldKey === "startHole" && fills.startHole > 0) return `đã đọc ${fills.startHole} ô gộp`;
  if (fieldKey === "tee" && fills.tee > 0) return `đã đọc ${fills.tee} ô gộp`;
  if (fieldKey === "course" && fills.course > 0) return `đã đọc ${fills.course} ô gộp`;
  if (fieldKey === "hdc" && smart.sys36Count > 0) return `${smart.sys36Count} trống → Sys36`;
  if (fieldKey === "pin" && smart.pinDropped) return "mã cá nhân → đã bỏ qua, tự sinh PIN nhóm";
  if (fieldKey === "division" && smart.guestTagCount > 0) return `${smart.guestTagCount} golfer KM`;
  return "";
}

function renderStrokeMapping(st, result) {
  const columns = result.columns || [];
  const fields = result.fieldDefs || [];
  const smart = result.smart || null;
  if (st.headerRowIdx < 0 || columns.length === 0) return "";

  const rowsHtml = fields
    .map((f) => {
      const current = Number(st.mapping?.[f.key] ?? -1);
      const mapped = current >= 0;
      const hint = fieldHint(f.key, smart);
      return `
        <div class="flex flex-col gap-1 rounded-lg border px-2.5 py-2 ${mapped ? "bg-emerald-50/60 border-emerald-200" : "bg-white border-slate-200"}">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[11px] font-extrabold text-slate-800">${escapeHtml(f.label)}${f.required ? ' <span class="text-rose-600">*</span>' : ""}</span>
            <span class="text-[11px] font-black ${mapped ? "text-emerald-700" : "text-slate-400"}">${mapped ? "✓" : "—"}</span>
          </div>
          <select onchange="App.updateSmartRosterColumnMap('${f.key}', this.value)" class="w-full px-2 py-1 rounded-md border border-slate-300 bg-white text-[11px] font-bold text-slate-900 outline-none focus:border-emerald-600">
            <option value="-1" ${mapped ? "" : "selected"}>(Tự động / Không có cột)</option>
            ${columns
              .map(
                (c) =>
                  `<option value="${c.index}" ${c.index === current ? "selected" : ""}>${escapeHtml(`${c.letter}: ${c.label}`.slice(0, 60))}</option>`
              )
              .join("")}
          </select>
          ${hint ? `<span class="text-[10px] font-bold text-indigo-700">${escapeHtml(hint)}</span>` : ""}
        </div>
      `;
    })
    .join("");

  const groupSizeHtml =
    smart && smart.groupingMode === "chunk"
      ? `<div class="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 text-xs">
          <span class="font-bold text-slate-700">Không có cột Fly → tự chia:</span>
          <select onchange="App.updateSmartRosterDefaultGroupSize(this.value)" class="px-2 py-1 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-900 outline-none focus:border-emerald-600">
            ${(result.groupSizeOptions || [3, 4])
              .map((n) => `<option value="${n}" ${n === Number(st.groupSize) ? "selected" : ""}>${n} golfer / Flight</option>`)
              .join("")}
          </select>
        </div>`
      : smart && smart.groupingMode === "hole"
        ? `<div class="pt-2 border-t border-slate-100 text-[11px] font-bold text-slate-600">Không có cột Fly → gom Flight theo khối gộp / mã Shotgun của cột Hố.</div>`
        : "";

  return `
    <div class="rounded-xl bg-white border border-slate-200 p-3 space-y-2.5">
      <div class="text-[11px] font-black uppercase text-slate-500">Sơ đồ nhận diện cột tự động</div>
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">${rowsHtml}</div>
      ${groupSizeHtml}
    </div>
  `;
}

function renderMessages(result) {
  const errors = result.errors || [];
  const warnings = result.warnings || [];
  const errHtml = errors.length
    ? `<div class="rounded-xl bg-rose-50 border border-rose-200 p-3 space-y-1">
        <div class="text-[11px] font-black uppercase text-rose-800">Lỗi cần sửa trước khi nạp</div>
        <ul class="list-disc pl-4 space-y-0.5 text-xs text-rose-800 font-medium">${errors
          .map((e) => `<li>${escapeHtml(e)}</li>`)
          .join("")}</ul>
      </div>`
    : "";
  const warnHtml = warnings.length
    ? `<div class="rounded-xl bg-amber-50 border border-amber-200 p-2.5 text-[11px] text-amber-900 space-y-0.5">${warnings
        .map((w) => `<div>⚠️ ${escapeHtml(w)}</div>`)
        .join("")}</div>`
    : "";
  return errHtml + warnHtml;
}

function renderCountChips(counts, formatLabel = (l) => l) {
  const entries = Object.entries(counts || {}).filter(([, n]) => n > 0);
  if (!entries.length) return `<span class="text-xs text-slate-400">—</span>`;
  return entries
    .map(
      ([label, n]) =>
        `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-xs text-slate-700"><strong class="text-slate-900">${escapeHtml(formatLabel(label))}:</strong><span class="font-bold tabular-nums text-emerald-800">${n}</span></span>`
    )
    .join(" ");
}

function renderStrokeStats(result) {
  if (!result.flights || result.flights.length === 0) return "";
  const smart = result.smart || {};
  const courseCounts = {};
  Object.entries(result.courseCounts || {}).forEach(([k, n]) => {
    courseCounts[`Sân ${k}`] = n;
  });
  return `
    <div class="rounded-xl bg-white border border-slate-200 p-3 space-y-2.5">
      <div class="grid grid-cols-3 gap-2">
        <div class="rounded-lg bg-emerald-50/70 border border-emerald-200/80 px-3 py-2">
          <div class="text-[10px] font-bold uppercase text-emerald-800">Flight</div>
          <div class="text-base font-black text-emerald-950 tabular-nums">${result.totalFlights || 0}</div>
        </div>
        <div class="rounded-lg bg-emerald-50/70 border border-emerald-200/80 px-3 py-2">
          <div class="text-[10px] font-bold uppercase text-emerald-800">Golfer</div>
          <div class="text-base font-black text-emerald-950 tabular-nums">${result.totalGolfers || 0}</div>
        </div>
        <div class="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2">
          <div class="text-[10px] font-bold uppercase text-amber-800">System 36</div>
          <div class="text-base font-black text-amber-950 tabular-nums">${smart.sys36Count || 0}</div>
        </div>
      </div>
      <div class="space-y-1.5 text-xs">
        <div class="flex flex-wrap items-center gap-1.5"><span class="font-bold text-slate-500 w-20 shrink-0">Bảng đấu</span>${renderCountChips(result.divisionCounts, formatDivShortLabel)}</div>
        <div class="flex flex-wrap items-center gap-1.5"><span class="font-bold text-slate-500 w-20 shrink-0">Cụm sân</span>${renderCountChips(courseCounts)}</div>
        <div class="flex flex-wrap items-center gap-1.5"><span class="font-bold text-slate-500 w-20 shrink-0">Hố XP</span>${renderCountChips(smart.holeCounts)}</div>
      </div>
    </div>
  `;
}

function renderStrokePreview(result) {
  const flights = result.flights || [];
  if (!flights.length) return "";
  const holeLabels = result.smart?.holeLabels || {};
  const cards = flights
    .slice(0, MAX_PREVIEW_ITEMS)
    .map((fl) => {
      const players = fl.previewPlayers || fl.players || [];
      const rawHole = holeLabels[fl.flightName];
      const holeText = rawHole && String(rawHole) !== String(fl.startHole) ? `Hố ${fl.startHole} (${rawHole})` : `Hố ${fl.startHole}`;
      return `
        <div class="rounded-xl bg-white border border-slate-200 overflow-hidden">
          <div class="px-3 py-1.5 bg-slate-100 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-bold text-slate-700">
            <span class="font-black text-slate-900">${escapeHtml(fl.flightName)}</span>
            <span>• Sân ${escapeHtml(fl.courseCombo || "")}</span>
            <span>• ${escapeHtml(holeText)}</span>
            ${fl.teeTime ? `<span>• ${escapeHtml(fl.teeTime)}</span>` : ""}
            <span>• PIN <span class="font-mono">${escapeHtml(fl.pin || "")}</span></span>
            <span class="ml-auto text-slate-500">${players.length} golfer</span>
          </div>
          <table class="w-full text-[11px]">
            <tbody>
              ${players
                .map((p) => {
                  const sys36 = isAutoSys36Hdc(p.hdc, p.useSystem36);
                  return `
                    <tr class="border-t border-slate-100">
                      <td class="px-3 py-1 font-bold text-slate-900">${escapeHtml(p.name)}</td>
                      <td class="px-2 py-1 text-slate-500 font-mono">${escapeHtml(p.vga || "")}</td>
                      <td class="px-2 py-1 text-right tabular-nums font-bold ${sys36 ? "text-amber-700" : "text-slate-800"}">${sys36 ? "Sys36" : escapeHtml(String(p.hdc))}</td>
                      <td class="px-2 py-1 text-slate-600">${escapeHtml(p.divisionName || "")}</td>
                      <td class="px-3 py-1 text-slate-500 truncate">${escapeHtml(p.club || "")}</td>
                    </tr>
                  `;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      `;
    })
    .join("");
  const more =
    flights.length > MAX_PREVIEW_ITEMS
      ? `<div class="text-center text-[11px] text-slate-500">… và ${flights.length - MAX_PREVIEW_ITEMS} Flight khác</div>`
      : "";
  return `
    <div class="space-y-2">
      <div class="text-[11px] font-black uppercase text-slate-500">Xem trước danh sách Flight &amp; Golfer</div>
      <div class="space-y-2 max-h-[45vh] overflow-y-auto pr-1">${cards}${more}</div>
    </div>
  `;
}

function renderMatchSection(result) {
  const matches = result.matches || [];
  if (!matches.length) return "";
  const names = (list) => (list || []).map((p) => p.name).join(" & ");
  const rows = matches
    .slice(0, MAX_PREVIEW_ITEMS)
    .map(
      (m) => `
        <tr class="border-t border-slate-100">
          <td class="px-2 py-1 font-bold text-slate-700 whitespace-nowrap">N${m.day} • #${String(m.matchNumber).padStart(2, "0")}</td>
          <td class="px-2 py-1 text-slate-500">${escapeHtml(m.format)}</td>
          <td class="px-2 py-1 font-bold text-slate-900">${escapeHtml(names(m.teamAPlayers))}</td>
          <td class="px-2 py-1 text-slate-400">vs</td>
          <td class="px-2 py-1 font-bold text-slate-900">${escapeHtml(names(m.teamBPlayers))}</td>
          <td class="px-2 py-1 text-slate-500 whitespace-nowrap">Hố ${m.startHole}</td>
        </tr>
      `
    )
    .join("");
  return `
    <div class="rounded-xl bg-white border border-slate-200 p-3 space-y-2">
      <div class="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-700">
        <span class="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-900">${result.totalMatches || 0} trận</span>
        <span>Ngày 1: ${result.day1Count || 0}</span>
        <span>Ngày 2: ${result.day2Count || 0}</span>
        <span>Ngày 3: ${result.day3Count || 0}</span>
        <span>• ${result.totalGolfers || 0} lượt golfer</span>
      </div>
      <div class="max-h-[45vh] overflow-y-auto"><table class="w-full text-[11px]"><tbody>${rows}</tbody></table></div>
    </div>
  `;
}

export const adminSmartUploadMixin = {
  renderSmartRosterUploadModal(app) {
    if (typeof document === "undefined") return;
    const modal = document.getElementById("modal-smart-roster-upload");
    const body = document.getElementById("modal-smart-roster-upload-body");
    if (!modal || !body) return;
    const st = app.state.smartRosterUpload;
    if (!st) {
      modal.classList.add("hidden");
      body.innerHTML = "";
      return;
    }

    const result = st.result || { valid: false, errors: [] };
    const isMatch = st.mode === "match";
    const canApply = Boolean(result.valid) && !st.submitting;
    const hasExisting = (app.state.tournament?.flights?.length || 0) > 0;
    const disabledCls = canApply ? "" : " opacity-50 cursor-not-allowed";

    body.innerHTML = `
      ${renderSheetBar(st)}
      ${isMatch ? `<div class="rounded-xl bg-white border border-slate-200 px-3 py-2 text-[11px] font-bold text-slate-600">Giải Đối Kháng: tự nhận diện cột Đội A / Đội B, HDC A/B, Ngày, Số trận, Hố, Giờ Tee theo tiêu đề và giải nén ô gộp.</div>` : renderStrokeMapping(st, result)}
      ${renderMessages(result)}
      ${isMatch ? renderMatchSection(result) : renderStrokeStats(result) + renderStrokePreview(result)}
      <div class="space-y-1.5 pt-1">
        <button type="button" ${canApply ? "" : "disabled"} onclick="App.applySmartRosterImport('replace')" class="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-extrabold shadow-sm transition${disabledCls}">
          ${st.submitting ? "⏳ Đang nạp lên Server..." : "✅ Xác Nhận Nạp Lên Server (Thay Danh Sách Cũ)"}
        </button>
        ${
          !isMatch && hasExisting
            ? `<button type="button" ${canApply ? "" : "disabled"} onclick="App.applySmartRosterImport('append')" class="w-full py-2 rounded-xl bg-white hover:bg-emerald-100 border border-emerald-400 text-emerald-900 text-xs font-extrabold transition${disabledCls}">➕ Nối Thêm Vào Danh Sách Đang Có (Giữ Điểm Nhóm Cũ)</button>`
            : ""
        }
        <button type="button" onclick="App.closeSmartRosterUploadModal()" class="w-full py-1.5 text-xs font-bold text-slate-600 hover:text-slate-900">Hủy bỏ</button>
      </div>
    `;
    modal.classList.remove("hidden");
  }
};
