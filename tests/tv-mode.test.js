import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";

import { App } from "../js/main.js";
import { loadTvMode } from "../js/app/lazy-loaders.js";
import { DataService, createBlankTournament } from "../js/services/data-service.js";
import { StrokePlayEngine } from "../js/engines/stroke-play-engine.js";
import { LeaderboardUI } from "../js/ui/leaderboard-ui.js";
import { ADMIN_VIEW_INNER_HTML } from "../js/ui/admin-templates.js";
import {
  parseTvUrlParams,
  computeTvScale,
  computeTvPages,
  nextTvPage,
  buildTvRotationSequence,
  computeTvConnectionState,
  captureTvScoreSnapshot,
  detectTvTickerEvents,
  enqueueTvTickerEvents,
  computeTvRankDeltas,
  TV_DEFAULT_PAGE_SEC
} from "../js/app/tv-mode.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

function createStubDom({ requestFullscreenImpl = null, exitFullscreenImpl = null, wakeLockImpl = null } = {}) {
  const idMap = new Map();
  const docListeners = new Map();
  const winListeners = new Map();

  class FakeClassList {
    constructor(init = "") {
      this._set = new Set(String(init || "").split(/\s+/).filter(Boolean));
    }
    add(...cls) {
      cls.forEach((c) => c && this._set.add(c));
    }
    remove(...cls) {
      cls.forEach((c) => this._set.delete(c));
    }
    toggle(c, force) {
      if (force === undefined) {
        if (this._set.has(c)) this._set.delete(c);
        else this._set.add(c);
      } else if (force) this._set.add(c);
      else this._set.delete(c);
      return this._set.has(c);
    }
    contains(c) {
      return this._set.has(c);
    }
  }

  class FakeElement {
    constructor(id = "") {
      this.id = id;
      this.classList = new FakeClassList(id === "tv-fullscreen-prompt" || id === "sw-update-banner" ? "hidden" : "");
      this.style = {
        _props: {},
        setProperty: (k, v) => {
          this.style._props[k] = v;
        },
        removeProperty: (k) => {
          delete this.style._props[k];
        }
      };
      this.textContent = "";
      this.innerHTML = "";
      this.tagName = "DIV";
      this.scrollTop = 0;
      this.clientHeight = 0;
      this.scrollHeight = 0;
    }
    querySelector() {
      return null;
    }
    querySelectorAll() {
      return [];
    }
    scrollTo({ top = 0 } = {}) {
      this.scrollTop = top;
    }
  }

  const ids = [
    "tv-header",
    "tv-header-title",
    "tv-header-subtitle",
    "tv-header-logos",
    "tv-active-tab-badge",
    "tv-live-clock",
    "tv-ticker",
    "tv-ticker-icon",
    "tv-ticker-tag",
    "tv-ticker-text",
    "tv-footer",
    "tv-conn-dot",
    "tv-conn-text",
    "tv-pause-badge",
    "tv-page-wrap",
    "tv-page-indicator",
    "tv-page-progress-bar",
    "btn-tv-exit-float",
    "btn-tv-mode-label",
    "tv-fullscreen-prompt",
    "tv-sponsor-overlay",
    "sw-update-banner",
    "toast"
  ];
  ids.forEach((id) => idMap.set(id, new FakeElement(id)));

  const body = new FakeElement("body");
  const documentElement = new FakeElement("html");
  documentElement.requestFullscreen = requestFullscreenImpl || vi.fn(() => Promise.resolve());

  const documentMock = {
    hidden: false,
    visibilityState: "visible",
    activeElement: body,
    fullscreenElement: null,
    webkitFullscreenElement: null,
    body,
    documentElement,
    exitFullscreen: exitFullscreenImpl || vi.fn(() => Promise.resolve()),
    getElementById: (id) => idMap.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (evt, cb) => {
      if (!docListeners.has(evt)) docListeners.set(evt, new Set());
      docListeners.get(evt).add(cb);
    },
    removeEventListener: (evt, cb) => {
      docListeners.get(evt)?.delete(cb);
    },
    dispatchEvent: (ev) => {
      (docListeners.get(ev.type) || []).forEach((cb) => cb(ev));
    }
  };

  const windowMock = {
    innerWidth: 1920,
    innerHeight: 1080,
    location: { origin: "https://demo.test", pathname: "/giai-test", search: "", hash: "", protocol: "https:" },
    history: { replaceState: vi.fn(), pushState: vi.fn() },
    scrollTo: vi.fn(),
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    addEventListener: (evt, cb) => {
      if (!winListeners.has(evt)) winListeners.set(evt, new Set());
      winListeners.get(evt).add(cb);
    },
    removeEventListener: (evt, cb) => {
      winListeners.get(evt)?.delete(cb);
    },
    dispatchEvent: (ev) => {
      (winListeners.get(ev.type) || []).forEach((cb) => cb(ev));
    }
  };

  const navigatorMock = {
    onLine: true,
    ...(wakeLockImpl ? { wakeLock: wakeLockImpl } : {})
  };

  vi.stubGlobal("document", documentMock);
  vi.stubGlobal("window", windowMock);
  vi.stubGlobal("navigator", navigatorMock);

  return { documentMock, windowMock, navigatorMock, idMap, docListeners, winListeners };
}

function makeSampleStrokeData({ golfersPerDiv = [2, 0, 2], teamEnabled = false } = {}) {
  const t = createBlankTournament({
    name: "Giải TV Mode Test",
    formatType: "stroke_net",
    courseCombo: "AB",
    activeCourseCombos: ["AB"]
  });
  t.settings.teamCompetition.enabled = teamEnabled;
  t.settings.clubs = [
    { id: "c1", name: "CLB Hà Nội", logoUrl: "" },
    { id: "c2", name: "CLB Hải Phòng", logoUrl: "" }
  ];

  const divs = t.settings.divisions;
  const players = [];
  const scores = {};
  let pIdx = 1;
  golfersPerDiv.forEach((cnt, divIdx) => {
    const div = divs[divIdx];
    for (let i = 0; i < cnt; i++) {
      const pId = `p_${pIdx}`;
      const hdc = (div.minHdc ?? 0) + i;
      players.push({
        id: pId,
        name: `Golfer ${pIdx}`,
        club: pIdx % 2 === 0 ? "CLB Hà Nội" : "CLB Hải Phòng",
        hdc,
        divisionId: div.id,
        teamDivision: teamEnabled ? div.id.replace("div_", "").toUpperCase() : ""
      });
      scores[pId] = { "1": 4, "2": 4, "3": 3, "4": 5 };
      pIdx++;
    }
  });

  t.flights = [
    {
      id: "fl_01",
      flightNumber: 1,
      flightName: "Flight 01",
      courseCombo: "AB",
      startHole: 1,
      pin: "101",
      players,
      scores
    }
  ];
  const ev = StrokePlayEngine.evaluateTournament(t);
  return { t, ev };
}

afterEach(() => {
  try {
    if (App?.state?.tvMode) {
      App._unbindTvListeners?.();
      App._clearAllTvTimers?.();
      App.state.tvMode = false;
    }
  } catch {}
  App.state.confirmDialogOpen = false;
  App.state.view = "leaderboard";
  App.state.tournament = null;
  App.state.evaluation = null;
  App._tvScoreSnapshot = null;
  App._pendingUrlTvConfig = null;
  App._pendingUrlPin = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("TV Broadcast Mode (ANTIGRAVITY_TV_MODE.md)", () => {
  beforeAll(async () => {
    await loadTvMode(App);
  });

  it("1. setTvMode(true/false): bật class tv-mode, DataService.setClientContext và dọn sạch timer/listener khi tắt", () => {
    vi.useFakeTimers();
    const { documentMock, docListeners, winListeners } = createStubDom();
    const { t, ev } = makeSampleStrokeData();
    App.state.view = "leaderboard";
    App.state.tournament = t;
    App.state.evaluation = ev;

    const ctxSpy = vi.spyOn(DataService, "setClientContext").mockImplementation(() => {});
    const renderSpy = vi.spyOn(LeaderboardUI, "render").mockImplementation(() => {});

    App.state.strokeStatusFilter = "live";
    App.state.strokeCourseFilter = "AB";
    App.state.strokeSearchQuery = "abc";

    App.setTvMode(true, { skipFullscreen: true });

    expect(App.state.tvMode).toBe(true);
    expect(documentMock.body.classList.contains("tv-mode")).toBe(true);
    expect(ctxSpy).toHaveBeenCalledWith({ tvMode: true });
    expect(App.state.strokeStatusFilter).toBe("all");
    expect(App.state.strokeCourseFilter).toBe("all");
    expect(App.state.strokeSearchQuery).toBe("");
    expect(documentMock.documentElement.style._props["--tv-scale"]).toBe("1");
    expect(docListeners.get("fullscreenchange")?.size).toBe(1);
    expect(winListeners.get("resize")?.size).toBe(1);
    expect(renderSpy).toHaveBeenCalled();

    App.setTvMode(false);
    expect(App.state.tvMode).toBe(false);
    expect(documentMock.body.classList.contains("tv-mode")).toBe(false);
    expect(ctxSpy).toHaveBeenCalledWith({ tvMode: false });
    expect(docListeners.get("fullscreenchange")?.size || 0).toBe(0);
    expect(winListeners.get("resize")?.size || 0).toBe(0);
    expect(winListeners.get("mousemove")?.size || 0).toBe(0);
  });

  it("2. fullscreenchange khi fullscreenElement về null tự tắt TV mode và không lặp vô hạn", () => {
    const { documentMock } = createStubDom({
      requestFullscreenImpl: () => {
        documentMock.fullscreenElement = documentMock.documentElement;
        return Promise.resolve();
      }
    });
    const { t, ev } = makeSampleStrokeData();
    App.state.view = "leaderboard";
    App.state.tournament = t;
    App.state.evaluation = ev;
    vi.spyOn(DataService, "setClientContext").mockImplementation(() => {});
    vi.spyOn(LeaderboardUI, "render").mockImplementation(() => {});
    const setSpy = vi.spyOn(App, "setTvMode");

    App.setTvMode(true);
    App._tvEnteredWithoutFullscreen = false;
    documentMock.fullscreenElement = null;
    documentMock.dispatchEvent({ type: "fullscreenchange" });

    expect(App.state.tvMode).toBe(false);
    expect(documentMock.body.classList.contains("tv-mode")).toBe(false);
    expect(documentMock.exitFullscreen).not.toHaveBeenCalled();
    expect(setSpy).toHaveBeenCalledTimes(2);
  });

  it("3. Phím Esc/T bật/tắt đúng; bỏ qua khi confirmDialogOpen hoặc đang gõ trong input", () => {
    createStubDom();
    const { t, ev } = makeSampleStrokeData();
    App.state.view = "leaderboard";
    App.state.tournament = t;
    App.state.evaluation = ev;
    vi.spyOn(DataService, "setClientContext").mockImplementation(() => {});
    vi.spyOn(LeaderboardUI, "render").mockImplementation(() => {});

    // Phím T bật TV mode
    const handledStart = App._onTvKeydown({ key: "t", preventDefault: vi.fn() });
    expect(handledStart).toBe(true);
    expect(App.state.tvMode).toBe(true);

    // Khi confirmDialogOpen đang bật -> Esc không tắt TV mode
    App.state.confirmDialogOpen = true;
    const blockedEsc = App._onTvKeydown({ key: "Escape", preventDefault: vi.fn() });
    expect(blockedEsc).toBe(false);
    expect(App.state.tvMode).toBe(true);
    App.state.confirmDialogOpen = false;

    // Khi đang focus vào INPUT -> T không tắt TV mode
    document.activeElement = { tagName: "INPUT" };
    const blockedInput = App._onTvKeydown({ key: "T", preventDefault: vi.fn() });
    expect(blockedInput).toBe(false);
    expect(App.state.tvMode).toBe(true);
    document.activeElement = document.body;

    // Esc tắt TV mode
    const handledEsc = App._onTvKeydown({ key: "Escape", preventDefault: vi.fn() });
    expect(handledEsc).toBe(true);
    expect(App.state.tvMode).toBe(false);
  });

  it("4. computeTvPages / nextTvPage & computeTvScale hoạt động đúng ở mọi số hàng & độ phân giải", () => {
    expect(computeTvPages(0, 12)).toBe(1);
    expect(computeTvPages(5, 12)).toBe(1);
    expect(computeTvPages(12, 12)).toBe(1);
    expect(computeTvPages(13, 12)).toBe(2);
    expect(computeTvPages(60, 12)).toBe(5);
    expect(computeTvPages(144, 15)).toBe(10);

    expect(nextTvPage(0, 1)).toEqual({ nextPage: 0, wrapped: true });
    expect(nextTvPage(0, 5)).toEqual({ nextPage: 1, wrapped: false });
    expect(nextTvPage(4, 5)).toEqual({ nextPage: 0, wrapped: true });

    expect(computeTvScale(1920, 1080)).toBe(1);
    expect(computeTvScale(3840, 2160)).toBe(2);
    expect(computeTvScale(1280, 720)).toBeCloseTo(0.6667, 3);
    expect(computeTvScale(1024, 768)).toBeCloseTo(0.5333, 3);
  });

  it("5. buildTvRotationSequence bỏ qua bảng rỗng, chỉ hiện Đồng Đội khi bật; parseTvUrlParams kẹp page 5-60s", () => {
    const { t, ev } = makeSampleStrokeData({ golfersPerDiv: [2, 0, 1], teamEnabled: false });
    const seqNoTeam = buildTvRotationSequence(t, ev);
    expect(seqNoTeam.map((s) => s.divisionTab)).toEqual(["gross", t.settings.divisions[0].id, t.settings.divisions[2].id]);
    expect(seqNoTeam.some((s) => s.type === "stroke_team")).toBe(false);

    const { t: tTeam, ev: evTeam } = makeSampleStrokeData({ golfersPerDiv: [2, 2, 0], teamEnabled: true });
    const seqWithTeam = buildTvRotationSequence(tTeam, evTeam);
    expect(seqWithTeam.some((s) => s.type === "stroke_team")).toBe(true);

    expect(parseTvUrlParams("?tv=1&page=12&rotate=1")).toEqual({
      enabled: true,
      pageSec: 12,
      rotateEnabled: true,
      rotateSec: 15,
      hasPin: false
    });
    expect(parseTvUrlParams("?tv=1&page=2&rotate=0")).toMatchObject({
      enabled: true,
      pageSec: 5,
      rotateEnabled: false
    });
    expect(parseTvUrlParams("?tv=1&page=999")).toMatchObject({
      pageSec: 60
    });
    expect(parseTvUrlParams("?tv=abc&page=-5")).toEqual({
      enabled: false,
      pageSec: TV_DEFAULT_PAGE_SEC,
      rotateEnabled: true,
      rotateSec: 15,
      hasPin: false
    });
  });

  it("6. Tạm dừng tự chuyển trang 30 giây khi có thao tác người dùng rồi tự chạy lại", () => {
    vi.useFakeTimers();
    const { windowMock } = createStubDom();
    const { t, ev } = makeSampleStrokeData();
    App.state.view = "leaderboard";
    App.state.tournament = t;
    App.state.evaluation = ev;
    vi.spyOn(DataService, "setClientContext").mockImplementation(() => {});
    vi.spyOn(LeaderboardUI, "render").mockImplementation(() => {});

    App.setTvMode(true, { skipFullscreen: true, pageSec: 10 });
    vi.advanceTimersByTime(50);
    App.state.tvTotalPages = 3;
    App._tvPageOffsets = [0, 500, 1000];
    App.state.tvCurrentPage = 0;

    // Người dùng di chuột -> tạm dừng 30s
    windowMock.dispatchEvent({ type: "mousemove" });
    expect(App.state.tvPausedUntil).toBeGreaterThan(Date.now());

    // Sau 15 giây vẫn phải giữ trang 0 vì đang tạm dừng
    vi.advanceTimersByTime(15000);
    expect(App.state.tvCurrentPage).toBe(0);

    // Sau đủ 30 giây + 10 giây pageSec -> tự chuyển tiếp sang trang 1
    vi.advanceTimersByTime(26000);
    expect(App.state.tvCurrentPage).toBeGreaterThan(0);
  });

  it("7. Tham số ?tv=1 tự vào TV mode dù requestFullscreen bị từ chối; ?tv=1&pin=... giữ nguyên luồng PIN", () => {
    const { documentMock, idMap, windowMock } = createStubDom({
      requestFullscreenImpl: () => Promise.reject(new Error("User gesture required"))
    });
    const { t, ev } = makeSampleStrokeData();

    // Case A: ?tv=1&pin=101 -> không tự kích hoạt TV để Caddie nhập PIN bình thường
    windowMock.location.search = "?tv=1&pin=101";
    const verifySpy = vi.spyOn(DataService, "verifyTournamentPin").mockResolvedValue({ ok: false });
    vi.spyOn(DataService, "connectTournament").mockImplementation((_slug, cbs) => {
      cbs.onData?.(t);
    });
    vi.spyOn(LeaderboardUI, "render").mockImplementation(() => {});
    vi.spyOn(DataService, "setClientContext").mockImplementation(() => {});

    App.state.view = "loading";
    App.handleRouteChange();
    expect(verifySpy).toHaveBeenCalledWith("101", "caddie");
    expect(App.state.tvMode).toBe(false);

    // Case B: ?tv=1 không có pin -> tự bật TV Mode & hiện gợi ý fullscreen nếu bị chặn
    windowMock.location.search = "?tv=1&page=8";
    App.state.view = "loading";
    App._pendingUrlPin = null;
    const tvParams = parseTvUrlParams(windowMock.location.search);
    App._pendingUrlTvConfig = tvParams;
    App.state.tournament = t;
    App.state.evaluation = ev;

    return Promise.resolve().then(async () => {
      App.state.view = "leaderboard";
      App.setTvMode(true, { fromUrl: true, pageSec: tvParams.pageSec });
      await Promise.resolve();
      await Promise.resolve();
      expect(App.state.tvMode).toBe(true);
      expect(documentMock.body.classList.contains("tv-mode")).toBe(true);
      expect(App.state.tvConfig.pageSec).toBe(8);
      expect(idMap.get("tv-fullscreen-prompt").classList.contains("hidden")).toBe(false);
    });
  });

  it("8. Wake Lock: xin khi bật TV mode, xin lại khi visibilitychange->visible, release khi thoát & an toàn khi không hỗ trợ", async () => {
    const releaseSpy = vi.fn(() => Promise.resolve());
    const sentinelMock = { released: false, release: releaseSpy, addEventListener: vi.fn() };
    const requestSpy = vi.fn(() => Promise.resolve(sentinelMock));
    const { documentMock } = createStubDom({ wakeLockImpl: { request: requestSpy } });
    const { t, ev } = makeSampleStrokeData();
    App.state.view = "leaderboard";
    App.state.tournament = t;
    App.state.evaluation = ev;
    vi.spyOn(DataService, "setClientContext").mockImplementation(() => {});
    vi.spyOn(LeaderboardUI, "render").mockImplementation(() => {});

    App.setTvMode(true, { skipFullscreen: true });
    await Promise.resolve();
    expect(requestSpy).toHaveBeenCalledWith("screen");
    expect(requestSpy).toHaveBeenCalledTimes(1);

    // Giả lập màn hình nhả wakeLock khi ẩn tab rồi quay lại visible
    sentinelMock.released = true;
    App._tvWakeLockSentinel = null;
    documentMock.hidden = false;
    documentMock.visibilityState = "visible";
    documentMock.dispatchEvent({ type: "visibilitychange" });
    await Promise.resolve();
    expect(requestSpy).toHaveBeenCalledTimes(2);

    // Thoát -> gọi release
    App.setTvMode(false);
    expect(releaseSpy).toHaveBeenCalled();

    // Trình duyệt không hỗ trợ navigator.wakeLock -> không ném lỗi
    createStubDom();
    expect(() => App.setTvMode(true, { skipFullscreen: true })).not.toThrow();
  });

  it("9. computeTvConnectionState: hiển thị Xanh / Vàng / Đỏ & mốc giờ cập nhật HH:MM:SS", () => {
    const ts = new Date(2026, 11, 9, 14, 5, 9).getTime();

    const liveState = computeTvConnectionState({
      connected: true,
      online: true,
      lastDataAt: ts,
      now: ts + 5000,
      pollMs: 20000,
      mode: "firebase"
    });
    expect(liveState.level).toBe("live");
    expect(liveState.dotClass).toBe("tv-dot-live");
    expect(liveState.label).toBe("Cập nhật lúc 14:05:09");

    const staleState = computeTvConnectionState({
      connected: true,
      online: true,
      lastDataAt: ts,
      now: ts + 45000,
      pollMs: 20000,
      mode: "firebase"
    });
    expect(staleState.level).toBe("stale");
    expect(staleState.dotClass).toBe("tv-dot-stale");
    expect(staleState.label).toContain("14:05:09");

    const offlineState = computeTvConnectionState({
      connected: false,
      online: false,
      lastDataAt: ts,
      now: ts + 50000,
      pollMs: 20000,
      mode: "firebase"
    });
    expect(offlineState.level).toBe("offline");
    expect(offlineState.dotClass).toBe("tv-dot-offline");
    expect(offlineState.label).toBe("Mất kết nối — dữ liệu lúc 14:05:09");
  });

  it("10. Event Ticker & Rank Deltas: bỏ qua lần nạp đầu, phát hiện Birdie/HIO/đổi người dẫn đầu, giới hạn hàng đợi 5", () => {
    const { t: t1, ev: ev1 } = makeSampleStrokeData({ golfersPerDiv: [4, 0, 0] });
    const snap1 = captureTvScoreSnapshot(t1, ev1);

    // Lần nạp đầu: prevSnap null -> 0 sự kiện
    expect(detectTvTickerEvents(null, snap1, t1, ev1)).toEqual([]);

    // Cập nhật vòng 2: Golfer 4 ghi HIO ở hố 5 (par 3) + Golfer 2 ghi Birdie ở hố 6 + đổi hạng
    const t2 = JSON.parse(JSON.stringify(t1));
    t2.flights[0].scores.p_4["5"] = 1; // HIO
    t2.flights[0].scores.p_2["6"] = 3; // Par 4 -> Birdie
    t2.flights[0].scores.p_3["5"] = 2;
    const ev2 = StrokePlayEngine.evaluateTournament(t2);
    const snap2 = captureTvScoreSnapshot(t2, ev2);

    const events = detectTvTickerEvents(snap1, snap2, t2, ev2);
    expect(events.some((e) => e.tag === "HOLE-IN-ONE")).toBe(true);
    expect(events.some((e) => e.tag === "BIRDIE")).toBe(true);

    // Hàng đợi tối đa 5 phần tử
    const fakeQueue = enqueueTvTickerEvents(
      [{ text: "e1" }, { text: "e2" }, { text: "e3" }],
      [{ text: "e4" }, { text: "e5" }, { text: "e6" }, { text: "e7" }],
      5
    );
    expect(fakeQueue.length).toBe(5);
    expect(fakeQueue.map((x) => x.text)).toEqual(["e3", "e4", "e5", "e6", "e7"]);

    const deltas = computeTvRankDeltas({ p_1: 3, p_2: 1 }, { p_1: 1, p_2: 2 });
    expect(deltas).toEqual({ p_1: 2, p_2: -1 });
  });

  it("11. Hồi quy cấu trúc DOM TV trong index.html và nút Sao chép link TV trong Admin", () => {
    const html = fs.readFileSync(path.join(ROOT_DIR, "index.html"), "utf8");
    expect(html).toContain('id="tv-header"');
    expect(html).toContain('id="tv-footer"');
    expect(html).toContain('id="btn-tv-exit-float"');
    expect(html).toContain('id="tv-fullscreen-prompt"');
    const tvFooterSection = html.slice(html.indexOf('id="tv-footer"'));
    expect(tvFooterSection).toContain("dragon-corner-credit");
    expect(tvFooterSection).toContain("by phihung");
    expect(ADMIN_VIEW_INNER_HTML).toContain('id="btn-admin-copy-tv-link"');
    expect(ADMIN_VIEW_INNER_HTML).toContain("App.copyTvModeLink()");
  });
});
