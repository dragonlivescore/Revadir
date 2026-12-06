/**
 * ============================================================================
 * CADDIE UI — STATUS, LOCK BANNER & DOM HELPERS
 * ============================================================================
 */

import { escapeHtml, escapeJsStr } from "../../utils/dom.js";

export function setElText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text == null ? "" : String(text);
}

export function setElHtml(id, html) {
  const el = document.getElementById(id);
  if (el) el.innerHTML = html == null ? "" : String(html);
}

export function toggleElHidden(id, hide) {
  const el = document.getElementById(id);
  if (el) el.classList.toggle("hidden", Boolean(hide));
}

export function getTeamShort(teamName, fallback) {
  const clean = String(teamName || "").trim();
  if (!clean) return fallback;
  const upper = clean.toUpperCase();
  if (upper.includes("TIGER")) return "Tiger";
  if (upper.includes("LION")) return "Lion";
  return clean.length > 14 ? clean.split(/\s+/).slice(-2).join(" ") : clean;
}

export function formatCountdownMMSS(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function describeStrokeVsPar(strokes, par) {
  if (!strokes || strokes <= 0) return { text: "Chưa nhập", cls: "bg-slate-100 text-slate-400" };
  const diff = strokes - par;
  if (diff <= -2) return { text: `${strokes} • Eagle (${diff})`, cls: "bg-amber-400 text-slate-950" };
  if (diff === -1) return { text: `${strokes} • Birdie (-1)`, cls: "bg-rose-600 text-white" };
  if (diff === 0) return { text: `${strokes} • Par (0)`, cls: "bg-emerald-600 text-white" };
  if (diff === 1) return { text: `${strokes} • Bogey (+1)`, cls: "bg-sky-600 text-white" };
  if (diff === 2) return { text: `${strokes} • Double (+2)`, cls: "bg-slate-800 text-white" };
  return { text: `${strokes} • (+${diff})`, cls: "bg-purple-700 text-white" };
}

export const caddieStatusMixin = {
  _renderLockBanner(app, entityId, entityLabel, lockState) {
    const lockBanner = document.getElementById("caddie-lock-banner");
    if (!lockBanner) return;
    const safeId = escapeJsStr(entityId);

    if (lockState.isLocked) {
      lockBanner.classList.remove("hidden");
      lockBanner.innerHTML = `
        <div class="rounded-2xl bg-slate-900 text-white border-2 border-rose-500 p-4 shadow-md space-y-3">
          <div class="flex items-start gap-3">
            <div class="w-10 h-10 rounded-xl bg-rose-600 text-white flex items-center justify-center shrink-0 text-lg font-black">🔒</div>
            <div class="min-w-0">
              <h3 class="text-sm sm:text-base font-black text-rose-300 uppercase tracking-wide">Bảng Điểm Đã Khóa Sửa Điểm</h3>
              <p class="text-xs sm:text-sm text-slate-200 mt-0.5 leading-relaxed">
                <strong>${escapeHtml(lockState.label)}.</strong> Toàn bộ nút nhập/xóa điểm đã khóa an toàn. Liên hệ BTC nếu cần mở khóa chỉnh sửa.
              </p>
            </div>
          </div>
          <button type="button" onclick="App.requestAdminUnlockEntity('${safeId}')" class="w-full py-2.5 px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs sm:text-sm font-black shadow-sm transition active:scale-[0.99]">
            🔓 Mở Khóa Sửa Điểm (Quyền Admin)
          </button>
        </div>
      `;
    } else if (lockState.reason === "grace_period") {
      lockBanner.classList.remove("hidden");
      lockBanner.innerHTML = `
        <div class="rounded-2xl bg-amber-50 border-2 border-orange-400 p-4 shadow-sm space-y-2.5">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="px-2.5 py-1 rounded-lg bg-orange-600 text-white text-xs font-black tabular-nums" id="caddie-lock-countdown">${formatCountdownMMSS(lockState.remainingMs)}</span>
            <span class="text-xs sm:text-sm font-extrabold text-orange-950">Thời gian kiểm tra lại kết quả trước khi tự động khóa</span>
          </div>
          <p class="text-xs text-amber-950/90 leading-relaxed">
            Caddie hãy kiểm tra lại các hố vừa nhập cho <strong>${escapeHtml(entityLabel)}</strong>. Hết thời gian đếm ngược bảng điểm sẽ tự động khóa.
          </p>
          <button type="button" onclick="App.lockEntityFromCaddie('${safeId}')" class="w-full py-2 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-300 text-xs font-extrabold transition">
            🔒 Đã kiểm tra chính xác — Khóa Ngay
          </button>
        </div>
      `;
    } else if (lockState.reason === "admin_unlocked") {
      lockBanner.classList.remove("hidden");
      lockBanner.innerHTML = `
        <div class="rounded-2xl bg-emerald-50 border-2 border-emerald-500 p-3.5 flex flex-wrap items-center justify-between gap-2 shadow-sm">
          <div class="text-xs sm:text-sm font-extrabold text-emerald-950">
            🔓 Admin đã mở khóa để sửa sai sót. Bấm khóa lại sau khi sửa xong:
          </div>
          <button type="button" onclick="App.lockEntityFromCaddie('${safeId}')" class="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold transition shrink-0">
            🔒 Khóa Lại
          </button>
        </div>
      `;
    } else if (app.state.adminUnlocked) {
      lockBanner.classList.remove("hidden");
      lockBanner.innerHTML = `
        <div class="rounded-2xl bg-slate-100 border border-slate-300 px-3.5 py-2.5 flex items-center justify-between gap-2">
          <span class="text-xs font-bold text-slate-700">🛡️ Quyền Admin • Đang mở nhập điểm</span>
          <button type="button" onclick="App.lockEntityFromCaddie('${safeId}')" class="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold transition shrink-0">
            🔒 Khóa Ngay
          </button>
        </div>
      `;
    } else {
      lockBanner.classList.add("hidden");
      lockBanner.innerHTML = "";
    }
  }
};
