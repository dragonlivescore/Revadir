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
  const fsDocs = new Map();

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

  const makeFsDocRef = (docPath) => ({
    path: docPath,
    id: docPath.split("/").pop(),
    collection: (sub) => makeFsColRef(`${docPath}/${sub}`),
    get: vi.fn(async () => {
      const data = fsDocs.get(docPath);
      return {
        exists: data !== undefined,
        id: docPath.split("/").pop(),
        data: () => (data !== undefined ? JSON.parse(JSON.stringify(data)) : undefined)
      };
    }),
    set: vi.fn(async (data) => {
      fsDocs.set(docPath, JSON.parse(JSON.stringify(data)));
    }),
    update: vi.fn(async (patch) => {
      const prev = fsDocs.get(docPath) || {};
      const next = JSON.parse(JSON.stringify(prev));
      Object.entries(patch || {}).forEach(([k, v]) => {
        const parts = String(k).split(".");
        let cur = next;
        for (let i = 0; i < parts.length - 1; i++) {
          if (!cur[parts[i]] || typeof cur[parts[i]] !== "object") cur[parts[i]] = {};
          cur = cur[parts[i]];
        }
        const leaf = parts[parts.length - 1];
        if (v === undefined || (v && typeof v === "object" && v.isDelete)) {
          delete cur[leaf];
        } else {
          cur[leaf] = JSON.parse(JSON.stringify(v));
        }
      });
      fsDocs.set(docPath, next);
    }),
    delete: vi.fn(async () => {
      fsDocs.delete(docPath);
    }),
    onSnapshot: vi.fn(() => () => {})
  });

  const makeFsColRef = (colPath) => ({
    path: colPath,
    doc: (id) => makeFsDocRef(`${colPath}/${id}`),
    add: vi.fn(async (data) => {
      const id = `doc_${fsDocs.size + 1}`;
      fsDocs.set(`${colPath}/${id}`, JSON.parse(JSON.stringify(data)));
      return { id };
    }),
    get: vi.fn(async () => {
      const prefix = `${colPath}/`;
      const items = [];
      for (const [k, v] of fsDocs.entries()) {
        if (!k.startsWith(prefix)) continue;
        const rest = k.slice(prefix.length);
        if (rest.includes("/")) continue;
        items.push({ id: rest, ref: makeFsDocRef(k), data: () => JSON.parse(JSON.stringify(v)) });
      }
      return {
        size: items.length,
        forEach: (fn) => items.forEach(fn)
      };
    }),
    where: () => ({
      get: async () => makeFsColRef(colPath).get()
    }),
    orderBy: () => ({
      limit: () => makeFsColRef(colPath)
    }),
    onSnapshot: vi.fn(() => () => {})
  });

  const db = {
    collection: (name) => makeFsColRef(name),
    batch: () => {
      const queued = [];
      return {
        set: (ref, data) => queued.push({ type: "set", ref, data }),
        update: (ref, data) => queued.push({ type: "update", ref, data }),
        delete: (ref) => queued.push({ type: "delete", ref }),
        commit: async () => {
          for (const op of queued) {
            if (op.type === "set") await op.ref.set(op.data);
            else if (op.type === "update") await op.ref.update(op.data);
            else if (op.type === "delete") await op.ref.delete();
          }
        }
      };
    }
  };

  const rtdb = {
    ref: (path) => makeRtdbRef(path)
  };

  return { rtdb, db, rtdbTree, fsDocs };
}

function makeStrokePayload(scoresA = { "1": 4, "2": 5 }) {
  return {
    schemaVersion: 6,
    storageLayout: "sharded_v2",
    settings: {
      name: "Giải Chuẩn P1.1",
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

describe("Task P1.1 — Chuẩn hóa RTDB chính & giữ Firestore dự phòng chuyển đổi tức thì", () => {
  let backend;

  beforeEach(() => {
    vi.stubGlobal("localStorage", createMemoryStorage());
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("window", {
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
    DataService.mode = "firebase";
    DataService.engine = "rtdb";
    DataService.globalEngine = "rtdb";
    DataService.storageLayout = "sharded_v2";
    DataService.tournamentSlug = "test-p11";
    DataService.rtdbPath = "dragon_livescore_tournament";
    DataService.rtdb = backend.rtdb;
    DataService.db = backend.db;
    DataService.rtdbRef = backend.rtdb.ref("dragon_livescore_tournament/tournaments/test-p11");
    DataService.rtdbControlRef = backend.rtdb.ref("dragon_livescore_tournament/control/test-p11");
    DataService.rtdbBackupRef = backend.rtdb.ref("dragon_livescore_tournament/backups/test-p11");
    DataService.docRef = backend.db.collection("tournaments").doc("test-p11");
    DataService.clientContext = { view: "admin", tvMode: false, adminUnlocked: true, caddieEntityType: "", caddieEntityId: "" };
    DataService.onAutoFailover = null;
  });

  afterEach(() => {
    DataService.disconnectTournament();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("1. computeTournamentParityDigest & compareEnginePayloads phát hiện khớp 100% hoặc sai lệch điểm/khóa", () => {
    const baseA = DataService.normalizeTournament(makeStrokePayload({ "1": 4, "2": 5 }));
    const baseB = DataService.normalizeTournament(makeStrokePayload({ "1": 4, "2": 5 }));
    const same = compareEnginePayloads(baseA, baseB, { sourceEngine: "rtdb", targetEngine: "firestore" });
    expect(same.inSync).toBe(true);
    expect(same.scoreLag).toBe(0);
    expect(same.sourceDigest.checksum).toBe(same.targetDigest.checksum);
    expect(same.entityDiffs).toEqual([]);

    const laggingB = DataService.normalizeTournament(makeStrokePayload({ "1": 4 }));
    laggingB.settings.scoringLocked = true;
    const diff = compareEnginePayloads(baseA, laggingB, { sourceEngine: "rtdb", targetEngine: "firestore" });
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

  it("2. Đo đỉnh kết nối RTDB (peakTotal) và băng thông đọc/ghi RTDB + Firestore", async () => {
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
    DataService._applyNarrowRtdbEntityUpdate("flights", "fl_01", makeStrokePayload({ "1": 4, "2": 5, "3": 4 }).flights.fl_01);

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

  it("3. Đo Edge Cache X-Edge-Cache HIT / MISS rate và X-Source-Engine", async () => {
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
                  ? "rtdb"
                  : null
        },
        json: async () => ({ ok: true, sourceEngine: "rtdb", tournament: payload })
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
                  ? "firestore"
                  : null
        },
        json: async () => ({ ok: true, sourceEngine: "firestore", tournament: payload })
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
    expect(report.edgeCache.lastEdgeSourceEngine).toBe("firestore");
  });

  it("4. syncToStandbyDatabase (RTDB -> Firestore) chép sạch điểm, đối chiếu checksum và chặn ghi đè ngược", async () => {
    const rtdbRaw = makeStrokePayload({ "1": 4, "2": 5, "3": 3 });
    await backend.rtdb.ref("dragon_livescore_tournament/tournaments/test-p11").set(rtdbRaw);
    const norm = DataService.normalizeTournament(rtdbRaw);
    DataService._currentData = norm;

    const res = await DataService.syncToStandbyDatabase(norm);
    expect(res.targetEngine).toBe("firestore");
    expect(res.parity?.inSync).toBe(true);
    expect(DataService.standbyState.inSync).toBe(true);
    expect(DataService.standbyState.verified).toBe(true);
    expect(DataService.getEngineTelemetryReport().standby.readinessStatus).toBe("READY_INSTANT");

    // Nếu Firestore đang nhiều điểm hơn bản RTDB hiện tại -> phải CHẶN an toàn!
    await DataService.docRef.collection("flights").doc("fl_01").update({
      scores: { p1: { "1": 4, "2": 5, "3": 3, "4": 4 } }
    });
    await expect(DataService.syncToStandbyDatabase(norm)).rejects.toThrow(/CHẶN AN TOÀN/);
  });

  it("5. Chuyển đổi tức thì RTDB -> Firestore giữa giải & Rollback về RTDB giữ 100% điểm + chặn nếu đọc kiểm chứng thất bại", async () => {
    const rtdbRaw = makeStrokePayload({ "1": 4, "2": 5 });
    await backend.rtdb.ref("dragon_livescore_tournament/tournaments/test-p11").set(rtdbRaw);
    DataService._currentData = DataService.normalizeTournament(rtdbRaw);

    const switchRes = await DataService.switchDatabaseEngine("firestore", "global");
    expect(switchRes.ok).toBe(true);
    expect(switchRes.engine).toBe("firestore");
    expect(switchRes.parity?.inSync).toBe(true);
    expect(switchRes.switchRecord?.fromEngine).toBe("rtdb");
    expect(switchRes.switchRecord?.toEngine).toBe("firestore");
    expect(DataService.engine).toBe("firestore");

    // Khi đang chạy Firestore, nhập thêm 1 hố mới -> kiểm tra rollback về RTDB giữ luôn cả hố mới!
    await DataService.setFlightHoleScores("fl_01", 6, { p1: 4 });
    // Mô phỏng read latest trả về bản vừa cập nhật trong Firestore
    const rollbackRes = await DataService.rollbackLastEngineSwitch();
    expect(rollbackRes.rolledBack).toBe(true);
    expect(rollbackRes.engine).toBe("rtdb");
    expect(DataService.engine).toBe("rtdb");

    const rtdbAfter = await DataService._readEngineSnapshotRaw("rtdb");
    expect(rtdbAfter.data.flights[0].scores.p1["6"]).toBe(4);

    // Nếu đọc kiểm chứng sau khi ghi trả thiếu dữ liệu -> CHẶN chuyển engine trước khi phát control channel!
    const origGet = DataService.docRef.get;
    DataService.docRef.get = vi
      .fn()
      .mockResolvedValueOnce({ exists: false, data: () => undefined }) // _peekTargetScoredEntries
      .mockResolvedValueOnce({ exists: false, data: () => undefined }); // post-write readback verify
    await expect(DataService.switchDatabaseEngine("firestore", "global")).rejects.toThrow(/CHẶN AN TOÀN/);
    expect(DataService.engine).toBe("rtdb");
    DataService.docRef.get = origGet;
  });

  it("6. Auto-failover 2 chiều: RTDB lỗi cứng -> Firestore dự phòng và Firestore quota -> RTDB", async () => {
    const fsData = makeStrokePayload({ "1": 4, "2": 5 });
    await backend.db.collection("tournaments").doc("test-p11").set({
      schemaVersion: 6,
      storageLayout: "sharded_v2",
      settings: fsData.settings,
      updatedAt: 1000
    });
    await backend.db.collection("tournaments").doc("test-p11").collection("flights").doc("fl_01").set(fsData.flights.fl_01);

    const notified = [];
    DataService.onAutoFailover = (eng) => notified.push(eng);
    DataService._currentData = DataService.normalizeTournament(makeStrokePayload({ "1": 4, "2": 5, "3": 4 }));

    const okToFs = await DataService._tryAutoFailoverToFirestore("RTDB_MAX_CONNECTIONS");
    expect(okToFs).toBe(true);
    expect(DataService.engine).toBe("firestore");
    expect(notified).toEqual(["firestore"]);
    expect(DataService.failoverState.active).toBe(true);
    expect(DataService.failoverState.fromEngine).toBe("rtdb");
    expect(DataService.failoverState.toEngine).toBe("firestore");
    expect(DataService.failoverState.standbyLagWarning).toBe(1);
    expect(DataService.failoverHistory.length).toBeGreaterThanOrEqual(1);

    // Chuẩn bị RTDB hợp lệ rồi thử failover chiều ngược lại (Firestore quota -> RTDB)
    await backend.rtdb.ref("dragon_livescore_tournament/tournaments/test-p11").set(fsData);
    const okToRtdb = await DataService._tryAutoFailoverToRtdb();
    expect(okToRtdb).toBe(true);
    expect(DataService.engine).toBe("rtdb");
    expect(notified).toEqual(["firestore", "rtdb"]);
  });

  it("7. verifyEngineParity, listServerBackups fallback, Mirror Matrix và renderEngineControlUI hoạt động đúng", async () => {
    const rtdbRaw = makeStrokePayload({ "1": 4 });
    await backend.rtdb.ref("dragon_livescore_tournament/tournaments/test-p11").set(rtdbRaw);
    await backend.db.collection("tournaments").doc("test-p11").set({
      schemaVersion: 6,
      storageLayout: "sharded_v2",
      settings: rtdbRaw.settings,
      updatedAt: 1000
    });
    await backend.db.collection("tournaments").doc("test-p11").collection("flights").doc("fl_01").set(rtdbRaw.flights.fl_01);

    const parity = await DataService.verifyEngineParity();
    expect(parity.inSync).toBe(true);
    expect(ENGINE_MIRROR_MATRIX.length).toBeGreaterThanOrEqual(5);

    // Backup lưu ở Firestore nhưng đang chạy RTDB -> listServerBackups vẫn fallback đọc được từ Firestore!
    await backend.db.collection("tournament_backups").add({
      tournamentSlug: "test-p11",
      createdAt: 5000,
      label: "Firestore backup before switch",
      isAuto: false
    });
    const backups = await DataService.listServerBackups(5);
    expect(backups).toHaveLength(1);
    expect(backups[0].label).toBe("Firestore backup before switch");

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
