import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, afterEach } from "vitest";

import { App } from "../js/main.js";
import { createBlankTournament, DataService } from "../js/services/data-service.js";
import { StrokePlayEngine } from "../js/engines/stroke-play-engine.js";
import { MatchPlayEngine } from "../js/engines/match-play-engine.js";
import {
  buildTvRotationSequence,
  detectTvTickerEvents,
  captureTvScoreSnapshot,
  tvModeMixin
} from "../js/app/tv-mode.js";
import { strokeViewMixin } from "../js/ui/leaderboard/stroke-view.js";
import { matchViewMixin } from "../js/ui/leaderboard/match-view.js";
import { strokeTeamViewMixin } from "../js/ui/leaderboard/team-view.js";
import { scorecardModalMixin } from "../js/ui/leaderboard/scorecard-modal.js";
import { LEADERBOARD_MATCHPLAY_INNER_HTML } from "../js/ui/matchplay-templates.js";
import { modalsUtilsMixin } from "../js/app/modals-utils.js";
import { caddieActionsMixin } from "../js/app/caddie-actions.js";
import { backupToolsMixin } from "../js/app/backup-tools.js";
import { navigationMixin } from "../js/app/navigation.js";
import { adminScorecardScanActionsMixin } from "../js/app/admin/scorecard-scan-actions.js";
import { syncPollingMixin } from "../js/services/data/sync/polling.js";
import * as appHelpers from "../js/app/helpers.js";

const ROOT = process.cwd();

function makeMockEl(id = "") {
  const classes = new Set();
  return {
    id,
    value: "",
    textContent: "",
    innerHTML: "",
    placeholder: "",
    readOnly: false,
    disabled: false,
    dataset: {},
    children: [],
    className: "",
    classList: {
      add: (...names) => names.forEach((n) => n && classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      toggle: (n, force) => {
        if (force === undefined) {
          if (classes.has(n)) classes.delete(n);
          else classes.add(n);
          return classes.has(n);
        }
        if (force) classes.add(n);
        else classes.delete(n);
        return Boolean(force);
      },
      contains: (n) => classes.has(n)
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    insertBefore(node, refNode) {
      const prevIdx = this.children.indexOf(node);
      if (prevIdx >= 0) this.children.splice(prevIdx, 1);
      const refIdx = refNode ? this.children.indexOf(refNode) : -1;
      if (refIdx >= 0) this.children.splice(refIdx, 0, node);
      else this.children.push(node);
      return node;
    },
    removeChild(node) {
      const idx = this.children.indexOf(node);
      if (idx >= 0) this.children.splice(idx, 1);
      return node;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    focus: vi.fn(),
    select: vi.fn()
  };
}

function makePeoriaTournament({ revealPublic = false, resultStatus = "LIVE" } = {}) {
  const base = createBlankTournament({
    name: "Giải Peoria Gala 2027",
    formatType: "stroke_peoria",
    courseCombo: "AB",
    adminPin: "8386"
  });
  base.settings.resultStatus = resultStatus;
  base.settings.peoriaConfig = {
    ...(base.settings.peoriaConfig || {}),
    revealPublic
  };
  base.settings.teamCompetition = {
    ...(base.settings.teamCompetition || {}),
    enabled: true
  };
  base.flights = [
    {
      id: "fl_01",
      order: 1,
      day: 1,
      flightNumber: 1,
      flightName: "Flight 01",
      pin: "101",
      teeTime: "07:00",
      courseCombo: "AB",
      startHole: 1,
      players: [
        { id: "p1", name: "Nguyễn Văn A", hdc: 12, club: "CLB A", teamDivision: "A" },
        { id: "p2", name: "Trần Văn B", hdc: 18, club: "CLB B", teamDivision: "B" }
      ],
      scores: {
        p1: { 1: 4, 2: 3, 3: 4 },
        p2: { 1: 5, 2: 4, 3: 5 }
      }
    }
  ];
  return DataService.normalizeTournament(base);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Revadir Đợt 2 — H-03, M-03, H-04, M-01, M-02, M-04", () => {
  it("H-03: TV Mode luôn khóa rò rỉ kết quả Peoria, Team, Ticker & xoay vòng kể cả khi adminUnlocked=true", () => {
    const t = makePeoriaTournament({ revealPublic: false, resultStatus: "LIVE" });
    const ev = StrokePlayEngine.evaluateTournament(t);

    const rot = buildTvRotationSequence(t, ev);
    expect(rot).toHaveLength(1);
    expect(rot[0].label).toBe("Chờ Công Bố Peoria");

    const prevSnap = captureTvScoreSnapshot(t, ev);
    const nextT = JSON.parse(JSON.stringify(t));
    nextT.flights[0].scores.p1["4"] = 3;
    const nextEv = StrokePlayEngine.evaluateTournament(nextT);
    const nextSnap = captureTvScoreSnapshot(nextT, nextEv);
    expect(detectTvTickerEvents(prevSnap, nextSnap, nextT, nextEv)).toEqual([]);

    const els = new Map([
      ["stroke-competition-tabs", makeMockEl("stroke-competition-tabs")],
      ["stroke-individual-panel", makeMockEl("stroke-individual-panel")],
      ["stroke-team-panel", makeMockEl("stroke-team-panel")],
      ["stroke-leaderboard-body", makeMockEl("stroke-leaderboard-body")],
      ["stroke-empty-state", makeMockEl("stroke-empty-state")],
      ["tv-ticker", makeMockEl("tv-ticker")],
      ["tv-ticker-icon", makeMockEl("tv-ticker-icon")],
      ["tv-ticker-tag", makeMockEl("tv-ticker-tag")],
      ["tv-ticker-text", makeMockEl("tv-ticker-text")]
    ]);
    vi.stubGlobal("document", {
      title: "",
      getElementById: (id) => els.get(id) || null,
      querySelectorAll: () => []
    });

    const appHost = {
      state: {
        tvMode: true,
        adminUnlocked: true,
        systemAdminLoggedIn: true,
        tournament: t,
        evaluation: ev,
        strokeCompetitionTab: "team",
        strokeDisplayMode: "table",
        strokeDivisionTab: "gross",
        tvRankDeltaMap: { p1: 2 }
      },
      _tvTickerQueue: [{ tag: "BIRDIE", text: "leaked" }],
      _tvActiveTickerEvent: { tag: "OLD" },
      _tvScoreSnapshot: prevSnap,
      _renderTvChrome: vi.fn(),
      _scheduleTvPagingRecalc: vi.fn()
    };

    strokeViewMixin.renderStrokeLeaderboard(appHost, new Set(), { forceFullRender: true });
    expect(els.get("stroke-competition-tabs").classList.contains("hidden")).toBe(true);
    expect(els.get("stroke-leaderboard-body").dataset.shellMode).toBe("peoria_hidden");
    expect(els.get("stroke-leaderboard-body").innerHTML).not.toContain("Nguyễn Văn A");
    expect(els.get("stroke-leaderboard-body").innerHTML).toContain("tv-hide");

    tvModeMixin._onTvDataUpdated.call(appHost, nextT, nextEv);
    expect(appHost.state.tvRankDeltaMap).toEqual({});
    expect(appHost._tvTickerQueue).toEqual([]);
    expect(appHost._tvActiveTickerEvent).toBeNull();
    expect(appHost._tvScoreSnapshot).toBeNull();
    expect(els.get("tv-ticker").classList.contains("hidden")).toBe(true);

    // Kiểm tra nhãn header TV Mode khi Peoria đang ẩn
    expect(tvModeMixin._getTvActiveTabLabel.call(appHost)).toBe("Chờ Công Bố Peoria");

    // Scorecard modal trên TV Mode cũng phải ẩn Peoria kể cả adminUnlocked=true
    const scBody = makeMockEl("sc-modal-body");
    els.set("sc-modal-body", scBody);
    els.set("sc-match-label", makeMockEl("sc-match-label"));
    els.set("sc-match-meta", makeMockEl("sc-match-meta"));
    els.set("sc-match-title", makeMockEl("sc-match-title"));
    scorecardModalMixin.renderGolferScorecardModal(appHost, "p1");
    expect(scBody.innerHTML).toContain("Peoria");
    expect(scBody.innerHTML).not.toContain("Nguyễn Văn A");

    // Khi Peoria đã revealPublic=true -> TV mở lại rotation bình thường
    const revealedT = makePeoriaTournament({ revealPublic: true, resultStatus: "LIVE" });
    const revealedEv = StrokePlayEngine.evaluateTournament(revealedT);
    expect(buildTvRotationSequence(revealedT, revealedEv).some((r) => r.label === "Best Gross")).toBe(true);

    // Match Play Ngày 2/3 bị ẩn: không rò rỉ TV Ticker từ máy Admin & badge luôn là Ngày 1
    const mpT = createBlankTournament({ name: "MP TV", formatType: "match_scratch", courseCombo: "AB" });
    mpT.settings.multiDayMatchPlay = true;
    mpT.settings.showDay2Public = false;
    mpT.matches = [
      {
        id: "d1_m01",
        order: 1,
        day: 1,
        matchNumber: 1,
        format: "Fourball",
        courseCombo: "AB",
        startHole: 1,
        teamAPlayers: [{ name: "A1", hdc: 10 }],
        teamBPlayers: [{ name: "B1", hdc: 10 }],
        holes: { 1: "TIGER" }
      },
      {
        id: "d2_m01",
        order: 2,
        day: 2,
        matchNumber: 1,
        format: "SM",
        courseCombo: "BC",
        startHole: 1,
        teamAPlayers: [{ name: "A2", hdc: 10 }],
        teamBPlayers: [{ name: "B2", hdc: 10 }],
        holes: { 10: "TIGER" }
      }
    ];
    const mpNorm1 = DataService.normalizeTournament(mpT);
    const mpEv1 = MatchPlayEngine.evaluateTournament(mpNorm1);
    const mpSnap1 = captureTvScoreSnapshot(mpNorm1, mpEv1);
    const mpNorm2 = JSON.parse(JSON.stringify(mpNorm1));
    mpNorm2.matches[1].holes = { 10: "LION", 11: "LION" };
    const mpEv2 = MatchPlayEngine.evaluateTournament(mpNorm2);
    const mpSnap2 = captureTvScoreSnapshot(mpNorm2, mpEv2);
    expect(mpSnap1.matchStateById.d2_m01).toBeUndefined();
    expect(detectTvTickerEvents(mpSnap1, mpSnap2, mpNorm2, mpEv2)).toEqual([]);
    expect(
      tvModeMixin._getTvActiveTabLabel.call({
        state: { tournament: mpNorm1, evaluation: mpEv1, leaderboardDay: "2" }
      })
    ).toBe("Đối Kháng • Ngày 1");
  });

  it("M-03: BXH Match Play có ô tìm kiếm hoạt động, ẩn nút Admin khỏi khán giả & TV, bỏ qua tab Đồng Đội trống trên TV", () => {
    expect(LEADERBOARD_MATCHPLAY_INNER_HTML).toContain('id="match-search-input"');
    expect(LEADERBOARD_MATCHPLAY_INNER_HTML).toContain('App.onMatchSearchInput(this.value)');
    expect(LEADERBOARD_MATCHPLAY_INNER_HTML).toContain('id="matches-empty-admin-btn"');
    expect(typeof App.onMatchSearchInput).toBe("function");

    const t = createBlankTournament({ name: "Match Test", formatType: "match_scratch", courseCombo: "AB" });
    t.settings.multiDayMatchPlay = true;
    t.settings.showDay2Public = false;
    t.matches = [
      {
        id: "d1_m01",
        order: 1,
        day: 1,
        matchNumber: 1,
        format: "Fourball",
        courseCombo: "AB",
        startHole: 1,
        teamAPlayers: [{ name: "Nguyễn Minh", hdc: 10 }],
        teamBPlayers: [{ name: "Phạm Hải", hdc: 12 }],
        holes: {}
      },
      {
        id: "d2_m01",
        order: 2,
        day: 2,
        matchNumber: 1,
        format: "SM",
        courseCombo: "BC",
        startHole: 1,
        teamAPlayers: [{ name: "Lê Anh", hdc: 9 }],
        teamBPlayers: [{ name: "Đỗ Bình", hdc: 11 }],
        holes: {}
      }
    ];
    const ev = MatchPlayEngine.evaluateTournament(DataService.normalizeTournament(t));

    const els = new Map([
      ["matches-grid", makeMockEl("matches-grid")],
      ["matches-empty", makeMockEl("matches-empty")],
      ["matches-empty-title", makeMockEl("matches-empty-title")],
      ["matches-empty-desc", makeMockEl("matches-empty-desc")],
      ["matches-empty-admin-btn", makeMockEl("matches-empty-admin-btn")],
      ["match-search-input", makeMockEl("match-search-input")],
      ["lb-total-matches-pill", makeMockEl("lb-total-matches-pill")],
      ["lb-section-heading", makeMockEl("lb-section-heading")]
    ]);
    vi.stubGlobal("document", {
      activeElement: null,
      createElement: (tag) => makeMockEl(tag),
      getElementById: (id) => els.get(id) || null,
      querySelectorAll: () => []
    });

    const viewerHost = {
      state: {
        tvMode: false,
        adminUnlocked: false,
        systemAdminLoggedIn: false,
        tournament: DataService.normalizeTournament(t),
        evaluation: ev,
        leaderboardDay: "2",
        leaderboardFilter: "all",
        matchSearchQuery: ""
      }
    };
    matchViewMixin.renderMatchLeaderboard(viewerHost, new Set(), { forceFullRender: true });
    expect(els.get("matches-empty-admin-btn").classList.contains("hidden")).toBe(true);

    // Lọc theo tên có khớp -> hiện 1 trận; không khớp -> ẩn nút Admin
    viewerHost.state.leaderboardDay = "1";
    viewerHost.state.matchSearchQuery = "Nguyễn Minh";
    matchViewMixin.renderMatchLeaderboard(viewerHost, new Set(), { forceFullRender: true });
    expect(els.get("lb-total-matches-pill").textContent).toBe("1 trận");

    viewerHost.state.matchSearchQuery = "khong-ton-tai";
    matchViewMixin.renderMatchLeaderboard(viewerHost, new Set(), { forceFullRender: true });
    expect(els.get("matches-empty-admin-btn").classList.contains("hidden")).toBe(true);

    // TV Mode bỏ qua tab Đồng Đội khi chưa gán VĐV (totalAssignedGolfers === 0)
    const strokeT = createBlankTournament({ name: "Team Empty", formatType: "stroke_net", courseCombo: "AB" });
    strokeT.settings.teamCompetition.enabled = true;
    const strokeEv = {
      grossLeaderboard: [{ id: "g1" }],
      netLeaderboard: [{ id: "g1" }],
      divisions: [],
      teamCompetition: {
        enabled: true,
        totalAssignedGolfers: 0,
        teams: [{ clubKey: "c1", clubName: "CLB A" }],
        divisions: [],
        config: { title: "Đồng Đội" },
        targetRosterTotal: 12
      }
    };
    const tvRot = buildTvRotationSequence(strokeT, strokeEv);
    expect(tvRot.some((item) => item.type === "stroke_team")).toBe(false);

    // team-view ẩn nút Admin với khán giả công khai
    const teamPanel = makeMockEl("stroke-team-panel");
    els.set("stroke-team-panel", teamPanel);
    strokeTeamViewMixin.renderStrokeTeamCompetition(
      {
        state: {
          tvMode: false,
          adminUnlocked: false,
          systemAdminLoggedIn: false,
          evaluation: strokeEv
        }
      },
      { forceFullRender: true }
    );
    expect(teamPanel.innerHTML).not.toContain("openPinModal('admin')");
    expect(teamPanel.innerHTML).toContain("tv-hide");

    // stroke-view ẩn #stroke-leaderboard-body & nút Admin khi rỗng
    const strokeBody = makeMockEl("stroke-leaderboard-body");
    const strokeEmpty = makeMockEl("stroke-empty-state");
    const strokeEmptyDesc = makeMockEl("stroke-empty-desc");
    const strokeEmptyBtn = makeMockEl("stroke-empty-admin-btn");
    els.set("stroke-leaderboard-body", strokeBody);
    els.set("stroke-empty-state", strokeEmpty);
    els.set("stroke-empty-desc", strokeEmptyDesc);
    els.set("stroke-empty-admin-btn", strokeEmptyBtn);
    strokeViewMixin.renderStrokeLeaderboard(
      {
        state: {
          tvMode: true,
          adminUnlocked: true,
          systemAdminLoggedIn: true,
          tournament: DataService.normalizeTournament(strokeT),
          evaluation: StrokePlayEngine.evaluateTournament(DataService.normalizeTournament(strokeT)),
          strokeCompetitionTab: "individual",
          strokeDisplayMode: "table"
        }
      },
      new Set(),
      { forceFullRender: true }
    );
    expect(strokeBody.classList.contains("hidden")).toBe(true);
    expect(strokeEmptyBtn.classList.contains("hidden")).toBe(true);

    // Admin thật (tvMode=false, adminUnlocked=true) trên giải rỗng PHẢI thấy nút Admin ở cả 3 view
    strokeViewMixin.renderStrokeLeaderboard(
      {
        state: {
          tvMode: false,
          adminUnlocked: true,
          systemAdminLoggedIn: false,
          tournament: DataService.normalizeTournament(strokeT),
          evaluation: StrokePlayEngine.evaluateTournament(DataService.normalizeTournament(strokeT)),
          strokeCompetitionTab: "individual",
          strokeDisplayMode: "table"
        }
      },
      new Set(),
      { forceFullRender: true }
    );
    expect(strokeEmptyBtn.classList.contains("hidden")).toBe(false);
    strokeTeamViewMixin.renderStrokeTeamCompetition(
      {
        state: { tvMode: false, adminUnlocked: true, systemAdminLoggedIn: false, evaluation: strokeEv }
      },
      { forceFullRender: true }
    );
    expect(teamPanel.innerHTML).toContain("openPinModal('admin')");

    // Deep-link/search đồng bộ vào #match-search-input và tìm theo mã trận
    const targetCode = String(ev.evaluatedMatches[0]?.matchCode || "#01");
    viewerHost.state.leaderboardDay = "1";
    viewerHost.state.matchSearchQuery = targetCode;
    matchViewMixin.renderMatchLeaderboard(viewerHost, new Set(), { forceFullRender: true });
    expect(els.get("match-search-input").value).toBe(targetCode);
    expect(els.get("lb-total-matches-pill").textContent).toBe("1 trận");
  });

  it("H-04: showPromptDialog/showAlertDialog hoạt động đúng, chống race khi flushFlightHoleDraft và sạch dialog native", async () => {
    const els = new Map([
      ["modal-app-confirm", makeMockEl("modal-app-confirm")],
      ["confirm-dialog-header", makeMockEl("confirm-dialog-header")],
      ["confirm-dialog-icon", makeMockEl("confirm-dialog-icon")],
      ["confirm-dialog-title", makeMockEl("confirm-dialog-title")],
      ["confirm-dialog-message", makeMockEl("confirm-dialog-message")],
      ["confirm-dialog-details", makeMockEl("confirm-dialog-details")],
      ["confirm-dialog-input-wrap", makeMockEl("confirm-dialog-input-wrap")],
      ["confirm-dialog-input", makeMockEl("confirm-dialog-input")],
      ["confirm-dialog-textarea", makeMockEl("confirm-dialog-textarea")],
      ["confirm-dialog-cancel", makeMockEl("confirm-dialog-cancel")],
      ["confirm-dialog-ok", makeMockEl("confirm-dialog-ok")]
    ]);
    vi.stubGlobal("document", {
      activeElement: null,
      getElementById: (id) => els.get(id) || null
    });

    const host = {
      ...modalsUtilsMixin,
      state: { confirmDialogOpen: false }
    };

    const p1 = host.showPromptDialog({ title: "Nhập lý do", defaultValue: "Gõ nhầm" });
    expect(els.get("confirm-dialog-input-wrap").classList.contains("hidden")).toBe(false);
    expect(els.get("confirm-dialog-input").value).toBe("Gõ nhầm");
    els.get("confirm-dialog-input").value = "Đối chiếu thẻ giấy";
    host.resolveConfirmDialog(true);
    expect(await p1).toBe("Đối chiếu thẻ giấy");
    expect(els.get("confirm-dialog-input-wrap").classList.contains("hidden")).toBe(true);

    // Chế độ multiline (copy PIN / Rules) dùng textarea giữ nguyên xuống dòng
    const pm = host.showPromptDialog({
      title: "Copy PIN",
      defaultValue: "Dòng 1\nDòng 2",
      readOnly: true,
      multiline: true
    });
    expect(els.get("confirm-dialog-textarea").classList.contains("hidden")).toBe(false);
    expect(els.get("confirm-dialog-textarea").value).toBe("Dòng 1\nDòng 2");
    host.resolveConfirmDialog(true);
    expect(await pm).toBe("Dòng 1\nDòng 2");

    // Chồng dialog: showConfirmDialog đè lên showPromptDialog đang mở -> prompt cũ resolve null
    const pOverlap = host.showPromptDialog({ title: "Cũ" });
    const cOverlap = host.showConfirmDialog({ title: "Mới" });
    expect(await pOverlap).toBeNull();
    host.resolveConfirmDialog(true);
    expect(await cOverlap).toBe(true);

    // _resetTournamentSessionState phải đóng #modal-app-confirm đang mở
    const pNav = host.showPromptDialog({ title: "Đang mở khi đổi giải" });
    navigationMixin._resetTournamentSessionState.call(host);
    expect(await pNav).toBeNull();
    expect(host.state.confirmDialogOpen).toBe(false);

    const p2 = host.showPromptDialog({ title: "Hủy" });
    host.resolveConfirmDialog(false);
    expect(await p2).toBeNull();

    const a1 = host.showAlertDialog({ title: "Cảnh báo", message: "Lỗi đồng bộ PIN" });
    expect(els.get("confirm-dialog-cancel").classList.contains("hidden")).toBe(true);
    host.resolveConfirmDialog(true);
    expect(await a1).toBe(true);

    // Chống đua 2 lệnh flushFlightHoleDraft cùng mở hộp thoại lý do Admin
    let resolveReason;
    const promptSpy = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveReason = resolve;
        })
    );
    const saveSpy = vi.spyOn(DataService, "setFlightHoleScores").mockResolvedValue({ ok: true });
    const caddieHost = {
      ...caddieActionsMixin,
      _caddieBatchTimers: {},
      _inflightHoleFlushes: new Map(),
      _savingHoleKeys: new Set(),
      handleConnectionUpdate: vi.fn(),
      _savePersistedCaddieDrafts: vi.fn(),
      showToast: vi.fn(),
      showPromptDialog: promptSpy,
      state: {
        currentSlug: "cup-test",
        view: "leaderboard",
        adminUnlocked: true,
        connection: {},
        tournament: { flights: [{ id: "fl_01", scores: { p1: { 1: 4, 2: 5 } } }] },
        evaluation: { evaluatedFlights: [] },
        caddiePendingDrafts: { fl_01: { 1: { p1: 5 } } }
      }
    };

    const call1 = caddieHost.flushFlightHoleDraft("fl_01", 1, true);
    const call2 = caddieHost.flushFlightHoleDraft("fl_01", 1, true);
    await Promise.resolve();
    expect(promptSpy).toHaveBeenCalledTimes(1);
    expect(caddieHost._savingHoleKeys.size).toBe(0);
    resolveReason("Sửa nhầm");
    const [r1, r2] = await Promise.all([call1, call2]);
    expect(r1).toBe(true);
    expect(r2).toBe(true);
    expect(saveSpy).toHaveBeenCalledTimes(1);

    // flushAllPendingCaddieDrafts chạy TUẦN TỰ qua 2 hố Admin sửa -> không hủy đè prompt hố 1
    let activePromptCount = 0;
    let maxConcurrentPrompts = 0;
    const seqPromptSpy = vi.fn(async () => {
      activePromptCount++;
      maxConcurrentPrompts = Math.max(maxConcurrentPrompts, activePromptCount);
      await Promise.resolve();
      activePromptCount--;
      return "Lý do hợp lệ";
    });
    caddieHost.showPromptDialog = seqPromptSpy;
    caddieHost.state.caddiePendingDrafts = { fl_01: { 1: { p1: 6 }, 2: { p1: 4 } } };
    const seqRes = await caddieHost.flushAllPendingCaddieDrafts();
    expect(seqRes).toEqual([true, true]);
    expect(maxConcurrentPrompts).toBe(1);
    expect(seqPromptSpy).toHaveBeenCalledTimes(2);

    // flushAllPendingCaddieDrafts({ skipInteractivePrompts: true }) không bật modal, giữ nháp sửa điểm cũ
    seqPromptSpy.mockClear();
    caddieHost.state.caddiePendingDrafts = { fl_01: { 1: { p1: 7 } } };
    await caddieHost.flushAllPendingCaddieDrafts({ skipInteractivePrompts: true });
    expect(seqPromptSpy).not.toHaveBeenCalled();
    expect(caddieHost.state.caddiePendingDrafts.fl_01[1].p1).toBe(7);

    // Quét tĩnh xác nhận không còn window.prompt/confirm/alert trực tiếp trong 8 module UI/action
    const targetFiles = [
      "js/app/caddie-actions.js",
      "js/app/backup-tools.js",
      "js/app/dashboard-actions.js",
      "js/app/admin/excel-pins.js",
      "js/app/admin/match-roster.js",
      "js/app/admin/stroke-roster.js",
      "js/app/admin/team-roster.js",
      "js/app/admin/tournament-setup.js"
    ];
    for (const rel of targetFiles) {
      const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
      expect(src, `${rel} still contains native dialog`).not.toMatch(/window\.(prompt|confirm|alert)\s*\(/);
    }
  });

  it("M-01: Chống auto-zoom iOS Safari (< 16px) trên các ô nhập/chọn mobile & CSS @supports", () => {
    const indexHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
    const styleCss = fs.readFileSync(path.join(ROOT, "style.css"), "utf8");
    const strokeKeypad = fs.readFileSync(path.join(ROOT, "js/ui/caddie/stroke-keypad.js"), "utf8");
    const singleEntry = fs.readFileSync(path.join(ROOT, "js/ui/caddie/single-player-entry.js"), "utf8");
    const matchEntry = fs.readFileSync(path.join(ROOT, "js/ui/caddie/match-entry.js"), "utf8");
    const strokeEntry = fs.readFileSync(path.join(ROOT, "js/ui/caddie/stroke-entry.js"), "utf8");
    const scanView = fs.readFileSync(path.join(ROOT, "js/ui/admin/scorecard-scan-view.js"), "utf8");

    expect(indexHtml).toMatch(/id="stroke-search-input"[\s\S]{0,260}text-base sm:text-sm/);
    expect(LEADERBOARD_MATCHPLAY_INNER_HTML).toMatch(/id="match-search-input"[\s\S]{0,260}text-base sm:text-sm/);
    expect(styleCss).toContain("@supports (-webkit-touch-callout: none)");
    expect(styleCss).toContain("body.tv-mode #stroke-leaderboard-body:not(.hidden):not(:empty)");
    expect(strokeKeypad).toContain("text-base sm:text-xs");
    expect(singleEntry).toContain("text-base sm:text-xs");
    expect(matchEntry).toContain("text-base sm:text-xs");
    expect(strokeEntry).toContain("text-base sm:text-[11px]");
    expect(scanView).toContain("text-base sm:text-[11px]");
    expect(scanView).toContain("image/heic,image/heif");
  });

  it("M-02: pageshow (BFCache) và online khôi phục đúng kết nối PocketBase cho cả viewer lẫn Caddie", () => {
    const handlers = new Map();
    vi.stubGlobal("window", {
      addEventListener: (name, fn) => handlers.set(name, fn)
    });
    vi.stubGlobal("document", {
      hidden: false,
      addEventListener: vi.fn()
    });

    const ctx = {
      ...syncPollingMixin,
      _lifecycleBound: false,
      mode: "firebase",
      engine: "pocketbase",
      tournamentSlug: "giai-pb",
      clientContext: { view: "leaderboard", tvMode: false },
      _pbTransportMode: "edge_rest",
      _lastSseHeartbeatAt: 0,
      _isPublicPocketBaseViewer: () => true,
      _isEcoPollingActive: () => true,
      _scheduleNextEcoPoll: vi.fn(),
      _refreshPocketBaseTransport: vi.fn(),
      fetchPocketBaseOnce: vi.fn(),
      flushOfflineQueue: vi.fn(),
      flushPendingAuditEvents: vi.fn(() => Promise.resolve()),
      _emitConnection: vi.fn()
    };

    ctx._bindLifecycleOptimizationEvents();
    // persisted=false phải bỏ qua
    handlers.get("pageshow")({ persisted: false });
    expect(ctx.fetchPocketBaseOnce).not.toHaveBeenCalled();

    // Viewer edge_rest BFCache resume
    handlers.get("pageshow")({ persisted: true });
    expect(ctx.fetchPocketBaseOnce).toHaveBeenCalledWith(false);
    expect(ctx._scheduleNextEcoPoll).toHaveBeenCalledTimes(1);

    // Caddie SSE BFCache resume
    ctx.clientContext.view = "caddie";
    ctx._pbTransportMode = "caddie_sse";
    ctx._isPublicPocketBaseViewer = () => false;
    handlers.get("pageshow")({ persisted: true });
    expect(ctx._refreshPocketBaseTransport).toHaveBeenCalledTimes(1);

    // Caddie online sau mất sóng 4G (heartbeat cũ -> refresh transport; heartbeat mới -> fetchPocketBaseOnce)
    ctx._lastSseHeartbeatAt = Date.now() - 60000;
    handlers.get("online")();
    expect(ctx._refreshPocketBaseTransport).toHaveBeenCalledTimes(2);

    ctx._lastSseHeartbeatAt = Date.now();
    handlers.get("online")();
    expect(ctx.fetchPocketBaseOnce).toHaveBeenCalledWith(false, { skipEdge: true });

    // Rớt sóng ngắn (<45s) có sự kiện offline -> online PHẢI gọi _refreshPocketBaseTransport chống SSE zombie
    handlers.get("offline")();
    handlers.get("online")();
    expect(ctx._refreshPocketBaseTransport).toHaveBeenCalledTimes(3);

    // Public TV Mode ẩn Peoria (_canAttachPocketBaseTvSse=false) -> online đi nhánh Edge + eco poll
    ctx.clientContext = { view: "leaderboard", tvMode: true };
    ctx._pbTransportMode = "edge_rest";
    ctx._isPublicPocketBaseViewer = () => true;
    ctx._canAttachPocketBaseTvSse = () => false;
    ctx.fetchPocketBaseOnce.mockClear();
    handlers.get("online")();
    expect(ctx.fetchPocketBaseOnce).toHaveBeenCalledWith(false);
  });

  it("M-04: copyHtmlResultForExcel gọi navigator.clipboard.write đồng bộ trước khi load module xong và fallback TSV khi bị chặn", async () => {
    let resolveExport;
    const exportModPromise = new Promise((resolve) => {
      resolveExport = resolve;
    });
    vi.spyOn(appHelpers, "loadOfficialExportService").mockReturnValue(exportModPromise);

    const writeSpy = vi.fn(() => Promise.resolve());
    const writeTextSpy = vi.fn(() => Promise.resolve());
    class MockClipboardItem {
      constructor(items) {
        this.items = items;
      }
    }
    vi.stubGlobal("ClipboardItem", MockClipboardItem);
    vi.stubGlobal("navigator", {
      clipboard: {
        write: writeSpy,
        writeText: writeTextSpy
      }
    });

    const host = {
      ...backupToolsMixin,
      state: {
        currentSlug: "giai-excel",
        tournament: { settings: {} },
        evaluation: {}
      },
      showToast: vi.fn()
    };

    const p = host.copyHtmlResultForExcel();
    // Phải gọi navigator.clipboard.write NGAY trong cùng turn click (chưa resolve loadOfficialExportService!)
    expect(writeSpy).toHaveBeenCalledTimes(1);

    resolveExport({
      resolveHtmlReportOptions: () => ({}),
      buildHtmlResultReport: () => ({ fragment: "<table></table>", tsv: "A\tB" })
    });
    expect(await p).toBe(true);

    // Fallback sang writeText(tsv) khi Safari chặn ClipboardItem
    vi.spyOn(appHelpers, "loadOfficialExportService").mockResolvedValue({
      resolveHtmlReportOptions: () => ({}),
      buildHtmlResultReport: () => ({ fragment: "<table></table>", tsv: "A\tB" })
    });
    writeSpy.mockRejectedValue(new Error("NotAllowedError"));
    expect(await host.copyHtmlResultForExcel()).toBe(true);
    expect(writeTextSpy).toHaveBeenCalledWith("A\tB");

    // Khi loadOfficialExportService bị reject -> trả false, không phát UnhandledPromiseRejection
    vi.spyOn(appHelpers, "loadOfficialExportService").mockRejectedValue(new Error("CHUNK_ERR"));
    writeSpy.mockImplementation(() => {
      throw new TypeError("ClipboardItem promise unsupported");
    });
    expect(await host.copyHtmlResultForExcel()).toBe(false);

    // Kiểm tra scoreScanHandleFiles hiển thị rõ thông báo .HEIC/.HEIF trên toast (không bị nuốt)
    vi.stubGlobal("createImageBitmap", undefined);
    vi.stubGlobal("URL", { createObjectURL: () => "blob:heic", revokeObjectURL: vi.fn() });
    vi.stubGlobal(
      "Image",
      class MockImg {
        set src(_) {
          queueMicrotask(() => this.onerror?.());
        }
      }
    );
    const scanToasts = [];
    const scanHost = {
      ...adminScorecardScanActionsMixin,
      state: {},
      showToast: (m) => scanToasts.push(m)
    };
    await scanHost.scoreScanHandleFiles({
      files: [{ name: "IMG_001.HEIC", type: "image/heic" }],
      value: "IMG_001.HEIC"
    });
    expect(scanToasts.some((m) => m.includes(".HEIC/.HEIF"))).toBe(true);
  });
});
