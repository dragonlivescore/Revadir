/**
 * Bảng Chọn Nhanh Đội Hình Giải Đồng Đội (12 VĐV / CLB) trên trang Admin.
 * Cho phép BTC đánh dấu 1 chạm [Không] [A] [B] [C], kiểm đếm trực tiếp từng bảng
 * và thay thế VĐV dự bị phút chót mà giữ nguyên 100% điểm các hố.
 */

import {
  isAutoSys36Hdc,
  normalizeSearchKey,
  normalizeTeamCompetitionConfig,
  normalizeTeamDivisionCode
} from "../../engines/stroke-play/config.js";
import { escapeHtml, escapeJsStr } from "../../utils/dom.js";
import { buildClubLogoMap, renderClubLogoImgHTML } from "../leaderboard/helpers.js";

function getDraftPlayerTeamDiv(app, player) {
  const draft = app.state.teamRosterDraft;
  if (draft && Object.prototype.hasOwnProperty.call(draft, player.id)) {
    return draft[player.id];
  }
  return normalizeTeamDivisionCode(player.teamDivision);
}

function countPendingDraftChanges(app, allPlayers) {
  const draft = app.state.teamRosterDraft;
  if (!draft || typeof draft !== "object") return 0;
  let changed = 0;
  allPlayers.forEach((p) => {
    if (!Object.prototype.hasOwnProperty.call(draft, p.id)) return;
    if (normalizeTeamDivisionCode(draft[p.id]) !== normalizeTeamDivisionCode(p.teamDivision)) {
      changed++;
    }
  });
  return changed;
}

export const adminTeamRosterMixin = {
  renderAdminTeamRosterCard(app, options = {}) {
    const card = document.getElementById("admin-team-roster-card");
    if (!card || !app.state.tournament || !app.state.evaluation) return;

    const settings = app.state.tournament.settings || {};
    const teamCfg = normalizeTeamCompetitionConfig(settings.teamCompetition);
    if (!teamCfg.enabled) {
      card.classList.add("hidden");
      card.innerHTML = "";
      return;
    }

    card.classList.remove("hidden");

    const divisions = teamCfg.divisions;
    const targetPerDiv = teamCfg.rosterSizePerDivision;
    const targetTotal = divisions.length * targetPerDiv;
    const clubMap = buildClubLogoMap(settings.clubs);

    // Thu thập toàn bộ Golfer từ tất cả các Flight
    const allPlayers = [];
    (app.state.evaluation.evaluatedFlights || []).forEach((fl) => {
      (fl.players || []).forEach((p) => {
        allPlayers.push({
          ...p,
          flightName: fl.flightName,
          flightNumber: fl.flightNumber,
          effectiveTeamDiv: getDraftPlayerTeamDiv(app, p)
        });
      });
    });

    // Tập hợp danh sách CLB có thể quản lý (luôn tự động lọc theo `settings.clubs` mới nhất nếu đã khai báo)
    const clubRegistry = new Map(); // normKey -> { key, name, logoUrl }
    const configuredClubNames = (settings.clubs || [])
      .map((c) => String(c?.name || "").trim())
      .filter(Boolean);
    const configuredClubKeys = new Set(configuredClubNames.map((n) => normalizeSearchKey(n)).filter(Boolean));
    const hasConfiguredClubs = configuredClubKeys.size > 0;

    const explicitClubs = Array.isArray(teamCfg.participatingClubs) ? teamCfg.participatingClubs : [];
    const seedClub = (name) => {
      const clean = String(name || "").trim();
      const key = normalizeSearchKey(clean);
      if (!clean || !key || clubRegistry.has(key)) return;
      const logoInfo = clubMap.get(key) || clubMap.get(clean.toLowerCase());
      clubRegistry.set(key, {
        key,
        name: logoInfo?.name || clean,
        logoUrl: logoInfo?.logoUrl || ""
      });
    };

    if (explicitClubs.length > 0) {
      explicitClubs.forEach((cn) => {
        const key = normalizeSearchKey(cn);
        if (hasConfiguredClubs && !configuredClubKeys.has(key)) return;
        seedClub(cn);
      });
    }
    if (clubRegistry.size === 0 && hasConfiguredClubs) {
      configuredClubNames.forEach(seedClub);
    }
    if (!hasConfiguredClubs) {
      allPlayers.forEach((p) => {
        if (p.club && (explicitClubs.length === 0 || clubRegistry.has(normalizeSearchKey(p.club)))) {
          seedClub(p.club);
        }
      });
    }

    const clubList = Array.from(clubRegistry.values());
    const unassignedClubCount = allPlayers.filter((p) => !String(p.club || "").trim()).length;

    // Tính thống kê số lượng từng CLB theo từng bảng
    const statsByClubKey = new Map();
    clubList.forEach((c) => {
      const byDiv = {};
      divisions.forEach((d) => {
        byDiv[d.code] = 0;
      });
      statsByClubKey.set(c.key, { total: 0, byDiv, members: [] });
    });

    allPlayers.forEach((p) => {
      const ck = normalizeSearchKey(p.club);
      const st = statsByClubKey.get(ck);
      if (!st) return;
      st.members.push(p);
      const td = p.effectiveTeamDiv;
      if (td && st.byDiv[td] !== undefined && !p.excluded) {
        st.byDiv[td]++;
        st.total++;
      }
    });

    if (
      !app.state.adminTeamRosterClubKey ||
      (app.state.adminTeamRosterClubKey !== "__no_club__" &&
        !clubRegistry.has(app.state.adminTeamRosterClubKey))
    ) {
      app.state.adminTeamRosterClubKey = clubList[0]?.key || "__no_club__";
    }

    const activeClubKey = app.state.adminTeamRosterClubKey;
    const isExpanded = app.state.adminTeamRosterExpanded !== false;
    const filterMode = app.state.adminTeamRosterFilter || "all"; // 'all' | 'selected' | 'unselected'
    const searchQ = String(app.state.adminTeamRosterSearch || "").trim().toLowerCase();
    const pendingChanges = countPendingDraftChanges(app, allPlayers);

    const summaryPillsHtml =
      clubList.length > 0
        ? clubList
            .map((c) => {
              const st = statsByClubKey.get(c.key) || { total: 0, byDiv: {} };
              const allExact =
                st.total === targetTotal &&
                divisions.every((d) => (st.byDiv[d.code] || 0) === targetPerDiv);
              const pillCls = allExact
                ? "bg-emerald-100 text-emerald-900 border-emerald-300"
                : st.total > 0
                  ? "bg-amber-100 text-amber-950 border-amber-300"
                  : "bg-slate-100 text-slate-600 border-slate-200";
              return `<span onclick="event.stopPropagation(); App.setAdminTeamRosterClub('${escapeJsStr(c.key)}')" class="cursor-pointer inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-extrabold transition hover:brightness-95 ${pillCls}">${escapeHtml(c.name)}: ${st.total}/${targetTotal}${allExact ? " ✓" : ""}</span>`;
            })
            .join("")
        : `<span class="text-xs text-slate-500">Chưa có CLB nào</span>`;

    let bodyHtml = "";
    if (isExpanded) {
      if (allPlayers.length === 0) {
        bodyHtml = `
          <div class="p-4 text-center text-xs text-slate-500 bg-slate-50">
            Chưa có danh sách Golfer nào trong giải. Hãy nạp file Excel hoặc thêm Flight trước, sau đó đánh dấu ${targetTotal} VĐV mỗi đội tại đây.
          </div>
        `;
      } else {
        const clubTabsHtml = [
          ...clubList.map((c) => {
            const st = statsByClubKey.get(c.key) || { total: 0, members: [] };
            const isAct = activeClubKey === c.key;
            return `
              <button type="button" onclick="App.setAdminTeamRosterClub('${escapeJsStr(c.key)}')"
                class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold transition whitespace-nowrap ${
                  isAct
                    ? "bg-slate-900 text-amber-300 shadow-sm"
                    : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                }">
                ${c.logoUrl ? renderClubLogoImgHTML({ name: c.name, logoUrl: c.logoUrl }, "h-5 w-6", { onDark: isAct }) : ""}
                <span>${escapeHtml(c.name)}</span>
                <span class="px-1.5 py-0.2 rounded-md text-[10px] tabular-nums ${
                  isAct ? "bg-white/15 text-white" : "bg-white text-slate-600"
                }">${st.total}/${targetTotal}</span>
              </button>
            `;
          }),
          ...(unassignedClubCount > 0
            ? [
                `<button type="button" onclick="App.setAdminTeamRosterClub('__no_club__')"
                  class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap ${
                    activeClubKey === "__no_club__"
                      ? "bg-rose-700 text-white"
                      : "bg-rose-50 text-rose-800 border border-rose-200 hover:bg-rose-100"
                  }">
                  Chưa có CLB (${unassignedClubCount})
                </button>`
              ]
            : [])
        ].join("");

        const activeClubObj = clubRegistry.get(activeClubKey) || null;
        const activeStats = statsByClubKey.get(activeClubKey) || { total: 0, byDiv: {}, members: [] };
        const pool =
          activeClubKey === "__no_club__"
            ? allPlayers.filter((p) => !String(p.club || "").trim())
            : activeStats.members;

        const filteredPool = pool
          .filter((p) => {
            if (filterMode === "selected" && !p.effectiveTeamDiv) return false;
            if (filterMode === "unselected" && p.effectiveTeamDiv) return false;
            if (!searchQ) return true;
            return (
              String(p.name || "").toLowerCase().includes(searchQ) ||
              String(p.vga || "").toLowerCase().includes(searchQ) ||
              String(p.flightName || "").toLowerCase().includes(searchQ)
            );
          })
          .sort((a, b) => {
            // Đưa người đã chọn lên trên để BTC dễ soát đủ 12 VĐV
            const aSel = a.effectiveTeamDiv ? 1 : 0;
            const bSel = b.effectiveTeamDiv ? 1 : 0;
            if (aSel !== bSel) return bSel - aSel;
            if (a.effectiveTeamDiv !== b.effectiveTeamDiv) {
              return String(a.effectiveTeamDiv).localeCompare(String(b.effectiveTeamDiv));
            }
            const hdcA = Number(a.numericHdc) || 0;
            const hdcB = Number(b.numericHdc) || 0;
            if (hdcA !== hdcB) return hdcA - hdcB;
            return String(a.name).localeCompare(String(b.name), "vi");
          });

        const divCounterColsCls =
          divisions.length <= 1
            ? "sm:grid-cols-2"
            : divisions.length === 2
              ? "sm:grid-cols-3"
              : "sm:grid-cols-4";

        const divCountersHtml =
          activeClubObj
            ? `
              <div class="grid grid-cols-2 ${divCounterColsCls} gap-2">
                ${divisions
                  .map((d) => {
                    const cnt = activeStats.byDiv[d.code] || 0;
                    const exact = cnt === targetPerDiv;
                    const over = cnt > targetPerDiv;
                    const cls = exact
                      ? "bg-emerald-50 border-emerald-300 text-emerald-900"
                      : over
                        ? "bg-rose-50 border-rose-300 text-rose-900"
                        : "bg-amber-50/70 border-amber-200 text-amber-950";
                    return `
                      <div class="rounded-xl border px-2.5 py-1.5 ${cls}">
                        <div class="flex items-center justify-between text-[10px] font-black uppercase">
                          <span>${escapeHtml(d.name)}</span>
                          <span>${d.minHdc}–${d.maxHdc}</span>
                        </div>
                        <div class="text-sm font-black tabular-nums mt-0.5">
                          ${cnt}/${targetPerDiv} ${exact ? "✓" : over ? "⚠️ Dư" : ""}
                        </div>
                      </div>
                    `;
                  })
                  .join("")}
                <div class="rounded-xl border px-2.5 py-1.5 ${
                  activeStats.total === targetTotal
                    ? "bg-emerald-600 border-emerald-700 text-white"
                    : "bg-slate-900 border-slate-800 text-white"
                }">
                  <div class="text-[10px] font-black uppercase opacity-80">Tổng đội hình</div>
                  <div class="text-sm font-black tabular-nums mt-0.5">${activeStats.total}/${targetTotal} VĐV</div>
                </div>
              </div>
            `
            : `
              <div class="rounded-xl bg-rose-50 border border-rose-200 p-2.5 text-xs text-rose-900">
                Các golfer dưới đây chưa được điền <strong>CLB / Đội</strong>. Hãy vào <strong>Sửa / Thêm người</strong> ở danh sách Flight bên dưới để gắn CLB cho họ trước khi xếp đội hình đồng đội.
              </div>
            `;

        const rowsHtml =
          filteredPool.length === 0
            ? `<div class="text-center py-6 text-xs text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">Không có golfer nào khớp bộ lọc.</div>`
            : filteredPool
                .map((p) => {
                  const curDiv = p.effectiveTeamDiv;
                  const savedDiv = normalizeTeamDivisionCode(p.teamDivision);
                  const isDirty = curDiv !== savedDiv;
                  const blankSys36 = isAutoSys36Hdc(p.rawHdc, p.useSystem36);
                  const rawHdcNum = blankSys36 ? 36 : Math.round(Number(p.rawHdc ?? p.numericHdc) || 0);
                  const matchedDivObj = divisions.find((d) => d.code === curDiv) || null;
                  const isCapped = Boolean(
                    matchedDivObj &&
                      teamCfg.capHdcToDivisionMax !== false &&
                      rawHdcNum > matchedDivObj.maxHdc
                  );

                  const buttonsHtml =
                    activeClubKey === "__no_club__"
                      ? `<span class="text-[11px] font-bold text-rose-600">Cần gắn CLB</span>`
                      : `
                        <div class="inline-flex items-center gap-1 shrink-0">
                          <button type="button" onclick="App.setAdminTeamRosterPlayerDiv('${escapeJsStr(p.id)}', '')"
                            class="px-2 py-1 rounded-lg text-[11px] font-extrabold transition ${
                              !curDiv
                                ? "bg-slate-800 text-white"
                                : "bg-slate-100 text-slate-500 hover:bg-slate-200"
                            }">Không</button>
                          ${divisions
                            .map((d) => {
                              const act = curDiv === d.code;
                              return `
                                <button type="button" onclick="App.setAdminTeamRosterPlayerDiv('${escapeJsStr(p.id)}', '${escapeJsStr(d.code)}')"
                                  class="min-w-[30px] px-2 py-1 rounded-lg text-[11px] font-black transition ${
                                    act
                                      ? "bg-emerald-600 text-white shadow-xs ring-2 ring-emerald-300"
                                      : "bg-white border border-slate-300 text-slate-700 hover:border-emerald-500 hover:text-emerald-800"
                                  }">${escapeHtml(d.code)}</button>
                              `;
                            })
                            .join("")}
                        </div>
                      `;

                  return `
                    <div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl border transition ${
                      isDirty
                        ? "border-amber-400 bg-amber-50/50"
                        : curDiv
                          ? "border-emerald-200 bg-emerald-50/40"
                          : "border-slate-200 bg-white"
                    }">
                      <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-1.5 flex-wrap">
                          <span class="text-xs sm:text-sm font-extrabold ${p.excluded ? "line-through text-rose-700" : "text-slate-900"}">${escapeHtml(p.name)}</span>
                          ${p.excluded ? `<span class="px-1.5 py-0.2 rounded bg-rose-600 text-white text-[9px] font-black">OB</span>` : ""}
                          ${isDirty ? `<span class="px-1.5 py-0.2 rounded bg-amber-200 text-amber-950 text-[9px] font-black">Chưa lưu</span>` : ""}
                          ${isCapped ? `<span class="px-1.5 py-0.2 rounded bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-extrabold">Trần HDC ${rawHdcNum}→${matchedDivObj.maxHdc}</span>` : ""}
                        </div>
                        <div class="text-[11px] text-slate-500 font-semibold mt-0.5 flex items-center gap-2 flex-wrap">
                          <span>${escapeHtml(p.flightName)}</span>
                          <span>• HDC: <strong class="text-slate-800">${escapeHtml(String(p.inputHdc ?? rawHdcNum))}</strong></span>
                          ${p.vga ? `<span>• VGA: ${escapeHtml(p.vga)}</span>` : ""}
                          ${p.played > 0 ? `<span class="text-emerald-700 font-bold">• Đã đánh ${p.played} hố</span>` : ""}
                        </div>
                      </div>
                      ${buttonsHtml}
                    </div>
                  `;
                })
                .join("");

        if (options && options.rowsOnly === true) {
          const rowsContainer = document.getElementById("admin-team-roster-rows");
          if (rowsContainer) {
            rowsContainer.innerHTML = rowsHtml;
            return;
          }
        }

        const saveBarHtml =
          pendingChanges > 0
            ? `
              <div class="sticky bottom-0 z-10 rounded-xl bg-slate-900 text-white p-2.5 flex flex-wrap items-center justify-between gap-2 shadow-lg">
                <div class="text-xs font-extrabold text-amber-300">
                  ● Đang có ${pendingChanges} thay đổi đội hình chưa lưu
                </div>
                <div class="flex items-center gap-1.5">
                  <button type="button" onclick="App.discardAdminTeamRosterDraft()" class="px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-xs font-bold">Hủy</button>
                  <button type="button" onclick="App.saveAdminTeamRosterDraft()" class="px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black shadow-sm">
                    💾 Lưu Đội Hình (Giữ 100% Điểm)
                  </button>
                </div>
              </div>
            `
            : "";

        bodyHtml = `
          <div class="p-4 space-y-3 border-t border-emerald-200/70">
            <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
              ${clubTabsHtml}
            </div>

            ${divCountersHtml}

            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="inline-flex p-0.5 rounded-xl bg-slate-100 text-[11px] font-bold">
                <button type="button" onclick="App.setAdminTeamRosterFilter('all')" class="px-2.5 py-1 rounded-lg ${filterMode === "all" ? "bg-white text-slate-900 shadow-xs" : "text-slate-600"}">Tất cả (${pool.length})</button>
                <button type="button" onclick="App.setAdminTeamRosterFilter('selected')" class="px-2.5 py-1 rounded-lg ${filterMode === "selected" ? "bg-emerald-600 text-white shadow-xs" : "text-slate-600"}">Đã chọn (${pool.filter((p) => p.effectiveTeamDiv).length})</button>
                <button type="button" onclick="App.setAdminTeamRosterFilter('unselected')" class="px-2.5 py-1 rounded-lg ${filterMode === "unselected" ? "bg-slate-800 text-white shadow-xs" : "text-slate-600"}">Chưa chọn</button>
              </div>
              <input id="admin-team-roster-search-input" type="search" value="${escapeHtml(app.state.adminTeamRosterSearch || "")}"
                oninput="App.setAdminTeamRosterSearch(this.value)"
                placeholder="🔍 Tìm tên, VGA, Flight..."
                class="w-full sm:w-56 px-2.5 py-1.5 rounded-xl border border-slate-300 bg-white text-xs font-semibold outline-none focus:border-emerald-600" />
            </div>

            <div id="admin-team-roster-rows" class="space-y-1.5 max-h-[420px] overflow-y-auto pr-0.5">
              ${rowsHtml}
            </div>

            ${saveBarHtml}
          </div>
        `;
      }
    }

    card.innerHTML = `
      <button type="button" onclick="App.toggleAdminTeamRosterPanel()" class="w-full px-4 py-3.5 flex flex-wrap items-center justify-between gap-2 text-left bg-emerald-50/70 hover:bg-emerald-50 transition">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="w-8 h-8 rounded-xl bg-emerald-700 text-white flex items-center justify-center text-sm font-black shrink-0">🏆</span>
          <div class="min-w-0">
            <div class="text-sm font-black text-slate-900 truncate">Chọn Nhanh Đội Hình ${escapeHtml(teamCfg.title)} (${targetTotal} VĐV / CLB)</div>
            <div class="flex flex-wrap items-center gap-1 mt-1">${summaryPillsHtml}</div>
          </div>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          ${pendingChanges > 0 ? `<span class="px-2 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[10px] font-black">${pendingChanges} chưa lưu</span>` : ""}
          <span class="text-xs font-extrabold text-emerald-800">${isExpanded ? "Thu gọn ▲" : "Mở chọn VĐV ▼"}</span>
        </div>
      </button>
      ${bodyHtml}
    `;
  }
};
