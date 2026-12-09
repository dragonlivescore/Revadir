import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  DataService,
  DEFAULT_PRIMARY_ENGINE,
  sanitizeLogoUrl,
  sanitizeClubName,
  normalizeClubsList
} from "../js/services/data-service.js";

function createFakeRtdbRef(pathLabel = "") {
  const listeners = new Map();
  const children = new Map();
  const ref = {
    pathLabel,
    on: vi.fn((eventType, cb) => {
      listeners.set(cb, eventType);
      return cb;
    }),
    off: vi.fn((eventType, cb) => {
      if (cb) listeners.delete(cb);
      else listeners.clear();
    }),
    get: vi.fn(async () => ({ exists: () => false, val: () => null })),
    once: vi.fn(async () => ({ exists: () => false, val: () => null })),
    set: vi.fn(async () => {}),
    update: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    child: vi.fn((subPath) => {
      if (!children.has(subPath)) {
        children.set(subPath, createFakeRtdbRef(`${pathLabel}/${subPath}`));
      }
      return children.get(subPath);
    }),
    _emit(val) {
      listeners.forEach((_, cb) => {
        cb({ exists: () => val !== null && val !== undefined, val: () => val });
      });
    },
    _children: children,
    _listeners: listeners
  };
  return ref;
}

function makeSampleStrokeTournament() {
  return {
    schemaVersion: 6,
    storageLayout: "sharded_v2",
    settings: {
      name: "Giải Test RTDB",
      formatType: "stroke_net",
      courseCombo: "AB",
      activeCourseCombos: ["AB"],
      tournamentLogoUrl: "https://example.com/logo.png",
      clubs: [{ id: "c1", name: "Dragon Club", logoUrl: "/logo-dragon.jpg" }],
      scoringLocked: false
    },
    flights: {
      fl_01: {
        id: "fl_01",
        flightNumber: 1,
        flightName: "Flight 01",
        courseCombo: "AB",
        startHole: 1,
        players: [
          { id: "p1", name: "Nguyễn Văn A", hdc: 12, club: "Dragon Club" },
          { id: "p2", name: "Trần Văn B", hdc: 18, club: "CLB Golf" }
        ],
        scores: { p1: { 1: 4 } }
      },
      fl_02: {
        id: "fl_02",
        flightNumber: 2,
        flightName: "Flight 02",
        courseCombo: "AB",
        startHole: 1,
        players: [{ id: "p3", name: "Lê Văn C", hdc: 10 }],
        scores: { p3: { 1: 5 } }
      }
    },
    matches: {},
    updatedAt: 1700000000000
  };
}

describe("RTDB-First Architecture & Optimizations", () => {
  beforeEach(() => {
    const store = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    });
    vi.stubGlobal("window", {
      FIREBASE_CONFIG: {
        apiKey: "AIzaSyTestKey123456",
        projectId: "dragon-livescore",
        databaseURL: "https://dragon-livescore-default-rtdb.asia-southeast1.firebasedatabase.app"
      },
      FIREBASE_TOURNAMENT_PATH: "dragon_livescore_tournament",
      location: { search: "", pathname: "/test-rtdb", origin: "http://localhost:4173" },
      addEventListener: vi.fn()
    });
    vi.stubGlobal("document", {
      hidden: false,
      addEventListener: vi.fn()
    });
    vi.stubGlobal("navigator", { onLine: true });

    DataService.disconnectTournament();
    DataService.mode = "firebase";
    DataService.engine = "rtdb";
    DataService.globalEngine = DEFAULT_PRIMARY_ENGINE;
    DataService.urlOverrideEngine = "";
    DataService.deviceOverrideEngine = "";
    DataService.storageLayout = "sharded_v2";
    DataService._edgeApiSupported = false;
    DataService.authStatus = {
      initialized: true,
      uid: "anon_uid_1",
      email: "",
      isAnonymous: true,
      isSystemAdmin: false,
      anonymousSupported: true,
      emailAuthSupported: true
    };
    DataService.clientContext = {
      view: "leaderboard",
      tvMode: false,
      adminUnlocked: false,
      caddieEntityType: "",
      caddieEntityId: ""
    };
    DataService.stats = {
      firestoreReads: 0,
      firestoreWrites: 0,
      rtdbEvents: 0,
      rtdbWrites: 0,
      rtdbRestHits: 0,
      edgeHits: 0,
      lastSyncAt: 0
    };
  });

  afterEach(() => {
    DataService.disconnectTournament();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("chọn RTDB làm engine mặc định và vẫn tôn trọng chuyển nóng sang Firestore", () => {
    expect(DEFAULT_PRIMARY_ENGINE).toBe("rtdb");
    expect(DataService.getEffectiveEngine()).toBe("rtdb");

    DataService.globalEngine = "firestore";
    expect(DataService.getEffectiveEngine()).toBe("firestore");

    DataService.globalEngine = "rtdb";
    DataService.urlOverrideEngine = "firestore";
    expect(DataService.getEffectiveEngine()).toBe("firestore");

    // Nếu RTDB không cấu hình -> tự lùi sang Firestore
    DataService.urlOverrideEngine = "";
    globalThis.window.FIREBASE_CONFIG.databaseURL = "";
    expect(DataService.getEffectiveEngine()).toBe("firestore");
  });

  it("Khán giả trên RTDB dùng HTTP REST fallback và KHÔNG mở bất kỳ WebSocket RTDB nào (0 kết nối đồng thời)", async () => {
    const sample = makeSampleStrokeTournament();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => sample
    }));
    vi.stubGlobal("fetch", fetchMock);

    const rtdbRef = createFakeRtdbRef("tournaments/test-rtdb");
    const rtdbControlRef = createFakeRtdbRef("control/test-rtdb");
    const rtdbConnectedRef = createFakeRtdbRef(".info/connected");

    DataService.tournamentSlug = "test-rtdb";
    DataService.rtdbRef = rtdbRef;
    DataService.rtdbControlRef = rtdbControlRef;
    DataService.rtdbConnectedRef = rtdbConnectedRef;

    const received = [];
    DataService.onData = (d) => received.push(d);

    DataService._activateEngine("rtdb");
    await DataService._fetchingRtdbRestPromise;

    expect(DataService._rtdbTransportMode).toBe("edge_rest");
    expect(rtdbRef.on).not.toHaveBeenCalled();
    expect(rtdbControlRef.on).not.toHaveBeenCalled();
    expect(rtdbConnectedRef.on).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain("/dragon_livescore_tournament/tournaments/test-rtdb.json");
    expect(DataService.stats.rtdbRestHits).toBe(1);
    expect(DataService.stats.firestoreReads).toBe(0);
    expect(received.length).toBe(1);
    expect(received[0].flights).toHaveLength(2);
    expect(received[0].flights[0].players[0].club).toBe("Dragon Club");
  });

  it("Caddie trên RTDB chỉ lắng nghe nhánh hẹp flights/{id} + settings (-95% băng thông) và đóng WebSocket ngay khi thoát", () => {
    const rtdbRef = createFakeRtdbRef("tournaments/test-rtdb");
    const rtdbControlRef = createFakeRtdbRef("control/test-rtdb");
    const rtdbConnectedRef = createFakeRtdbRef(".info/connected");

    DataService.tournamentSlug = "test-rtdb";
    DataService.rtdbRef = rtdbRef;
    DataService.rtdbControlRef = rtdbControlRef;
    DataService.rtdbConnectedRef = rtdbConnectedRef;
    DataService._currentData = DataService.normalizeTournament(makeSampleStrokeTournament());
    DataService._serverConfirmedData = JSON.parse(JSON.stringify(DataService._currentData));

    const updates = [];
    DataService.onData = (d) => updates.push(d);

    // Chuyển sang màn hình Caddie Flight 01
    DataService.setClientContext({
      view: "caddie",
      caddieEntityType: "flight",
      caddieEntityId: "fl_01"
    });

    expect(DataService._rtdbTransportMode).toBe("caddie_narrow");
    // KHÔNG nghe toàn bộ giải `tournaments/test-rtdb`
    expect(rtdbRef.on).not.toHaveBeenCalled();
    // CHỈ nghe đúng `flights/fl_01` và `settings`
    expect(rtdbRef.child).toHaveBeenCalledWith("flights/fl_01");
    expect(rtdbRef.child).toHaveBeenCalledWith("settings");

    const flRef = rtdbRef._children.get("flights/fl_01");
    expect(flRef.on).toHaveBeenCalledTimes(1);

    // Phát cập nhật từ server cho riêng fl_01 -> phải giữ nguyên fl_02!
    flRef._emit({
      id: "fl_01",
      flightNumber: 1,
      flightName: "Flight 01",
      courseCombo: "AB",
      startHole: 1,
      players: [
        { id: "p1", name: "Nguyễn Văn A", hdc: 12, club: "Dragon Club" },
        { id: "p2", name: "Trần Văn B", hdc: 18, club: "CLB Golf" }
      ],
      scores: { p1: { 1: 4, 2: 3 } }
    });

    expect(updates.length).toBe(1);
    const latest = updates[0];
    expect(latest.flights).toHaveLength(2);
    expect(latest.flights.find((f) => f.id === "fl_01").scores.p1["2"]).toBe(3);
    expect(latest.flights.find((f) => f.id === "fl_02").scores.p3["1"]).toBe(5);

    // Thoát Caddie về Leaderboard -> phải gỡ sạch WebSocket listener & trả về chế độ HTTP
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        json: async () => makeSampleStrokeTournament()
      }))
    );
    DataService.setClientContext({
      view: "leaderboard",
      caddieEntityType: "",
      caddieEntityId: ""
    });

    expect(flRef.off).toHaveBeenCalled();
    expect(rtdbControlRef.off).toHaveBeenCalled();
    expect(DataService._rtdbTransportMode).toBe("edge_rest");
  });

  it("Các lệnh ghi của Caddie trên RTDB KHÔNG chạm `updatedAt` gốc giải hoặc `adminUnlockedOverride` (tránh PERMISSION_DENIED)", async () => {
    const rtdbRef = createFakeRtdbRef("tournaments/test-rtdb");
    DataService.tournamentSlug = "test-rtdb";
    DataService.rtdbRef = rtdbRef;
    DataService._currentData = DataService.normalizeTournament(makeSampleStrokeTournament());

    // 1. Lưu điểm hố Đấu Gậy
    await DataService._writeFlightHoleRemote("fl_01", "2", { p1: 4, p2: 5 }, null, undefined, 1700001000000);
    const flHolePayload = rtdbRef.update.mock.calls[0][0];
    expect(flHolePayload).not.toHaveProperty("updatedAt");
    expect(flHolePayload["flights/fl_01/scores/p1/2"]).toBe(4);
    expect(flHolePayload["flights/fl_01/updatedAt"]).toBe(1700001000000);

    // 2. Đổi hố xuất phát Flight
    await DataService._writeFlightStartHoleRemote("fl_01", 10, 1700002000000);
    const flShPayload = rtdbRef.update.mock.calls[1][0];
    expect(flShPayload).not.toHaveProperty("updatedAt");
    expect(flShPayload["flights/fl_01/startHole"]).toBe(10);

    // 3. Caddie bấm "Khóa Ngay" Flight
    await DataService.setFlightLock("fl_01", { locked: true, adminUnlockedOverride: false });
    const flLockPayload = rtdbRef.update.mock.calls[2][0];
    expect(flLockPayload).not.toHaveProperty("updatedAt");
    expect(flLockPayload).not.toHaveProperty("flights/fl_01/adminUnlockedOverride");
    expect(flLockPayload["flights/fl_01/locked"]).toBe(true);

    // 4. Lưu điểm hố Đối Kháng
    await DataService._writeMatchHoleRemote("d1_m01", "1", "TIGER", null, null, undefined, 1700003000000);
    const mHolePayload = rtdbRef.update.mock.calls[3][0];
    expect(mHolePayload).not.toHaveProperty("updatedAt");
    expect(mHolePayload["matches/d1_m01/holes/1"]).toBe("TIGER");

    // 5. Đổi hố xuất phát Match
    await DataService._writeMatchStartHoleRemote("d1_m01", 5, 1700004000000);
    const mShPayload = rtdbRef.update.mock.calls[4][0];
    expect(mShPayload).not.toHaveProperty("updatedAt");
    expect(mShPayload["matches/d1_m01/startHole"]).toBe(5);
  });

  it("database.rules.json hợp lệ JSON, có auto-lock theo giờ máy chủ `now`, khóa `adminUnlockedOverride` và `.indexOn` backup", () => {
    const rulesPath = path.resolve(process.cwd(), "database.rules.json");
    const rawText = fs.readFileSync(rulesPath, "utf8");
    const parsed = JSON.parse(rawText);
    const root = parsed.rules.dragon_livescore_tournament;

    expect(root.tournament_backups.$slug[".indexOn"]).toContain("createdAt");
    expect(root.presence.$slug.$sessionId[".write"]).toContain("auth.uid");
    expect(root.tournaments.$slug.flights.$flightId.scores[".write"]).toContain("now <=");
    expect(root.tournaments.$slug.flights.$flightId.adminUnlockedOverride[".write"]).toContain("newData.val() === false");
    expect(root.tournaments.$slug.matches.$matchId.holes[".write"]).toContain("now <=");
    expect(root.tournaments.$slug.matches.$matchId.adminUnlockedOverride[".write"]).toContain("newData.val() === false");
  });

  it("bộ đếm kết nối RTDB (presence) đếm đúng tổng số Caddie/Admin cho trang Admin và không mở kết nối cho khán giả", () => {
    const watchRef = createFakeRtdbRef("presence/test-rtdb");
    DataService.rtdb = { ref: vi.fn(() => watchRef) };
    DataService.tournamentSlug = "test-rtdb";

    // Khán giả không được gắn watcher presence
    DataService._startRtdbPresenceWatch();
    expect(watchRef.on).not.toHaveBeenCalled();

    // Admin mở watcher presence -> đếm chính xác tổng / caddie / admin
    const snapshots = [];
    DataService.onPresenceChange = (s) => snapshots.push(s);
    DataService.clientContext.adminUnlocked = true;
    DataService._startRtdbPresenceWatch();

    expect(watchRef.on).toHaveBeenCalledTimes(1);
    watchRef._emit({
      tab_1: { uid: "u1", role: "caddie", entityId: "fl_01", ts: 1 },
      tab_2: { uid: "u2", role: "caddie", entityId: "fl_02", ts: 2 },
      tab_3: { uid: "u3", role: "admin", entityId: "", ts: 3 }
    });

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({ supported: true, total: 3, caddie: 2, admin: 1 });
    expect(DataService.presenceStats).toMatchObject({ total: 3, caddie: 2, admin: 1 });

    DataService._stopRtdbPresenceWatch();
    expect(watchRef.off).toHaveBeenCalled();
  });

  it("branding helpers bảo toàn logo giải, danh sách CLB và trường club của Golfer", () => {
    expect(sanitizeLogoUrl("https://cdn.example.com/a.png")).toBe("https://cdn.example.com/a.png");
    expect(sanitizeLogoUrl("javascript:alert(1)")).toBe("");
    expect(sanitizeClubName("  Dragon Links  ")).toBe("Dragon Links");
    expect(normalizeClubsList([{ name: "CLB A", logoUrl: "/a.png" }, { name: "", logoUrl: "" }])).toHaveLength(1);

    const normalized = DataService.normalizeTournament(makeSampleStrokeTournament());
    const serialized = DataService._serializeFlight(normalized.flights[0], normalized.settings);
    expect(serialized.players[0].club).toBe("Dragon Club");
  });
});
