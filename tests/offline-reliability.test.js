import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { DataService } from "../js/services/data-service.js";
import { isTransientNetworkError } from "../js/services/data/constants.js";
import { caddieActionsMixin } from "../js/app/caddie-actions.js";
import { modalsUtilsMixin } from "../js/app/modals-utils.js";
import { navigationMixin } from "../js/app/navigation.js";
import { MatchPlayEngine } from "../js/engines/match-play-engine.js";

function createMemoryStorage({ failQuota = false } = {}) {
  const store = new Map();
  let quotaFailActive = failQuota;
  return {
    get length() {
      return store.size;
    },
    key: (idx) => Array.from(store.keys())[idx] ?? null,
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      if (quotaFailActive) {
        const err = new Error("QuotaExceededError");
        err.name = "QuotaExceededError";
        throw err;
      }
      store.set(k, String(v));
    },
    removeItem: (k) => store.delete(k),
    _setQuotaFail: (flag) => {
      quotaFailActive = flag;
    },
    _raw: store
  };
}

function makeMockTournament() {
  return DataService.normalizeTournament({
    schemaVersion: 6,
    storageLayout: "sharded_v2",
    settings: {
      name: "Giải Test Offline Reliability",
      formatType: "stroke_net",
      courseCombo: "AB",
      activeCourseCombos: ["AB"],
      scoringLocked: false,
      autoLockEnabled: true,
      autoLockDelaySeconds: 60
    },
    flights: {
      fl_01: {
        id: "fl_01",
        flightNumber: 1,
        flightName: "Flight 01",
        courseCombo: "AB",
        startHole: 1,
        players: [
          { id: "p1", name: "Golfer 1", hdc: 10 },
          { id: "p2", name: "Golfer 2", hdc: 15 }
        ],
        scores: {}
      }
    },
    matches: {
      d1_m01: {
        id: "d1_m01",
        day: 1,
        matchNumber: 1,
        format: "SM",
        courseCombo: "AB",
        startHole: 1,
        teamAPlayers: [{ name: "A1", hdc: 10 }],
        teamBPlayers: [{ name: "B1", hdc: 10 }],
        holes: {}
      }
    }
  });
}

describe("Offline Queue & Caddie Reliability Fixes (#1 - #8)", () => {
  let memStorage;

  beforeEach(() => {
    memStorage = createMemoryStorage();
    vi.stubGlobal("localStorage", memStorage);
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 404,
        headers: { get: () => "" },
        json: async () => null
      }))
    );
    vi.stubGlobal("window", {
      FIREBASE_CONFIG: {
        apiKey: "AIzaSyTestKey123456",
        projectId: "dragon-livescore",
        databaseURL: "https://dragon-livescore-default-rtdb.asia-southeast1.firebasedatabase.app"
      },
      FIREBASE_TOURNAMENT_PATH: "dragon_livescore_tournament",
      location: { search: "", pathname: "/test-reliability", origin: "http://localhost:4173" },
      addEventListener: vi.fn()
    });
    vi.stubGlobal("document", {
      hidden: false,
      addEventListener: vi.fn(),
      getElementById: vi.fn(() => null),
      querySelector: vi.fn(() => null)
    });

    DataService.disconnectTournament();
    DataService.mode = "firebase";
    DataService.engine = "rtdb";
    DataService.tournamentSlug = "test-reliability";
    DataService._memoryOfflineQueues = {};
    DataService._offlineQueueStorageDirty = {};
    DataService._offlineOpSeq = 0;
    DataService._flushingOfflineQueue = false;
    DataService.onOfflineMutationRejected = null;
    DataService.onStorageError = null;
    DataService.rtdbRef = { update: vi.fn(async () => {}) };
    DataService._currentData = makeMockTournament();
  });

  afterEach(() => {
    DataService.disconnectTournament();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("#1: commitFlightHoleAndAdvance và điểm sửa thêm khi đang gửi dở KHÔNG bị nuốt mà tự nối tiếp", async () => {
    let resolveFirstSave;
    const savedPayloads = [];
    vi.spyOn(DataService, "setFlightHoleScores").mockImplementation((fid, hNum, patch) => {
      savedPayloads.push({ fid, hNum, patch: { ...patch } });
      if (savedPayloads.length === 1) {
        return new Promise((resolve) => {
          resolveFirstSave = () => resolve({ queuedOffline: false });
        });
      }
      return Promise.resolve({ queuedOffline: false });
    });

    const toasts = [];
    const scrolled = [];
    const mockApp = {
      ...caddieActionsMixin,
      state: {
        currentSlug: "test-reliability",
        view: "caddie",
        connection: { mode: "firebase", engine: "rtdb", connected: true },
        tournament: DataService._currentData,
        evaluation: { mode: "stroke", evaluatedFlights: [{ id: "fl_01", startHoleExplicit: true, stats: { anyPlayedCount: 1 } }] },
        caddiePendingDrafts: { fl_01: { "1": { p1: 4 } } },
        caddieSoftUnlockedHoles: { fl_01_1: true }
      },
      _caddieBatchTimers: {},
      _savingHoleKeys: new Set(),
      handleConnectionUpdate: vi.fn(),
      showToast: (m) => toasts.push(m),
      scrollToNextHole: () => scrolled.push(true)
    };

    // 1. Timer auto-debounce bắt đầu gửi p1=4 (đang treo trên mạng yếu)
    const firstFlushPromise = mockApp.flushFlightHoleDraft("fl_01", 1, true);
    expect(savedPayloads).toHaveLength(1);
    expect(savedPayloads[0].patch).toEqual({ p1: 4 });

    // 2. Trong lúc đang gửi dở, Caddie chấm thêm p2=5 và bấm "Lưu & sang hố"!
    mockApp.state.caddiePendingDrafts.fl_01["1"].p2 = 5;
    const commitPromise = mockApp.commitFlightHoleAndAdvance("fl_01", 1);

    // 3. Lần gửi đầu hoàn tất -> hệ thống phải tự gửi tiếp p2=5 rồi mới chuyển hố!
    resolveFirstSave();
    await Promise.all([firstFlushPromise, commitPromise]);

    expect(savedPayloads).toHaveLength(2);
    expect(savedPayloads[1].patch).toEqual({ p2: 5 });
    expect(mockApp.state.caddiePendingDrafts.fl_01["1"]).toBeUndefined();
    expect(scrolled).toHaveLength(1);
    expect(toasts.some((t) => t.includes("Đã lưu điểm Hố 1"))).toBe(true);
  });

  it("#2: flushOfflineQueue KHÔNG ghi đè mất hố mới xếp hàng trong lúc đang await gửi hố cũ", async () => {
    DataService._enqueueOfflineMutation({
      kind: "flight_hole",
      dedupKey: "fl_fl_01_h_1",
      flightId: "fl_01",
      holeNumber: 1,
      playerStrokeMap: { p1: 4 }
    });

    const executedHoles = [];
    vi.spyOn(DataService, "_executeQueuedMutationRemote").mockImplementation(async (op) => {
      executedHoles.push(op.holeNumber);
      // Ngay giữa lúc đang await gửi Hố 1 -> Caddie chấm Hố 2 bị rớt vào queue!
      if (op.holeNumber === 1) {
        DataService._enqueueOfflineMutation({
          kind: "flight_hole",
          dedupKey: "fl_fl_01_h_2",
          flightId: "fl_01",
          holeNumber: 2,
          playerStrokeMap: { p1: 5 }
        });
      }
    });

    const res = await DataService.flushOfflineQueue();
    expect(res.flushed).toBe(2);
    expect(executedHoles).toEqual([1, 2]);
    expect(DataService.getOfflineQueueCount()).toBe(0);
  });

  it("#3: Gộp op cùng hố trong offline queue cập nhật đúng nextFinishedAt và autoStartHole mới nhất", () => {
    DataService._enqueueOfflineMutation({
      kind: "flight_hole",
      dedupKey: "fl_fl_01_h_18",
      flightId: "fl_01",
      holeNumber: 18,
      playerStrokeMap: { p1: 4 },
      autoStartHole: null,
      nextFinishedAt: undefined,
      options: {}
    });

    DataService._enqueueOfflineMutation({
      kind: "flight_hole",
      dedupKey: "fl_fl_01_h_18",
      flightId: "fl_01",
      holeNumber: 18,
      playerStrokeMap: { p2: 5 },
      autoStartHole: 18,
      nextFinishedAt: 1700009999000,
      options: { autoStartHole: 18 }
    });

    const queue = DataService._readOfflineQueue();
    expect(queue).toHaveLength(1);
    expect(queue[0].playerStrokeMap).toEqual({ p1: 4, p2: 5 });
    expect(queue[0].autoStartHole).toBe(18);
    expect(queue[0].nextFinishedAt).toBe(1700009999000);
  });

  it("#4: Khi Server từ chối op trong queue (permission-denied), lưu vào danh sách lỗi và gọi callback cảnh báo Caddie", async () => {
    const rejectedEvents = [];
    DataService.onOfflineMutationRejected = (ev) => rejectedEvents.push(ev);

    DataService._enqueueOfflineMutation({
      kind: "flight_hole",
      dedupKey: "fl_fl_01_h_7",
      flightId: "fl_01",
      holeNumber: 7,
      playerStrokeMap: { p1: 4 }
    });

    vi.spyOn(DataService, "_executeQueuedMutationRemote").mockRejectedValue(
      Object.assign(new Error("Permission denied"), { code: "permission-denied" })
    );

    const res = await DataService.flushOfflineQueue();
    expect(res.rejected).toBe(1);
    expect(DataService.getOfflineQueueCount()).toBe(0);
    expect(rejectedEvents).toHaveLength(1);
    expect(rejectedEvents[0].errorCode).toBe("permission-denied");
    expect(rejectedEvents[0].op.holeNumber).toBe(7);

    const history = DataService.getRejectedOfflineMutations();
    expect(history).toHaveLength(1);
    expect(history[0].holeNumber).toBe(7);
  });

  it("#5: Khi ghi trực tiếp thành công, xóa bản ghi cũ tương ứng khỏi offlineQueue để không bị ghi đè ngược", async () => {
    // Giả lập lần gửi trước bị timeout 8s nên đẩy giá trị CŨ (p1: 6, p2: 5) vào offlineQueue
    DataService._enqueueOfflineMutation({
      kind: "flight_hole",
      dedupKey: "fl_fl_01_h_3",
      flightId: "fl_01",
      holeNumber: 3,
      playerStrokeMap: { p1: 6, p2: 5 }
    });

    // Sau đó có sóng: Caddie sửa lại p1 thành 4 và gửi trực tiếp thành công
    await DataService.setFlightHoleScores("fl_01", 3, { p1: 4 });

    // Trong queue chỉ còn p2: 5 (p1: 6 cũ ĐÃ BỊ XÓA để không thể đè lên p1: 4 mới!)
    const queue = DataService._readOfflineQueue();
    expect(queue).toHaveLength(1);
    expect(queue[0].playerStrokeMap).toEqual({ p2: 5 });

    // Tiếp tục ghi trực tiếp p2 thành 4 -> queue sạch hoàn toàn
    await DataService.setFlightHoleScores("fl_01", 3, { p2: 4 });
    expect(DataService.getOfflineQueueCount()).toBe(0);
  });

  it("#6: isTransientNetworkError KHÔNG coi failed-precondition là lỗi mạng tạm", () => {
    expect(isTransientNetworkError({ code: "failed-precondition", message: "Missing index" })).toBe(false);
    expect(isTransientNetworkError({ code: "permission-denied" })).toBe(false);
    expect(isTransientNetworkError({ code: "PERMISSION_DENIED" })).toBe(false);
    expect(isTransientNetworkError({ code: "unavailable" })).toBe(true);
    expect(isTransientNetworkError({ code: "deadline-exceeded" })).toBe(true);
  });

  it("#7: flushFlightHoleDraft nhận diện cả permission-denied viết thường của Firestore lẫn PERMISSION_DENIED viết hoa", async () => {
    vi.spyOn(DataService, "setFlightHoleScores").mockRejectedValue(
      Object.assign(new Error("Missing or insufficient permissions"), { code: "permission-denied" })
    );
    const toasts = [];
    const mockApp = {
      ...caddieActionsMixin,
      state: {
        currentSlug: "test-reliability",
        view: "leaderboard",
        connection: { mode: "firebase", engine: "firestore", connected: true },
        tournament: DataService._currentData,
        evaluation: { mode: "stroke", evaluatedFlights: [] },
        caddiePendingDrafts: { fl_01: { "4": { p1: 4 } } },
        caddieSoftUnlockedHoles: {}
      },
      _caddieBatchTimers: {},
      _savingHoleKeys: new Set(),
      handleConnectionUpdate: vi.fn(),
      showToast: (m) => toasts.push(m)
    };

    const ok = await mockApp.flushFlightHoleDraft("fl_01", 4, false);
    expect(ok).toBe(false);
    expect(mockApp.state.caddiePendingDrafts.fl_01["4"]).toBeUndefined();
    expect(toasts[0]).toContain("đã khóa hoặc hết quyền");
  });

  it("#8: Khi localStorage đầy (QuotaExceededError), tự dọn snapshot cũ, cảnh báo và giữ queue an toàn trong RAM", () => {
    // 1. Trường hợp tự dọn snapshot giải phóng chỗ thành công
    memStorage._raw.set("dragon_ls_snapshots_old", JSON.stringify([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }]));
    memStorage._raw.set("dragon_ls_cache_other-slug", JSON.stringify({ big: "data" }));

    let attempts = 0;
    const origSetItem = memStorage.setItem;
    memStorage.setItem = (k, v) => {
      attempts++;
      if (attempts === 1) {
        const e = new Error("QuotaExceededError");
        e.name = "QuotaExceededError";
        throw e;
      }
      return origSetItem(k, v);
    };

    DataService._enqueueOfflineMutation({
      kind: "match_hole",
      dedupKey: "mch_d1_m01_h_1",
      matchId: "d1_m01",
      holeNumber: 1,
      cleanVal: "TIGER"
    });
    expect(memStorage._raw.has("dragon_ls_cache_other-slug")).toBe(false);
    expect(DataService.getOfflineQueueCount()).toBe(1);

    // 2. Trường hợp localStorage hỏng/đầy hoàn toàn -> cảnh báo onStorageError NHƯNG vẫn giữ queue trong RAM!
    memStorage.setItem = origSetItem;
    memStorage._setQuotaFail(true);
    const storageErrors = [];
    DataService.onStorageError = (e) => storageErrors.push(e);

    DataService._enqueueOfflineMutation({
      kind: "match_hole",
      dedupKey: "mch_d1_m01_h_2",
      matchId: "d1_m01",
      holeNumber: 2,
      cleanVal: "LION"
    });
    expect(storageErrors.length).toBeGreaterThan(0);
    expect(DataService._memoryOfflineQueues["test-reliability"]).toHaveLength(2);
    expect(DataService.getOfflineQueueCount()).toBe(2);
  });

  it("#9: Match Play offline lưu tạm queue, giữ trạng thái và tự đồng bộ khi có sóng trở lại", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    const toasts = [];
    const evalMatch = {
      ...DataService._currentData.matches[0],
      stats: MatchPlayEngine.evaluateMatch(DataService._currentData.matches[0], "Đội A", "Đội B", DataService._currentData.settings)
    };
    const mockApp = {
      ...caddieActionsMixin,
      state: {
        currentSlug: "test-reliability",
        view: "caddie",
        adminUnlocked: false,
        connection: { mode: "firebase", engine: "rtdb", connected: false },
        tournament: DataService._currentData,
        evaluation: { mode: "match", evaluatedMatches: [evalMatch] },
        activeCaddieMatchId: "d1_m01",
        activeCaddieFlightId: null,
        caddiePendingDrafts: {},
        caddieSoftUnlockedHoles: {}
      },
      _savingHoleKeys: new Set(),
      _pendingMatchHoleRescore: {},
      handleConnectionUpdate: vi.fn(),
      showToast: (m) => toasts.push(m)
    };

    await mockApp.scoreHole(1, "TIGER");
    expect(DataService._currentData.matches[0].holes["1"]).toBe("TIGER");
    expect(DataService.getOfflineQueueCount()).toBe(1);
    expect(DataService._readOfflineQueue()[0].kind).toBe("match_hole");
    expect(toasts.some((t) => t.includes("lưu tạm"))).toBe(true);

    vi.stubGlobal("navigator", { onLine: true });
    const flushed = await DataService.flushOfflineQueue();
    expect(flushed).toEqual({ flushed: 1, rejected: 0 });
    expect(DataService.getOfflineQueueCount()).toBe(0);
    expect(DataService.rtdbRef.update).toHaveBeenCalledTimes(1);
  });

  it("#10: Nhấn đổi kết quả Match Play liên tiếp khi đang lưu dở hoặc timeout KHÔNG bị rơi thao tác mới", async () => {
    let resolveFirstSave;
    const remoteResults = [];
    vi.spyOn(DataService, "setHoleResult").mockImplementation((mId, hNum, val) => {
      remoteResults.push({ mId, hNum, val });
      if (remoteResults.length === 1) {
        return new Promise((resolve) => {
          resolveFirstSave = () => resolve({ queuedOffline: false });
        });
      }
      return Promise.resolve({ queuedOffline: false });
    });

    const evalMatch = {
      ...DataService._currentData.matches[0],
      stats: MatchPlayEngine.evaluateMatch(DataService._currentData.matches[0], "Đội A", "Đội B", DataService._currentData.settings)
    };
    const mockApp = {
      ...caddieActionsMixin,
      state: {
        currentSlug: "test-reliability",
        view: "caddie",
        adminUnlocked: false,
        connection: { mode: "firebase", engine: "rtdb", connected: true },
        tournament: DataService._currentData,
        evaluation: { mode: "match", evaluatedMatches: [evalMatch] },
        activeCaddieMatchId: "d1_m01",
        activeCaddieFlightId: null,
        caddiePendingDrafts: {},
        caddieSoftUnlockedHoles: {}
      },
      _savingHoleKeys: new Set(),
      _pendingMatchHoleRescore: {},
      handleConnectionUpdate: vi.fn(),
      showToast: vi.fn()
    };

    const firstTap = mockApp.scoreHole(2, "TIGER");
    // Chạm đổi kết quả sang LION ngay khi tap 1 vẫn đang in-flight
    await mockApp.scoreHole(2, "LION");
    expect(remoteResults).toHaveLength(1);
    expect(mockApp._pendingMatchHoleRescore.mch_d1_m01_2).toEqual({
      matchId: "d1_m01",
      slug: "test-reliability",
      holeNumber: 2,
      result: "LION"
    });

    resolveFirstSave();
    await firstTap;

    expect(remoteResults).toEqual([
      { mId: "d1_m01", hNum: 2, val: "TIGER" },
      { mId: "d1_m01", hNum: 2, val: "LION" }
    ]);

    // Kiểm tra timeout (deadline-exceeded) Match Play xếp hàng rồi ghi trực tiếp mới xóa queue cũ
    vi.restoreAllMocks();
    DataService.rtdbRef.update = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error("timeout"), { code: "deadline-exceeded" }))
      .mockResolvedValueOnce(undefined);

    const resTimeout = await DataService.setHoleResult("d1_m01", 3, "TIGER");
    expect(resTimeout.queuedOffline).toBe(true);
    expect(DataService.getOfflineQueueCount()).toBe(1);

    await DataService.setHoleResult("d1_m01", 3, "LION");
    expect(DataService.getOfflineQueueCount()).toBe(0);
    expect(DataService._currentData.matches[0].holes["3"]).toBe("LION");
  });

  it("#11: Server trả MATCH_LOCKED / permission-denied khi flush hoàn tác về _serverConfirmedData + cảnh báo rõ & giữ op hợp lệ", async () => {
    const confirmed = makeMockTournament();
    confirmed.flights[0].scores = { p1: { "1": 4 }, p2: { "1": 5 } };
    DataService._serverConfirmedData = confirmed;
    DataService._currentData = JSON.parse(JSON.stringify(confirmed));

    DataService._enqueueOfflineMutation({
      kind: "flight_hole",
      dedupKey: "fl_fl_01_h_2",
      flightId: "fl_01",
      holeNumber: 2,
      playerStrokeMap: { p1: 3 },
      auditMeta: { oldValue: { p1: null } }
    });
    DataService._enqueueOfflineMutation({
      kind: "match_hole",
      dedupKey: "mch_d1_m01_h_1",
      matchId: "d1_m01",
      holeNumber: 1,
      cleanVal: "TIGER"
    });
    DataService._deliverData(DataService._applyOfflineQueueOverlay(JSON.parse(JSON.stringify(confirmed))));

    DataService.rtdbRef.update = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error("Locked"), { code: "MATCH_LOCKED" }))
      .mockResolvedValueOnce(undefined);

    const rejectedEvents = [];
    DataService.onOfflineMutationRejected = (ev) => rejectedEvents.push(ev);

    const res = await DataService.flushOfflineQueue();
    expect(res).toEqual({ flushed: 1, rejected: 1 });
    expect(rejectedEvents).toHaveLength(1);
    expect(rejectedEvents[0].errorCode).toBe("MATCH_LOCKED");
    expect(DataService.getOfflineQueueCount()).toBe(0);
    expect(DataService.getRejectedOfflineMutations()).toHaveLength(1);
    // Hố 2 của fl_01 bị từ chối phải được hoàn tác về _serverConfirmedData (không còn điểm 3)
    expect(DataService._currentData.flights[0].scores.p1["2"]).toBeUndefined();
    // Hố 1 trước đó vẫn còn nguyên
    expect(DataService._currentData.flights[0].scores.p1["1"]).toBe(4);
    // Queue còn lại (mch_d1_m01_h_1) vẫn flush thành công
    expect(DataService._currentData.matches[0].holes["1"]).toBe("TIGER");

    // Kiểm tra navigationMixin toast phân biệt permission-denied + pill storageDirty
    const toasts = [];
    const pillEl = { className: "", title: "" };
    const dotEl = { className: "" };
    const textEl = { textContent: "" };
    vi.stubGlobal("document", {
      hidden: false,
      addEventListener: vi.fn(),
      querySelector: vi.fn(() => null),
      getElementById: (id) =>
        id === "caddie-sync-pill"
          ? pillEl
          : id === "caddie-sync-dot"
            ? dotEl
            : id === "caddie-sync-text"
              ? textEl
              : null
    });
    const navMock = {
      ...navigationMixin,
      state: { view: "leaderboard", connection: {} },
      _savingHoleKeys: new Set(),
      showToast: (m) => toasts.push(m)
    };
    navMock.handleConnectionUpdate({
      mode: "firebase",
      engine: "firestore",
      connected: true,
      pendingQueueCount: 2,
      storageDirty: true
    });
    expect(textEl.textContent).toBe("Bộ nhớ đầy • Chờ gửi (2)");
    navMock.handleConnectionUpdate({
      mode: "firebase",
      engine: "rtdb",
      connected: false,
      pendingQueueCount: 0,
      error: "PERMISSION_DENIED"
    });
    expect(textEl.textContent).toBe("Lỗi đồng bộ");
  });

  it("#12: _applyOfflineQueueOverlay bảo vệ điểm Stroke & Match khỏi snapshot cũ và tôn trọng startHoleExplicit", () => {
    DataService._enqueueOfflineMutation({
      kind: "flight_hole",
      dedupKey: "fl_fl_01_h_1",
      flightId: "fl_01",
      holeNumber: 1,
      playerStrokeMap: { p1: 4 },
      autoStartHole: 10,
      updatedAt: 5000
    });
    DataService._enqueueOfflineMutation({
      kind: "match_hole",
      dedupKey: "mch_d1_m01_h_5",
      matchId: "d1_m01",
      holeNumber: 5,
      cleanVal: "TIGER",
      autoStartHole: 5,
      updatedAt: 5000
    });

    const olderSnapshot = makeMockTournament();
    olderSnapshot.flights[0].startHole = 12;
    olderSnapshot.flights[0].startHoleExplicit = true;
    olderSnapshot.matches[0].startHole = 10;
    olderSnapshot.matches[0].startHoleExplicit = true;

    const overlaid = DataService._applyOfflineQueueOverlay(olderSnapshot);
    expect(overlaid.flights[0].scores.p1["1"]).toBe(4);
    expect(overlaid.flights[0].startHole).toBe(12);
    expect(overlaid.matches[0].holes["5"]).toBe("TIGER");
    expect(overlaid.matches[0].startHole).toBe(10);
  });

  it("#13: Flush draft + queue khi exitCaddieMode, visibilitychange, beforeunload và chặn reload SW nếu storageDirty", async () => {
    const flushDraftSpy = vi.fn(async () => true);
    const flushQueueSpy = vi.spyOn(DataService, "flushOfflineQueue").mockResolvedValue({ flushed: 1, rejected: 0 });

    const reloadMock = vi.fn();
    vi.stubGlobal("window", {
      ...window,
      location: { search: "", pathname: "/test-reliability", origin: "http://localhost:4173", reload: reloadMock },
      history: { replaceState: vi.fn() }
    });

    const mockApp = {
      ...caddieActionsMixin,
      ...modalsUtilsMixin,
      state: {
        currentSlug: "test-reliability",
        view: "caddie",
        activeCaddieFlightId: "fl_01",
        activeCaddieMatchId: null,
        caddiePendingDrafts: { fl_01: { "1": { p1: 4 } } },
        caddieSoftUnlockedHoles: {}
      },
      _savingHoleKeys: new Set(),
      _swReloadingOnUpdate: false,
      clearCaddieLockTimer: vi.fn(),
      _clearCaddieResumeState: vi.fn(),
      flushAllPendingCaddieDrafts: flushDraftSpy,
      navigate: vi.fn(),
      showToast: vi.fn()
    };

    const preventDefault = vi.fn();
    const unloadEvt = { preventDefault, returnValue: undefined };
    mockApp._handleBeforeUnload(unloadEvt);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(flushDraftSpy).toHaveBeenCalledTimes(1);
    expect(flushQueueSpy).toHaveBeenCalledTimes(1);

    await mockApp.exitCaddieMode();
    expect(flushDraftSpy).toHaveBeenCalledTimes(2);
    expect(flushQueueSpy).toHaveBeenCalledTimes(2);
    expect(mockApp.navigate).toHaveBeenCalledWith("leaderboard");

    // Khi storageDirty + RAM queue còn -> applyServiceWorkerUpdate phải CHẶN reload để tránh mất điểm!
    DataService._enqueueOfflineMutation({
      kind: "match_hole",
      dedupKey: "mch_d1_m01_h_8",
      matchId: "d1_m01",
      holeNumber: 8,
      cleanVal: "LION"
    });
    DataService._offlineQueueStorageDirty["test-reliability"] = true;
    const swProceeded = await mockApp.applyServiceWorkerUpdate();
    expect(swProceeded).toBe(false);
    expect(reloadMock).not.toHaveBeenCalled();

    // Khi queue đã sạch -> applyServiceWorkerUpdate cho phép reload
    DataService._writeOfflineQueue([], "test-reliability");
    const swAllowed = await mockApp.applyServiceWorkerUpdate();
    expect(swAllowed).toBe(true);
    expect(reloadMock).toHaveBeenCalledTimes(1);
  });

  it("#14: Rollback phẫu thuật đúng 1 hố trên cả 3 engine (rtdb, firestore sharded_v2, firestore legacy_v1)", async () => {
    const engines = [
      { engine: "rtdb", storageLayout: "sharded_v2" },
      { engine: "firestore", storageLayout: "sharded_v2" },
      { engine: "firestore", storageLayout: "legacy_v1" }
    ];

    for (const cfg of engines) {
      DataService.disconnectTournament();
      DataService.mode = "firebase";
      DataService.engine = cfg.engine;
      DataService.storageLayout = cfg.storageLayout;
      DataService.tournamentSlug = "test-reliability";
      const t = makeMockTournament();
      t.storageLayout = cfg.storageLayout;
      t.flights[0].scores = { p1: { "1": 4, "2": 5 }, p2: { "1": 6 } };
      t.matches[0].holes = { "1": "TIGER", "2": "LION" };
      DataService._currentData = t;

      const writeSpy = vi
        .spyOn(DataService, "_writeEntityPatchRemote")
        .mockRejectedValue(Object.assign(new Error("Denied"), { code: "permission-denied" }));

      await expect(DataService.setFlightHoleScores("fl_01", 2, { p1: 3 })).rejects.toMatchObject({
        code: "permission-denied"
      });
      // Hố 2 hoàn tác về 5, hố 1 và golfer p2 giữ nguyên tuyệt đối
      expect(DataService._currentData.flights[0].scores.p1["2"]).toBe(5);
      expect(DataService._currentData.flights[0].scores.p1["1"]).toBe(4);
      expect(DataService._currentData.flights[0].scores.p2["1"]).toBe(6);

      await expect(DataService.setHoleResult("d1_m01", 2, "TIGER")).rejects.toMatchObject({
        code: "permission-denied"
      });
      expect(DataService._currentData.matches[0].holes["2"]).toBe("LION");
      expect(DataService._currentData.matches[0].holes["1"]).toBe("TIGER");

      await expect(DataService.updateMatchStartHole("d1_m01", 10)).rejects.toMatchObject({
        code: "permission-denied"
      });
      expect(DataService._currentData.matches[0].startHole).toBe(1);
      writeSpy.mockRestore();
    }
  });

  it("#15: Single-flight flushOfflineQueue dùng chung Promise, idempotency theo opId, và giữ queue khi lỗi mạng tạm", async () => {
    let releaseRemote;
    const remoteCalls = [];
    DataService.rtdbRef.update = vi.fn((payload) => {
      remoteCalls.push(payload);
      if (remoteCalls.length === 1) {
        return new Promise((resolve) => {
          releaseRemote = resolve;
        });
      }
      return Promise.resolve();
    });

    DataService._enqueueOfflineMutation({
      kind: "match_hole",
      dedupKey: "mch_d1_m01_h_1",
      matchId: "d1_m01",
      holeNumber: 1,
      cleanVal: "TIGER"
    });
    const opId = DataService._readOfflineQueue()[0].opId;

    const p1 = DataService.flushOfflineQueue();
    const p2 = DataService.flushOfflineQueue();
    expect(p1).toBe(p2);
    await Promise.resolve();
    await Promise.resolve();
    expect(remoteCalls).toHaveLength(1);

    releaseRemote();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ flushed: 1, rejected: 0 });
    expect(r2).toEqual({ flushed: 1, rejected: 0 });
    expect(DataService.getOfflineQueueCount()).toBe(0);

    // Chèn lại op có đúng opId đã xác nhận -> _completedOfflineOpIds chặn ghi trùng lên máy chủ!
    DataService._writeOfflineQueue([
      { opId, kind: "match_hole", dedupKey: "mch_d1_m01_h_1", matchId: "d1_m01", holeNumber: 1, cleanVal: "LION" }
    ]);
    const dupRes = await DataService.flushOfflineQueue();
    expect(dupRes).toEqual({ flushed: 0, rejected: 0 });
    expect(remoteCalls).toHaveLength(1);
    expect(DataService.getOfflineQueueCount()).toBe(0);

    // Lỗi mạng tạm -> KHÔNG xóa queue mà tăng retryCount
    DataService._enqueueOfflineMutation({
      kind: "match_hole",
      dedupKey: "mch_d1_m01_h_2",
      matchId: "d1_m01",
      holeNumber: 2,
      cleanVal: "TIED"
    });
    DataService.rtdbRef.update = vi.fn().mockRejectedValue(Object.assign(new Error("offline"), { code: "unavailable" }));
    const transientRes = await DataService.flushOfflineQueue();
    expect(transientRes).toEqual({ flushed: 0, rejected: 0 });
    expect(DataService.getOfflineQueueCount()).toBe(1);
    expect(DataService._readOfflineQueue()[0].retryCount).toBe(1);
  });

  it("#17: eviction giữ nguyên 0/1/2 snapshot và chỉ cắt snapshot cũ nhất khi vượt giới hạn", () => {
    const snapshots = [
      { id: "old", updatedAt: 100 },
      { id: "new", updatedAt: 300 },
      { id: "mid", updatedAt: 200 }
    ];
    memStorage._raw.set("dragon_ls_snapshots_one", JSON.stringify([snapshots[0]]));
    memStorage._raw.set("dragon_ls_snapshots_two", JSON.stringify([snapshots[0], snapshots[1]]));
    memStorage._raw.set("dragon_ls_snapshots_many", JSON.stringify(snapshots));

    DataService._evictStaleLocalStorage();

    expect(JSON.parse(memStorage.getItem("dragon_ls_snapshots_one"))).toEqual([snapshots[0]]);
    expect(JSON.parse(memStorage.getItem("dragon_ls_snapshots_two"))).toEqual([snapshots[0], snapshots[1]]);
    expect(JSON.parse(memStorage.getItem("dragon_ls_snapshots_many"))).toEqual([snapshots[1], snapshots[2]]);
  });

  it("#18: queue còn backlog sau 200 vòng sẽ được schedule flush tiếp theo", async () => {
    vi.useFakeTimers();
    const queue = Array.from({ length: 201 }, (_, index) => ({
      opId: `bulk_${index}`,
      kind: "match_hole",
      dedupKey: `bulk_${index}`,
      matchId: "d1_m01",
      holeNumber: index + 1,
      cleanVal: "TIGER",
      queuedAt: index + 1
    }));
    DataService._writeOfflineQueue(queue);
    vi.spyOn(DataService, "_executeQueuedMutationRemote").mockResolvedValue(undefined);
    const scheduleSpy = vi.spyOn(DataService, "_scheduleOfflineQueueFlush");

    const result = await DataService.flushOfflineQueue();

    expect(result.flushed).toBe(200);
    expect(DataService.getOfflineQueueCount()).toBe(1);
    expect(scheduleSpy).toHaveBeenCalledWith(expect.any(Number), { reason: "limit_reached" });
    vi.useRealTimers();
  });

  it("#19: trạng thái kết nối báo số mutation bị từ chối", () => {
    DataService._appendRejectedOfflineMutation(
      { kind: "flight_hole", flightId: "fl_01", holeNumber: 3 },
      Object.assign(new Error("locked"), { code: "MATCH_LOCKED" })
    );
    const onConnectionChange = vi.fn();
    DataService.onConnectionChange = onConnectionChange;
    DataService._emitConnection({ connected: true });
    expect(onConnectionChange).toHaveBeenCalledWith(expect.objectContaining({ rejectedCount: 1 }));
  });

  it("#16: _guardAgainstStaleSnapshot chặn snapshot cũ làm nhảy lùi điểm vừa nhập", async () => {
    vi.spyOn(DataService, "nowServer").mockReturnValue(20000);
    await DataService.setFlightHoleScores("fl_01", 1, { p1: 4 });

    const staleServer = makeMockTournament();
    staleServer.flights[0].scores = { p1: { "1": 7 } };
    staleServer.flights[0].updatedAt = 10000;

    const guarded = DataService._guardAgainstStaleSnapshot(staleServer, { forceAccept: false });
    expect(guarded.flights[0].scores.p1["1"]).toBe(4);
    expect(guarded.flights[0].updatedAt).toBe(20000);

    // Khi có snapshot mới hơn từ Server -> cập nhật bình thường và chặn snapshot cũ kế tiếp
    const newerServer = makeMockTournament();
    newerServer.flights[0].scores = { p1: { "1": 3 } };
    newerServer.flights[0].updatedAt = 30000;
    const acceptedNewer = DataService._guardAgainstStaleSnapshot(newerServer, { forceAccept: false });
    DataService._currentData = acceptedNewer;
    expect(acceptedNewer.flights[0].scores.p1["1"]).toBe(3);

    const outOfOrderOld = makeMockTournament();
    outOfOrderOld.flights[0].scores = { p1: { "1": 8 } };
    outOfOrderOld.flights[0].updatedAt = 25000;
    const blockedOutOfOrder = DataService._guardAgainstStaleSnapshot(outOfOrderOld, { forceAccept: false });
    expect(blockedOutOfOrder.flights[0].scores.p1["1"]).toBe(3);
  });

  it("#17: Stale in-flight fetchRtdbRestOnce sau disconnect/reconnect cùng slug KHÔNG xóa sạch _currentData", async () => {
    let resolveStaleFetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise((resolve) => {
            resolveStaleFetch = () =>
              resolve({
                ok: true,
                status: 200,
                headers: { get: () => "" },
                json: async () => null
              });
          })
      )
    );

    const onNotFound = vi.fn();
    DataService.onNotFound = onNotFound;
    DataService._edgeApiSupported = false;
    DataService._hasDeliveredOnce = false;
    DataService._notFoundEmitted = false;
    DataService.tournamentSlug = "test-reliability";

    const stalePromise = DataService.fetchRtdbRestOnce(true);

    // Ngắt và kết nối lại cùng slug với dữ liệu mới đã nạp
    DataService.disconnectTournament();
    DataService.tournamentSlug = "test-reliability";
    DataService._currentData = makeMockTournament();
    DataService.onNotFound = onNotFound;

    resolveStaleFetch();
    const ok = await stalePromise;
    expect(ok).toBe(false);
    expect(DataService._currentData).not.toBeNull();
    expect(onNotFound).not.toHaveBeenCalled();
  });

  it("#18: Admin bấm Hủy nhập lý do sửa điểm trong flushFlightHoleDraft KHÔNG làm treo trạng thái 'Đang lưu...'", async () => {
    DataService._currentData.flights[0].scores = { p1: { "1": 4 } };
    vi.stubGlobal("window", {
      ...window,
      prompt: vi.fn(() => null)
    });
    const toasts = [];
    const mockApp = {
      ...caddieActionsMixin,
      state: {
        currentSlug: "test-reliability",
        view: "caddie",
        adminUnlocked: true,
        connection: { mode: "firebase", engine: "rtdb", connected: true },
        tournament: DataService._currentData,
        evaluation: { mode: "stroke", evaluatedFlights: [{ id: "fl_01", startHoleExplicit: true, stats: { anyPlayedCount: 1 } }] },
        caddiePendingDrafts: { fl_01: { "1": { p1: 5 } } },
        caddieSoftUnlockedHoles: {}
      },
      _caddieBatchTimers: {},
      _savingHoleKeys: new Set(),
      handleConnectionUpdate: vi.fn(),
      showToast: (m) => toasts.push(m)
    };

    const ok = await mockApp.flushFlightHoleDraft("fl_01", 1, false);
    expect(ok).toBe(false);
    expect(mockApp._savingHoleKeys.size).toBe(0);
    expect(toasts.some((t) => t.includes("tối thiểu 2 ký tự"))).toBe(true);
  });

  it("#19: openTournamentSlug & navigateToPortal chờ flushAllPendingCaddieDrafts trước khi chuyển/ngắt giải", async () => {
    const order = [];
    vi.spyOn(DataService, "connectTournament").mockImplementation(() => order.push("connect"));
    vi.spyOn(DataService, "disconnectTournament").mockImplementation(() => order.push("disconnect"));

    const mockApp = {
      ...navigationMixin,
      ...caddieActionsMixin,
      state: {
        currentSlug: "test-reliability",
        view: "caddie",
        connection: { mode: "firebase", engine: "rtdb", connected: true },
        tournament: DataService._currentData,
        evaluation: { mode: "stroke", evaluatedFlights: [] },
        caddiePendingDrafts: { fl_01: { "1": { p1: 4 } } },
        caddieSoftUnlockedHoles: {},
        scoreEntry: { open: false, dirty: false },
        expandedGolferIds: new Set(["p1"])
      },
      _caddieBatchTimers: {},
      _savingHoleKeys: new Set(),
      flushAllPendingCaddieDrafts: vi.fn(async () => {
        await Promise.resolve();
        order.push("flush");
        mockApp.state.caddiePendingDrafts = {};
      }),
      clearCaddieLockTimer: vi.fn(),
      _clearPeriodicBackupTimer: vi.fn(),
      _stopLeaderboardFreshnessTimer: vi.fn(),
      _loadPersistedCaddieDrafts: vi.fn(),
      closeScorecardModal: vi.fn(),
      navigate: vi.fn(),
      handleConnectionUpdate: vi.fn(),
      loadPortalTournaments: vi.fn()
    };

    await mockApp.openTournamentSlug("giai-moi", { pushHistory: false });
    expect(order.slice(0, 2)).toEqual(["flush", "connect"]);

    order.length = 0;
    mockApp.state.caddiePendingDrafts = { fl_01: { "2": { p1: 5 } } };
    await mockApp.navigateToPortal();
    expect(order.slice(0, 2)).toEqual(["flush", "disconnect"]);
  });
});
