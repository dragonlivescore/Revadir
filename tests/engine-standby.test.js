import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { DataService } from "../js/services/data-service.js";
import {
  ENGINE_ROLES,
  ENGINE_MIRROR_MATRIX,
  estimatePayloadBytes,
  formatBytesVN,
  computeTournamentParityDigest,
  compareEnginePayloads,
  buildEngineTelemetryReport
} from "../js/services/engine-telemetry.js";
import { adminToolsMixin } from "../js/ui/admin/tools-view.js";

function createMemoryStorage() {
  const store = new Map();
  return {
    get length() {
      return store.size;
    },
    key: (idx) => Array.from(store.keys())[idx] ?? null,
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
}

function createFakeDualBackend() {
  const rtdbTree = {};
  const listeners = new Map();
  const pbTournaments = new Map();
  const pbBackups = [];

  const deepGet = (obj, path) => {
    const parts = String(path || "").split("/").filter(Boolean);
    let cur = obj;
    for (const p of parts) {
      if (!cur || typeof cur !== "object") return null;
      cur = cur[p];
    }
    return cur === undefined ? null : JSON.parse(JSON.stringify(cur));
  };

  const deepSet = (obj, path, val) => {
    const parts = String(path || "").split("/").filter(Boolean);
    if (parts.length === 0) return;
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      const k = parts[i];
      if (!cur[k] || typeof cur[k] !== "object") cur[k] = {};
      cur = cur[k];
    }
    const leaf = parts[parts.length - 1];
    if (val === null || val === undefined) {
      delete cur[leaf];
    } else {
      cur[leaf] = JSON.parse(JSON.stringify(val));
    }
  };

  const makeRtdbRef = (path) => ({
    path,
    child: (sub) => makeRtdbRef(`${path}/${sub}`),
    get: vi.fn(async () => ({ val: () => deepGet(rtdbTree, path) })),
    set: vi.fn(async (val) => {
      deepSet(rtdbTree, path, val);
    }),
    update: vi.fn(async (patch) => {
      Object.entries(patch || {}).forEach(([k, v]) => {
        deepSet(rtdbTree, `${path}/${k}`, v);
      });
    }),
    remove: vi.fn(async () => {
      deepSet(rtdbTree, path, null);
    }),
    onDisconnect: () => ({
      remove: async () => {},
      cancel: async () => {}
    }),
    orderByChild: () => ({
      limitToLast: () => ({
        get: async () => ({ val: () => deepGet(rtdbTree, path) })
      })
    }),
    push: (val) => {
      const key = `bkp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      if (val !== undefined) {
        deepSet(rtdbTree, `${path}/${key}`, val);
        return Promise.resolve({ key });
      }
      return {
        key,
        set: async (payload) => {
          deepSet(rtdbTree, `${path}/${key}`, payload);
        }
      };
    },
    on: (evt, cb) => {
      if (!listeners.has(path)) listeners.set(path, new Set());
      listeners.get(path).add(cb);
    },
    off: (evt, cb) => {
      listeners.get(path)?.delete(cb);
    },
    _emit: (val) => {
      (listeners.get(path) || []).forEach((cb) => cb({ val: () => val }));
    }
  });

  const pbAdapter = {
    fetchPublicTournament: vi.fn(async (slug) => {
      const found = pbTournaments.get(slug);
      if (!found) {
        const err = new Error("Not found");
        err.cause = { status: 404 };
        throw err;
      }
      return {
        ok: true,
        serverTime: Date.now(),
        data: JSON.parse(JSON.stringify(found))
      };
    }),
    syncTournamentAdmin: vi.fn(async (body) => {
      const slug = body.slug;
      const existing = pbTournaments.get(slug) || {};
      const flightsObj = {};
      if (Array.isArray(body.flights)) {
        body.flights.forEach((f) => {
          if (f && f.id) flightsObj[f.id] = JSON.parse(JSON.stringify(f));
        });
      } else if (body.flights && typeof body.flights === "object") {
        Object.assign(flightsObj, JSON.parse(JSON.stringify(body.flights)));
      }
      const matchesObj = {};
      if (Array.isArray(body.matches)) {
        body.matches.forEach((m) => {
          if (m && m.id) matchesObj[m.id] = JSON.parse(JSON.stringify(m));
        });
      } else if (body.matches && typeof body.matches === "object") {
        Object.assign(matchesObj, JSON.parse(JSON.stringify(body.matches)));
      }
      pbTournaments.set(slug, {
        pbId: existing.pbId || `pb_${slug}`,
        schemaVersion: 6,
        storageLayout: "sharded_v2",
        settings: JSON.parse(JSON.stringify(body.settings || existing.settings || {})),
        flights: body.flights !== undefined ? flightsObj : existing.flights || {},
        matches: body.matches !== undefined ? matchesObj : existing.matches || {},
        updatedAt: Date.now()
      });
      return { ok: true, pbId: `pb_${slug}` };
    }),
    writeFlightHole: vi.fn(async ({ slug, flightId, holeKey, playerStrokeMap }) => {
      const doc = pbTournaments.get(slug);
      if (doc && doc.flights && doc.flights[flightId]) {
        const fl = doc.flights[flightId];
        if (!fl.scores) fl.scores = {};
        Object.entries(playerStrokeMap || {}).forEach(([pid, stroke]) => {
          if (!fl.scores[pid]) fl.scores[pid] = {};
          if (stroke === null) delete fl.scores[pid][String(holeKey)];
          else fl.scores[pid][String(holeKey)] = stroke;
        });
        fl.updatedAt = Date.now();
        doc.updatedAt = Date.now();
      }
      return { ok: true, rev: 2 };
    }),
    writeMatchHole: vi.fn(async () => ({ ok: true, rev: 2 })),
    listBackups: vi.fn(async (slug) => ({
      items: pbBackups.filter((b) => b.slug === slug)
    })),
    createBackup: vi.fn(async (payload) => {
      const row = { id: `pb_bkp_${pbBackups.length + 1}`, ...JSON.parse(JSON.stringify(payload)) };
      pbBackups.push(row);
      return row;
    }),
    subscribeTournamentAdmin: vi.fn(async () => () => {}),
    subscribeEntityCaddie: vi.fn(async () => () => {}),
    unsubscribeAll: vi.fn(async () => {}),
    heartbeatPresence: vi.fn(async () => ({ ok: true })),
    listPresence: vi.fn(async () => ({ items: [] })),
    appendAuditLog: vi.fn(async () => ({ ok: true }))
  };

  const rtdb = {
    ref: (path) => makeRtdbRef(path)
  };

  return { rtdb, pbAdapter, rtdbTree, pbTournaments, pbBackups };
}

function makeStrokePayload(scoresA = { "1": 4, "2": 5 }) {
  return {
    schemaVersion: 6,
    storageLayout: "sharded_v2",
    settings: {
      name: "Giải Chuẩn PocketBase-RTDB",
      formatType: "stroke_net",
      courseCombo: "AB",
      activeCourseCombos: ["AB"],
      scoringLocked: false,
      resultStatus: "LIVE"
    },
    flights: {
      fl_01: {
        id: "fl_01",
        flightNumber: 1,
        flightName: "Flight 01",
        courseCombo: "AB",
        startHole: 1,
        players: [
          { id: "p1", name: "Nguyen A", hdc: 10 },
          { id: "p2", name: "Tran B", hdc: 15 }
        ],
        scores: { p1: scoresA }
      }
    },
    matches: {}
  };
}

describe("Kiến trúc PocketBase (CHÍNH) ⇄ Firebase RTDB (DỰ PHÒNG) chuyển đổi tức thì", () => {
  let backend;
  let origLoadPbAdapter;

  beforeEach(() => {
    origLoadPbAdapter = DataService._loadPocketBaseAdapter;
    vi.stubGlobal("localStorage", createMemoryStorage());
    vi.stubGlobal("navigator", { onLine: true });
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
      location: { search: "", pathname: "/test-p11", origin: "http://localhost:4173" },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });
    vi.stubGlobal("document", {
      hidden: false,
      addEventListener: vi.fn(),
      getElementById: vi.fn(() => null),
      querySelector: vi.fn(() => null)
    });

    backend = createFakeDualBackend();
    DataService.disconnectTournament();
    DataService._loadPocketBaseAdapter = vi.fn(async () => backend.pbAdapter);
    DataService.mode = "firebase";
    DataService.engine = "pocketbase";
    DataService.globalEngine = "pocketbase";
    DataService.storageLayout = "sharded_v2";
    DataService.tournamentSlug = "test-p11";
    DataService.rtdbPath = "dragon_livescore_tournament";
    DataService.rtdb = backend.rtdb;
    DataService.rtdbRef = backend.rtdb.ref("dragon_livescore_tournament/tournaments/test-p11");
    DataService.rtdbControlRef = backend.rtdb.ref("dragon_livescore_tournament/control/test-p11");
    DataService.rtdbBackupRef = backend.rtdb.ref("dragon_livescore_tournament/backups/test-p11");
    DataService.clientContext = {
      view: "admin",
      tvMode: false,
      adminUnlocked: true,
      caddieEntityType: "",
      caddieEntityId: ""
    };
    DataService.onAutoFailover = null;
  });

  afterEach(() => {
    DataService.disconnectTournament();
    DataService._loadPocketBaseAdapter = origLoadPbAdapter;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("1. computeTournamentParityDigest & compareEnginePayloads phát hiện khớp 100% hoặc sai lệch điểm/khóa", () => {
    const baseA = DataService.normalizeTournament(makeStrokePayload({ "1": 4, "2": 5 }));
    const baseB = DataService.normalizeTournament(makeStrokePayload({ "1": 4, "2": 5 }));
    const same = compareEnginePayloads(baseA, baseB, { sourceEngine: "pocketbase", targetEngine: "rtdb" });
    expect(same.inSync).toBe(true);
    expect(same.scoreLag).toBe(0);
    expect(same.sourceDigest.checksum).toBe(same.targetDigest.checksum);
    expect(same.entityDiffs).toEqual([]);

    const laggingB = DataService.normalizeTournament(makeStrokePayload({ "1": 4 }));
    laggingB.settings.scoringLocked = true;
    const diff = compareEnginePayloads(baseA, laggingB, { sourceEngine: "pocketbase", targetEngine: "rtdb" });
    expect(diff.inSync).toBe(false);
    expect(diff.scoreLag).toBe(1);
    expect(diff.entityDiffs).toContain("flight:fl_01");
    expect(diff.entityDiffs).toContain("settings:scoringLocked");

    // Match Play digest ổn định
    const matchNorm = DataService.normalizeTournament({
      schemaVersion: 6,
      storageLayout: "sharded_v2",
      settings: { name: "Match Test", formatType: "match_up_cap", resultStatus: "OFFICIAL" },
      matches: {
        d1_m01: { id: "d1_m01", day: 1, matchNumber: 1, format: "SM", holes: { "1": "TIGER", "2": "TIED" } }
      }
    });
    const mDigest = computeTournamentParityDigest(matchNorm);
    expect(mDigest.scoredEntries).toBe(2);
    expect(mDigest.resultStatus).toBe("OFFICIAL");
  });

  it("2. Đo đỉnh kết nối RTDB (peakTotal) và băng thông đọc/ghi PocketBase + RTDB", async () => {
    DataService.engine = "rtdb";
    DataService.standbyState.targetEngine = "pocketbase";
    DataService._startRtdbPresenceWatch();
    const watchRef = DataService._rtdbPresenceWatchRef;
    const handler = DataService._rtdbPresenceWatchHandler;
    expect(watchRef).toBeTruthy();

    handler({
      val: () => ({
        tab1: { role: "caddie", entityId: "fl_01", ts: 1000 },
        tab2: { role: "caddie", entityId: "fl_02", ts: 1000 },
        tab3: { role: "admin", ts: 1000 }
      })
    });
    expect(DataService.presenceStats.peakTotal).toBe(3);
    expect(DataService.presenceStats.peakCaddie).toBe(2);
    expect(DataService.presenceStats.peakAdmin).toBe(1);

    // Sau đó có 2 máy rời đi -> current giảm còn 1 nhưng peakTotal vẫn giữ nguyên 3!
    handler({
      val: () => ({
        tab3: { role: "admin", ts: 2000 }
      })
    });
    expect(DataService.presenceStats.total).toBe(1);
    expect(DataService.presenceStats.peakTotal).toBe(3);

    // Ghi 1 hố trên RTDB & áp narrow snapshot -> đếm đúng byte đọc/ghi
    const t = DataService.normalizeTournament(makeStrokePayload());
    DataService._currentData = t;
    await DataService.setFlightHoleScores("fl_01", 3, { p1: 4 });
    DataService._applyNarrowRtdbEntityUpdate(
      "flights",
      "fl_01",
      makeStrokePayload({ "1": 4, "2": 5, "3": 4 }).flights.fl_01
    );

    const report = DataService.getEngineTelemetryReport();
    expect(report.primaryRole).toBe(ENGINE_ROLES.PRIMARY);
    expect(report.standbyRole).toBe(ENGINE_ROLES.STANDBY);
    expect(report.connections.peakTotal).toBe(3);
    expect(report.rtdbBandwidth.rtdbBytesWritten).toBeGreaterThan(0);
    expect(report.rtdbBandwidth.rtdbBytesRead).toBeGreaterThan(0);
    expect(report.standby.scoreLag).toBeGreaterThan(0);
    expect(estimatePayloadBytes({ a: 1 })).toBeGreaterThan(0);
    expect(formatBytesVN(2048)).toBe("2.0 KB");
  });

  it("3. Đo Edge Cache X-Edge-Cache HIT / MISS rate và X-Source-Engine (PocketBase / RTDB)", async () => {
    const payload = makeStrokePayload();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (k) =>
            k === "Content-Type"
              ? "application/json"
              : k === "X-Edge-Cache"
                ? "HIT"
                : k === "X-Source-Engine"
                  ? "pocketbase"
                  : null
        },
        json: async () => ({ ok: true, sourceEngine: "pocketbase", tournament: payload })
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (k) =>
            k === "Content-Type"
              ? "application/json"
              : k === "X-Edge-Cache"
                ? "MISS"
                : k === "X-Source-Engine"
                  ? "rtdb"
                  : null
        },
        json: async () => ({ ok: true, sourceEngine: "rtdb", tournament: payload })
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 502,
        headers: { get: (k) => (k === "Content-Type" ? "application/json" : null) }
      });

    vi.stubGlobal("fetch", fetchMock);
    await DataService.fetchEdgeLeaderboardOnce(false);
    await DataService.fetchEdgeLeaderboardOnce(false);
    await DataService.fetchEdgeLeaderboardOnce(false);

    const report = DataService.getEngineTelemetryReport();
    expect(report.edgeCache.edgeHits).toBe(2);
    expect(report.edgeCache.edgeCacheHits).toBe(1);
    expect(report.edgeCache.edgeCacheMisses).toBe(1);
    expect(report.edgeCache.edgeFallbackCount).toBe(1);
    expect(report.edgeCache.hitRatePct).toBe(50);
    expect(report.edgeCache.lastEdgeSourceEngine).toBe("rtdb");
  });

  it("4. syncToStandbyDatabase (PocketBase -> RTDB) chép sạch điểm, đối chiếu checksum và chặn ghi đè ngược", async () => {
    const pbRaw = makeStrokePayload({ "1": 4, "2": 5, "3": 3 });
    backend.pbTournaments.set("test-p11", pbRaw);
    const norm = DataService.normalizeTournament(pbRaw);
    DataService._currentData = norm;

    const res = await DataService.syncToStandbyDatabase(norm);
    expect(res.targetEngine).toBe("rtdb");
    expect(res.parity?.inSync).toBe(true);
    expect(DataService.standbyState.inSync).toBe(true);
    expect(DataService.standbyState.verified).toBe(true);
    expect(DataService.getEngineTelemetryReport().standby.readinessStatus).toBe("READY_INSTANT");

    // Nếu RTDB đang nhiều điểm hơn bản PocketBase hiện tại -> phải CHẶN an toàn!
    await DataService.rtdbRef.child("flights/fl_01/scores").set({
      p1: { "1": 4, "2": 5, "3": 3, "4": 4 }
    });
    await expect(DataService.syncToStandbyDatabase(norm)).rejects.toThrow(/CHẶN AN TOÀN/);
  });

  it("5. Chuyển đổi tức thì PocketBase -> RTDB giữa giải & Rollback về PocketBase giữ 100% điểm + chặn nếu đọc kiểm chứng thất bại", async () => {
    const pbRaw = makeStrokePayload({ "1": 4, "2": 5 });
    backend.pbTournaments.set("test-p11", pbRaw);
    DataService._currentData = DataService.normalizeTournament(pbRaw);

    const switchRes = await DataService.switchDatabaseEngine("rtdb", "global");
    expect(switchRes.ok).toBe(true);
    expect(switchRes.engine).toBe("rtdb");
    expect(switchRes.parity?.inSync).toBe(true);
    expect(switchRes.switchRecord?.fromEngine).toBe("pocketbase");
    expect(switchRes.switchRecord?.toEngine).toBe("rtdb");
    expect(DataService.engine).toBe("rtdb");

    // Khi đang chạy RTDB, nhập thêm 1 hố mới -> kiểm tra rollback về PocketBase giữ luôn cả hố mới!
    await DataService.setFlightHoleScores("fl_01", 6, { p1: 4 });
    const rollbackRes = await DataService.rollbackLastEngineSwitch();
    expect(rollbackRes.rolledBack).toBe(true);
    expect(rollbackRes.engine).toBe("pocketbase");
    expect(DataService.engine).toBe("pocketbase");

    const pbAfter = await DataService._readEngineSnapshotRaw("pocketbase");
    expect(pbAfter.data.flights[0].scores.p1["6"]).toBe(4);

    // Nếu đọc kiểm chứng sau khi ghi sang RTDB trả thiếu dữ liệu -> CHẶN chuyển engine!
    const origGet = DataService.rtdbRef.get;
    DataService.rtdbRef.get = vi
      .fn()
      .mockResolvedValueOnce({ val: () => null }) // _peekTargetScoredEntries
      .mockResolvedValueOnce({ val: () => null }); // post-write readback verify
    await expect(DataService.switchDatabaseEngine("rtdb", "global")).rejects.toThrow(/CHẶN AN TOÀN/);
    expect(DataService.engine).toBe("pocketbase");
    DataService.rtdbRef.get = origGet;
  });

  it("6. Auto-failover 2 chiều: PocketBase gặp sự cố -> RTDB dự phòng và RTDB lỗi cứng -> PocketBase", async () => {
    const rtdbData = makeStrokePayload({ "1": 4, "2": 5 });
    await backend.rtdb.ref("dragon_livescore_tournament/tournaments/test-p11").set(rtdbData);

    const notified = [];
    DataService.onAutoFailover = (eng) => notified.push(eng);
    DataService._currentData = DataService.normalizeTournament(makeStrokePayload({ "1": 4, "2": 5, "3": 4 }));

    const okToRtdb = await DataService._tryAutoFailoverToRtdb("POCKETBASE_UNAVAILABLE");
    expect(okToRtdb).toBe(true);
    expect(DataService.engine).toBe("rtdb");
    expect(notified).toEqual(["rtdb"]);
    expect(DataService.failoverState.active).toBe(true);
    expect(DataService.failoverState.fromEngine).toBe("pocketbase");
    expect(DataService.failoverState.toEngine).toBe("rtdb");
    expect(DataService.failoverState.standbyLagWarning).toBe(1);
    expect(DataService.failoverHistory.length).toBeGreaterThanOrEqual(1);

    // Chuẩn bị PocketBase hợp lệ rồi thử failover chiều ngược lại (RTDB max_connections -> PocketBase)
    backend.pbTournaments.set("test-p11", rtdbData);
    const okToPb = await DataService._tryAutoFailoverToPocketBase("RTDB_MAX_CONNECTIONS");
    expect(okToPb).toBe(true);
    expect(DataService.engine).toBe("pocketbase");
    expect(notified).toEqual(["rtdb", "pocketbase"]);
  });

  it("7. verifyEngineParity, listServerBackups fallback, Mirror Matrix và renderEngineControlUI hoạt động đúng", async () => {
    const raw = makeStrokePayload({ "1": 4 });
    backend.pbTournaments.set("test-p11", raw);
    await backend.rtdb.ref("dragon_livescore_tournament/tournaments/test-p11").set(raw);

    const parity = await DataService.verifyEngineParity();
    expect(parity.inSync).toBe(true);
    expect(ENGINE_MIRROR_MATRIX.length).toBeGreaterThanOrEqual(5);

    // Backup lưu ở RTDB nhưng đang chạy PocketBase -> listServerBackups vẫn fallback đọc được từ RTDB!
    await DataService.rtdbBackupRef.push({
      tournamentSlug: "test-p11",
      createdAt: 5000,
      label: "RTDB backup before switch",
      isAuto: false
    });
    const backups = await DataService.listServerBackups(5);
    expect(backups).toHaveLength(1);
    expect(backups[0].label).toBe("RTDB backup before switch");

    // Kiểm tra renderEngineControlUI hiển thị đủ số liệu + nút kiểm tra/xuất/rollback
    const modalBody = { innerHTML: "" };
    vi.stubGlobal("document", {
      hidden: false,
      addEventListener: vi.fn(),
      querySelector: vi.fn(() => null),
      getElementById: (id) => (id === "modal-engine-body" ? modalBody : null)
    });
    adminToolsMixin.renderEngineControlUI({
      state: { lastEngineErrorDetail: "" },
      formatTimestampVN: () => "09:00 • 03/12"
    });
    expect(modalBody.innerHTML).toContain("PocketBase");
    expect(modalBody.innerHTML).toContain("Peak RTDB");
    expect(modalBody.innerHTML).toContain("verifyEngineParityUI");
    expect(modalBody.innerHTML).toContain("exportEngineTelemetryReport");
  });

  it("8. Local Mode tương thích an toàn với báo cáo telemetry", () => {
    DataService.disconnectTournament();
    DataService.mode = "local";
    DataService.engine = "local";
    const report = buildEngineTelemetryReport({
      mode: "local",
      engine: "local",
      currentData: DataService.normalizeTournament(makeStrokePayload())
    });
    expect(report.mode).toBe("local");
    expect(report.standby.configured).toBe(false);
    expect(report.standby.readinessStatus).toBe("STANDBY_UNAVAILABLE");
    expect(report.tournamentDigest.scoredEntries).toBe(2);
  });
});
