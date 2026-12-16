import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  getPocketBaseConfig,
  isPocketBaseConfigured,
  mapPocketBaseError,
  getAuthState,
  loginWithPin,
  writeFlightHole,
  writeMatchHole,
  writeStartHole,
  writeEntityLock,
  subscribeSingleFlight,
  unsubscribeAll
} from "../js/services/pocketbase-adapter.js";
import { ERROR_CODES } from "../js/utils/errors.js";
import { isTransientNetworkError } from "../js/services/data/constants.js";

describe("pocketbase-adapter (SDK ^0.29.0 <-> Server v0.40.6)", () => {
  beforeEach(() => {
    vi.stubGlobal("window", {
      APP_CONFIG: {
        defaultEngine: "rtdb",
        pocketbaseUrl: "https://api.dragonlivescore.com/"
      }
    });
  });

  afterEach(async () => {
    await unsubscribeAll();
    vi.unstubAllGlobals();
  });

  it("reads APP_CONFIG and strips trailing slash", () => {
    const cfg = getPocketBaseConfig();
    expect(cfg.defaultEngine).toBe("rtdb");
    expect(cfg.pocketbaseUrl).toBe("https://api.dragonlivescore.com");
    expect(isPocketBaseConfigured()).toBe(true);
  });

  it("maps PocketBase v0.40.6 ValidationError hook codes accurately and aligns with isTransientNetworkError", () => {
    const cases = [
      [{ status: 401, data: { message: "Sai PIN", data: { code: { code: "PIN_INVALID" } } } }, ERROR_CODES.PIN_INVALID, false],
      [{ status: 403, data: { message: "Đã khóa", data: { code: { code: "MATCH_LOCKED" } } } }, ERROR_CODES.LOCKED, false],
      [{ status: 403, data: { message: "Nháp", data: { code: { code: "TOURNAMENT_DRAFT" } } } }, ERROR_CODES.TOURNAMENT_DRAFT, false],
      [{ status: 403, data: { message: "Chính thức", data: { code: { code: "RESULT_OFFICIAL_LOCKED" } } } }, ERROR_CODES.RESULT_OFFICIAL_LOCKED, false],
      [{ status: 403, data: { message: "Lưu trữ", data: { code: { code: "TOURNAMENT_ARCHIVED" } } } }, ERROR_CODES.TOURNAMENT_ARCHIVED, false],
      [{ status: 403, data: { message: "Cấm", data: { code: { code: "PERMISSION_DENIED" } } } }, ERROR_CODES.PERMISSION_DENIED, false],
      [{ status: 400, data: { message: "Sai dữ liệu", data: { code: { code: "VALIDATION" } } } }, ERROR_CODES.VALIDATION, false],
      [{ status: 0, isAbort: true, message: "The user aborted a request." }, ERROR_CODES.TIMEOUT, true],
      [{ status: 503, message: "Service Unavailable" }, ERROR_CODES.OFFLINE, true],
      [{ status: 0, message: "Failed to fetch" }, ERROR_CODES.OFFLINE, true]
    ];

    for (const [rawErr, expectedCode, expectedTransient] of cases) {
      const mapped = mapPocketBaseError(rawErr);
      expect(mapped.standardCode).toBe(expectedCode);
      expect(isTransientNetworkError(mapped)).toBe(expectedTransient);
    }
  });

  it("resolves authState from authStore.record (SDK v0.29 API) for admins and caddies", () => {
    const caddieMock = {
      authStore: {
        isValid: true,
        isSuperuser: false,
        token: "tok_caddie",
        record: {
          id: "cad_1",
          collectionName: "caddies",
          role: "caddie",
          slug: "giai-clb",
          entityType: "flight",
          entityId: "fl_01"
        }
      }
    };
    const stCaddie = getAuthState(caddieMock);
    expect(stCaddie.isAuthenticated).toBe(true);
    expect(stCaddie.isCaddie).toBe(true);
    expect(stCaddie.isTournamentAdmin).toBe(false);
    expect(stCaddie.entityId).toBe("fl_01");

    const adminMock = {
      authStore: {
        isValid: true,
        isSuperuser: false,
        token: "tok_admin",
        record: {
          id: "adm_1",
          collectionName: "admins",
          email: "btc@dragonlivescore.com"
        }
      }
    };
    const stAdmin = getAuthState(adminMock);
    expect(stAdmin.isSystemAdmin).toBe(true);
    expect(stAdmin.isTournamentAdmin).toBe(true);
    expect(stAdmin.role).toBe("admin");
  });

  it("saves auth token on loginWithPin and calls transactional hook endpoints", async () => {
    const saved = [];
    const send = vi.fn(async (path, opts) => {
      if (path === "/api/dgl/pin-login") {
        return {
          token: "jwt_123",
          record: {
            id: "cad_1",
            collectionName: "caddies",
            role: "caddie",
            slug: opts.body.slug,
            entityType: "flight",
            entityId: "fl_01",
            pin_hash: "a".repeat(64)
          },
          meta: { claim: { slug: opts.body.slug, role: "caddie", entityType: "flight", entityId: "fl_01", entityPbId: "rec_fl1" } }
        };
      }
      return { ok: true, path, body: opts.body };
    });

    const mockClient = {
      send,
      authStore: {
        isValid: true,
        isSuperuser: false,
        token: "jwt_123",
        record: null,
        save(token, record) {
          this.token = token;
          this.record = record;
          saved.push({ token, record });
        }
      }
    };

    const pinRes = await loginWithPin("giai-clb", "FL01", "caddie", { client: mockClient });
    expect(pinRes.ok).toBe(true);
    expect(saved).toHaveLength(1);
    expect(pinRes.claim.entityPbId).toBe("rec_fl1");

    await writeFlightHole({ slug: "giai-clb", flightId: "fl_01", holeKey: "1", playerStrokeMap: { p1: 4 } }, { client: mockClient });
    await writeMatchHole({ slug: "giai-clb", matchId: "m_01", holeKey: "1", value: "A" }, { client: mockClient });
    await writeStartHole({ slug: "giai-clb", entityType: "flight", entityId: "fl_01", startHole: 10 }, { client: mockClient });
    await writeEntityLock({ slug: "giai-clb", entityType: "flight", entityId: "fl_01", locked: true }, { client: mockClient });

    expect(send.mock.calls.map((c) => c[0])).toEqual([
      "/api/dgl/pin-login",
      "/api/dgl/flight-hole",
      "/api/dgl/match-hole",
      "/api/dgl/start-hole",
      "/api/dgl/lock"
    ]);
  });

  it("preserves existing System Admin authStore when loginWithPin is called on a tournament", async () => {
    const save = vi.fn();
    const send = vi.fn(async () => ({
      token: "jwt_caddie_old_slug",
      record: {
        id: "cad_1",
        collectionName: "caddies",
        role: "caddie",
        slug: "giai-cu",
        entityType: "flight",
        entityId: "fl_01",
        pin_hash: "b".repeat(64)
      },
      meta: {
        claim: {
          slug: "giai-cu",
          role: "caddie",
          entityType: "flight",
          entityId: "fl_01",
          entityPbId: "rec_fl1"
        }
      }
    }));

    const adminRecord = {
      id: "adm_1",
      collectionName: "admins",
      email: "admin@dragonlivescore.com"
    };
    const mockClient = {
      send,
      authStore: {
        isValid: true,
        isSuperuser: false,
        token: "jwt_sys_admin",
        record: adminRecord,
        save
      }
    };

    const res = await loginWithPin("giai-cu", "FL01", "caddie", { client: mockClient });
    expect(res.ok).toBe(true);
    expect(res.preservedSystemAdmin).toBe(true);
    expect(res.token).toBe("jwt_sys_admin");
    expect(res.claim.entityId).toBe("fl_01");
    expect(save).not.toHaveBeenCalled();
    expect(getAuthState(mockClient).isSystemAdmin).toBe(true);

    const forcedRes = await loginWithPin("giai-cu", "FL01", "caddie", {
      client: mockClient,
      overwriteSystemAdmin: true
    });
    expect(forcedRes.preservedSystemAdmin).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("manages narrow single-flight SSE subscriptions and cleans them up on unsubscribeAll", async () => {
    const unsubMock = vi.fn(async () => {});
    const subscribeMock = vi.fn(async () => unsubMock);
    const mockClient = {
      collection: vi.fn(() => ({ subscribe: subscribeMock }))
    };

    await subscribeSingleFlight("rec_fl1", () => {}, { client: mockClient });
    expect(mockClient.collection).toHaveBeenCalledWith("flights");
    expect(subscribeMock).toHaveBeenCalledWith("rec_fl1", expect.any(Function));

    await unsubscribeAll();
    expect(unsubMock).toHaveBeenCalledTimes(1);
  });
});
