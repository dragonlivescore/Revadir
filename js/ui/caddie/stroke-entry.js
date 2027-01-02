/**
 * ============================================================================
 * CADDIE UI — STROKE PLAY FLIGHT ENTRY
 * ============================================================================
 */

import { StrokePlayEngine } from "../../engines/stroke-play-engine.js";
import { DataService } from "../../services/data-service.js";
import { escapeHtml, escapeJsStr, isActiveInputInside } from "../../utils/dom.js";
import { setElText, setElHtml, toggleElHidden, describeStrokeVsPar } from "./status.js";
import { PocketGuard } from "./pocket-guard.js";

export const caddieStrokeEntryMixin = {
  renderStrokeFlightView(app) {
    const ev = app.state.evaluation;
    const { settings } = app.state.tournament;
    const flight = ev.evaluatedFlights.find((f) => f.id === app.state.activeCaddieFlightId);
    if (!flight) return;

    const s = flight.stats;
    const course = s.courseData;
    const lockState = StrokePlayEngine.getFlightLockState(flight, s, settings, DataService.nowServer());
    const fmtType = settings.formatType || "stroke_net";

    setElText("caddie-match-label", `${flight.flightName} • ${course.name}`);

    const startHoleOptions = course.holeNumbers
      .map((hNum) => `<option value="${hNum}" ${hNum === s.startHole ? "selected" : ""}>Hố ${hNum}</option>`)
      .join("");

    let stripHTML = "";
    s.order.forEach((h, idx) => {
      const allDone = s.fullyScoredSet.has(h);
      const someDone = s.unionPlayedSet.has(h);
      const isNext = s.nextHole === h;

      let cls = "bg-white/10 text-white/70 border border-white/10";
      if (allDone) cls = "bg-emerald-500 text-white border border-emerald-300/60";
      else if (someDone) cls = "bg-amber-400 text-slate-950 border border-amber-300";
      else if (isNext) cls = "bg-orange-500/35 text-orange-200 border border-orange-400 ring-1 ring-orange-300";

      stripHTML += `
        <button type="button" onclick="App.jumpToCaddieHole(${h})" title="Lượt ${idx + 1}: Hố ${h}" class="hole-pill relative h-6 rounded-md text-[10px] font-extrabold tabular-nums flex items-center justify-center ${cls}">
          ${h}${idx === 0 ? `<span class="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-emerald-400 ring-1 ring-slate-900"></span>` : ""}
        </button>
      `;
    });

    const playersMiniSummary = flight.players
      .map((p) => {
        const subText =
          p.played === 0
            ? "-"
            : fmtType === "stroke_stableford"
              ? `${p.stablefordTotal}đ`
              : `${p.rawGrossTotal} (${p.grossToParText})`;
        return `
          <div class="flex items-center justify-between gap-1.5 px-2 py-0.5 rounded-lg bg-white/5 border border-white/10 text-[11px]">
            <span class="font-bold text-white truncate">${escapeHtml(p.name)} <span class="text-slate-400 font-normal">(${escapeHtml(p.inputHdc)})</span></span>
            <span class="font-black text-amber-300 tabular-nums shrink-0">${escapeHtml(subText)}</span>
          </div>
        `;
      })
      .join("");

    if (!isActiveInputInside("caddie-header-stroke-box")) {
      setElHtml(
        "caddie-header-stroke-box",
        `
          <div class="grid grid-cols-2 gap-1">
            ${playersMiniSummary}
          </div>
          <div class="mt-1.5 pt-1.5 border-t border-white/10 flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
            <label class="inline-flex items-center gap-1 text-slate-200 font-bold">
              <span>⛳ ${escapeHtml(course.name)} • 🚩 XP:</span>
              <select ${lockState.isLocked ? "disabled" : ""} onchange="App.changeCaddieStartHole(this.value)" class="px-1.5 py-0.5 rounded-md bg-white text-slate-900 border border-amber-300 text-base sm:text-[11px] font-black outline-none disabled:opacity-50">
                ${startHoleOptions}
              </select>
            </label>
            <span class="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-200 border border-emerald-400/30 font-extrabold text-[10px]">
              ${escapeHtml(s.thruLabel)} • ${flight.players.length} Golfer
            </span>
          </div>
          <div class="grid grid-cols-9 gap-1 mt-1.5 pt-1.5 border-t border-white/10">
            ${stripHTML}
          </div>
        `
      );
    }

    this._renderLockBanner(app, flight.id, flight.flightName, lockState);
    app.syncCaddieCountdownTimer(flight, s, settings);

    toggleElHidden("caddie-dormie-banner", true);
    PocketGuard.setDisabledForFinished(Boolean(s.isFinished));
    toggleElHidden("btn-caddie-pocket-lock", Boolean(s.isFinished));
    if (s.isFinished) {
      toggleElHidden("caddie-finished-banner", false);
      toggleElHidden("btn-jump-next-hole", true);
      setElText("caddie-finished-title", `Đã nhập đủ 18 hố cho ${flight.flightName}!`);
      setElHtml(
        "caddie-finished-desc",
        lockState.isLocked
          ? `Bảng điểm của Flight đã được khóa an toàn để bảo vệ kết quả.`
          : `Vui lòng đối chiếu lại tổng gậy Gross của cả ${flight.players.length} golfer với thẻ điểm giấy trước khi hệ thống tự động khóa.`
      );
    } else {
      toggleElHidden("caddie-finished-banner", true);
      toggleElHidden("btn-jump-next-hole", !s.nextHole);
    }

    const isDefaultStart = s.startHole === course.defaultStartHole;
    document.querySelectorAll(".caddie-filter-btn").forEach((btn) => {
      const cf = btn.dataset.cfilter;
      const active = cf === app.state.caddieHoleFilter;
      if (cf === "all") btn.textContent = `Tất cả 18 hố`;
      else if (cf === "front") {
        btn.textContent = isDefaultStart
          ? `${course.frontNine.shortLabel} (${course.frontNine.rangeText})`
          : `9 Hố đầu (${s.order[0]}→${s.order[8]})`;
      } else if (cf === "back") {
        btn.textContent = isDefaultStart
          ? `${course.backNine.shortLabel} (${course.backNine.rangeText})`
          : `9 Hố sau (${s.order[9]}→${s.order[17]})`;
      }

      btn.className = active
        ? "caddie-filter-btn flex-1 sm:flex-none px-3 py-2 rounded-lg text-xs sm:text-sm font-extrabold transition bg-white text-slate-900 shadow-sm"
        : "caddie-filter-btn flex-1 sm:flex-none px-3 py-2 rounded-lg text-xs sm:text-sm font-bold transition text-slate-600 hover:text-slate-900";
    });

    let holesToShow = s.order;
    if (app.state.caddieHoleFilter === "front") holesToShow = s.order.slice(0, 9);
    else if (app.state.caddieHoleFilter === "back") holesToShow = s.order.slice(9, 18);

    setElHtml(
      "caddie-holes-list",
      holesToShow
        .map((hNum) => this._buildStrokeHoleCardHTML(app, flight, hNum, course, lockState, settings))
        .join("")
    );
  },

  _buildStrokeHoleCardHTML(app, flight, hNum, course, lockState, settings) {
    const s = flight.stats;
    const playIdx = s.order.indexOf(hNum);
    const hMeta = course.holeMap.get(hNum);
    const par = hMeta.par;
    const si = hMeta.strokeIndex;
    const isNext = s.nextHole === hNum && !lockState.isLocked;
    const isHardLocked = lockState.isLocked;
    const fmtType = settings.formatType || "stroke_net";
    const safeFlightId = escapeJsStr(flight.id);

    const pendingHoleDraft = app.getPendingFlightHoleDraft(flight.id, hNum);
    const hasPendingSave = Boolean(pendingHoleDraft && Object.keys(pendingHoleDraft).length > 0);
    const activePlayers = (flight.players || []).filter((p) => !p.excluded);
    const targetPlayers = activePlayers.length > 0 ? activePlayers : flight.players || [];
    const totalPlayers = targetPlayers.length;

    let scoredPlayersCount = 0;
    let savedPlayersCount = 0;
    targetPlayers.forEach((p) => {
      const savedVal = p.holeDetails[hNum]?.rawGross ?? null;
      if (savedVal !== null && savedVal >= 1) savedPlayersCount++;
      const curVal =
        pendingHoleDraft && Object.prototype.hasOwnProperty.call(pendingHoleDraft, p.id)
          ? pendingHoleDraft[p.id]
          : savedVal;
      if (curVal !== null && curVal >= 1) scoredPlayersCount++;
    });

    const allFilled = totalPlayers > 0 && scoredPlayersCount === totalPlayers;
    const isSavedComplete = totalPlayers > 0 && savedPlayersCount === totalPlayers && !hasPendingSave;
    const isSoftUnlocked = !isHardLocked && Boolean(app.isCaddieHoleSoftUnlocked?.(flight.id, hNum));
    const isSoftLocked = !isHardLocked && isSavedComplete && !isSoftUnlocked;
    const isControlsDisabled = isHardLocked || isSoftLocked;

    const playerRowsHTML = flight.players
      .map((p) => {
        const safePid = escapeJsStr(p.id);
        const savedVal = p.holeDetails[hNum]?.rawGross ?? null;
        const curVal =
          pendingHoleDraft && Object.prototype.hasOwnProperty.call(pendingHoleDraft, p.id)
            ? pendingHoleDraft[p.id]
            : savedVal;

        const strokesRecv = p.holeDetails[hNum]?.strokesReceived ?? 0;
        const capInfo =
          curVal && fmtType !== "stroke_stableford"
            ? StrokePlayEngine.applyMaxScoreCap(curVal, par, strokesRecv, settings.maxScoreCap)
            : null;

        const badgeInfo = describeStrokeVsPar(curVal, par);

        const quickPresets = [
          { label: "Birdie", sub: "-1", val: Math.max(1, par - 1), activeCls: "bg-rose-600 text-white border-rose-700 shadow-sm", idleCls: "bg-rose-50/70 text-rose-800 border-rose-200 hover:border-rose-400" },
          { label: "Par", sub: "0", val: par, activeCls: "bg-emerald-600 text-white border-emerald-700 shadow-sm", idleCls: "bg-emerald-50/70 text-emerald-900 border-emerald-200 hover:border-emerald-500" },
          { label: "Bogey", sub: "+1", val: par + 1, activeCls: "bg-sky-600 text-white border-sky-700 shadow-sm", idleCls: "bg-sky-50/70 text-sky-900 border-sky-200 hover:border-sky-500" },
          { label: "Double", sub: "+2", val: par + 2, activeCls: "bg-slate-800 text-white border-slate-900 shadow-sm", idleCls: "bg-slate-100 text-slate-800 border-slate-300 hover:border-slate-500" },
          { label: "+3", sub: "+3", val: par + 3, activeCls: "bg-purple-700 text-white border-purple-800 shadow-sm", idleCls: "bg-purple-50/70 text-purple-900 border-purple-200 hover:border-purple-400" }
        ];

        const quickBtnsHtml = quickPresets
          .map((q) => {
            const isSelected = curVal === q.val;
            return `
              <button type="button" ${isControlsDisabled ? "disabled" : ""} onclick="App.setGolferHoleStroke('${safeFlightId}', ${hNum}, '${safePid}', ${q.val})"
                class="caddie-stroke-quick rounded-lg border py-1 px-0.5 flex flex-col items-center justify-center leading-none transition active:scale-95 disabled:opacity-40 ${
                  isSelected ? q.activeCls : q.idleCls
                }">
                <span class="text-[9px] sm:text-[10px] font-extrabold tracking-tight">${q.label} ${q.sub}</span>
                <span class="text-xs sm:text-sm font-black tabular-nums mt-0.5">${q.val}</span>
              </button>
            `;
          })
          .join("");

        const decTarget = curVal ? Math.max(1, curVal - 1) : Math.max(1, par - 1);
        const incTarget = curVal ? Math.min(25, curVal + 1) : par + 1;

        return `
          <div class="rounded-xl bg-slate-50/90 border border-slate-200/90 px-2 py-1.5 space-y-1.5">
            <div class="flex items-center justify-between gap-1.5">
              <div class="min-w-0">
                <div class="flex items-center gap-1 flex-wrap">
                  <span class="text-xs sm:text-sm font-black text-slate-900 truncate">${escapeHtml(p.name)}</span>
                  <span class="px-1.5 py-0.2 rounded bg-slate-200 text-slate-700 text-[10px] font-extrabold tabular-nums">HDC ${escapeHtml(p.inputHdc)}</span>
                  ${
                    strokesRecv > 0
                      ? `<span class="px-1 py-0.2 rounded bg-emerald-100 text-emerald-800 text-[9px] font-extrabold" title="Được chấp ${strokesRecv} gậy tại hố SI ${si}">+${strokesRecv}</span>`
                      : ""
                  }
                </div>
              </div>
              <div class="flex items-center gap-1 shrink-0">
                ${
                  capInfo && capInfo.isCapped
                    ? `<span class="px-1 py-0.2 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[9px] font-extrabold">Trần ${capInfo.adjustedGross}</span>`
                    : ""
                }
                <span class="px-2 py-0.5 rounded-md text-[10px] font-black tabular-nums ${badgeInfo.cls}">${escapeHtml(badgeInfo.text)}</span>
              </div>
            </div>

            <div class="grid grid-cols-5 gap-1">
              ${quickBtnsHtml}
            </div>

            <div class="flex items-center justify-between gap-2">
              <div class="inline-flex items-center rounded-lg border border-slate-300 bg-white overflow-hidden shadow-xs">
                <button type="button" ${isControlsDisabled ? "disabled" : ""} onclick="App.setGolferHoleStroke('${safeFlightId}', ${hNum}, '${safePid}', ${decTarget})"
                  class="w-9 h-7 flex items-center justify-center text-base font-black text-slate-700 hover:bg-slate-100 active:bg-slate-200 disabled:opacity-40">−</button>
                <span class="px-2.5 min-w-[2.8rem] text-center text-xs font-black tabular-nums text-slate-900 border-x border-slate-200">
                  ${curVal ? `${curVal} gậy` : "—"}
                </span>
                <button type="button" ${isControlsDisabled ? "disabled" : ""} onclick="App.setGolferHoleStroke('${safeFlightId}', ${hNum}, '${safePid}', ${incTarget})"
                  class="w-9 h-7 flex items-center justify-center text-base font-black text-slate-700 hover:bg-slate-100 active:bg-slate-200 disabled:opacity-40">+</button>
              </div>

              <button type="button" ${isControlsDisabled || !curVal ? "disabled" : ""} onclick="App.setGolferHoleStroke('${safeFlightId}', ${hNum}, '${safePid}', null)"
                class="px-2.5 h-7 rounded-lg border border-slate-200 bg-white hover:bg-rose-50 hover:text-rose-700 hover:border-rose-300 text-slate-600 text-[11px] font-extrabold transition disabled:opacity-35">
                ✕ Xóa
              </button>
            </div>
          </div>
        `;
      })
      .join("");

    let statusPill = `<span class="text-[11px] font-semibold text-slate-400">Chưa nhập (0/${totalPlayers})</span>`;
    if (isHardLocked) {
      statusPill = `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-800 text-amber-200 text-[11px] font-extrabold">🔒 BTC đã khóa</span>`;
    } else if (isSoftLocked) {
      statusPill = `
        <button type="button" onclick="App.toggleCaddieHoleSoftLock('${safeFlightId}', ${hNum})"
          class="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white hover:bg-slate-100 active:scale-95 text-slate-800 border border-slate-300 shadow-xs text-[11px] font-extrabold transition">
          <span>🔒</span><span>Mở sửa</span>
        </button>
      `;
    } else if (isSoftUnlocked) {
      statusPill = `
        <button type="button" onclick="App.toggleCaddieHoleSoftLock('${safeFlightId}', ${hNum})"
          class="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-amber-100 hover:bg-amber-200 active:scale-95 text-amber-950 border border-amber-400 shadow-xs text-[11px] font-extrabold transition">
          <span>🔓</span><span>Khóa lại</span>
        </button>
      `;
    } else if (allFilled) {
      statusPill = `<span class="inline-flex items-center px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-extrabold">✓ Đủ ${scoredPlayersCount}/${totalPlayers}</span>`;
    } else if (scoredPlayersCount > 0) {
      statusPill = `<span class="inline-flex items-center px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[11px] font-extrabold">Đã nhập ${scoredPlayersCount}/${totalPlayers}</span>`;
    } else if (isNext) {
      statusPill = `<span class="inline-flex items-center px-2 py-0.5 rounded-full bg-orange-100 text-orange-800 text-[11px] font-extrabold">Hố tiếp theo</span>`;
    }

    let cardClass = "bg-white border-slate-200";
    if (isHardLocked) cardClass = "bg-slate-50 border-slate-200 opacity-90";
    else if (isSoftUnlocked) cardClass = "bg-white border-2 hole-card-editing";
    else if (isNext) cardClass = "bg-white border-2 hole-card-active";
    else if (isSoftLocked) cardClass = "bg-slate-50/75 border-slate-200";

    const holeBadgeCls = isSoftUnlocked
      ? "bg-amber-500 text-slate-950"
      : isNext
        ? "bg-orange-600 text-white"
        : allFilled
          ? "bg-emerald-600 text-white"
          : "bg-slate-900 text-white";

    let footerActionHtml = "";
    if (!isHardLocked && isSoftUnlocked) {
      footerActionHtml = `
        <div class="pt-0.5">
          <button type="button" onclick="App.saveAndLockCaddieHole('${safeFlightId}', ${hNum})"
            class="w-full py-2 px-3 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-black shadow-sm transition active:scale-[0.99]">
            🔒 Lưu &amp; Khóa Hố ${hNum}
          </button>
        </div>
      `;
    } else if (!isHardLocked && !isSoftLocked && (hasPendingSave || allFilled)) {
      footerActionHtml = `
        <div class="pt-0.5">
          <button type="button" onclick="App.commitFlightHoleAndAdvance('${safeFlightId}', ${hNum})"
            class="w-full py-2 px-3 rounded-xl ${
              hasPendingSave
                ? "bg-orange-600 hover:bg-orange-700 text-white"
                : "bg-emerald-600 hover:bg-emerald-700 text-white"
            } text-xs font-extrabold shadow-sm transition active:scale-[0.99]">
            ${hasPendingSave ? `💾 Lưu Ngay Hố ${hNum} Lên Server` : `✓ Đã Lưu Hố ${hNum} • Tới Hố Tiếp Theo →`}
          </button>
        </div>
      `;
    }

    return `
      <div id="caddie-hole-${hNum}" class="rounded-2xl border p-2.5 sm:p-3 shadow-sm transition space-y-2 ${cardClass}">
        <div class="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-100 opacity-100">
          <div class="flex items-center gap-2 min-w-0">
            <span class="w-8 h-8 rounded-lg ${holeBadgeCls} flex items-center justify-center font-black text-sm tabular-nums shrink-0">
              ${hNum}
            </span>
            <div class="min-w-0">
              <div class="flex items-center gap-1 flex-wrap">
                <span class="text-xs sm:text-sm font-black text-slate-900">Hố ${hNum} • Par ${par}</span>
                ${playIdx === 0 ? `<span class="px-1 py-0.2 rounded bg-emerald-100 text-emerald-800 text-[9px] font-black uppercase">🚩 XP</span>` : ""}
                ${par === 3 ? `<span class="px-1 py-0.2 rounded bg-amber-100 text-amber-900 text-[9px] font-black uppercase">🎯 Par 3</span>` : ""}
                ${isSoftLocked ? `<span class="px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800 text-[9px] font-black">✓ Đã lưu</span>` : ""}
                ${isSoftUnlocked ? `<span class="px-1.5 py-0.2 rounded bg-amber-100 text-amber-900 text-[9px] font-black">✎ Đang sửa</span>` : ""}
              </div>
              <div class="text-[10px] text-slate-400 font-medium leading-tight">Lượt ${playIdx + 1}/18 • ${escapeHtml(hMeta.nineName)}</div>
            </div>
          </div>
          <div class="text-right shrink-0 opacity-100">${statusPill}</div>
        </div>

        <div class="space-y-1.5 ${isSoftLocked ? "hole-body-soft-locked opacity-[0.55] grayscale-[25%] pointer-events-none select-none" : ""}">
          ${playerRowsHTML}
        </div>

        ${footerActionHtml}
      </div>
    `;
  }
};
