import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { DataService } from "../js/services/data-service.js";
import { MatchPlayEngine } from "../js/engines/match-play-engine.js";
import { StrokePlayEngine } from "../js/engines/stroke-play-engine.js";
import {
  RESULT_STATUSES,
  normalizeResultStatus,
  canTransitionResultStatus,
  canActorEditScores,
  validateAdminCorrectionReason
} from "../js/services/audit-service.js";
import { adminAuditMixin } from "../js/ui/admin/audit-view.js";

function createFakeRtdbRef(pathLabel = "") {
  const children = new Map();
  const ref = {
    pathLabel,
    set: vi.fn(async () => {}),
    update: vi.fn(async () => {}),
    get: vi.fn(async () => ({ exists: () => false, val: () => null })),
    orderByChild: vi.fn(() => ref),
    limitToLast: vi.fn(() => ref),
    child: vi.fn((sub) => {
      if (!children.has(sub)) {
        children.set(sub, createFakeRtdbRef(`${pathLabel}/${sub}`));
      }
      return children.get(sub);
    }),
    _children: children
  };
  return ref;
}

function makeMemoryStorage() {
  const store = new Map();
  return {
    get length() {
      return store.size;
    },
    key: (i) => Array.from(store.keys())[i] ?? null,
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    _raw: store
  };
}

function makeSampleTournament(overrides = {}) {
  return DataService.normalizeTournament({
    schemaVersion: 6,
    storageLayout: "sharded_v2",
    settings: {
      name: "Giải Test Audit",
      formatType: "stroke_net",
      courseCombo: "AB",
      activeCourseCombos: ["AB"],
      scoringLocked: false,
      autoLockEnabled: true,
      autoLockDelaySeconds: 60,
      ...(overrides.settings || {})
    },
    flights: overrides.flights || {
      fl_01: {
        id: "fl_01",
        flightNumber: 1,
        flightName: "Flight 01",
        courseCombo: "AB",
        startHole: 1,
        players: [
          { id: "p1", name: "Nguyễn Văn A", hdc: 12 },
          { id: "p2", name: "Trần Văn B", hdc: 16 }
        ],
        scores: { p1: { 1: 4 } }
      }
    },
    matches: overrides.matches || {
      d1_m01: {
        id: "d1_m01",
        day: 1,
        matchNumber: 1,
        format: "SM",
        courseCombo: "AB",
        startHole: 1,
        teamAPlayers: [{ name: "A1", hdc: 10 }],
        teamBPlayers: [{ name: "B1", hdc: 10 }],
        holes: { 1: "TIGER" }
      }
    }
  });
}

describe("Task P0.2 — Audit Log & Chốt Kết Quả Chính Thức", () => {
  let memStorage;
  let rtdbRef;
  let rtdbAuditRef;
  let rtdbControlRef;

  beforeEach(() => {
    memStorage = makeMemoryStorage();
    vi.stubGlobal("localStorage", memStorage);
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("window", {
      FIREBASE_CONFIG: {
        apiKey: "AIzaSyTestKey123456",
        projectId: "dragon-livescore",
        databaseURL: "https://dragon-livescore-default-rtdb.asia-southeast1.firebasedatabase.app"
      },
      FIREBASE_TOURNAMENT_PATH: "dragon_livescore_tournament",
      location: { search: "", pathname: "/test-audit", origin: "http://localhost:4173" },
      addEventListener: vi.fn()
    });
    vi.stubGlobal("document", {
      hidden: false,
      addEventListener: vi.fn(),
      getElementById: vi.fn(() => null)
    });

    DataService.disconnectTournament();
    rtdbRef = createFakeRtdbRef("tournaments/test-audit");
    rtdbAuditRef = createFakeRtdbRef("audit_logs/test-audit");
    rtdbControlRef = createFakeRtdbRef("control/test-audit");

    DataService.mode = "firebase";
    DataService.engine = "rtdb";
    DataService.tournamentSlug = "test-audit";
    DataService.rtdbRef = rtdbRef;
    DataService.rtdbAuditRef = rtdbAuditRef;
    DataService.rtdbControlRef = rtdbControlRef;
    DataService.auth = { currentUser: { uid: "caddie_uid_1" } };
    DataService.authStatus = {
      initialized: true,
      uid: "caddie_uid_1",
      email: "",
      isAnonymous: true,
      isSystemAdmin: false,
      anonymousSupported: true,
      emailAuthSupported: true
    };
    DataService.clientContext = {
      view: "caddie",
      tvMode: false,
      adminUnlocked: false,
      caddieEntityType: "flight",
      caddieEntityId: "fl_01"
    };
    DataService._currentData = makeSampleTournament();
  });

  afterEach(() => {
    DataService.disconnectTournament();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("1. Sửa điểm Stroke Play & Match Play đều tạo Audit Event đầy đủ trường dữ liệu", async () => {
    // Stroke Play: p1 ở Hố 2 chưa có điểm -> ghi 5; p1 ở Hố 1 từ 4 -> 3
    const resStroke = await DataService.setFlightHoleScores("fl_01", 1, { p1: 3 });
    expect(resStroke.queuedOffline).toBe(false);
    expect(resStroke.auditOk).toBe(true);

    const flLogs = DataService.getLocalAuditLogs();
    expect(flLogs).toHaveLength(1);
    const ev1 = flLogs[0];
    expect(ev1).toMatchObject({
      eventId: resStroke.auditEventId,
      tournamentSlug: "test-audit",
      entityType: "flight",
      entityId: "fl_01",
      scope: "hole",
      holeNumber: 1,
      oldValue: { p1: 4 },
      newValue: { p1: 3 },
      actorUid: "caddie_uid_1",
      role: "caddie",
      source: "realtime"
    });
    expect(ev1.players).toEqual([{ id: "p1", name: "Nguyễn Văn A" }]);
    expect(ev1.clientTimestamp).toBeGreaterThan(0);
    expect(rtdbAuditRef.child).toHaveBeenCalledWith(ev1.eventId);

    // Match Play: d1_m01 Hố 2 ghi LION
    const resMatch = await DataService.setHoleResult("d1_m01", 2, "B");
    expect(resMatch.auditOk).toBe(true);
    const allLogs = DataService.getLocalAuditLogs();
    expect(allLogs).toHaveLength(2);
    const evMatch = allLogs[0];
    expect(evMatch).toMatchObject({
      entityType: "match",
      entityId: "d1_m01",
      holeNumber: 2,
      oldValue: null,
      newValue: "LION",
      role: "caddie",
      source: "realtime"
    });
    expect(evMatch.players.map((p) => p.name)).toEqual(["A1", "B1"]);
  });

  it("2. Offline enqueue + gộp sửa nhiều lần + retry KHÔNG tạo audit event trùng", async () => {
    // Mất mạng tạm thời khi lưu Hố 3
    vi.stubGlobal("navigator", { onLine: false });

    const r1 = await DataService.setFlightHoleScores("fl_01", 3, { p1: 5 });
    expect(r1.queuedOffline).toBe(true);

    // Caddie sửa tiếp Hố 3 lúc vẫn mất mạng -> gộp vào 1 queue op, giữ nguyên eventId & oldValue ban đầu (null)
    const r2 = await DataService.setFlightHoleScores("fl_01", 3, { p1: 4, p2: 5 });
    expect(r2.queuedOffline).toBe(true);
    expect(DataService.getOfflineQueueCount()).toBe(1);

    // Có mạng lại: lần flush đầu bị timeout 1 lần -> retryCount = 1, lần sau thành công
    vi.stubGlobal("navigator", { onLine: true });
    let calls = 0;
    vi.spyOn(DataService, "_executeQueuedMutationRemote").mockImplementation(async () => {
      calls++;
      if (calls === 1) {
        const err = new Error("Timeout");
        err.code = "deadline-exceeded";
        throw err;
      }
    });

    const flush1 = await DataService.flushOfflineQueue();
    expect(flush1.flushed).toBe(0);
    expect(DataService.getLocalAuditLogs()).toHaveLength(0);

    const flush2 = await DataService.flushOfflineQueue();
    expect(flush2.flushed).toBe(1);

    const logs = DataService.getLocalAuditLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      eventId: r1.auditEventId,
      holeNumber: 3,
      oldValue: { p1: null, p2: null },
      newValue: { p1: 4, p2: 5 },
      source: "retry"
    });

    // Gọi lại recordAuditEvent với cùng eventId -> bị chặn trùng (skippedDuplicate: true)
    const dupRes = await DataService.recordAuditEvent(logs[0]);
    expect(dupRes.ok).toBe(true);
    expect(dupRes.skippedDuplicate).toBe(true);
    expect(DataService.getLocalAuditLogs()).toHaveLength(1);
  });

  it("3. Fail-safe ghi audit: khi ghi audit lỗi sẽ cảnh báo rõ ràng, xếp hàng retry nếu lỗi mạng và KHÔNG mất log khi resetAllScores", async () => {
    const warnings = [];
    DataService.onAuditWriteWarning = (w) => warnings.push(w);

    // Giả lập lỗi mạng tạm khi ghi audit node nhưng ghi điểm chính vẫn thành công
    const childRef = createFakeRtdbRef("audit_logs/test-audit/ev");
    childRef.set.mockRejectedValueOnce(Object.assign(new Error("Network unavailable"), { code: "unavailable" }));
    rtdbAuditRef.child.mockReturnValue(childRef);

    const res = await DataService.setFlightHoleScores("fl_01", 4, { p1: 4 });
    expect(res.queuedOffline).toBe(false);
    expect(res.auditOk).toBe(false);
    expect(res.auditWarning).toBe(true);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].queuedForRetry).toBe(true);
    expect(DataService.getPendingAuditCount()).toBe(1);

    // Retry gửi bù audit thành công và xóa khỏi pendingAuditQueue
    childRef.set.mockResolvedValueOnce(undefined);
    const retryRes = await DataService.flushPendingAuditEvents();
    expect(retryRes.flushed).toBe(1);
    expect(DataService.getPendingAuditCount()).toBe(0);

    // Admin gọi resetAllScores() -> TUYỆT ĐỐI KHÔNG xóa lịch sử audit log cũ mà còn ghi thêm event reset_scores
    DataService.clientContext.adminUnlocked = true;
    DataService.authStatus.isSystemAdmin = true;
    await DataService.resetAllScores();
    const logsAfterReset = DataService.getLocalAuditLogs();
    expect(logsAfterReset.length).toBeGreaterThanOrEqual(2);
    expect(logsAfterReset[0].scope).toBe("reset_scores");
  });

  it("4. Admin correction bắt buộc phải có lý do; thiếu lý do bị từ chối trước khi ghi điểm", async () => {
    DataService.clientContext.adminUnlocked = true;
    DataService.authStatus.isSystemAdmin = true;
    DataService.auth = { currentUser: { uid: "admin_uid_1" } };
    DataService.authStatus.uid = "admin_uid_1";
    DataService.authStatus.email = "btc@dragon.local";

    expect(validateAdminCorrectionReason("   ").ok).toBe(false);

    // Admin sửa Hố 1 (đang có 4) không kèm lý do -> throw AUDIT_REASON_REQUIRED và KHÔNG đổi điểm
    await expect(DataService.setFlightHoleScores("fl_01", 1, { p1: 3 })).rejects.toMatchObject({
      code: "AUDIT_REASON_REQUIRED"
    });
    expect(DataService._currentData.flights[0].scores.p1["1"]).toBe(4);

    // Admin gọi adminCorrectFlightHole với lý do trống -> cũng từ chối
    await expect(DataService.adminCorrectFlightHole("fl_01", 1, { p1: 3 }, "")).rejects.toMatchObject({
      code: "AUDIT_REASON_REQUIRED"
    });

    // Admin nhập đủ lý do -> thành công & ghi audit source = admin_correction
    const okRes = await DataService.adminCorrectFlightHole(
      "fl_01",
      1,
      { p1: 3 },
      "Trọng tài xác nhận lại scorecard giấy"
    );
    expect(okRes.auditOk).toBe(true);
    expect(DataService._currentData.flights[0].scores.p1["1"]).toBe(3);

    const log = DataService.getLocalAuditLogs()[0];
    expect(log).toMatchObject({
      role: "admin",
      source: "admin_correction",
      reason: "Trọng tài xác nhận lại scorecard giấy",
      oldValue: { p1: 4 },
      newValue: { p1: 3 }
    });

    // Match Play admin correction không có lý do -> bị chặn
    await expect(DataService.adminCorrectMatchHole("d1_m01", 1, "B", " ")).rejects.toMatchObject({
      code: "AUDIT_REASON_REQUIRED"
    });
    const okMatch = await DataService.adminCorrectMatchHole("d1_m01", 1, "B", "Sửa nhầm đội thắng hố 1");
    expect(okMatch.auditOk).toBe(true);
    expect(DataService.getLocalAuditLogs()[0]).toMatchObject({
      entityType: "match",
      source: "admin_correction",
      reason: "Sửa nhầm đội thắng hố 1",
      oldValue: "TIGER",
      newValue: "LION"
    });
  });

  it("5. Vòng đời trạng thái kết quả: Caddie không thể chốt OFFICIAL; OFFICIAL khóa Caddie; mở khóa phải có Admin & lý do", async () => {
    expect(RESULT_STATUSES).toEqual(["DRAFT", "LIVE", "PROVISIONAL", "OFFICIAL", "ARCHIVED"]);
    expect(canTransitionResultStatus("LIVE", "OFFICIAL", "caddie")).toMatchObject({
      ok: false,
      code: "PERMISSION_DENIED"
    });

    // Caddie gọi setTournamentResultStatus("OFFICIAL") -> PERMISSION_DENIED
    await expect(DataService.setTournamentResultStatus("OFFICIAL")).rejects.toMatchObject({
      code: "PERMISSION_DENIED"
    });

    // Admin chuyển LIVE -> PROVISIONAL -> OFFICIAL
    DataService.clientContext.adminUnlocked = true;
    DataService.authStatus.isSystemAdmin = true;
    await DataService.setTournamentResultStatus("PROVISIONAL");
    expect(DataService._currentData.settings.resultStatus).toBe("PROVISIONAL");

    await DataService.setTournamentResultStatus("OFFICIAL");
    expect(DataService._currentData.settings.resultStatus).toBe("OFFICIAL");
    expect(DataService._currentData.settings.scoringLocked).toBe(true);

    // Kể cả flight có adminUnlockedOverride: true thì OFFICIAL vẫn khóa Caddie!
    DataService._currentData.flights[0].adminUnlockedOverride = true;
    const lockAtOfficial = StrokePlayEngine.getFlightLockState(
      DataService._currentData.flights[0],
      { isFinished: false },
      DataService._currentData.settings
    );
    expect(lockAtOfficial.isLocked).toBe(true);
    expect(lockAtOfficial.reason).toBe("official");

    // Chuyển vai trò sang Caddie -> bị chặn cả Stroke Play, Match Play và Start Hole
    DataService.clientContext.adminUnlocked = false;
    DataService.authStatus.isSystemAdmin = false;
    await expect(DataService.setFlightHoleScores("fl_01", 2, { p1: 4 })).rejects.toMatchObject({
      code: "RESULT_OFFICIAL_LOCKED"
    });
    await expect(DataService.setHoleResult("d1_m01", 2, "A")).rejects.toMatchObject({
      code: "RESULT_OFFICIAL_LOCKED"
    });
    await expect(DataService.updateFlightStartHole("fl_01", 10)).rejects.toMatchObject({
      code: "RESULT_OFFICIAL_LOCKED"
    });
    await expect(DataService.updateMatchStartHole("d1_m01", 10)).rejects.toMatchObject({
      code: "RESULT_OFFICIAL_LOCKED"
    });

    // Admin mở khóa OFFICIAL -> LIVE không có lý do -> AUDIT_REASON_REQUIRED
    DataService.clientContext.adminUnlocked = true;
    DataService.authStatus.isSystemAdmin = true;
    await expect(DataService.setTournamentResultStatus("LIVE", { reason: "" })).rejects.toMatchObject({
      code: "AUDIT_REASON_REQUIRED"
    });

    // Admin mở khóa có lý do -> thành công & ghi audit log
    const unlockRes = await DataService.setTournamentResultStatus("LIVE", {
      reason: "Phát hiện sai sót thẻ điểm Flight 01"
    });
    expect(unlockRes.nextStatus).toBe("LIVE");
    expect(DataService._currentData.settings.scoringLocked).toBe(false);
    expect(DataService.getLocalAuditLogs()[0]).toMatchObject({
      scope: "result_status",
      oldValue: "OFFICIAL",
      newValue: "LIVE",
      reason: "Phát hiện sai sót thẻ điểm Flight 01"
    });

    // ARCHIVED khóa cả Admin lẫn Caddie
    await DataService.setTournamentResultStatus("ARCHIVED");
    expect(canActorEditScores("ARCHIVED", "admin")).toMatchObject({
      allowed: false,
      code: "TOURNAMENT_ARCHIVED"
    });
    await expect(DataService.adminCorrectFlightHole("fl_01", 2, { p1: 4 }, "Sửa thử")).rejects.toMatchObject({
      code: "TOURNAMENT_ARCHIVED"
    });
  });

  it("6. Tương thích ngược giải đấu cũ không có field resultStatus (mặc định LIVE)", async () => {
    const legacyRaw = {
      schemaVersion: 5,
      storageLayout: "legacy_v1",
      settings: {
        name: "Giải Cũ 2025",
        formatType: "stroke_net",
        courseCombo: "AB",
        scoringLocked: false
        // Không có resultStatus, resultStatusUpdatedAt, ...
      },
      flights: {
        fl_01: {
          id: "fl_01",
          flightNumber: 1,
          flightName: "Flight 01",
          courseCombo: "AB",
          startHole: 1,
          players: [{ id: "p1", name: "Golfer Cũ", hdc: 15 }],
          scores: {}
        }
      }
    };

    const norm = DataService.normalizeTournament(legacyRaw);
    expect(norm.settings.resultStatus).toBe("LIVE");
    expect(normalizeResultStatus(undefined)).toBe("LIVE");

    DataService._currentData = norm;
    const res = await DataService.setFlightHoleScores("fl_01", 1, { p1: 4 });
    expect(res.auditOk).toBe(true);
    expect(DataService._currentData.flights[0].scores.p1["1"]).toBe(4);
  });

  it("7. Rules bảo mật (database.rules.json & PocketBase hooks/schema) hỗ trợ audit_logs append-only và khóa OFFICIAL/ARCHIVED/DRAFT", () => {
    const rtdbRaw = fs.readFileSync(path.resolve(process.cwd(), "database.rules.json"), "utf8");
    const rtdbParsed = JSON.parse(rtdbRaw);
    const rtdbRoot = rtdbParsed.rules.dragon_livescore_tournament;

    expect(rtdbRoot.audit_logs.$slug[".indexOn"]).toContain("clientTimestamp");
    expect(rtdbRoot.audit_logs.$slug.$eventId[".write"]).toContain("!data.exists() && newData.exists()");
    expect(rtdbRoot.tournaments.$slug.flights.$flightId.scores[".write"]).toContain("resultStatus");
    expect(rtdbRoot.tournaments.$slug.flights.$flightId.scores[".write"]).toContain("'OFFICIAL'");
    expect(rtdbRoot.tournaments.$slug.matches.$matchId.holes[".write"]).toContain("'ARCHIVED'");

    const pbSchema = fs.readFileSync(
      path.resolve(process.cwd(), "pocketbase/pb_migrations/1765440000_dgl_init_schema.js"),
      "utf8"
    );
    expect(pbSchema).toContain('name: "audit_logs"');
    expect(pbSchema).toContain("updateRule: null");
    expect(pbSchema).toContain("deleteRule: null");

    const pbLib = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_lib.js"), "utf8");
    expect(pbLib).toContain('resultStatus === "OFFICIAL"');
    expect(pbLib).toContain('resultStatus === "ARCHIVED"');
    expect(pbLib).toContain('resultStatus === "DRAFT"');
  });

  it("8. Escape XSS khi render Audit Log Modal UI", () => {
    const xss = `<img src=x onerror=alert(1)>`;
    const mockBody = { innerHTML: "" };
    const mockSubtitle = { textContent: "" };
    const mockBadge = { className: "", textContent: "", classList: { add: vi.fn(), remove: vi.fn() } };

    vi.stubGlobal("document", {
      hidden: false,
      getElementById: (id) => {
        if (id === "modal-audit-body") return mockBody;
        if (id === "audit-modal-subtitle") return mockSubtitle;
        if (id === "btn-admin-audit-badge") return mockBadge;
        return null;
      }
    });

    const t = makeSampleTournament({
      settings: { name: `Giải ${xss}`, resultStatus: "OFFICIAL", resultStatusReason: xss }
    });

    adminAuditMixin.renderAuditModal({
      state: {
        tournament: t,
        auditModalOpen: true,
        auditLoading: false,
        auditEntityFilter: "all",
        auditLogs: [
          {
            eventId: "aud_xss_1",
            entityType: "flight",
            entityId: "fl_01",
            scope: "hole",
            holeNumber: 1,
            players: [{ id: "p1", name: `Golfer ${xss}` }],
            oldValue: { p1: 4 },
            newValue: { p1: 3 },
            actorUid: "admin_1",
            role: "admin",
            clientTimestamp: Date.now(),
            serverTimestamp: Date.now(),
            source: "admin_correction",
            reason: `Lý do ${xss}`
          }
        ]
      }
    });

    expect(mockBody.innerHTML).not.toContain("<img src=x onerror=alert(1)>");
    expect(mockBody.innerHTML).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});
