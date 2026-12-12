import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { DataService } from "../js/services/data-service.js";
import { StrokePlayEngine } from "../js/engines/stroke-play-engine.js";
import { MatchPlayEngine } from "../js/engines/match-play-engine.js";
import {
  UNKNOWN_LABEL,
  STALE_HEARTBEAT_MS,
  buildOpsMonitorSnapshot,
  formatRelativeAgeVN
} from "../js/services/ops-monitor.js";
import { adminOpsMixin } from "../js/ui/admin/ops-view.js";
import { navigationMixin } from "../js/app/navigation.js";
import { backupToolsMixin } from "../js/app/backup-tools.js";
import { caddieActionsMixin } from "../js/app/caddie-actions.js";

function createFakeRtdbRef(pathLabel = "") {
  const listeners = new Map();
  const children = new Map();
  const onDisconnectObj = {
    remove: vi.fn(async () => {}),
    cancel: vi.fn(async () => {})
  };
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
    set: vi.fn(async () => {}),
    update: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    onDisconnect: vi.fn(() => onDisconnectObj),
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
    _onDisconnectObj: onDisconnectObj,
    _children: children,
    _listeners: listeners
  };
  return ref;
}

function makeFullScoresObj(holes) {
  const out = {};
  for (let h = 1; h <= 18; h++) {
    out[String(h)] = holes[h] ?? 4;
  }
  return out;
}

function makeStrokeTournament(now) {
  return DataService.normalizeTournament({
    schemaVersion: 6,
    storageLayout: "sharded_v2",
    updatedAt: now - 300_000,
    settings: {
      name: "Giải Test Ops Stroke",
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
          { id: "p1", name: "Nguyễn A", hdc: 12 },
          { id: "p2", name: "Trần B", hdc: 15 }
        ],
        scores: {
          p1: makeFullScoresObj({}),
          p2: makeFullScoresObj({})
        },
        finishedAt: now - 20_000, // trong 60s grace period -> đang đếm ngược
        updatedAt: now - 20_000
      },
      fl_02: {
        id: "fl_02",
        flightNumber: 2,
        flightName: "Flight 02",
        courseCombo: "AB",
        startHole: 1,
        players: [
          { id: "p3", name: "Lê C", hdc: 10 },
          { id: "p4", name: "Phạm D", hdc: 14 }
        ],
        scores: {
          p3: { 1: 4, 2: 5 },
          p4: { 1: 4 } // Hố 2 mới nhập 1 golfer -> partial hole gap
        },
        updatedAt: now - 10_000
      },
      fl_03: {
        id: "fl_03",
        flightNumber: 3,
        flightName: "Flight 03",
        courseCombo: "AB",
        startHole: 1,
        players: [{ id: "p5", name: "Hoàng E", hdc: 18 }],
        scores: {},
        adminUnlockedOverride: true,
        updatedAt: now - 120_000
      }
    }
  });
}

function makeMatchTournament(now) {
  const earlyWinHoles = {};
  // Thắng 3 hố ở 16 hố -> 3&2 (finished sớm, không cần đủ 18 hố)
  for (let h = 1; h <= 16; h++) {
    earlyWinHoles[String(h)] = h <= 3 ? "TIGER" : "TIED";
  }
  return DataService.normalizeTournament({
    schemaVersion: 6,
    storageLayout: "sharded_v2",
    updatedAt: now - 100_000,
    settings: {
      name: "Giải Test Ops Match",
      formatType: "match_up_cap",
      courseCombo: "AB",
      activeCourseCombos: ["AB"],
      scoringLocked: false,
      autoLockEnabled: true,
      autoLockDelaySeconds: 60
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
        holes: earlyWinHoles,
        finishedAt: now - 120_000,
        updatedAt: now - 120_000
      },
      d1_m02: {
        id: "d1_m02",
        day: 1,
        matchNumber: 2,
        format: "SM",
        courseCombo: "AB",
        startHole: 1,
        teamAPlayers: [{ name: "A2", hdc: 10 }],
        teamBPlayers: [{ name: "B2", hdc: 10 }],
        holes: { 1: "TIGER", 2: "LION" },
        updatedAt: now - 15_000
      },
      d1_m03: {
        id: "d1_m03",
        day: 1,
        matchNumber: 3,
        format: "SM",
        courseCombo: "AB",
        startHole: 1,
        teamAPlayers: [{ name: "A3", hdc: 10 }],
        teamBPlayers: [{ name: "B3", hdc: 10 }],
        holes: {},
        updatedAt: 0
      }
    }
  });
}

describe("Task P0.1 — Dashboard Giám Sát Vận Hành Giải Đấu", () => {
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
      location: { search: "", pathname: "/test-ops", origin: "http://localhost:4173" },
      addEventListener: vi.fn()
    });
    vi.stubGlobal("document", {
      hidden: false,
      body: { style: {} },
      addEventListener: vi.fn(),
      getElementById: vi.fn(() => null)
    });
    vi.stubGlobal("navigator", { onLine: true });

    DataService.disconnectTournament();
    DataService.mode = "firebase";
    DataService.engine = "rtdb";
    DataService.globalEngine = "rtdb";
    DataService.storageLayout = "sharded_v2";
    DataService.authStatus = {
      initialized: true,
      uid: "admin_uid_1",
      email: "admin@test.local",
      isAnonymous: false,
      isSystemAdmin: true,
      anonymousSupported: true,
      emailAuthSupported: true
    };
    DataService.clientContext = {
      view: "admin",
      tvMode: false,
      adminUnlocked: true,
      caddieEntityType: "",
      caddieEntityId: ""
    };
  });

  afterEach(() => {
    DataService.disconnectTournament();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("1. Tổng hợp đầy đủ trạng thái Stroke Play: Caddie online/offline, queue, reject, engine, timestamp entity & lock", () => {
    const now = 1_700_000_500_000;
    const tournament = makeStrokeTournament(now);
    const evaluation = StrokePlayEngine.evaluateTournament(tournament);

    const snapshot = buildOpsMonitorSnapshot({
      tournament,
      evaluation,
      mode: "firebase",
      engine: "rtdb",
      rtdbTransportMode: "full_realtime",
      storageLayout: "sharded_v2",
      connected: true,
      isRtdbConfigured: true,
      stats: { lastSyncAt: now - 5000 },
      presenceStats: {
        supported: true,
        total: 3,
        caddie: 2,
        admin: 1,
        updatedAt: now - 2000,
        sessions: [
          {
            sessionId: "tab_admin_self",
            uid: "admin_uid_1",
            role: "admin",
            view: "admin",
            pendingQueueCount: 0,
            rejectedCount: 0,
            ts: now - 2000
          },
          {
            sessionId: "tab_caddie_1",
            uid: "cad_1",
            role: "caddie",
            view: "caddie",
            entityType: "flight",
            entityId: "fl_01",
            pendingQueueCount: 1,
            pendingByEntity: { fl_01: 1 },
            rejectedCount: 0,
            lastSyncAt: now - 15_000,
            ts: now - 10_000
          },
          {
            sessionId: "tab_caddie_2",
            uid: "cad_2",
            role: "caddie",
            view: "caddie",
            entityType: "flight",
            entityId: "fl_02",
            pendingQueueCount: 2,
            pendingByEntity: { fl_02: 2 },
            rejectedCount: 1,
            lastSyncAt: now - 8_000,
            ts: now - (STALE_HEARTBEAT_MS + 10_000) // Chậm nhịp
          }
        ]
      },
      lastSeenByEntity: {
        fl_03: {
          uid: "cad_3",
          sessionId: "tab_caddie_3",
          entityType: "flight",
          entityId: "fl_03",
          lastSeenAt: now - 95_000,
          lastSyncAt: now - 120_000,
          pendingQueueCount: 0,
          rejectedCount: 0
        }
      },
      currentSessionId: "tab_admin_self",
      localOfflineQueue: [
        { kind: "flight_hole", flightId: "fl_02", holeNumber: 3, queuedAt: now - 4000 }
      ],
      localRejectedMutations: [
        {
          kind: "flight_hole",
          flightId: "fl_01",
          holeNumber: 18,
          errorCode: "permission-denied",
          errorMessage: "Đã khóa hố",
          rejectedAt: now - 3000
        }
      ],
      now
    });

    expect(snapshot.presence.supported).toBe(true);
    expect(snapshot.presence.onlineCaddieCount).toBe(2);
    expect(snapshot.presence.offlineCaddieCount).toBe(1);
    expect(snapshot.presence.staleCaddieCount).toBe(1);
    expect(snapshot.presence.onlineAdminCount).toBe(1);
    expect(snapshot.presence.totalRtdbConnections).toBe(3);

    // Entity fl_02 updatedAt (now - 10_000) mới hơn root tournament.updatedAt (now - 300_000)
    expect(snapshot.connection.lastDataUpdatedAt).toBe(now - 10_000);
    expect(snapshot.connection.engineLabel).toBe("Firebase RTDB");
    expect(snapshot.connection.transportLabel).toBe("Admin Realtime");
    expect(snapshot.connection.storageLayoutLabel).toBe("Sharded v2");

    // Tiến độ Flight chưa đủ hố
    expect(snapshot.progress.totalEntities).toBe(3);
    expect(snapshot.progress.finishedCount).toBe(1);
    expect(snapshot.progress.incompleteCount).toBe(2);
    expect(snapshot.progress.partialHoleGapCount).toBe(1);

    // Queue pending (1 local on fl_02 + 1 remote on fl_01 + 2 remote on fl_02 = 4)
    expect(snapshot.queue.localPendingCount).toBe(1);
    expect(snapshot.queue.remotePendingCount).toBe(3);
    expect(snapshot.queue.totalPendingCount).toBe(4);
    const fl02Row = snapshot.presence.caddieRows.find((r) => r.entityId === "fl_02");
    expect(fl02Row.onlineStatus).toBe("stale");
    expect(fl02Row.pendingQueueCount).toBe(3);
    expect(fl02Row.localPendingHoles).toEqual([3]);
    expect(fl02Row.hasPartialHoleGap).toBe(true);

    const fl03Row = snapshot.presence.caddieRows.find((r) => r.entityId === "fl_03");
    expect(fl03Row.onlineStatus).toBe("offline");
    expect(fl03Row.onlineLabel).toBe("Offline (Mất kết nối)");

    // Mutation reject (1 local + 1 remote = 2)
    expect(snapshot.rejected.localRejectedCount).toBe(1);
    expect(snapshot.rejected.remoteRejectedCount).toBe(1);
    expect(snapshot.rejected.totalRejectedCount).toBe(2);

    // Cảnh báo lock: fl_01 đang grace_period, fl_03 đang admin_override
    expect(snapshot.locks.gracePeriodCount).toBe(1);
    expect(snapshot.locks.adminOverrideCount).toBe(1);
    expect(snapshot.locks.warnings.map((w) => w.code)).toContain("AUTO_LOCK_GRACE_ACTIVE");
    expect(snapshot.locks.warnings.map((w) => w.code)).toContain("ADMIN_OVERRIDE_UNLOCKED");
  });

  it("2. Match Play: trận kết thúc sớm 3&2 được tính là đã hoàn thành (không báo chưa đủ hố)", () => {
    const now = 1_700_000_500_000;
    const tournament = makeMatchTournament(now);
    const evaluation = MatchPlayEngine.evaluateTournament(tournament);

    const snapshot = buildOpsMonitorSnapshot({
      tournament,
      evaluation,
      mode: "firebase",
      engine: "rtdb",
      connected: true,
      isRtdbConfigured: true,
      presenceStats: { supported: true, total: 1, caddie: 1, admin: 0, updatedAt: now, sessions: [] },
      localOfflineQueue: [{ kind: "match_hole", matchId: "d1_m02", holeNumber: 3 }],
      now
    });

    expect(snapshot.isStroke).toBe(false);
    expect(snapshot.progress.totalEntities).toBe(3);
    expect(snapshot.progress.finishedCount).toBe(1);
    expect(snapshot.progress.incompleteCount).toBe(2);
    expect(snapshot.progress.inProgressCount).toBe(1);
    expect(snapshot.progress.notStartedCount).toBe(1);

    const m1 = snapshot.presence.caddieRows.find((r) => r.entityId === "d1_m01");
    expect(m1.isFinished).toBe(true);
    expect(m1.isIncomplete).toBe(false);
    expect(m1.lockState.isLocked).toBe(true);

    const m2 = snapshot.presence.caddieRows.find((r) => r.entityId === "d1_m02");
    expect(m2.pendingQueueCount).toBe(1);
    expect(m2.localPendingHoles).toEqual([3]);
  });

  it("3. Khi thiếu dữ liệu (Local Mode, presence unsupported, timestamp rỗng, tournament null) -> trả về 'Chưa xác định' và KHÔNG bịa số liệu", () => {
    expect(formatRelativeAgeVN(0)).toBe(UNKNOWN_LABEL);
    expect(formatRelativeAgeVN(null)).toBe(UNKNOWN_LABEL);

    // Trường hợp A: Firebase nhưng presence chưa được Rules hỗ trợ (supported: false)
    const fbUnsupported = buildOpsMonitorSnapshot({
      tournament: null,
      evaluation: null,
      mode: "firebase",
      engine: "pocketbase",
      pbTransportMode: "edge_rest",
      connected: null,
      isRtdbConfigured: true,
      isPocketBaseConfigured: true,
      presenceStats: { supported: false, total: 0, caddie: 0, admin: 0, updatedAt: 0, sessions: [] },
      stats: { lastSyncAt: 0 }
    });

    expect(fbUnsupported.presence.onlineCaddieCount).toBeNull();
    expect(fbUnsupported.presence.offlineCaddieCount).toBeNull();
    expect(fbUnsupported.presence.onlineAdminCount).toBeNull();
    expect(fbUnsupported.presence.totalRtdbConnections).toBeNull();
    expect(fbUnsupported.connection.lastDataUpdatedAt).toBeNull();
    expect(fbUnsupported.connection.lastSyncAt).toBeNull();
    expect(fbUnsupported.connection.lastPresenceAt).toBeNull();
    expect(fbUnsupported.connection.connectedLabel).toBe(UNKNOWN_LABEL);
    expect(fbUnsupported.queue.remoteUnknown).toBe(true);
    expect(fbUnsupported.queue.totalPendingCount).toBeNull();
    expect(fbUnsupported.rejected.remoteUnknown).toBe(true);
    expect(fbUnsupported.rejected.totalRejectedCount).toBeNull();

    // Trường hợp B: Local Mode
    const localSnap = buildOpsMonitorSnapshot({
      tournament: makeStrokeTournament(1_700_000_500_000),
      mode: "local",
      engine: "local",
      connected: true,
      isRtdbConfigured: false
    });
    expect(localSnap.connection.engineLabel).toBe("Local Mode");
    expect(localSnap.presence.onlineCaddieCount).toBeNull();
    expect(localSnap.presence.caddieRows[0].onlineLabel).toBe(UNKNOWN_LABEL);
    expect(localSnap.queue.totalPendingCount).toBe(0);
  });

  it("4. Theo dõi trạng thái failover khi PocketBase gặp sự cố và chuyển sang RTDB dự phòng", async () => {
    const rtdbRef = createFakeRtdbRef("tournaments/test-ops");
    rtdbRef.get.mockResolvedValue({
      exists: () => true,
      val: () => makeStrokeTournament(Date.now())
    });

    DataService.tournamentSlug = "test-ops";
    DataService.engine = "pocketbase";
    DataService.rtdbRef = rtdbRef;

    const ok = await DataService._tryAutoFailoverToRtdb();
    expect(ok).toBe(true);
    expect(DataService.failoverState).toMatchObject({
      active: true,
      attempted: true,
      fromEngine: "pocketbase",
      toEngine: "rtdb",
      reason: "POCKETBASE_UNAVAILABLE"
    });

    const snap = buildOpsMonitorSnapshot({
      tournament: DataService._currentData,
      ...DataService.getOpsMonitorInput()
    });
    expect(snap.failover.severity).toBe("warning");
    expect(snap.failover.statusLabel).toContain("POCKETBASE → RTDB");

    // Khi RTDB lỗi -> failover critical
    DataService.engine = "pocketbase";
    rtdbRef.get.mockRejectedValue(Object.assign(new Error("Denied"), { code: "PERMISSION_DENIED" }));
    const okFail = await DataService._tryAutoFailoverToRtdb();
    expect(okFail).toBe(false);
    const snapFail = buildOpsMonitorSnapshot({
      tournament: DataService._currentData,
      ...DataService.getOpsMonitorInput()
    });
    expect(snapFail.failover.severity).toBe("critical");
    expect(snapFail.failover.error).toBe("PERMISSION_DENIED");
  });

  it("5. Presence RTDB ghi nhận session Caddie, chuyển offline khi ngắt kết nối và KHÔNG mở kênh cho khán giả", async () => {
    const selfRef = createFakeRtdbRef("presence/test-ops/tab_caddie");
    const watchRef = createFakeRtdbRef("presence/test-ops");
    DataService.rtdb = {
      ref: vi.fn((p) => (p.includes("/tab_") ? selfRef : watchRef))
    };
    DataService.tournamentSlug = "test-ops";
    DataService._rtdbPresenceSessionId = "tab_caddie";

    // Khán giả công khai: không ghi presence và không watch presence
    DataService.clientContext = {
      view: "leaderboard",
      tvMode: false,
      adminUnlocked: false,
      caddieEntityType: "",
      caddieEntityId: ""
    };
    DataService.authStatus.isSystemAdmin = false;
    await DataService._writeRtdbPresenceSelf();
    DataService._startRtdbPresenceWatch();
    expect(selfRef.set).not.toHaveBeenCalled();
    expect(watchRef.on).not.toHaveBeenCalled();

    // Caddie vào màn hình nhập điểm + có 1 queue pending -> ghi telemetry lên presence self node
    DataService.clientContext = {
      view: "caddie",
      tvMode: false,
      adminUnlocked: false,
      caddieEntityType: "flight",
      caddieEntityId: "fl_02"
    };
    DataService._enqueueOfflineMutation({
      kind: "flight_hole",
      dedupKey: "fl_fl_02_h_5",
      flightId: "fl_02",
      holeNumber: 5,
      playerStrokeMap: { p3: 4 }
    });
    await DataService._writeRtdbPresenceSelf();
    expect(selfRef.set).toHaveBeenCalledTimes(1);
    expect(selfRef.set.mock.calls[0][0]).toMatchObject({
      uid: "admin_uid_1",
      role: "caddie",
      view: "caddie",
      entityType: "flight",
      entityId: "fl_02",
      pendingQueueCount: 1,
      pendingByEntity: { fl_02: 1 }
    });

    // Admin bật presence watch -> nhận session đang online -> sau đó mất kết nối -> chuyển sang offline (lastSeen)
    DataService.clientContext.adminUnlocked = true;
    DataService._startRtdbPresenceWatch();
    expect(watchRef.on).toHaveBeenCalledTimes(1);

    const now = Date.now();
    watchRef._emit({
      tab_caddie_x: {
        uid: "cad_x",
        role: "caddie",
        view: "caddie",
        entityType: "flight",
        entityId: "fl_02",
        pendingQueueCount: 1,
        ts: now - 1000
      }
    });
    expect(DataService.presenceStats.sessions).toHaveLength(1);
    expect(DataService._lastSeenPresenceByEntity.fl_02).toBeDefined();

    // Caddie mất kết nối (snapshot rỗng) -> _lastSeenPresenceByEntity vẫn nhớ lần cuối -> Dashboard báo Offline (Mất kết nối)
    watchRef._emit({});
    const snapAfterDisconnect = buildOpsMonitorSnapshot({
      tournament: makeStrokeTournament(now),
      ...DataService.getOpsMonitorInput(),
      now
    });
    const fl02 = snapAfterDisconnect.presence.caddieRows.find((r) => r.entityId === "fl_02");
    expect(fl02.onlineStatus).toBe("offline");
    expect(fl02.onlineLabel).toBe("Offline (Mất kết nối)");
  });

  it("6. Cô lập lỗi Dashboard: nếu renderOpsDashboard ném lỗi, luồng nhận dữ liệu & ghi điểm vẫn chạy bình thường", async () => {
    const throwingApp = {
      ...caddieActionsMixin,
      ...navigationMixin,
      ...backupToolsMixin,
      state: {
        currentSlug: "test-ops",
        view: "caddie",
        adminUnlocked: true,
        opsDashboardOpen: true,
        activeCaddieFlightId: "fl_01",
        caddiePendingDrafts: {},
        caddieSoftUnlockedHoles: {},
        prevItemSignatures: {},
        connection: { mode: "firebase", engine: "rtdb", connected: true },
        tournament: null,
        evaluation: null
      },
      _savingHoleKeys: new Set(),
      applyTeamThemeColors: vi.fn(),
      _tryResumeCaddieSession: vi.fn(),
      maybeSchedulePeriodicServerBackup: vi.fn(),
      showToast: vi.fn(),
      _safeRenderOpsDashboard: backupToolsMixin._safeRenderOpsDashboard
    };

    // Giả lập DOM bên trong renderOpsDashboard ném lỗi khi truy cập
    vi.stubGlobal("document", {
      hidden: false,
      body: { style: {} },
      querySelectorAll: vi.fn(() => []),
      getElementById: (id) => {
        if (id === "ops-modal-subtitle" || id === "modal-ops-body") {
          throw new Error("Simulated DOM failure in Ops Dashboard");
        }
        return null;
      }
    });

    // renderOpsDashboard tự bắt lỗi nội bộ, không ném ra ngoài
    expect(() =>
      adminOpsMixin.renderOpsDashboard({
        state: {
          tournament: makeStrokeTournament(Date.now()),
          evaluation: StrokePlayEngine.evaluateTournament(makeStrokeTournament(Date.now())),
          opsDashboardOpen: true,
          opsDashboardFilter: "all"
        }
      })
    ).not.toThrow();

    // _safeRenderOpsDashboard từ backupToolsMixin không bao giờ ném lỗi ra ngoài
    expect(() =>
      backupToolsMixin._safeRenderOpsDashboard.call({
        state: { opsDashboardOpen: true }
      })
    ).not.toThrow();

    // Gọi handleDataUpdate với tournament mới -> cập nhật state & không vỡ luồng
    const sample = makeStrokeTournament(Date.now());
    expect(() => {
      throwingApp.handleDataUpdate(sample);
    }).not.toThrow();
    expect(throwingApp.state.tournament).toBeTruthy();

    // Lưu điểm trên DataService vẫn thành công độc lập
    DataService.rtdbRef = createFakeRtdbRef("tournaments/test-ops");
    DataService._currentData = sample;
    const writeRes = await DataService.setFlightHoleScores("fl_02", 3, { p3: 4 });
    expect(writeRes.queuedOffline).toBe(false);
  });

  it("7. Escape XSS khi render tên Flight/Lỗi vào HTML của Dashboard", () => {
    const xssPayload = `<img src=x onerror=alert(1)>`;
    const now = Date.now();
    const t = DataService.normalizeTournament({
      schemaVersion: 6,
      storageLayout: "sharded_v2",
      settings: { name: `Giải ${xssPayload}`, formatType: "stroke_net", courseCombo: "AB" },
      flights: {
        fl_xss: {
          id: "fl_xss",
          flightNumber: 1,
          flightName: `Flight ${xssPayload}`,
          courseCombo: "AB",
          startHole: 1,
          players: [{ id: "p1", name: `Golfer ${xssPayload}`, hdc: 10 }],
          scores: {}
        }
      }
    });

    const mockSubtitle = { textContent: "" };
    const mockBody = { innerHTML: "" };
    const mockBadge = { className: "", textContent: "", classList: { add: vi.fn(), remove: vi.fn() } };

    vi.stubGlobal("document", {
      hidden: false,
      getElementById: (id) => {
        if (id === "ops-modal-subtitle") return mockSubtitle;
        if (id === "modal-ops-body") return mockBody;
        if (id === "btn-admin-ops-badge") return mockBadge;
        return null;
      }
    });

    DataService._currentData = t;
    DataService.lastRtdbError = xssPayload;
    DataService.tournamentSlug = "test-xss";
    DataService._appendRejectedOfflineMutation(
      { kind: "flight_hole", flightId: "fl_xss", holeNumber: 1 },
      { code: "ERR_<script>", message: xssPayload }
    );

    adminOpsMixin.renderOpsDashboard({
      state: {
        tournament: t,
        evaluation: StrokePlayEngine.evaluateTournament(t),
        opsDashboardOpen: true,
        opsDashboardFilter: "all"
      }
    });

    expect(mockBody.innerHTML).not.toContain("<img src=x onerror=alert(1)>");
    expect(mockBody.innerHTML).not.toContain("<script>");
    expect(mockBody.innerHTML).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});
