import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  DataService,
  DEFAULT_PRIMARY_ENGINE,
  SERVER_BACKUP_INTERVAL_MS,
  sanitizeLogoUrl,
  sanitizeClubName,
  normalizeClubsList
} from "../js/services/data-service.js";
import { backupToolsMixin } from "../js/app/backup-tools.js";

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
      APP_CONFIG: {
        defaultEngine: "pocketbase",
        pocketbaseUrl: "https://api.dragonlivescore.com"
      },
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
    DataService.globalEngine = "rtdb";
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
      rtdbEvents: 0,
      rtdbWrites: 0,
      rtdbRestHits: 0,
      pbHits: 0,
      pbWrites: 0,
      pbBytesRead: 0,
      pbBytesWritten: 0,
      edgeHits: 0,
      lastSyncAt: 0
    };
  });

  afterEach(() => {
    DataService.disconnectTournament();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("chọn PocketBase làm engine mặc định và vẫn tôn trọng chuyển nóng sang RTDB dự phòng", () => {
    DataService.globalEngine = DEFAULT_PRIMARY_ENGINE;
    expect(DEFAULT_PRIMARY_ENGINE).toBe("pocketbase");
    expect(DataService.getEffectiveEngine()).toBe("pocketbase");

    DataService.globalEngine = "rtdb";
    expect(DataService.getEffectiveEngine()).toBe("rtdb");

    DataService.globalEngine = "pocketbase";
    DataService.urlOverrideEngine = "rtdb";
    expect(DataService.getEffectiveEngine()).toBe("rtdb");

    // Nếu PocketBase không cấu hình -> tự lùi sang RTDB dự phòng
    DataService.urlOverrideEngine = "";
    globalThis.window.APP_CONFIG.pocketbaseUrl = "";
    expect(DataService.getEffectiveEngine()).toBe("rtdb");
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
    expect(DataService.stats.pbHits).toBe(0);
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

  it("Khán giả connectTournament KHÔNG gọi rtdb.ref() (ngăn SDK v11 tự mở WebSocket ngầm) và giữ 0 WS", async () => {
    const sample = makeSampleStrokeTournament();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => sample
    }));
    vi.stubGlobal("fetch", fetchMock);

    const fakeRtdb = {
      ref: vi.fn((p) => createFakeRtdbRef(p)),
      goOffline: vi.fn(),
      goOnline: vi.fn(),
      isSocketActive: vi.fn(() => false),
      isSocketStarted: vi.fn(() => false)
    };

    DataService.rtdb = fakeRtdb;
    DataService._firebaseInitialized = true;
    globalThis.window.APP_CONFIG.defaultEngine = "rtdb";
    DataService.clientContext = {
      view: "leaderboard",
      tvMode: false,
      adminUnlocked: false,
      caddieEntityType: "",
      caddieEntityId: ""
    };
    DataService.authStatus.isSystemAdmin = false;

    DataService.connectTournament("test-public-zero-ws", { onData: vi.fn() });
    await DataService._fetchingRtdbRestPromise;

    // Quan trọng nhất: khán giả tuyệt đối không chạm rtdb.ref() để tránh repoStart() mở WebSocket!
    expect(fakeRtdb.ref).not.toHaveBeenCalled();
    expect(DataService.rtdbRef).toBeNull();
    expect(DataService._rtdbTransportMode).toBe("edge_rest");
  });

  it("Xác thực PIN & luồng Caddie caddie_rest chạy 100% qua HTTP REST (?auth=token, print=silent) với 0 WebSocket", async () => {
    const sample = makeSampleStrokeTournament();
    const calls = [];
    const fetchMock = vi.fn(async (url, init = {}) => {
      const method = String(init.method || "GET").toUpperCase();
      calls.push({ url: String(url), method, body: init.body ? JSON.parse(init.body) : null });

      if (String(url).includes("/pin_claims/") && method === "GET") {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ role: "caddie", entityType: "flight", entityId: "fl_01" })
        };
      }
      if (method === "PUT" || method === "PATCH" || method === "DELETE") {
        return {
          ok: true,
          status: 204,
          headers: { get: () => null }
        };
      }
      if (String(url).includes("/flights/fl_01.json")) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => sample.flights.fl_01
        };
      }
      if (String(url).includes("/control/")) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ activeEngine: "rtdb", scoringLocked: false, lockUpdatedAt: 100 })
        };
      }
      if (String(url).includes("/settings.json")) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => sample.settings
        };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => sample
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    const fakeRtdb = {
      ref: vi.fn((p) => createFakeRtdbRef(p)),
      goOffline: vi.fn(),
      goOnline: vi.fn(),
      isSocketActive: vi.fn(() => false),
      isSocketStarted: vi.fn(() => false)
    };
    const fakeUser = {
      uid: "caddie_uid_rest",
      isAnonymous: true,
      getIdToken: vi.fn(async () => "fake_id_token_abc")
    };

    DataService.rtdb = fakeRtdb;
    DataService.db = null;
    DataService.auth = { currentUser: fakeUser, signInAnonymously: vi.fn(async () => ({ user: fakeUser })) };
    DataService.authStatus.uid = "caddie_uid_rest";
    DataService.tournamentSlug = "test-caddie-rest";
    DataService._currentData = DataService.normalizeTournament(sample);
    DataService._serverConfirmedData = JSON.parse(JSON.stringify(DataService._currentData));

    // 1. Nhập PIN -> tra pin_claims & ghi caddie_sessions hoàn toàn qua REST (0 WS!)
    const pinRes = await DataService.verifyTournamentPin("F01ABC", "caddie");
    expect(pinRes).toMatchObject({ ok: true, role: "caddie", entityType: "flight", entityId: "fl_01" });
    expect(fakeRtdb.ref).not.toHaveBeenCalled();
    expect(calls.some((c) => c.method === "GET" && c.url.includes("/pin_claims/") && c.url.includes("auth=fake_id_token_abc"))).toBe(true);
    expect(calls.some((c) => c.method === "PUT" && c.url.includes("/caddie_sessions/") && c.url.includes("print=silent"))).toBe(true);

    // 2. Vào màn hình Caddie -> kích hoạt mode `caddie_rest` (0 WS!), đồng bộ flight + presence qua REST
    DataService.setClientContext({
      view: "caddie",
      caddieEntityType: "flight",
      caddieEntityId: "fl_01"
    });
    await DataService._fetchingCaddieRestPromise;

    expect(DataService._rtdbTransportMode).toBe("caddie_rest");
    expect(fakeRtdb.ref).not.toHaveBeenCalled();
    expect(calls.some((c) => c.method === "PUT" && c.url.includes("/presence/test-caddie-rest/") && c.body?.transport === "caddie_rest")).toBe(true);

    // 3. Ghi điểm hố -> PATCH atomic + Audit Log PUT với serverTimestamp qua REST (0 WS!)
    const saveRes = await DataService.setFlightHoleScores("fl_01", 2, { p1: 4, p2: 5 });
    expect(saveRes.queuedOffline).toBe(false);
    expect(saveRes.auditOk).toBe(true);
    expect(fakeRtdb.ref).not.toHaveBeenCalled();

    const scorePatch = calls.find((c) => c.method === "PATCH" && c.url.includes("/tournaments/test-caddie-rest.json"));
    expect(scorePatch).toBeTruthy();
    expect(scorePatch.url).toContain("auth=fake_id_token_abc");
    expect(scorePatch.url).toContain("print=silent");
    expect(scorePatch.body["flights/fl_01/scores/p1/2"]).toBe(4);
    expect(scorePatch.body["flights/fl_01/scores/p2/2"]).toBe(5);
    expect(scorePatch.body).not.toHaveProperty("updatedAt");

    const auditPut = calls.find((c) => c.method === "PUT" && c.url.includes("/audit_logs/test-caddie-rest/"));
    expect(auditPut).toBeTruthy();
    expect(auditPut.body.serverTimestamp).toEqual({ ".sv": "timestamp" });

    // 4. Thoát Caddie -> xóa presence qua REST DELETE & vẫn 0 WS!
    DataService.setClientContext({
      view: "leaderboard",
      caddieEntityType: "",
      caddieEntityId: ""
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(DataService._rtdbTransportMode).toBe("edge_rest");
    expect(calls.some((c) => c.method === "DELETE" && c.url.includes("/presence/test-caddie-rest/"))).toBe(true);
    expect(fakeRtdb.ref).not.toHaveBeenCalled();
  });

  it("RTDB REST tự làm mới ID Token 1 lần khi gặp 401 hết hạn, và ném PERMISSION_DENIED nếu bị từ chối thật", async () => {
    let attempt = 0;
    const fetchMock = vi.fn(async (url) => {
      attempt++;
      if (attempt === 1) {
        return {
          ok: false,
          status: 401,
          headers: { get: () => null },
          clone() {
            return { json: async () => ({ error: "Auth token is expired" }) };
          },
          json: async () => ({ error: "Auth token is expired" })
        };
      }
      if (String(url).includes("auth=fresh_token_2")) {
        return { ok: true, status: 204, headers: { get: () => null } };
      }
      return {
        ok: false,
        status: 401,
        headers: { get: () => null },
        clone() {
          return { json: async () => ({ error: "Permission denied" }) };
        },
        json: async () => ({ error: "Permission denied" })
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    const fakeUser = {
      uid: "u_tok",
      getIdToken: vi.fn(async (force) => (force ? "fresh_token_2" : "expired_token_1"))
    };
    DataService.auth = { currentUser: fakeUser };
    DataService.tournamentSlug = "test-tok";

    // Lần 1 hết hạn -> tự forceRefresh=true -> thành công
    const okRes = await DataService._rtdbRestPatch("dragon_livescore_tournament/tournaments/test-tok", {
      "flights/fl_01/scores/p1/1": 4
    });
    expect(okRes.ok).toBe(true);
    expect(fakeUser.getIdToken).toHaveBeenCalledWith(true);

    // Nếu server vẫn trả 401 Permission denied sau khi làm mới token -> báo lỗi PERMISSION_DENIED (không coi là lỗi mạng)
    fakeUser.getIdToken = vi.fn(async () => "valid_but_locked_token");
    await expect(
      DataService._rtdbRestPatch("dragon_livescore_tournament/tournaments/test-tok", {
        "flights/fl_01/scores/p1/1": 5
      })
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("Admin đóng/rời giải hoặc ẩn tab >45s gọi goOffline() giải phóng WebSocket và Admin Presence tách rõ WS vs Caddie REST + TTL hết hạn", () => {
    const watchRef = createFakeRtdbRef("presence/test-ttl");
    const fakeRtdb = {
      _active: true,
      ref: vi.fn(() => watchRef),
      goOffline: vi.fn(function () {
        this._active = false;
        return true;
      }),
      goOnline: vi.fn(function () {
        this._active = true;
        return true;
      }),
      isSocketActive: vi.fn(function () {
        return this._active;
      }),
      isSocketStarted: vi.fn(() => true)
    };
    DataService.rtdb = fakeRtdb;
    DataService.tournamentSlug = "test-ttl";
    DataService.clientContext = {
      view: "admin",
      tvMode: false,
      adminUnlocked: true,
      caddieEntityType: "",
      caddieEntityId: ""
    };

    DataService._startRtdbPresenceWatch();
    const now = Date.now();
    watchRef._emit({
      tab_admin: { uid: "a1", role: "admin", transport: "ws", ts: now - 5_000 },
      tab_cad_live: { uid: "c1", role: "caddie", entityId: "fl_01", transport: "caddie_rest", ts: now - 20_000 },
      tab_cad_expired: { uid: "c2", role: "caddie", entityId: "fl_02", transport: "caddie_rest", ts: now - 240_000 }
    });

    // tab_cad_expired quá 180s -> bị lọc khỏi online & ghi vào lastSeen; tab_cad_live tính là REST (0 WS)
    expect(DataService.presenceStats).toMatchObject({
      total: 2,
      caddie: 1,
      admin: 1,
      wsTotal: 1,
      wsAdmin: 1,
      wsCaddie: 0,
      restCaddie: 1,
      peakWsTotal: 1
    });
    expect(DataService._lastSeenPresenceByEntity.fl_02).toBeDefined();

    // Ẩn tab Admin -> pause socket qua goOffline(); quay lại -> goOnline()
    expect(DataService._pauseRtdbSocketWhileHidden({ fromPageHide: false })).toBe(true);
    expect(fakeRtdb.goOffline).toHaveBeenCalledTimes(1);
    expect(DataService._rtdbSocketOfflineByIdle).toBe(true);

    expect(DataService._resumeRtdbSocketFromHidden()).toBe(true);
    expect(fakeRtdb.goOnline).toHaveBeenCalledTimes(1);
    expect(DataService._rtdbSocketOfflineByIdle).toBe(false);

    // Chuyển Admin về khán giả công khai -> gọi goOffline() ngay
    DataService.setClientContext({ view: "leaderboard", adminUnlocked: false });
    expect(fakeRtdb.goOffline).toHaveBeenCalledTimes(2);
  });

  it("Tự động sao lưu định kỳ mỗi 15 phút CHỈ lưu ở local (0 ghi Firebase) khi giải ở trạng thái LIVE và tự duy trì vòng lặp", async () => {
    vi.useFakeTimers();
    const mockStorage = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (k) => (mockStorage.has(k) ? mockStorage.get(k) : null),
      setItem: (k, v) => mockStorage.set(k, String(v)),
      removeItem: (k) => mockStorage.delete(k)
    });
    try {
      const saveServerSpy = vi
        .spyOn(DataService, "saveServerBackup")
        .mockImplementation(async (t, label) => ({ id: "bkp_auto_1", label, createdAt: Date.now() }));

      DataService.tournamentSlug = "test-live-bkp";
      const sample = DataService.normalizeTournament(makeSampleStrokeTournament());

      const mockApp = {
        ...backupToolsMixin,
        formatTimestampVN: (ts) => new Date(ts).toISOString(),
        state: {
          adminUnlocked: true,
          tournament: sample,
          serverBackups: [],
          serverBackupsLoadedOnce: false
        }
      };

      // 1. Khi ở DRAFT / OFFICIAL -> KHÔNG hẹn giờ sao lưu
      sample.settings.resultStatus = "DRAFT";
      mockApp.maybeSchedulePeriodicServerBackup(sample);
      expect(mockApp._periodicBackupTimer).toBeFalsy();

      sample.settings.resultStatus = "OFFICIAL";
      mockApp.maybeSchedulePeriodicServerBackup(sample);
      expect(mockApp._periodicBackupTimer).toBeFalsy();

      // 2. Chuyển sang LIVE -> lưu cục bộ lần đầu sau 1.2s, KHÔNG gọi saveServerBackup và tự đặt lịch 15p kế tiếp
      sample.settings.resultStatus = "LIVE";
      mockApp.maybeSchedulePeriodicServerBackup(sample);
      expect(mockApp._periodicBackupTimer).toBeTruthy();

      await vi.advanceTimersByTimeAsync(1300);
      expect(saveServerSpy).not.toHaveBeenCalled();
      expect(mockApp.loadLocalSnapshots()).toHaveLength(1);
      expect(mockApp.loadLocalSnapshots()[0].label).toContain("Tự động lưu định kỳ");
      expect(mockApp._periodicBackupTimer).toBeTruthy();

      // 3. Có điểm mới ở phút thứ 5 -> tới đúng mốc 15p tự động lưu local lần 2, vẫn 0 ghi Firebase
      sample.flights[0].scores.p1["2"] = 3;
      await vi.advanceTimersByTimeAsync(SERVER_BACKUP_INTERVAL_MS + 100);
      expect(saveServerSpy).not.toHaveBeenCalled();
      expect(mockApp.loadLocalSnapshots()).toHaveLength(2);

      // 4. Chuyển sang OFFICIAL -> tự hủy timer định kỳ
      sample.settings.resultStatus = "OFFICIAL";
      mockApp.maybeSchedulePeriodicServerBackup(sample);
      expect(mockApp._periodicBackupTimer).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("Fix #1: Poll control/{slug} lặp lại cùng lockUpdatedAt KHÔNG ghi đè lại khóa nhóm Caddie vừa khóa; chỉ áp dụng khi Admin cập nhật timestamp mới hơn", () => {
    const sample = DataService.normalizeTournament(makeSampleStrokeTournament());
    DataService._currentData = sample;
    DataService._lastLockControlAt = 0;

    // 1. Lần poll đầu nhận trạng thái Admin từng mở khóa fl_01 lúc t=1000
    DataService._applyRtdbControlPayload({
      activeEngine: "rtdb",
      scoringLocked: false,
      lockUpdatedAt: 1000,
      flightLocks: {
        fl_01: { locked: false, adminUnlockedOverride: true }
      }
    });
    expect(DataService._currentData.flights[0].locked).toBe(false);
    expect(DataService._currentData.flights[0].adminUnlockedOverride).toBe(true);
    expect(DataService._lastLockControlAt).toBe(1000);

    // 2. Caddie bấm "Khóa Ngay" nhóm fl_01 ở local (locked = true)
    DataService._currentData.flights[0].locked = true;
    DataService._currentData.flights[0].adminUnlockedOverride = false;

    // 3. Poll chu kỳ 25s kế tiếp trả lại đúng payload control cũ (lockUpdatedAt = 1000) -> KHÔNG được mở khóa ngược!
    DataService._applyRtdbControlPayload({
      activeEngine: "rtdb",
      scoringLocked: false,
      lockUpdatedAt: 1000,
      flightLocks: {
        fl_01: { locked: false, adminUnlockedOverride: true }
      }
    });
    expect(DataService._currentData.flights[0].locked).toBe(true);
    expect(DataService._currentData.flights[0].adminUnlockedOverride).toBe(false);

    // 4. Khi Admin thực sự bấm "Mở khóa" mới (lockUpdatedAt = 2000 > 1000) -> cập nhật bình thường
    DataService._applyRtdbControlPayload({
      activeEngine: "rtdb",
      scoringLocked: false,
      lockUpdatedAt: 2000,
      flightLocks: {
        fl_01: { locked: false, adminUnlockedOverride: true }
      }
    });
    expect(DataService._currentData.flights[0].locked).toBe(false);
    expect(DataService._currentData.flights[0].adminUnlockedOverride).toBe(true);
    expect(DataService._lastLockControlAt).toBe(2000);
  });

  it("Fix #3: Backup server & localStorage snapshot tự lược bỏ ảnh base64 nặng, và tự giữ lại logo gốc khi khôi phục", async () => {
    const sample = DataService.normalizeTournament(makeSampleStrokeTournament());
    const fakeWebp1 = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";
    const fakeWebp2 = "data:image/webp;base64,UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=";
    const fakeClubLogo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
    sample.settings.tournamentLogoUrl = fakeWebp1;
    sample.settings.tournamentLogoUrls = [fakeWebp1, "/logo-dragon.jpg", "https://example.com/sponsor.png"];
    sample.settings.teamALogoUrl = fakeWebp2;
    sample.settings.teamBLogoUrl = fakeWebp1;
    sample.settings.clubs = [
      { id: "club_1", name: "CLB Dragon", logoUrl: fakeClubLogo },
      { id: "club_2", name: "CLB Static", logoUrl: "/logos/static.png" }
    ];

    // 1. stripInlineBase64Logos loại bỏ hoàn toàn data:image/*, giữ nguyên URL tĩnh & gắn cờ
    const stripped = DataService.stripInlineBase64Logos(sample);
    expect(stripped.settings._inlineLogosStrippedForBackup).toBe(true);
    expect(stripped.settings.tournamentLogoUrls).toEqual(["/logo-dragon.jpg", "https://example.com/sponsor.png"]);
    expect(stripped.settings.tournamentLogoUrl).toBe("/logo-dragon.jpg");
    expect(stripped.settings.teamALogoUrl).toBe("");
    expect(stripped.settings.teamBLogoUrl).toBe("");
    expect(stripped.settings.clubs[0].logoUrl).toBe("");
    expect(stripped.settings.clubs[1].logoUrl).toBe("/logos/static.png");
    // Bản gốc không bị mutate
    expect(sample.settings.tournamentLogoUrl).toBe(fakeWebp1);
    expect(sample.settings.clubs[0].logoUrl).toBe(fakeClubLogo);

    // 2. saveServerBackup gửi payload đã rút gọn base64 lên RTDB REST
    const putPayloads = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, opts) => {
        if (opts?.method === "PUT" && opts?.body) {
          putPayloads.push(JSON.parse(opts.body));
        }
        return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) };
      })
    );
    const fakeUser = { uid: "admin_bkp", getIdToken: vi.fn(async () => "tok_admin") };
    DataService.mode = "firebase";
    DataService.engine = "rtdb";
    DataService.tournamentSlug = "test-strip-bkp";
    DataService._rtdbSocketOfflineByIdle = true;
    DataService.auth = { currentUser: fakeUser };
    DataService.authStatus.uid = "admin_bkp";
    DataService.clientContext.adminUnlocked = true;
    DataService.db = null;
    DataService.rtdb = {
      ref: vi.fn((p) => createFakeRtdbRef(p)),
      goOffline: vi.fn(),
      goOnline: vi.fn(),
      isSocketActive: vi.fn(() => false),
      isSocketStarted: vi.fn(() => false)
    };

    const backupResult = await DataService.saveServerBackup(sample, "Test Strip Base64");
    expect(backupResult).toBeTruthy();
    expect(putPayloads.length).toBeGreaterThanOrEqual(1);
    const savedTournament = putPayloads[0].tournament;
    expect(savedTournament.settings._inlineLogosStrippedForBackup).toBe(true);
    expect(JSON.stringify(savedTournament)).not.toContain("data:image/");

    // 3. captureSnapshot lưu vào localStorage cũng không chứa data:image/
    const mockStorage = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (k) => (mockStorage.has(k) ? mockStorage.get(k) : null),
      setItem: (k, v) => mockStorage.set(k, String(v)),
      removeItem: (k) => mockStorage.delete(k)
    });
    const mockApp = {
      ...backupToolsMixin,
      state: { adminUnlocked: true, tournament: sample }
    };
    mockApp.captureSnapshot("Test Snapshot", sample);
    const storedRaw = [...mockStorage.values()].join("\n");
    expect(storedRaw).toContain("Test Snapshot");
    expect(storedRaw).not.toContain("data:image/");

    // 4. mergePreservedLogos tự động khôi phục đủ logo base64 từ giải hiện tại khi restore/export
    const merged = DataService.mergePreservedLogos(savedTournament, sample);
    expect(merged.settings._inlineLogosStrippedForBackup).toBeUndefined();
    expect(merged.settings.tournamentLogoUrls).toContain(fakeWebp1);
    expect(merged.settings.tournamentLogoUrls).toContain("/logo-dragon.jpg");
    expect(merged.settings.teamALogoUrl).toBe(fakeWebp2);
    expect(merged.settings.teamBLogoUrl).toBe(fakeWebp1);
    expect(merged.settings.clubs[0].logoUrl).toBe(fakeClubLogo);
    expect(merged.settings.clubs[1].logoUrl).toBe("/logos/static.png");
  });
});
