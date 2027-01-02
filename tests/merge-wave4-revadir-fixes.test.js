import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DataService } from "../js/services/data-service.js";
import { createBlankTournament } from "../js/services/data/constants.js";
import { mapPocketBaseError } from "../js/services/pocketbase-adapter.js";
import { executePbEntityMeta } from "../js/services/pocketbase-admin-sync.js";
import { ERROR_CODES, createAppError } from "../js/utils/errors.js";

function makeFakeRecord(id, initial = {}, collectionName = "tournaments") {
  const data = { ...initial };
  return {
    id,
    collection: () => ({ name: collectionName }),
    get: (k) => data[k],
    set: (k, v) => {
      data[k] = v;
    },
    getString: (k) => {
      const v = data[k];
      if (v === undefined || v === null) return "";
      return typeof v === "string" ? v : JSON.stringify(v);
    },
    getInt: (k) => parseInt(data[k], 10) || 0,
    getFloat: (k) => Number(data[k]) || 0,
    getBool: (k) => Boolean(data[k])
  };
}

function loadHookRoutes(relPath, fakeApp, lib) {
  const abs = path.resolve(process.cwd(), relPath);
  const src = fs.readFileSync(abs, "utf8");
  const routes = [];
  const crons = [];
  const sandbox = {
    $app: fakeApp,
    $apis: { requireAuth: () => () => {} },
    $http: { send: () => ({ statusCode: 200, body: "{}" }) },
    $os: { getenv: () => "" },
    __hooks: path.resolve(process.cwd(), "pocketbase/pb_hooks"),
    Record: class FakeRecord {
      constructor(col) {
        return makeFakeRecord(`rec_${Math.random().toString(36).slice(2, 8)}`, {}, col?.name || "");
      }
    },
    routerAdd: (method, routePath, handler) => routes.push({ method, path: routePath, handler }),
    cronAdd: (id, expr, handler) => crons.push({ id, expr, handler }),
    onRecordEnrich: () => {},
    onRealtimeMessageSend: () => {},
    onRecordCreate: () => {},
    onRecordUpdate: () => {},
    onRecordAfterCreateSuccess: () => {},
    require: (p) => {
      if (String(p).includes("dgl_lib")) return lib;
      throw new Error(`Unexpected require: ${p}`);
    },
    console,
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    encodeURIComponent,
    decodeURIComponent
  };
  vm.runInNewContext(src, sandbox, { filename: abs });
  return { routes, crons };
}

function loadDglLib() {
  const abs = path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_lib.js");
  const src = fs.readFileSync(abs, "utf8");
  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    $security: {
      sha256: (s) => `h_${String(s).replace(/[^a-zA-Z0-9]/g, "")}`.padEnd(64, "a").slice(0, 64)
    },
    $os: { getenv: () => "" },
    ApiError: class FakeApiError extends Error {
      constructor(status, message, data = {}) {
        super(message);
        this.status = status;
        this.data = data;
      }
    },
    ValidationError: class FakeValidationError {
      constructor(code, message) {
        this.code = code;
        this.message = message;
      }
    },
    console,
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    parseInt,
    parseFloat,
    isNaN,
    isFinite
  };
  vm.runInNewContext(src, sandbox, { filename: abs });
  return mod.exports;
}

describe("Merge Regression Suite — Wave 1 (Carbon) × Wave 4 Intersection Fixes", () => {
  let storage;
  let origLoadPbAdapter;
  let origWriteFullPb;
  let origWriteMetaPb;
  let origPatchPinsPb;
  let origRecordAudit;

  beforeEach(() => {
    storage = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    });
    vi.stubGlobal("window", {
      APP_CONFIG: { defaultEngine: "pocketbase", pocketbaseUrl: "https://api.dragonlivescore.com" },
      location: { search: "", pathname: "/cup-merge" }
    });

    origLoadPbAdapter = DataService._loadPocketBaseAdapter;
    origWriteFullPb = DataService._writeFullTournamentToPocketBase;
    origWriteMetaPb = DataService._writePocketBaseEntityMeta;
    origPatchPinsPb = DataService._patchPocketBaseEntityPins;
    origRecordAudit = DataService.recordAuditEvent;

    DataService.mode = "firebase";
    DataService.engine = "pocketbase";
    DataService.storageLayout = "sharded_v2";
    DataService.tournamentSlug = "cup-merge";
    DataService._connectionGen = 1;
    DataService.clientContext = { view: "admin", tvMode: false, adminUnlocked: true };
    DataService.authStatus = { initialized: true, isSystemAdmin: true, uid: "adm_1", email: "adm@test.vn" };
    DataService._privateVaultCache = null;
    DataService._lastServerEntityRev = new Map();
    DataService._pbEntityIdMap = { flights: {}, matches: {} };
    DataService.onDataChange = null;
  });

  afterEach(() => {
    DataService._loadPocketBaseAdapter = origLoadPbAdapter;
    DataService._writeFullTournamentToPocketBase = origWriteFullPb;
    DataService._writePocketBaseEntityMeta = origWriteMetaPb;
    DataService._patchPocketBaseEntityPins = origPatchPinsPb;
    DataService.recordAuditEvent = origRecordAudit;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("C-B1/CRITICAL-3: executePbEntityMeta KHÔNG fallback khi 404 ENTITY_NOT_FOUND, nhưng fallback an toàn (pruneMissing:false + targetFlightIds) khi 404 thiếu route VPS cũ", async () => {
    const syncSpy = vi.fn(async () => ({ ok: true }));
    const entityNotFoundErr = createAppError(ERROR_CODES.NOT_FOUND, {
      legacyCode: "ENTITY_NOT_FOUND",
      message: "Không tìm thấy nhóm.",
      cause: { status: 404 }
    });
    const missingRouteErr = createAppError(ERROR_CODES.NOT_FOUND, {
      legacyCode: "HTTP_404",
      message: "Not found",
      cause: { status: 404 }
    });

    const patchMetaMock = vi
      .fn()
      .mockRejectedValueOnce(entityNotFoundErr)
      .mockRejectedValueOnce(missingRouteErr);

    const fakeDs = {
      isPocketBaseConfigured: () => true,
      tournamentSlug: "cup-merge",
      _connectionGen: 1,
      engine: "pocketbase",
      _currentData: { flights: [{ id: "fl_01" }, { id: "fl_02" }], matches: [] },
      _loadPocketBaseAdapter: async () => ({ patchEntityMetaAdmin: patchMetaMock }),
      _writeFullTournamentToPocketBase: syncSpy
    };

    await expect(
      executePbEntityMeta(fakeDs, "cup-merge", {
        entityType: "flight",
        entityId: "fl_deleted",
        action: "patch",
        playerPatches: { p1: { paperVerifiedAt: 123 } }
      })
    ).rejects.toMatchObject({ code: "ENTITY_NOT_FOUND" });
    expect(syncSpy).not.toHaveBeenCalled();

    await executePbEntityMeta(fakeDs, "cup-merge", {
      entityType: "flight",
      entityId: "fl_01",
      action: "patch",
      meta: { flightName: "Flight 01" }
    });
    expect(syncSpy).toHaveBeenCalledTimes(1);
    const fallbackOpts = syncSpy.mock.calls[0][2];
    expect(fallbackOpts.pruneMissing).toBe(false);
    expect(fallbackOpts.preserveScores).toBe(true);
    expect(fallbackOpts.overwriteScores).toBe(false);
    expect(fallbackOpts.targetFlightIds).toEqual(["fl_01"]);
  });

  it("MODERATE-3: executePbEntityMeta không hạ lùi _lastServerEntityRev khi SSE rev mới hơn đã về trước HTTP response cũ", async () => {
    const t = createBlankTournament({ name: "Cup Rev", formatType: "stroke_net" });
    t.flights = [
      { id: "fl_01", flightNumber: 1, flightName: "F1", players: [{ id: "p1", name: "G1" }], scores: { p1: { "1": 4, "2": 3 } }, rev: 6 }
    ];
    DataService._currentData = DataService.normalizeTournament(t);
    DataService._serverConfirmedData = DataService._currentData;
    DataService._lastServerEntityRev.set("flight:fl_01", { rev: 6, updatedAt: 2000, pbId: "rf_1" });

    DataService._loadPocketBaseAdapter = async () => ({
      patchEntityMetaAdmin: async () => ({
        ok: true,
        pbId: "t_1",
        entities: [
          {
            entityType: "flight",
            entityId: "fl_01",
            pbId: "rf_1",
            rev: 5,
            updatedAt: 1500,
            entity: {
              id: "fl_01",
              flightNumber: 1,
              flightName: "F1 Renamed",
              players: [{ id: "p1", name: "G1" }],
              scores: { p1: { "1": 4 } },
              rev: 5,
              updatedAt: 1500
            }
          }
        ]
      })
    });

    await executePbEntityMeta(DataService, "cup-merge", {
      entityType: "flight",
      entityId: "fl_01",
      action: "patch",
      meta: { flightName: "F1 Renamed" }
    });

    expect(DataService._lastServerEntityRev.get("flight:fl_01").rev).toBe(6);
    expect(DataService._serverConfirmedData.flights[0].scores.p1["2"]).toBe(3);
  });

  it("CRITICAL-1/M-B1: updateSettings đổi adminPin gọi entity-pins TRƯỚC để fail-fast 409 PIN_CONFLICT và rollback sạch", async () => {
    const t = createBlankTournament({ name: "Old Name", formatType: "stroke_net" });
    t.settings.hasAdminPin = false;
    t.settings.adminPin = "";
    DataService._currentData = DataService.normalizeTournament(t);
    DataService._serverConfirmedData = DataService._currentData;
    DataService._privateVaultCache = { slug: "cup-merge", adminPin: "", flightPins: { fl_01: "1234" }, matchPins: {} };

    const fullSyncSpy = vi.fn(async () => ({ ok: true }));
    const pinConflictErr = createAppError(ERROR_CODES.CONFLICT, { legacyCode: "PIN_CONFLICT", message: "Trùng PIN" });
    DataService._writeFullTournamentToPocketBase = fullSyncSpy;
    DataService._patchPocketBaseEntityPins = vi.fn(async () => {
      throw pinConflictErr;
    });

    await expect(DataService.updateSettings({ name: "New Name", adminPin: "1234" })).rejects.toMatchObject({
      code: "PIN_CONFLICT"
    });

    expect(fullSyncSpy).not.toHaveBeenCalled();
    expect(DataService._currentData.settings.name).toBe("Old Name");
    expect(DataService._currentData.settings.hasAdminPin).toBe(false);
    expect(DataService._privateVaultCache.adminPin).toBe("");
  });

  it("CRITICAL-1/M-B1: setTournamentResultStatus Bước 1 OK + Bước 2 lỗi vẫn giữ trạng thái OFFICIAL, hoàn tác override và ghi Audit Log", async () => {
    const t = createBlankTournament({ name: "Cup Audit", formatType: "stroke_net" });
    t.settings.resultStatus = "PROVISIONAL";
    t.flights = [
      { id: "fl_01", flightNumber: 1, flightName: "F1", adminUnlockedOverride: true, players: [{ id: "p1", name: "G1" }], scores: {} }
    ];
    DataService._currentData = DataService.normalizeTournament(t);
    DataService._serverConfirmedData = DataService._currentData;

    const auditSpy = vi.fn(async () => ({ ok: true }));
    DataService.recordAuditEvent = auditSpy;
    DataService._writeFullTournamentToPocketBase = vi.fn(async () => ({ ok: true }));
    DataService._writePocketBaseEntityMeta = vi.fn(async () => {
      throw new Error("Step 2 network drop");
    });

    await expect(DataService.setTournamentResultStatus("OFFICIAL", "Chốt kết quả giải")).rejects.toThrow(/Step 2/);

    expect(DataService._currentData.settings.resultStatus).toBe("OFFICIAL");
    expect(DataService._currentData.flights[0].adminUnlockedOverride).toBe(true);
    expect(auditSpy).toHaveBeenCalledTimes(1);
    expect(auditSpy.mock.calls[0][0]).toMatchObject({
      scope: "result_status",
      oldValue: "PROVISIONAL",
      newValue: "OFFICIAL"
    });
  });

  it("CRITICAL-2 & MODERATE-4: Xóa PIN tường minh không bị hồi sinh từ _privateVaultCache; lỗi 409 PIN_CONFLICT tự rollback PIN cũ", async () => {
    const t = createBlankTournament({ name: "Cup Pin", formatType: "stroke_net" });
    t.flights = [
      { id: "fl_01", flightNumber: 1, flightName: "F1", pin: "1234", players: [{ id: "p1", name: "G1" }], scores: {} }
    ];
    DataService._privateVaultCache = { slug: "cup-merge", adminPin: "999999", flightPins: { fl_01: "1234" }, matchPins: {} };
    DataService._currentData = DataService.normalizeTournament(t);
    DataService._serverConfirmedData = DataService._currentData;

    DataService._patchPocketBaseEntityPins = vi.fn(async () => ({ ok: true }));
    DataService._writePocketBaseEntityMeta = vi.fn(async () => ({ ok: true }));

    // 1. Xóa PIN tường minh qua updateFlightMeta -> không bị hồi sinh từ _privateVaultCache
    await DataService.updateFlightMeta("fl_01", { pin: "" });
    expect(DataService._currentData.flights[0].pin).toBe("");
    expect(DataService._privateVaultCache.flightPins.fl_01).toBeUndefined();

    // 2. Đặt lại PIN qua updateFlightPins bị 409 PIN_CONFLICT -> tự rollback sạch
    DataService._patchPocketBaseEntityPins = vi.fn(async () => {
      throw createAppError(ERROR_CODES.CONFLICT, { legacyCode: "PIN_CONFLICT", message: "Trùng PIN" });
    });
    await expect(DataService.updateFlightPins([{ id: "fl_01", pin: "5555" }])).rejects.toMatchObject({
      code: "PIN_CONFLICT"
    });
    expect(DataService._currentData.flights[0].pin).toBe("");
    expect(DataService._privateVaultCache.flightPins.fl_01).toBeUndefined();
  });

  it("MODERATE-1, MODERATE-2 & MINOR-2: entity-meta chặn OFFICIAL & lạm dụng allowInArchived; entity-pins giữ rtdbEverMirrored=true; adapter map TOURNAMENT_OFFICIAL", () => {
    const mapped = mapPocketBaseError({ status: 403, response: { data: { code: "TOURNAMENT_OFFICIAL" }, message: "Đã chốt" } });
    expect(mapped.standardCode).toBe(ERROR_CODES.RESULT_OFFICIAL_LOCKED);
    expect(mapped.code).toBe("RESULT_OFFICIAL_LOCKED");

    const lib = loadDglLib();
    const tourn = makeFakeRecord("t_1", {
      slug: "cup-lock",
      settings: { name: "Cup Lock", formatType: "stroke_net", resultStatus: "OFFICIAL" },
      meta: { name: "Cup Lock" },
      rev: 4,
      mirroredRev: 3
    });
    const fl1 = makeFakeRecord(
      "rf_1",
      { tournament: "t_1", slug: "cup-lock", flight_id: "fl_01", players: [], scores: {}, adminUnlockedOverride: true, rev: 1 },
      "flights"
    );
    const store = { tournaments: [tourn], flights: [fl1], matches: [], private_pins: [], pin_claims: [], caddies: [] };
    const fakeApp = {
      runInTransaction: (fn) => fn(fakeApp),
      findFirstRecordByFilter: (col, _f, params) => {
        if (col === "tournaments") {
          const hit = store.tournaments.find((r) => r.getString("slug") === params.slug);
          if (hit) return hit;
        }
        if (col === "flights") {
          const hit = store.flights.find(
            (r) => r.getString("tournament") === params.tid && r.getString("flight_id") === params.eid
          );
          if (hit) return hit;
        }
        throw new Error("no rows");
      },
      findRecordsByFilter: (col, _f, _s, _l, _o, params) =>
        (store[col] || []).filter((r) => !params?.tid || r.getString("tournament") === params.tid),
      findCollectionByNameOrId: (name) => ({ name }),
      save: (rec) => {
        const arr = store[rec.collection().name];
        if (arr && !arr.includes(rec)) arr.push(rec);
      },
      delete: () => {}
    };

    const { routes } = loadHookRoutes("pocketbase/pb_hooks/dgl_public.pb.js", fakeApp, lib);
    const callRoute = (routePath, body) => {
      const r = routes.find((x) => x.path === routePath);
      let out = null;
      r.handler({
        auth: makeFakeRecord("adm_1", { collectionName: "admins" }, "admins"),
        requestInfo: () => ({ body }),
        json: (status, data) => {
          out = { status, data };
          return out;
        }
      });
      return out;
    };

    // OFFICIAL chặn sửa scorePlayerPatches / metadata thường
    expect(() =>
      callRoute("/api/dgl/admin/entity-meta", {
        slug: "cup-lock",
        entityType: "flight",
        entityId: "fl_01",
        action: "patch",
        scorePlayerPatches: { p1: { "1": 2 } },
        allowInArchived: true
      })
    ).toThrow(/OFFICIAL/);

    // OFFICIAL vẫn cho phép dọn adminUnlockedOverride: false
    const okCleanup = callRoute("/api/dgl/admin/entity-meta", {
      slug: "cup-lock",
      entities: [{ entityType: "flight", entityId: "fl_01", action: "patch", meta: { adminUnlockedOverride: false } }],
      allowInArchived: true
    });
    expect(okCleanup.status).toBe(200);
    expect(fl1.getBool("adminUnlockedOverride")).toBe(false);

    // entity-pins reset mirroredRev=0 nhưng đánh dấu rtdbEverMirrored=true để mirror vẫn flush nhịp cuối
    const pinRes = callRoute("/api/dgl/admin/entity-pins", {
      slug: "cup-lock",
      flightPins: { fl_01: "4321" }
    });
    expect(pinRes.status).toBe(200);
    expect(tourn.getInt("mirroredRev")).toBe(0);
    expect(tourn.get("meta").rtdbEverMirrored).toBe(true);

    // ARCHIVED chặn cả entity-pins và lạm dụng allowInArchived kèm scorePlayerPatches
    tourn.set("settings", { name: "Cup Lock", formatType: "stroke_net", resultStatus: "ARCHIVED" });
    expect(() =>
      callRoute("/api/dgl/admin/entity-pins", { slug: "cup-lock", flightPins: { fl_01: "9999" } })
    ).toThrow(/ARCHIVED/);
    expect(() =>
      callRoute("/api/dgl/admin/entity-meta", {
        slug: "cup-lock",
        entityType: "flight",
        entityId: "fl_01",
        action: "patch",
        meta: { flightName: "Hack" },
        allowInArchived: true
      })
    ).toThrow(/ARCHIVED/);
  });
});
