/**
 * ============================================================================
 * CADDIE UI — MATCH PLAY ENTRY
 * ============================================================================
 */

import { MatchPlayEngine } from "../../engines/match-play-engine.js";
import { DataService } from "../../services/data-service.js";
import { escapeHtml, escapeJsStr, isActiveInputInside } from "../../utils/dom.js";
import { setElText, setElHtml, toggleElHidden, getTeamShort } from "./status.js";
import { PocketGuard } from "./pocket-guard.js";

export const caddieMatchEntryMixin = {
  renderMatchPlayView(app) {
    const ev = app.state.evaluation;
    const { settings } = app.state.tournament;
    const match = ev.evaluatedMatches.find((m) => m.id === app.state.activeCaddieMatchId);
    if (!match) return;

    const shortA = getTeamShort(settings.teamAName, "Đội A");
    const shortB = getTeamShort(settings.teamBName, "Đội B");
    const s = match.stats;
    const course = s.courseData;
    const lockState = MatchPlayEngine.getMatchLockState(match, s, settings, DataService.nowServer());

    setElText("caddie-match-label", `${match.matchCode} • ${match.format} • ${course.name}`);
    setElText("caddie-team-a", `${shortA.toUpperCase()} (${s.totalHdcA})`);
    setElText("caddie-team-b", `${shortB.toUpperCase()} (${s.totalHdcB})`);

    setElHtml(
      "caddie-golfer-a",
      match.teamAPlayers
        .map((p) => `<div class="truncate">${escapeHtml(p.name)} <span class="text-orange-300 font-bold">(${escapeHtml(p.hdc)})</span></div>`)
        .join("")
    );
    setElHtml(
      "caddie-golfer-b",
      match.teamBPlayers
        .map((p) => `<div class="truncate"><span class="text-amber-300 font-bold">(${escapeHtml(p.hdc)})</span> ${escapeHtml(p.name)}</div>`)
        .join("")
    );

    const badge = document.getElementById("caddie-status-badge");
    if (badge) {
      badge.textContent = s.shortStatus;
      if (s.winner === "A" || (!s.isFinished && s.leader === "A")) {
        badge.className = "px-3 py-1 rounded-xl text-sm sm:text-base font-black tracking-tight badge-tiger shadow-sm whitespace-nowrap";
      } else if (s.winner === "B" || (!s.isFinished && s.leader === "B")) {
        badge.className = "px-3 py-1 rounded-xl text-sm sm:text-base font-black tracking-tight badge-lion shadow-sm whitespace-nowrap";
      } else if (s.state !== "upcoming") {
        badge.className = "px-3 py-1 rounded-xl text-sm sm:text-base font-black tracking-tight bg-amber-400 text-amber-950 shadow-sm whitespace-nowrap";
      } else {
        badge.className = "px-3 py-1 rounded-xl text-sm sm:text-base font-black tracking-tight bg-white/15 text-white whitespace-nowrap";
      }
    }

    setElText(
      "caddie-thru-text",
      s.isFinished
        ? `Kết thúc (${s.played}/18 hố)`
        : s.played > 0
          ? `${s.thruLabel} • Còn ${s.remaining} hố`
          : "Chưa nhập hố nào"
    );

    const upLabel = MatchPlayEngine.getStartingUpLabel(s.startingUp, shortA, shortB);
    const upPillClass =
      s.startingUp > 0
        ? "bg-orange-500/25 text-orange-200 border border-orange-400/40"
        : s.startingUp < 0
          ? "bg-blue-800/60 text-amber-200 border border-amber-400/40"
          : "bg-white/10 text-slate-300 border border-white/15";

    const startHoleOptions = course.holeNumbers
      .map((hNum) => `<option value="${hNum}" ${hNum === s.startHole ? "selected" : ""}>Hố ${hNum}</option>`)
      .join("");

    if (!isActiveInputInside("caddie-handicap-bar")) {
      setElHtml(
        "caddie-handicap-bar",
        `
        <label class="inline-flex items-center gap-1.5 text-slate-100 text-xs font-bold shrink-0">
          <span>🚩 Xuất phát:</span>
          <select ${lockState.isLocked ? "disabled" : ""} onchange="App.changeCaddieStartHole(this.value)" class="px-2 py-1 rounded-lg bg-white text-slate-950 border border-amber-300 text-base sm:text-xs font-black outline-none disabled:opacity-50">
            ${startHoleOptions}
          </select>
        </label>
        <span class="px-2.5 py-1 rounded-full text-xs font-extrabold ${upPillClass} truncate">Chấp: ${escapeHtml(upLabel)}</span>
      `
      );
    }

    let stripHTML = "";
    s.order.forEach((h, idx) => {
      const res = s.holes[String(h)];
      const isNext = s.nextHole === h;
      let cls = "bg-white/15 text-white border border-white/25";
      if (res === "TIGER") cls = "bg-team-a text-white border border-orange-300";
      else if (res === "LION") cls = "bg-team-b text-amber-200 border border-amber-400";
      else if (res === "TIED") cls = "bg-amber-400 text-slate-950 border border-amber-200";
      else if (isNext) cls = "bg-orange-500/45 text-white border-2 border-orange-300 ring-1 ring-orange-200";
      else if (s.isFinished) cls = "bg-white/5 text-white/40 border border-white/10";

      stripHTML += `
        <button type="button" onclick="App.jumpToCaddieHole(${h})" title="Lượt ${idx + 1}: Hố ${h}" class="hole-pill relative min-h-[40px] rounded-lg text-xs sm:text-sm font-black tabular-nums flex items-center justify-center touch-manipulation ${cls}">
          ${h}${idx === 0 ? `<span class="absolute top-0.5 right-0.5 w-2 h-2 rounded-full bg-emerald-400 ring-1 ring-slate-900"></span>` : ""}
        </button>
      `;
    });
    setElHtml("caddie-mini-strip", stripHTML);

    this._renderLockBanner(app, match.id, `Trận ${match.matchCode}`, lockState);
    app.syncCaddieCountdownTimer(match, s, settings);

    PocketGuard.setDisabledForFinished(Boolean(s.isFinished));
    toggleElHidden("btn-caddie-pocket-lock", Boolean(s.isFinished));

    if (s.isFinished) {
      toggleElHidden("caddie-finished-banner", false);
      toggleElHidden("caddie-dormie-banner", true);
      toggleElHidden("btn-jump-next-hole", true);
      setElText("caddie-finished-title", `Trận đấu kết thúc: ${s.fullStatus}`);
      setElHtml(
        "caddie-finished-desc",
        s.isEarlyFinish
          ? `Tỷ số chốt sớm <strong>${escapeHtml(s.shortStatus)}</strong> tại hố thứ ${s.played} (đã tính ${escapeHtml(upLabel)}). ${lockState.isLocked ? "Bảng điểm đã bị khóa an toàn." : "Các hố chưa đánh đã tự động khóa."}`
          : `Đã hoàn thành đủ 18 hố với kết quả <strong>${escapeHtml(s.fullStatus)}</strong>.`
      );
    } else {
      toggleElHidden("caddie-finished-banner", true);
      toggleElHidden("btn-jump-next-hole", !s.nextHole);
      if (s.isDormie) {
        toggleElHidden("caddie-dormie-banner", false);
        const leadTeam = s.leader === "A" ? settings.teamAName : settings.teamBName;
        setElText(
          "caddie-dormie-text",
          `${leadTeam} đang dẫn ${s.lead} Up khi chỉ còn ${s.remaining} hố (chỉ cần hòa thêm 1 hố là thắng trận).`
        );
      } else {
        toggleElHidden("caddie-dormie-banner", true);
      }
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
        ? "caddie-filter-btn min-h-[44px] flex-1 sm:flex-none px-3 py-2 rounded-lg text-xs sm:text-sm font-black transition bg-white text-slate-950 shadow-sm touch-manipulation"
        : "caddie-filter-btn min-h-[44px] flex-1 sm:flex-none px-3 py-2 rounded-lg text-xs sm:text-sm font-bold transition text-slate-700 hover:text-slate-950 touch-manipulation";
    });

    let holesToShow = s.order;
    if (app.state.caddieHoleFilter === "front") holesToShow = s.order.slice(0, 9);
    else if (app.state.caddieHoleFilter === "back") holesToShow = s.order.slice(9, 18);

    const safeMatchId = escapeJsStr(match.id);
    setElHtml(
      "caddie-holes-list",
      holesToShow
        .map((h) => {
          const playIdx = s.order.indexOf(h);
          const hMeta = course.holeMap.get(h);
          const val = s.holes[String(h)] || "";
          const isNext = s.nextHole === h && !lockState.isLocked;
          const isMatchHardLocked = lockState.isLocked;
          const isEarlyFinishLocked = !isMatchHardLocked && s.isFinished && !val;
          const isSoftUnlocked = !isMatchHardLocked && Boolean(val) && Boolean(app.isCaddieHoleSoftUnlocked?.(match.id, h));
          const isSoftLocked = !isMatchHardLocked && Boolean(val) && !isSoftUnlocked;
          const isLocked = isMatchHardLocked || isEarlyFinishLocked;
          const isControlsDisabled = isLocked || isSoftLocked;
          const canClearHole = Boolean(val) && !isMatchHardLocked && !isSoftLocked;
          const run = s.runningByHole[h];

          let cardClass = "bg-white border-slate-200";
          if (isSoftUnlocked) cardClass = "bg-white border-2 hole-card-editing";
          else if (isNext) cardClass = "bg-white border-2 hole-card-active";
          else if (isLocked) cardClass = "border-slate-200 hole-card-locked";
          else if (isSoftLocked) cardClass = "bg-slate-50/75 border-slate-200";

          let holeStatusLabel = `<span class="text-xs font-bold text-slate-600">Chưa đánh</span>`;
          if (isMatchHardLocked && !val) {
            holeStatusLabel = `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-900 text-amber-200 text-xs font-extrabold">🔒 BTC đã khóa</span>`;
          } else if (isEarlyFinishLocked) {
            holeStatusLabel = `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-200 text-slate-800 text-xs font-extrabold">🔒 Đã khóa</span>`;
          } else if (val) {
            let runText = "";
            if (run > 0) runText = ` • ${shortA} ${MatchPlayEngine.formatUp(run)} Up`;
            else if (run < 0) runText = ` • ${shortB} ${MatchPlayEngine.formatUp(Math.abs(run))} Up`;
            else if (run === 0) runText = " • TIED";

            let resultBadge = "";
            if (val === "TIGER") {
              resultBadge = `<span class="inline-flex items-center px-2.5 py-1 rounded-full bg-orange-100 text-orange-950 border border-orange-300 text-xs font-black">${escapeHtml(shortA)} thắng${escapeHtml(runText)}</span>`;
            } else if (val === "LION") {
              resultBadge = `<span class="inline-flex items-center px-2.5 py-1 rounded-full bg-blue-100 text-blue-950 border border-blue-300 text-xs font-black">${escapeHtml(shortB)} thắng${escapeHtml(runText)}</span>`;
            } else {
              resultBadge = `<span class="inline-flex items-center px-2.5 py-1 rounded-full bg-amber-100 text-amber-950 border border-amber-400 text-xs font-black">Hòa (TIED)${escapeHtml(runText)}</span>`;
            }

            let lockActionHtml = "";
            if (isMatchHardLocked) {
              lockActionHtml = `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-900 text-amber-200 text-xs font-extrabold">🔒 BTC đã khóa</span>`;
            } else if (isSoftLocked) {
              lockActionHtml = `
                <button type="button" onclick="App.toggleCaddieHoleSoftLock('${safeMatchId}', ${h})"
                  class="min-h-[44px] inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white hover:bg-slate-100 active:scale-95 text-slate-950 border-2 border-slate-400 shadow-xs text-xs font-black transition touch-manipulation">
                  <span>🔒</span><span>Mở sửa</span>
                </button>
              `;
            } else if (isSoftUnlocked) {
              lockActionHtml = `
                <button type="button" onclick="App.toggleCaddieHoleSoftLock('${safeMatchId}', ${h})"
                  class="min-h-[44px] inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-amber-100 hover:bg-amber-200 active:scale-95 text-amber-950 border-2 border-amber-500 shadow-xs text-xs font-black transition touch-manipulation">
                  <span>🔓</span><span>Khóa lại</span>
                </button>
              `;
            }

            holeStatusLabel = `<div class="flex items-center justify-end gap-1.5 flex-wrap">${resultBadge}${lockActionHtml}</div>`;
          } else if (isNext) {
            holeStatusLabel = `<span class="inline-flex items-center px-2.5 py-1 rounded-full bg-orange-100 text-orange-950 border border-orange-300 text-xs font-black">Hố tiếp theo</span>`;
          }

          const btnAClass =
            val === "TIGER"
              ? "badge-tiger shadow-md ring-2 ring-offset-1 ring-orange-400/60"
              : "bg-white text-slate-950 border-2 border-slate-300 hover:border-orange-500";
          const btnTiedClass =
            val === "TIED"
              ? "bg-amber-400 text-slate-950 border-2 border-amber-600 shadow-md ring-2 ring-offset-1 ring-amber-400/40"
              : "bg-white text-slate-950 border-2 border-slate-300 hover:border-amber-500";
          const btnBClass =
            val === "LION"
              ? "badge-lion shadow-md ring-2 ring-offset-1 ring-blue-800/50"
              : "bg-white text-slate-950 border-2 border-slate-300 hover:border-blue-800";
          const btnClearClass = val
            ? "bg-rose-50 hover:bg-rose-100 text-rose-900 border-2 border-rose-300"
            : "bg-slate-50 text-slate-400 border-2 border-slate-200";

          const holeBadgeCls = isSoftUnlocked
            ? "bg-amber-500 text-slate-950"
            : isNext
              ? "bg-orange-600 text-white"
              : val
                ? "bg-slate-900 text-white"
                : "bg-slate-200 text-slate-900";

          return `
            <div id="caddie-hole-${h}" class="rounded-2xl border-2 p-3 shadow-sm transition ${cardClass}">
              <div class="flex items-center justify-between gap-2 mb-2.5 opacity-100">
                <div class="flex items-center gap-2.5 min-w-0">
                  <span class="w-9 h-9 rounded-xl ${holeBadgeCls} flex items-center justify-center font-black text-base tabular-nums shrink-0">
                    ${h}
                  </span>
                  <div class="min-w-0">
                    <div class="flex items-center gap-1.5 flex-wrap">
                      <span class="text-base font-black text-slate-950 leading-tight">Hố ${h} • Par ${hMeta?.par || 4}</span>
                      ${playIdx === 0 ? `<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-950 border border-emerald-300 text-xs font-black uppercase">🚩 XP</span>` : ""}
                      ${hMeta?.par === 3 ? `<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-950 border border-amber-300 text-xs font-black uppercase">🎯 NTP</span>` : ""}
                      ${isSoftUnlocked ? `<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-950 border border-amber-400 text-xs font-black">✎ Đang sửa</span>` : ""}
                    </div>
                    <div class="text-xs text-slate-700 font-bold leading-tight mt-0.5">Lượt ${playIdx + 1}/18 • ${escapeHtml(hMeta?.nineName || "")}</div>
                  </div>
                </div>
                <div class="text-right min-w-0 shrink-0 opacity-100">${holeStatusLabel}</div>
              </div>

              <div class="caddie-btn-grid grid gap-2 ${isSoftLocked ? "hole-body-soft-locked opacity-[0.65] grayscale-[20%] pointer-events-none select-none" : ""}">
                <button type="button" ${isControlsDisabled ? "disabled" : ""} onclick="App.scoreHole(${h}, 'A')" class="caddie-btn rounded-2xl px-1.5 py-2 flex flex-col items-center justify-center text-center leading-tight ${btnAClass}">
                  <span class="text-sm sm:text-base font-black tracking-tight uppercase truncate max-w-full ${val === "TIGER" ? "text-white" : "text-orange-800"}">${escapeHtml(shortA)}</span>
                  <span class="text-xs font-extrabold mt-0.5">THẮNG</span>
                </button>

                <button type="button" ${isControlsDisabled ? "disabled" : ""} onclick="App.scoreHole(${h}, 'TIED')" class="caddie-btn rounded-2xl px-1.5 py-2 flex flex-col items-center justify-center text-center leading-tight ${btnTiedClass}">
                  <span class="text-sm sm:text-base font-black">HÒA</span>
                  <span class="text-xs font-extrabold opacity-90 mt-0.5">TIED</span>
                </button>

                <button type="button" ${isControlsDisabled ? "disabled" : ""} onclick="App.scoreHole(${h}, 'B')" class="caddie-btn rounded-2xl px-1.5 py-2 flex flex-col items-center justify-center text-center leading-tight ${btnBClass}">
                  <span class="text-sm sm:text-base font-black tracking-tight uppercase truncate max-w-full ${val === "LION" ? "text-amber-200" : "text-blue-950"}">${escapeHtml(shortB)}</span>
                  <span class="text-xs font-extrabold mt-0.5">THẮNG</span>
                </button>

                <button type="button" ${!canClearHole ? "disabled" : ""} onclick="App.confirmClearMatchHole(${h})" title="Xóa điểm hố ${h}" class="caddie-btn rounded-2xl px-1.5 py-2 flex flex-col items-center justify-center leading-tight ${btnClearClass}">
                  <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.6">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                  <span class="text-xs font-black mt-0.5 leading-none">Xóa</span>
                </button>
              </div>
              ${
                !isMatchHardLocked && isSoftUnlocked
                  ? `
                    <div class="mt-2.5">
                      <button type="button" onclick="App.saveAndLockCaddieHole('${safeMatchId}', ${h})"
                        class="min-h-[48px] w-full py-2.5 px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-sm font-black shadow-sm transition active:scale-[0.99] touch-manipulation">
                        🔒 Lưu &amp; Khóa Hố ${h}
                      </button>
                    </div>
                  `
                  : ""
              }
            </div>
          `;
        })
        .join("")
    );
  }
};
