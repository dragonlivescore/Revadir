/**
 * Quản lý danh sách Flight (Đấu Gậy) & danh sách Trận đấu (Đối Kháng) trên trang Admin.
 */

import {
  getCourseData,
  listCourseCombinations,
  normalizeCourseComboId,
  normalizeActiveCourseCombos
} from "../../config/courses.js";
import { MatchPlayEngine } from "../../engines/match-play-engine.js";
import {
  StrokePlayEngine,
  isAutoSys36Hdc,
  isGuestClubTag,
  isGuestAutoExcluded,
  normalizeGuestConfig,
  normalizeSearchKey,
  normalizeTeamCompetitionConfig,
  normalizeTeamDivisionCode,
  isNoLiveScoreFormat
} from "../../engines/stroke-play-engine.js";
import { DataService } from "../../services/data-service.js";
import { suggestNextSequentialPin } from "../../services/excel/schema.js";
import { escapeHtml, escapeJsStr } from "../../utils/dom.js";
import { getTeamShort, formatDivShortLabel } from "./helpers.js";

export const adminRosterMixin = {
  initStrokeFlightDraft(app, flightToEdit = null) {
    const settings = app.state.tournament?.settings || {};
    const activeCombos = normalizeActiveCourseCombos(settings.activeCourseCombos, settings.courseCombo);
    const defaultCombo = activeCombos[0];
    const existingFlights = app.state.tournament?.flights || [];

    if (flightToEdit) {
      const flCombo = normalizeCourseComboId(flightToEdit.courseCombo || defaultCombo, defaultCombo);
      const flCourse = getCourseData(flCombo);
      app.state.flightFormDraft = {
        editId: flightToEdit.id,
        flightNumber: flightToEdit.flightNumber,
        flightName: flightToEdit.flightName,
        courseCombo: flCombo,
        teeTime: flightToEdit.teeTime || "06:30",
        startHole: flightToEdit.startHole || flCourse.defaultStartHole,
        pin: flightToEdit.pin || "",
        players: flightToEdit.players.map((p) => {
          const rawCandidate = p.hdc !== undefined ? p.hdc : p.rawHdc;
          const blankSys36 = isAutoSys36Hdc(rawCandidate, p.useSystem36);
          return {
            id: p.id,
            name: p.name,
            vga: p.vga || "",
            club: p.club || "",
            hdc: blankSys36 ? "" : Number(rawCandidate ?? 0),
            divisionId: p.isAutoDivision ? "" : p.divisionId || "",
            teamDivision: normalizeTeamDivisionCode(p.teamDivision),
            excluded: Boolean(p.excluded === true)
          };
        })
      };
      return;
    }

    const nextNum =
      existingFlights.length > 0
        ? Math.max(...existingFlights.map((f) => Number(f.flightNumber) || 0)) + 1
        : 1;
    const sortedFlights = [...existingFlights].sort(
      (a, b) => (Number(a.flightNumber) || 0) - (Number(b.flightNumber) || 0)
    );
    const nextPin = suggestNextSequentialPin(sortedFlights, {
      defaultStart: 101,
      adminPin: settings.adminPin || ""
    });

    const course = getCourseData(defaultCombo);
    app.state.flightFormDraft = {
      editId: "",
      flightNumber: nextNum,
      flightName: `Flight ${String(nextNum).padStart(2, "0")}`,
      courseCombo: defaultCombo,
      teeTime: "06:30",
      startHole: course.defaultStartHole,
      pin: nextPin,
      players: [
        { id: `p1_${Date.now().toString(36)}`, name: "", vga: "", club: "", hdc: "", divisionId: "", teamDivision: "" },
        { id: `p2_${Date.now().toString(36)}`, name: "", vga: "", club: "", hdc: "", divisionId: "", teamDivision: "" },
        { id: `p3_${Date.now().toString(36)}`, name: "", vga: "", club: "", hdc: "", divisionId: "", teamDivision: "" },
        { id: `p4_${Date.now().toString(36)}`, name: "", vga: "", club: "", hdc: "", divisionId: "", teamDivision: "" }
      ]
    };
  },

  renderStrokeFlightForm(app) {
    const box = document.getElementById("admin-stroke-flight-form-body");
    if (!box || !app.state.tournament) return;

    if (!app.state.flightFormDraft) {
      this.initStrokeFlightDraft(app, null);
    }
    const fd = app.state.flightFormDraft;
    const settings = app.state.tournament.settings;
    const combos = listCourseCombinations();
    const flCourse = getCourseData(fd.courseCombo || settings.courseCombo);
    const divisions = StrokePlayEngine.normalizeDivisions(settings.divisions);
    const teamCfg = normalizeTeamCompetitionConfig(settings.teamCompetition);
    const teamEnabled = Boolean(teamCfg.enabled);
    const teamDivs = teamCfg.divisions || [];

    const comboOptions = combos
      .map((c) => {
        const shortOpt = c.id === "CA" ? "CA • Hố 19–27, 1–9" : `${c.id} • ${c.shortRangeLabel}`;
        return `<option value="${c.id}" ${c.id === flCourse.id ? "selected" : ""}>${escapeHtml(shortOpt)}</option>`;
      })
      .join("");

    const startHoleOptions = flCourse.holeNumbers
      .map(
        (h, i) =>
          `<option value="${h}" ${Number(fd.startHole) === h ? "selected" : ""}>Hố ${h}${i === 0 ? " (Mặc định)" : ""}</option>`
      )
      .join("");

    const guestCfg = normalizeGuestConfig(settings.guestConfig);
    const guestAutoOB = isGuestAutoExcluded(guestCfg, settings.prizeConfig);
    const configuredClubNames = Array.isArray(settings.clubs)
      ? settings.clubs.map((c) => String(c?.name || "").trim()).filter(Boolean)
      : [];
    const datalistClubNames =
      guestCfg.enabled && !configuredClubNames.some((n) => isGuestClubTag(n))
        ? [...configuredClubNames, "KM"]
        : configuredClubNames;
    const clubDatalistHtml = datalistClubNames.length
      ? `<datalist id="admin-clubs-datalist">${datalistClubNames
          .map((cn) => `<option value="${escapeHtml(cn)}"></option>`)
          .join("")}</datalist>`
      : "";

    const existingFlights = app.state.tournament.flights || [];
    const editingFlight = fd.editId ? existingFlights.find((f) => f.id === fd.editId) : null;
    const existingPlayerIds = new Set((editingFlight?.players || []).map((ep) => ep.id));
    const canSwapFlight = Boolean(editingFlight && existingFlights.length >= 2);

    const playerInputsHtml = fd.players
      .map((p, idx) => {
        const blankSys36 = isAutoSys36Hdc(p.hdc, p.useSystem36);
        const autoDivName = blankSys36
          ? "Sys36"
          : StrokePlayEngine.resolveDivisionForPlayer("", Number(p.hdc) || 0, divisions).division.name;
        const hdcInputVal = blankSys36 ? "" : String(p.hdc);
        const canSwapThisPlayer = canSwapFlight && existingPlayerIds.has(p.id);
        const isGuestRow = guestCfg.enabled && isGuestClubTag(p.club);
        return `
          <div class="rounded-xl bg-slate-50 border border-slate-200 p-2.5 space-y-2">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-[11px] font-extrabold text-slate-600 uppercase">Golfer ${idx + 1}</span>
                ${
                  isGuestRow
                    ? guestAutoOB
                      ? `<span class="px-1.5 py-0.2 rounded bg-rose-100 border border-rose-200 text-rose-800 text-[10px] font-black">🚫 OB tự động (KM)</span>`
                      : `<span class="px-1.5 py-0.2 rounded bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-black">🎫 Khách mời (KM)</span>`
                    : ""
                }
              </div>
              <div class="flex items-center gap-2.5">
                ${
                  canSwapThisPlayer
                    ? `<button type="button" onclick="App.openSwapGolfersModal('${escapeJsStr(fd.editId)}', '${escapeJsStr(p.id)}')" class="px-2 py-0.5 rounded-md bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-[11px] font-extrabold text-indigo-700 transition">⇄ Đổi Flight</button>`
                    : ""
                }
                ${
                  fd.players.length > 1
                    ? `<button type="button" onclick="App.removeFlightDraftPlayer(${idx})" class="text-[11px] font-bold text-rose-600 hover:underline">Xóa người này</button>`
                    : ""
                }
              </div>
            </div>
            <div class="grid grid-cols-12 gap-2">
              <div class="col-span-12 sm:col-span-6">
                <input type="text" placeholder="Họ và tên golfer" value="${escapeHtml(p.name)}"
                  oninput="App.updateFlightDraftPlayer(${idx}, 'name', this.value)"
                  class="w-full px-2.5 py-2 rounded-lg border border-slate-300 bg-white text-xs sm:text-sm font-semibold outline-none focus:border-emerald-600" />
              </div>
              <div class="col-span-6 sm:col-span-3">
                <input type="text" placeholder="Mã VGA" value="${escapeHtml(p.vga)}"
                  oninput="App.updateFlightDraftPlayer(${idx}, 'vga', this.value)"
                  class="w-full px-2.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-mono outline-none focus:border-emerald-600" />
              </div>
              <div class="col-span-6 sm:col-span-3">
                <input type="text" ${datalistClubNames.length ? 'list="admin-clubs-datalist"' : ""} placeholder="${guestCfg.enabled ? "CLB / Đội (KM = Khách mời)" : "CLB / Đội"}" value="${escapeHtml(p.club || "")}"
                  oninput="App.updateFlightDraftPlayer(${idx}, 'club', this.value)"
                  class="w-full px-2.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold outline-none focus:border-emerald-600" />
              </div>
              <div class="col-span-5 sm:col-span-4">
                <input type="number" step="1" min="-10" max="60" placeholder="HDC" title="Để trống để tự tính System 36" value="${escapeHtml(hdcInputVal)}"
                  oninput="App.updateFlightDraftPlayer(${idx}, 'hdc', this.value)"
                  class="w-full px-2.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-mono font-bold text-center outline-none focus:border-emerald-600" />
              </div>
              <div class="col-span-7 sm:col-span-8">
                <select onchange="App.updateFlightDraftPlayer(${idx}, 'divisionId', this.value)"
                  class="w-full px-2.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-800 outline-none focus:border-emerald-600">
                  <option id="flight-draft-autodiv-${idx}" value="" ${!p.divisionId ? "selected" : ""}>Tự động (${escapeHtml(autoDivName)})</option>
                  ${divisions.map((dv) => `<option value="${escapeHtml(dv.id)}" ${p.divisionId === dv.id ? "selected" : ""}>${escapeHtml(formatDivShortLabel(dv.name))}</option>`).join("")}
                </select>
              </div>
              ${
                teamEnabled
                  ? `
                    <div class="col-span-12 flex items-center justify-between gap-2 pt-1 border-t border-slate-200/70">
                      <span class="text-[11px] font-bold text-emerald-900">🏆 Giải Đồng Đội:</span>
                      <select onchange="App.updateFlightDraftPlayer(${idx}, 'teamDivision', this.value)"
                        class="px-2.5 py-1 rounded-lg border border-emerald-300 bg-emerald-50/70 text-xs font-extrabold text-emerald-950 outline-none focus:border-emerald-600">
                        <option value="" ${!p.teamDivision ? "selected" : ""}>Không thi đấu đồng đội</option>
                        ${teamDivs
                          .map(
                            (td) =>
                              `<option value="${escapeHtml(td.code)}" ${p.teamDivision === td.code ? "selected" : ""}>ĐĐ ${escapeHtml(td.name)} (${td.minHdc}–${td.maxHdc})</option>`
                          )
                          .join("")}
                      </select>
                    </div>
                  `
                  : ""
              }
            </div>
          </div>
        `;
      })
      .join("");

    const toggleTitleEl = document.getElementById("admin-stroke-form-toggle-title");
    if (toggleTitleEl) {
      toggleTitleEl.textContent = fd.editId
        ? `Sửa ${fd.flightName} (Giữ nguyên điểm hố)`
        : "Thêm Nhanh Nhóm Đấu (Flight 1–5 Golfer)";
    }

    box.innerHTML = `
      ${clubDatalistHtml}
      ${
        fd.editId
          ? `<div class="flex items-center justify-between gap-2 mb-3">
              <span class="text-xs font-bold text-emerald-800">Đang chỉnh sửa ${escapeHtml(fd.flightName)} (100% điểm hố được giữ nguyên)</span>
              <button type="button" onclick="App.cancelEditFlight()" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700">Hủy sửa</button>
            </div>`
          : ""
      }

      <form onsubmit="App.saveAdminFlight(event)" class="space-y-3.5">
        <div class="space-y-2.5">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Tên Nhóm</label>
              <input id="input-flight-name" type="text" required value="${escapeHtml(fd.flightName)}" oninput="App.updateFlightDraftField('flightName', this.value)"
                class="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm font-extrabold outline-none focus:border-emerald-600" />
            </div>
            <div>
              <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Mã PIN</label>
              <input type="text" required value="${escapeHtml(fd.pin)}" oninput="App.updateFlightDraftField('pin', this.value)"
                class="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm font-mono font-black uppercase outline-none focus:border-emerald-600" />
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Cụm Sân</label>
              <select onchange="App.onFlightDraftCourseChange(this.value)" class="w-full px-2.5 py-2 rounded-xl border border-emerald-400 bg-emerald-50/40 text-xs sm:text-sm font-extrabold text-emerald-950 outline-none focus:border-emerald-600">
                ${comboOptions}
              </select>
            </div>
            <div>
              <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Hố Xuất Phát</label>
              <select onchange="App.updateFlightDraftField('startHole', this.value)" class="w-full px-2.5 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-bold outline-none focus:border-emerald-600">
                ${startHoleOptions}
              </select>
            </div>
            <div>
              <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Giờ Tee-off</label>
              <input type="text" value="${escapeHtml(fd.teeTime)}" oninput="App.updateFlightDraftField('teeTime', this.value)" placeholder="06:30"
                class="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm font-semibold outline-none focus:border-emerald-600" />
            </div>
          </div>
        </div>

        <div class="space-y-2">
          ${playerInputsHtml}
        </div>
        <p class="text-[11px] text-slate-500">
          Gợi ý: Bỏ trống tên nếu nhóm ít hơn 4 golfer; để trống HDC để tự tính System 36.
        </p>

        <div class="flex flex-wrap items-center justify-between gap-2">
          ${
            fd.players.length < 5
              ? `<button type="button" onclick="App.addFlightDraftPlayer()" class="px-3 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-emerald-900 text-xs font-extrabold transition">+ Thêm Golfer Vào Nhóm Này</button>`
              : `<span></span>`
          }
          <button type="submit" class="flex-1 sm:flex-none px-6 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-sm font-extrabold shadow-xs transition">
            ${fd.editId ? "💾 Lưu Thay Đổi Flight (Giữ Điểm)" : "+ Lưu Flight Mới"}
          </button>
        </div>
      </form>
    `;
  },

  renderAdminFlightsList(app) {
    const listEl = document.getElementById("admin-flights-list");
    const countEl = document.getElementById("admin-flights-count");
    const togglePinBtn = document.getElementById("btn-toggle-flight-pins");
    const filterWrap = document.getElementById("admin-flight-course-tabs");
    if (!listEl || !app.state.evaluation) return;

    const allFlights = app.state.evaluation.evaluatedFlights || [];
    const usedCombos = app.state.evaluation.usedCourseCombos || ["AB"];
    const curCourseFilter = app.state.adminFlightCourseFilter || "all";
    const isNoLive = isNoLiveScoreFormat(app.state.tournament?.settings?.formatType);

    if (filterWrap) {
      if (usedCombos.length <= 1) {
        filterWrap.classList.add("hidden");
        filterWrap.innerHTML = "";
      } else {
        filterWrap.classList.remove("hidden");
        const tabs = [
          { id: "all", label: `Tất cả (${allFlights.length})` },
          ...usedCombos.map((cid) => ({
            id: cid,
            label: `Sân ${cid} (${allFlights.filter((f) => f.courseCombo === cid).length})`
          }))
        ];
        filterWrap.innerHTML = tabs
          .map(
            (t) =>
              `<button type="button" onclick="App.setAdminFlightCourseFilter('${escapeJsStr(t.id)}')" class="px-2.5 py-1 rounded-lg text-xs font-bold transition ${
                curCourseFilter === t.id ? "bg-slate-900 text-amber-300" : "text-slate-600 hover:text-slate-900"
              }">${escapeHtml(t.label)}</button>`
          )
          .join("");
      }
    }

    const courseFiltered =
      usedCombos.length > 1 && curCourseFilter !== "all"
        ? allFlights.filter((f) => f.courseCombo === curCourseFilter)
        : allFlights;

    const rawSearch = String(app.state.adminFlightSearchQuery || "");
    const searchInput = document.getElementById("admin-flight-search-input");
    if (searchInput && document.activeElement !== searchInput && searchInput.value !== rawSearch) {
      searchInput.value = rawSearch;
    }
    const q = normalizeSearchKey(rawSearch);
    const flights = q
      ? courseFiltered.filter((fl) => {
          const hay = normalizeSearchKey(
            [
              fl.flightName,
              fl.pin,
              fl.courseCombo,
              fl.teeTime,
              ...(fl.players || []).flatMap((p) => [p.name, p.vga, p.club])
            ]
              .filter(Boolean)
              .join(" ")
          );
          return hay.includes(q);
        })
      : courseFiltered;

    if (countEl) {
      countEl.textContent = q
        ? `${flights.length}/${courseFiltered.length} Flight • ${app.state.evaluation.totalGolfers} Golfer`
        : `${flights.length} Flight • ${app.state.evaluation.totalGolfers} Golfer`;
    }
    if (togglePinBtn) {
      togglePinBtn.classList.toggle("hidden", isNoLive);
      togglePinBtn.innerHTML = app.state.showAdminPins ? `<span>🙈 Ẩn mã PIN</span>` : `<span>👁 Hiện mã PIN</span>`;
    }

    if (flights.length === 0) {
      listEl.innerHTML = q
        ? `
          <div class="text-center py-8 px-4 text-xs sm:text-sm text-slate-500 bg-slate-50 rounded-xl border border-dashed border-slate-200 space-y-2">
            <div>Không tìm thấy Flight hoặc Golfer khớp từ khóa "<strong>${escapeHtml(rawSearch.trim())}</strong>".</div>
            <button type="button" onclick="App.clearAdminFlightSearch()" class="px-3 py-1 rounded-lg bg-white border border-slate-300 text-slate-700 text-xs font-bold hover:bg-slate-100">Xóa tìm kiếm</button>
          </div>
        `
        : `
          <div class="text-center py-10 px-4 text-xs sm:text-sm text-slate-500 bg-slate-50 rounded-xl border border-dashed border-slate-200">
            Chưa có Flight nào. Tải <strong>File Excel Mẫu Đấu Gậy</strong> ở cột thiết lập để nạp hàng loạt hoặc dùng biểu mẫu thêm nhóm ở dưới!
          </div>
        `;
      return;
    }

    listEl.innerHTML = flights
      .map((fl) => {
        const s = fl.stats;
        const flCourse = s.courseData; // Đúng cụm sân riêng của từng Flight (AB, BC hoặc CA)!
        const safeId = escapeJsStr(fl.id);
        const lockState = StrokePlayEngine.getFlightLockState(fl, s, app.state.tournament.settings, DataService.nowServer());
        const pinBadge = app.state.showAdminPins
          ? `<span class="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-900 font-mono text-xs font-black ${isNoLive ? "hidden" : ""}">PIN: ${escapeHtml(fl.pin)}</span>`
          : `<span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-500 font-mono text-xs font-bold ${isNoLive ? "hidden" : ""}">PIN: ••••</span>`;

        const golfersSummary = fl.players
          .map(
            (p) =>
              `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg ${
                p.excluded ? "bg-rose-50 border border-rose-200 text-rose-800 line-through" : "bg-slate-100 text-slate-800"
              } text-xs font-semibold">${escapeHtml(p.name)}${
                p.excluded ? ` <span class="px-1 py-0.2 rounded bg-rose-600 text-white text-[9px] font-black no-underline">${p.excludedByGuestPolicy ? "OB·KM" : "OB"}</span>` : ""
              }${
                app.state.tournament.settings?.guestConfig?.enabled && p.isGuest
                  ? ` <span class="px-1.5 py-0.2 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-extrabold no-underline">🎫 KM</span>`
                  : p.club
                    ? ` <span class="px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-900 text-[10px] font-bold">${escapeHtml(p.club)}</span>`
                    : ""
              }${
                p.teamDivision ? ` <span class="px-1.5 py-0.2 rounded bg-indigo-100 text-indigo-900 border border-indigo-200 text-[10px] font-black" title="Thành viên Giải Đồng Đội Bảng ${escapeHtml(p.teamDivision)}">🏆ĐĐ·${escapeHtml(p.teamDivision)}</span>` : ""
              } <strong class="text-slate-500">(${escapeHtml(p.inputHdc)}•${escapeHtml(p.divisionName)})</strong>${
                p.played > 0 ? ` <span class="text-emerald-700 font-black">[${p.rawGrossTotal}]</span>` : ""
              }</span>`
          )
          .join(" ");

        return `
          <div class="rounded-xl border ${lockState.isLocked ? "border-rose-200 bg-rose-50/20" : "border-slate-200"} p-3.5 space-y-2.5">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="px-2.5 py-0.5 rounded-md bg-slate-900 text-amber-300 text-xs font-black">${escapeHtml(fl.flightName)}</span>
                <span class="px-2 py-0.5 rounded-md bg-amber-100 text-amber-950 text-xs font-extrabold">⛳ ${escapeHtml(flCourse.name)}</span>
                ${pinBadge}
                ${fl.teeTime ? `<span class="text-xs text-slate-500 font-semibold">Tee ${escapeHtml(fl.teeTime)}</span>` : ""}
                ${lockState.isLocked ? `<span class="px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 text-[10px] font-black">🔒 Đã khóa</span>` : ""}
              </div>
              <span class="text-xs font-extrabold text-slate-700">${escapeHtml(s.thruLabel)}</span>
            </div>

            <div class="flex flex-wrap gap-1.5">${golfersSummary}</div>

            <div class="flex items-center justify-between gap-2 flex-wrap pt-2 border-t border-slate-100">
              <label class="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600">
                <span>🚩 XP (${escapeHtml(flCourse.id)}):</span>
                <select ${lockState.isLocked ? "disabled" : ""} onchange="App.updateAdminFlightStartHole('${safeId}', this.value)"
                  class="px-2 py-1 rounded-lg border border-slate-300 bg-slate-50 text-xs font-extrabold text-slate-900 outline-none">
                  ${flCourse.holeNumbers.map((h) => `<option value="${h}" ${h === s.startHole ? "selected" : ""}>Hố ${h}</option>`).join("")}
                </select>
              </label>

              <div class="flex items-center gap-1.5 flex-wrap">
                <button type="button" onclick="App.toggleAdminEntityLock('${safeId}')" class="px-2.5 py-1.5 rounded-lg text-xs font-extrabold transition ${
                  lockState.isLocked ? "bg-amber-400 hover:bg-amber-500 text-slate-950" : "bg-slate-800 hover:bg-slate-900 text-amber-300"
                }">
                  ${lockState.isLocked ? "🔓 Mở khóa" : "🔒 Khóa điểm"}
                </button>
                <button type="button" onclick="App.openScoreEntry('${safeId}')" class="px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-extrabold transition">
                  ⌨️ Nhập điểm
                </button>
                <button type="button" onclick="App.enterCaddieFlight('${safeId}')" class="px-3 py-1.5 rounded-lg bg-orange-50 hover:bg-orange-100 text-orange-800 text-xs font-bold transition ${isNoLive ? "hidden" : ""}">
                  Mở Caddie
                </button>
                <button type="button" onclick="App.editAdminFlight('${safeId}')" class="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold transition">
                  Sửa / Thêm người
                </button>
                <button type="button" onclick="App.deleteAdminFlight('${safeId}')" class="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold transition">
                  Xóa
                </button>
              </div>
            </div>
          </div>
        `;
      })
      .join("");
  },

  renderSwapGolfersModal(app) {
    const modal = document.getElementById("modal-swap-golfers");
    const body = document.getElementById("modal-swap-golfers-body");
    const st = app.state.swapGolfersModal;
    if (!modal || !body) return;
    if (!st || !st.open || !app.state.tournament) {
      modal.classList.add("hidden");
      return;
    }

    const evaluatedFlights = app.state.evaluation?.evaluatedFlights || [];
    if (evaluatedFlights.length < 2) {
      body.innerHTML = `
        <div class="rounded-2xl bg-amber-50 border border-amber-200 p-4 text-xs sm:text-sm font-semibold text-amber-900">
          Cần ít nhất 2 Flight để thực hiện đổi Golfer giữa các nhóm đấu.
        </div>
      `;
      modal.classList.remove("hidden");
      return;
    }

    const srcFlight =
      evaluatedFlights.find((f) => f.id === st.sourceFlightId) || evaluatedFlights[0];
    st.sourceFlightId = srcFlight.id;

    const tgtFlights = evaluatedFlights.filter((f) => f.id !== srcFlight.id);
    const tgtFlight =
      tgtFlights.find((f) => f.id === st.targetFlightId) || tgtFlights[0];
    st.targetFlightId = tgtFlight.id;

    const srcPlayers = srcFlight.players || [];
    const tgtPlayers = tgtFlight.players || [];

    const srcPlayer =
      srcPlayers.find((p) => p.id === st.sourcePlayerId) || srcPlayers[0] || null;
    st.sourcePlayerId = srcPlayer?.id || "";

    const canMoveOneWay = srcPlayers.length >= 1 && tgtPlayers.length < 5;
    let tgtPlayer = null;
    if (st.targetPlayerId === "__MOVE__") {
      if (!canMoveOneWay) {
        tgtPlayer = tgtPlayers[0] || null;
        st.targetPlayerId = tgtPlayer?.id || "";
      }
    } else {
      tgtPlayer = tgtPlayers.find((p) => p.id === st.targetPlayerId) || tgtPlayers[0] || null;
      st.targetPlayerId = tgtPlayer?.id || "";
    }

    const isMoveOnly = st.targetPlayerId === "__MOVE__" && canMoveOneWay;
    const formatPlayerOption = (p) => {
      const parts = [p.name];
      if (p.vga) parts.push(`VGA ${p.vga}`);
      if (p.club) parts.push(p.club);
      parts.push(`HDC ${p.inputHdc}`);
      parts.push(p.divisionName);
      if (p.teamDivision) parts.push(`Đội ${p.teamDivision}`);
      if (p.played > 0) parts.push(`${p.played} hố`);
      return parts.join(" • ");
    };

    const renderPlayerBadgeCard = (p, fromFlight, toFlight) => {
      if (!p) return "";
      const hdcLabel = p.inputHdc;
      return `
        <div class="rounded-xl bg-white border border-slate-200 p-3 space-y-1.5">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <span class="text-xs sm:text-sm font-black text-slate-900">${escapeHtml(p.name)}</span>
            <span class="text-[11px] font-extrabold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-md">
              ${escapeHtml(fromFlight.flightName)} ➔ ${escapeHtml(toFlight.flightName)}
            </span>
          </div>
          <div class="flex flex-wrap gap-1.5 text-[11px] font-bold text-slate-600">
            <span class="px-2 py-0.5 rounded bg-slate-100">VGA: <strong class="font-mono text-slate-900">${escapeHtml(p.vga || "—")}</strong></span>
            ${p.club ? `<span class="px-2 py-0.5 rounded bg-emerald-50 text-emerald-900">CLB: <strong>${escapeHtml(p.club)}</strong></span>` : ""}
            <span class="px-2 py-0.5 rounded bg-slate-100">HDC: <strong class="font-mono text-slate-900">${escapeHtml(hdcLabel)}</strong></span>
            <span class="px-2 py-0.5 rounded bg-amber-50 text-amber-950">Bảng: <strong>${escapeHtml(p.divisionName)}</strong></span>
            ${p.teamDivision ? `<span class="px-2 py-0.5 rounded bg-sky-50 text-sky-900">Bảng ĐĐ: <strong>${escapeHtml(p.teamDivision)}</strong></span>` : ""}
            ${p.excluded ? `<span class="px-2 py-0.5 rounded bg-rose-100 text-rose-800">OB</span>` : ""}
            ${p.played > 0 ? `<span class="px-2 py-0.5 rounded bg-emerald-100 text-emerald-900">Đã nhập ${p.played} hố (Gross ${p.rawGrossTotal})</span>` : `<span class="px-2 py-0.5 rounded bg-slate-50 text-slate-500">Chưa nhập điểm</span>`}
          </div>
        </div>
      `;
    };

    const hasScoresInvolved = Boolean((srcPlayer?.played || 0) > 0 || (!isMoveOnly && (tgtPlayer?.played || 0) > 0));
    const differentCourse = srcFlight.courseCombo !== tgtFlight.courseCombo;
    const isBusy = Boolean(st.submitting);

    body.innerHTML = `
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <!-- FLIGHT 1 -->
        <div class="rounded-2xl bg-white border border-slate-200 p-3.5 space-y-2.5 shadow-xs">
          <div class="flex items-center justify-between">
            <span class="text-[11px] font-black uppercase tracking-wide text-emerald-800">1. Nhóm Nguồn (Flight 1)</span>
            <span class="px-2 py-0.5 rounded-md bg-amber-100 text-amber-950 text-[10px] font-extrabold">⛳ ${escapeHtml(srcFlight.stats.courseData.name)}</span>
          </div>
          <div>
            <label class="block text-[11px] font-bold text-slate-600 mb-1">Chọn Flight 1</label>
            <select onchange="App.updateSwapGolfersField('sourceFlightId', this.value)"
              class="w-full px-2.5 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-extrabold text-slate-900 outline-none focus:border-indigo-500">
              ${evaluatedFlights
                .map(
                  (f) =>
                    `<option value="${escapeHtml(f.id)}" ${f.id === srcFlight.id ? "selected" : ""}>${escapeHtml(f.flightName)} (${escapeHtml(f.courseCombo)} • ${f.players.length} người)</option>`
                )
                .join("")}
            </select>
          </div>
          <div>
            <label class="block text-[11px] font-bold text-slate-600 mb-1">Chọn Golfer ở Flight 1</label>
            <select onchange="App.updateSwapGolfersField('sourcePlayerId', this.value)"
              class="w-full px-2.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-900 outline-none focus:border-indigo-500">
              ${srcPlayers
                .map(
                  (p) =>
                    `<option value="${escapeHtml(p.id)}" ${p.id === st.sourcePlayerId ? "selected" : ""}>${escapeHtml(formatPlayerOption(p))}</option>`
                )
                .join("")}
            </select>
          </div>
        </div>

        <!-- FLIGHT 2 -->
        <div class="rounded-2xl bg-white border border-slate-200 p-3.5 space-y-2.5 shadow-xs">
          <div class="flex items-center justify-between">
            <span class="text-[11px] font-black uppercase tracking-wide text-indigo-800">2. Nhóm Đích (Flight 2)</span>
            <span class="px-2 py-0.5 rounded-md bg-amber-100 text-amber-950 text-[10px] font-extrabold">⛳ ${escapeHtml(tgtFlight.stats.courseData.name)}</span>
          </div>
          <div>
            <label class="block text-[11px] font-bold text-slate-600 mb-1">Chọn Flight 2</label>
            <select onchange="App.updateSwapGolfersField('targetFlightId', this.value)"
              class="w-full px-2.5 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-extrabold text-slate-900 outline-none focus:border-indigo-500">
              ${tgtFlights
                .map(
                  (f) =>
                    `<option value="${escapeHtml(f.id)}" ${f.id === tgtFlight.id ? "selected" : ""}>${escapeHtml(f.flightName)} (${escapeHtml(f.courseCombo)} • ${f.players.length} người)</option>`
                )
                .join("")}
            </select>
          </div>
          <div>
            <label class="block text-[11px] font-bold text-slate-600 mb-1">Chọn Golfer đổi ngược (hoặc chuyển 1 chiều)</label>
            <select onchange="App.updateSwapGolfersField('targetPlayerId', this.value)"
              class="w-full px-2.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-900 outline-none focus:border-indigo-500">
              ${tgtPlayers
                .map(
                  (p) =>
                    `<option value="${escapeHtml(p.id)}" ${p.id === st.targetPlayerId ? "selected" : ""}>${escapeHtml(formatPlayerOption(p))}</option>`
                )
                .join("")}
              ${
                canMoveOneWay
                  ? `<option value="__MOVE__" ${isMoveOnly ? "selected" : ""}>➕ Chỉ chuyển sang ${escapeHtml(tgtFlight.flightName)} (không đổi ngược)</option>`
                  : ""
              }
            </select>
            ${
              tgtPlayers.length >= 5
                ? `<p class="text-[11px] font-semibold text-amber-700 mt-1">ℹ️ ${escapeHtml(tgtFlight.flightName)} đã đủ tối đa 5 Golfer — chỉ có thể đổi chéo 2 Golfer.</p>`
                : ""
            }
          </div>
        </div>
      </div>

      <!-- XEM TRƯỚC KẾT QUẢ ĐỔI -->
      <div class="rounded-2xl bg-indigo-50/70 border border-indigo-200 p-3.5 space-y-2">
        <div class="text-[11px] font-black uppercase tracking-wide text-indigo-900">
          ${isMoveOnly ? "Xem trước chuyển Golfer (1 chiều)" : "Xem trước đổi chéo 2 Golfer"}
        </div>
        ${renderPlayerBadgeCard(srcPlayer, srcFlight, tgtFlight)}
        ${!isMoveOnly ? renderPlayerBadgeCard(tgtPlayer, tgtFlight, srcFlight) : ""}
        ${
          isMoveOnly && srcPlayers.length === 1
            ? `<div class="rounded-xl bg-sky-50 border border-sky-200 p-3 text-xs text-sky-900 font-semibold leading-relaxed">
                ℹ️ <strong>Lưu ý:</strong> ${escapeHtml(srcFlight.flightName)} chỉ còn 1 Golfer — sau khi chuyển sang ${escapeHtml(tgtFlight.flightName)}, <strong>${escapeHtml(srcFlight.flightName)} (trống) sẽ tự động được xóa</strong>.
              </div>`
            : ""
        }
      </div>

      ${
        hasScoresInvolved
          ? `<div class="rounded-xl bg-amber-50 border border-amber-300 p-3 text-xs text-amber-950 font-semibold leading-relaxed">
              ⚠️ <strong>Lưu ý về điểm số:</strong> Golfer được chọn đã có điểm hố. Hệ thống sẽ <strong>chuyển toàn bộ điểm đã nhập đi kèm theo đúng Golfer</strong> sang nhóm mới.${
                differentCourse
                  ? ` Vì 2 nhóm đang đánh <strong>2 cụm sân khác nhau (${escapeHtml(srcFlight.courseCombo)} ↔ ${escapeHtml(tgtFlight.courseCombo)})</strong>, chỉ những hố trùng giữa 2 cụm sân mới được giữ lại.`
                  : ""
              }
            </div>`
          : ""
      }

      <div class="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-200">
        <button type="button" onclick="App.closeSwapGolfersModal()" ${isBusy ? "disabled" : ""}
          class="px-4 py-2.5 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs sm:text-sm font-bold transition">
          Hủy
        </button>
        <button type="button" onclick="App.confirmSwapGolfers()" ${isBusy || !srcPlayer || (!isMoveOnly && !tgtPlayer) ? "disabled" : ""}
          class="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs sm:text-sm font-black shadow-sm transition active:scale-95">
          ${
            isBusy
              ? "⏳ Đang lưu..."
              : isMoveOnly
                ? "➔ Xác Nhận Chuyển Golfer"
                : "⇄ Xác Nhận Đổi 2 Golfer"
          }
        </button>
      </div>
    `;

    modal.classList.remove("hidden");
  },

  // ==========================================================================
  // 3. QUẢN LÝ TRẬN ĐẤU ĐỐI KHÁNG (HỖ TRỢ 1–3 NGÀY & ĐA SÂN AB/BC/CA)
  // ==========================================================================
  updateAdminTeamLabels(app) {
    if (!app.state.tournament) return;
    const s = app.state.tournament.settings;
    const lblA = document.getElementById("form-label-team-a");
    const lblB = document.getElementById("form-label-team-b");
    if (lblA) lblA.textContent = s.teamAName;
    if (lblB) lblB.textContent = s.teamBName;
  },

  renderAdminDay2PrivacyCard(app) {
    if (!app.state.tournament || !app.state.evaluation || app.state.evaluation.mode !== "matchplay") return;
    const isPublic = Boolean(app.state.tournament.settings.showDay2Public);
    const laterCount = app.state.evaluation.day2.totalMatches + app.state.evaluation.day3.totalMatches;
    const pill = document.getElementById("admin-day2-status-pill");
    const desc = document.getElementById("admin-day2-status-desc");
    const btn = document.getElementById("btn-toggle-day2-public");
    if (!pill || !desc || !btn) return;

    if (isPublic) {
      pill.className = "px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-emerald-100 text-emerald-900";
      pill.textContent = "🌐 Đang công khai";
      desc.innerHTML = `Toàn bộ <strong>${laterCount} cặp đấu các ngày tiếp theo</strong> đang hiển thị công khai trên Bảng Tổng Sắp.`;
      btn.className = "w-full py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 text-xs sm:text-sm font-extrabold transition";
      btn.textContent = "🔒 Ẩn Lại Lịch Đấu Ngày Tiếp Theo (Chỉ Admin Xem)";
    } else {
      pill.className = "px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-slate-900 text-amber-300";
      pill.textContent = "🔒 Đang giấu kín";
      desc.innerHTML = `<strong>${laterCount} cặp đấu các ngày tiếp theo</strong> đang ẩn hoàn toàn khỏi trang công khai cho đến khi bạn bấm Công Khai.`;
      btn.className = "w-full py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-300 text-xs sm:text-sm font-extrabold shadow-sm transition";
      btn.textContent = "👁 Công Khai Lên Bảng Tổng Sắp";
    }
  },

  renderAdminMatchesList(app) {
    if (!app.state.evaluation || app.state.evaluation.mode !== "matchplay") return;
    const ev = app.state.evaluation;
    const { settings } = app.state.tournament;
    const shortA = getTeamShort(settings.teamAName, "Đội A");
    const shortB = getTeamShort(settings.teamBName, "Đội B");

    const toggleBtn = document.getElementById("btn-toggle-admin-pins");
    if (toggleBtn) {
      toggleBtn.innerHTML = app.state.showAdminPins ? `<span>🙈 Ẩn mã trận</span>` : `<span>👁 Hiện mã trận</span>`;
    }

    const dayTabsEl = document.getElementById("admin-day-tabs");
    if (dayTabsEl) {
      if (!ev.hasMultiDay) {
        dayTabsEl.classList.add("hidden");
        app.state.adminDayFilter = "all";
      } else {
        dayTabsEl.classList.remove("hidden");
        const isDay2Public = Boolean(settings.showDay2Public);
        const tabs = [
          { d: "1", l: `Ngày 1 (${ev.day1.totalMatches})` },
          { d: "2", l: `Ngày 2 (${ev.day2.totalMatches})${isDay2Public ? "" : " 🔒"}` },
          ...(ev.effectiveDaysCount >= 3
            ? [{ d: "3", l: `Ngày 3 (${ev.day3.totalMatches})${isDay2Public ? "" : " 🔒"}` }]
            : []),
          { d: "all", l: `Tất cả (${ev.totalMatches})` }
        ];
        dayTabsEl.innerHTML = tabs
          .map(
            (t) =>
              `<button type="button" onclick="App.setAdminDayFilter('${t.d}')" class="admin-day-tab px-3 py-1.5 rounded-lg transition ${
                app.state.adminDayFilter === t.d ? "bg-slate-900 text-amber-300 shadow-sm" : "text-slate-600 hover:text-slate-900"
              }">${escapeHtml(t.l)}</button>`
          )
          .join("");
      }
    }

    const dayFiltered = ev.evaluatedMatches.filter((m) => {
      if (app.state.adminDayFilter === "all") return true;
      return String(m.day) === app.state.adminDayFilter;
    });

    const rawSearch = String(app.state.adminMatchSearchQuery || "");
    const searchInput = document.getElementById("admin-match-search-input");
    if (searchInput && document.activeElement !== searchInput && searchInput.value !== rawSearch) {
      searchInput.value = rawSearch;
    }
    const q = normalizeSearchKey(rawSearch);
    const list = q
      ? dayFiltered.filter((m) => {
          const hay = normalizeSearchKey(
            [
              m.matchCode,
              m.matchNumber,
              m.pin,
              m.courseCombo,
              ...(m.teamAPlayers || []).map((p) => p.name),
              ...(m.teamBPlayers || []).map((p) => p.name)
            ]
              .filter(Boolean)
              .join(" ")
          );
          return hay.includes(q);
        })
      : dayFiltered;

    const countEl = document.getElementById("admin-matches-count");
    if (countEl) {
      countEl.textContent = q ? `${list.length}/${dayFiltered.length}` : String(list.length);
    }

    const container = document.getElementById("admin-matches-list");
    if (!container) return;
    if (list.length === 0) {
      container.innerHTML = q
        ? `<div class="text-center py-8 text-xs sm:text-sm text-slate-500 bg-slate-50 rounded-xl border border-dashed border-slate-200 space-y-2">
            <div>Không tìm thấy trận đấu khớp "<strong>${escapeHtml(rawSearch.trim())}</strong>".</div>
            <button type="button" onclick="App.clearAdminMatchSearch()" class="px-3 py-1 rounded-lg bg-white border border-slate-300 text-slate-700 text-xs font-bold hover:bg-slate-100">Xóa tìm kiếm</button>
          </div>`
        : `<div class="text-center py-8 text-sm text-slate-400">Chưa có trận đấu nào. Dùng biểu mẫu ở dưới hoặc nạp file Excel để thêm mới.</div>`;
      return;
    }

    container.innerHTML = list
      .map((m) => {
        const s = m.stats;
        const course = s.courseData;
        const safeId = escapeJsStr(m.id);
        const lockState = MatchPlayEngine.getMatchLockState(m, s, settings, DataService.nowServer());
        const namesA = m.teamAPlayers.map((p) => `${p.name} (${p.hdc})`).join(" & ");
        const namesB = m.teamBPlayers.map((p) => `${p.name} (${p.hdc})`).join(" & ");
        const upLabel = MatchPlayEngine.getStartingUpLabel(s.startingUp, shortA, shortB);
        const pinBadge = app.state.showAdminPins
          ? `<span class="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-900 font-mono text-xs font-black">Mã: ${escapeHtml(m.pin)}</span>`
          : `<span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-500 font-mono text-xs font-bold">Mã: ••••</span>`;

        return `
          <div class="rounded-xl border ${lockState.isLocked ? "border-rose-200 bg-rose-50/20" : "border-slate-200"} p-3.5 hover:border-slate-300 transition flex flex-col gap-2.5">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="px-2 py-0.5 rounded-md bg-slate-900 text-white text-[11px] font-black">${escapeHtml(m.matchCode)}</span>
                <span class="px-2 py-0.5 rounded-md ${m.format === "4B" ? "bg-amber-100 text-amber-900" : "bg-slate-100 text-slate-700"} text-[11px] font-black">${escapeHtml(m.format)}</span>
                <span class="px-2 py-0.5 rounded-md bg-amber-50 text-amber-900 border border-amber-200 text-[11px] font-extrabold">⛳ ${escapeHtml(course.name)}</span>
                ${pinBadge}
                ${lockState.isLocked ? `<span class="px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 text-[10px] font-black">🔒 Đã khóa</span>` : ""}
                <span class="text-[11px] font-bold text-slate-500">${ev.hasMultiDay ? `N${m.day} • ` : ""}${escapeHtml(upLabel)}</span>
              </div>
              <span class="text-xs font-extrabold text-slate-700">${escapeHtml(s.shortStatus)} (${escapeHtml(s.thruLabel)})</span>
            </div>

            <div class="text-xs sm:text-sm font-bold leading-relaxed">
              <span class="text-orange-700">${escapeHtml(namesA)}</span>
              <span class="text-slate-400 font-normal mx-1.5">vs</span>
              <span class="text-blue-900">${escapeHtml(namesB)}</span>
            </div>

            <div class="flex items-center justify-between gap-2 flex-wrap pt-1.5 border-t border-slate-100">
              <label class="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600">
                <span>🚩 XP (${escapeHtml(course.id)}):</span>
                <select ${lockState.isLocked ? "disabled" : ""} onchange="App.updateAdminMatchStartHole('${safeId}', this.value)" class="px-2 py-1 rounded-lg border border-slate-300 bg-slate-50 text-xs font-extrabold text-slate-900 outline-none">
                  ${course.holeNumbers.map((hNum) => `<option value="${hNum}" ${hNum === s.startHole ? "selected" : ""}>Hố ${hNum}</option>`).join("")}
                </select>
              </label>
              <div class="flex items-center gap-1.5 flex-wrap">
                <button type="button" onclick="App.toggleAdminEntityLock('${safeId}')" class="px-2.5 py-1.5 rounded-lg text-xs font-extrabold transition ${
                  lockState.isLocked ? "bg-amber-400 hover:bg-amber-500 text-slate-950" : "bg-slate-800 hover:bg-slate-900 text-amber-300"
                }">
                  ${lockState.isLocked ? "🔓 Mở khóa" : "🔒 Khóa điểm"}
                </button>
                <button type="button" onclick="App.enterCaddieMatch('${safeId}')" class="px-3 py-1.5 rounded-lg bg-orange-50 hover:bg-orange-100 text-orange-800 text-xs font-bold transition">
                  Mở Caddie
                </button>
                <button type="button" onclick="App.editAdminMatch('${safeId}')" class="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold transition">
                  Sửa / Thay người
                </button>
                <button type="button" onclick="App.deleteAdminMatch('${safeId}')" class="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold transition">
                  Xóa
                </button>
              </div>
            </div>
          </div>
        `;
      })
      .join("");
  },

  // ==========================================================================
  // 4. KHÓA TOÀN GIẢI, ĐỔI DATABASE, PREVIEW EXCEL & SAO LƯU ROLLBACK
  // ==========================================================================
};
