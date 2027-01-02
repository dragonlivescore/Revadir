import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

import worker from "../public/_worker.js";
import { mapPocketBaseError } from "../js/services/pocketbase-adapter.js";
import { ERROR_CODES, classifyErrorCode, formatErrorForUser } from "../js/utils/errors.js";
import { SHEETJS_CDN_URL, SHEETJS_CDN_INTEGRITY, ensureSheetJsLoaded } from "../js/services/excel/schema.js";
import { backupToolsMixin } from "../js/app/backup-tools.js";

function loadDglLib(extraGlobals = {}) {
  const src = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_lib.js"), "utf8");
  const mod = { exports: {} };
  const ctx = {
    module: mod,
    exports: mod.exports,
    $security: {
      sha256: (s) => {
        let h = 0;
        const str = String(s);
        for (let i = 0; i < str.length; i++) h = (Math.imul(31, h) + str.charCodeAt(i)) >>> 0;
        return h.toString(16).padStart(8, "0").repeat(8);
      }
    },
    ...extraGlobals
  };
  vm.runInNewContext(src, ctx);
  return mod.exports;
}

function makeFakeRecord(id, initial = {}) {
  const data = { ...initial };
  return {
    id,
    _data: data,
    getString: (k) => {
      const v = data[k];
      if (v === null || v === undefined) return "";
      return typeof v === "object" ? JSON.stringify(v) : String(v);
    },
    getInt: (k) => parseInt(String(data[k] ?? 0), 10) || 0,
    getFloat: (k) => Number(data[k]) || 0,
    getBool: (k) => Boolean(data[k]),
    get: (k) => data[k],
    set: (k, v) => {
      data[k] = v;
    },
    setPassword: vi.fn(),
    collection: () => ({ name: "caddies" }),
    isSuperuser: () => false
  };
}

class FakeValidationError {
  constructor(code, message) {
    this.code = code;
    this.message = message;
  }
}

class FakeApiError extends Error {
  constructor(status, message, data) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

function createMockCache() {
  const store = new Map();
  return {
    _store: store,
    async match(req) {
      const key = typeof req === "string" ? req : req.url;
      const hit = store.get(key);
      return hit ? hit.clone() : undefined;
    },
    async put(req, res) {
      const key = typeof req === "string" ? req : req.url;
      store.set(key, res.clone());
    }
  };
}

function runPinLoginHookVm({ slug, pin, targetRole, headers = {}, claims = [], attemptsStore, caddiesStore, tourn }) {
  const src = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_pin.pb.js"), "utf8");
  const lib = loadDglLib({ ApiError: FakeApiError, ValidationError: FakeValidationError });
  let handler = null;

  const findFirst = (col, filter, params) => {
    if (col === "tournaments") {
      if (tourn && params.slug === tourn.getString("slug")) return tourn;
      throw new Error("sql: no rows in result set");
    }
    if (col === "pin_login_attempts") {
      const rec = attemptsStore.get(params.k);
      if (rec) return rec;
      throw new Error("sql: no rows in result set");
    }
    if (col === "pin_claims") {
      const found = claims.find((c) => c.slug === params.slug && c.pin_hash === params.hash);
      if (found) return makeFakeRecord(found.id || "claim_1", found);
      throw new Error("sql: no rows in result set");
    }
    if (col === "caddies") {
      const key = `${params.slug}:${params.hash}`;
      const rec = caddiesStore.get(key);
      if (rec) return rec;
      throw new Error("sql: no rows in result set");
    }
    throw new Error("sql: no rows in result set");
  };

  const fakeApp = {
    findFirstRecordByFilter: findFirst,
    findCollectionByNameOrId: (name) => ({ name }),
    save: (rec) => {
      if (rec._data.scope_key) {
        attemptsStore.set(rec._data.scope_key, rec);
      } else if (rec._data.email) {
        caddiesStore.set(`${rec._data.slug}:${rec._data.pin_hash}`, rec);
      }
    },
    delete: (rec) => {
      if (rec?._data?.scope_key) {
        attemptsStore.delete(rec._data.scope_key);
      }
    },
    runInTransaction: (fn) => fn(fakeApp),
    logger: () => ({ warn: vi.fn(), error: vi.fn() })
  };

  const ctx = {
    __hooks: "mock",
    require: () => lib,
    routerAdd: (method, routePath, fn) => {
      if (method === "POST" && routePath === "/api/dgl/pin-login") handler = fn;
    },
    $app: fakeApp,
    $security: {
      randomString: () => "rand_secret_32chars_012345678901"
    },
    $apis: {
      recordAuthResponse: (e, rec, method, meta) => ({ ok: true, method, record: rec._data, meta })
    },
    Record: class {
      constructor(col) {
        this._col = col;
        this._data = {};
      }
      getString(k) { return String(this._data[k] ?? ""); }
      getInt(k) { return parseInt(String(this._data[k] ?? 0), 10) || 0; }
      getFloat(k) { return Number(this._data[k]) || 0; }
      getBool(k) { return Boolean(this._data[k]); }
      set(k, v) { this._data[k] = v; }
      setPassword() {}
    },
    ApiError: FakeApiError,
    ValidationError: FakeValidationError
  };

  vm.runInNewContext(src, ctx);
  const fakeEvent = {
    requestInfo: () => ({ body: { slug, pin, targetRole }, headers }),
    request: {
      remoteAddr: "203.0.113.10:54321",
      header: {
        get: (name) => {
          const lower = name.toLowerCase();
          for (const [k, v] of Object.entries(headers)) {
            if (k.toLowerCase() === lower) return v;
          }
          return "";
        }
      }
    },
    realIP: () => "203.0.113.10"
  };

  return { handler, fakeEvent, lib };
}

function runFlightHoleHookVm({ body, flightRec, tournRec, authActor }) {
  const src = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_scores.pb.js"), "utf8");
  const lib = loadDglLib();
  const patchedLib = {
    ...lib,
    fail: (status, code, message) => new FakeApiError(status, message, { code: new FakeValidationError(code, message) }),
    resolveActor: () => authActor,
    findTournamentBySlug: () => tournRec,
    findEntityRecord: () => flightRec,
    checkAndRecordOpId: () => false
  };

  let handler = null;
  const fakeApp = {
    save: vi.fn(),
    runInTransaction: (fn) => fn(fakeApp)
  };
  const ctx = {
    __hooks: "mock",
    require: () => patchedLib,
    routerAdd: (method, routePath, fn) => {
      if (method === "POST" && routePath === "/api/dgl/flight-hole") handler = fn;
    },
    $app: fakeApp,
    $apis: { requireAuth: () => () => {} }
  };
  vm.runInNewContext(src, ctx);

  let statusOut = 0;
  let jsonOut = null;
  const e = {
    requestInfo: () => ({ body }),
    auth: authActor,
    json: (st, payload) => {
      statusOut = st;
      jsonOut = payload;
      return { status: st, payload };
    }
  };
  handler(e);
  return { statusOut, jsonOut, savedScores: flightRec.get("scores"), saveFn: fakeApp.save };
}

describe("Wave 3 Security Hardening (Option A)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("1. dgl_lib IP normalization, CF-Ray guard, PIN lockout thresholds (5 failures) & key guards", () => {
    const lib = loadDglLib();

    expect(lib.normalizeClientIp("203.0.113.5:8080")).toBe("203.0.113.5");
    expect(lib.normalizeClientIp("::ffff:192.0.2.1")).toBe("192.0.2.1");
    expect(lib.normalizeClientIp("[::ffff:203.0.113.9]:443")).toBe("203.0.113.9");
    expect(lib.normalizeClientIp("[2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd]:443")).toBe("2001:db8:1:2::/64");
    expect(lib.normalizeClientIp("2001:db8:1:2::99")).toBe("2001:db8:1:2::/64");
    expect(lib.normalizeClientIp("")).toBe("unknown");

    // Only trust CF-Connecting-IP when CF-Ray is present
    const fakeEventNoRay = {
      request: { header: { get: (k) => (k === "CF-Connecting-IP" ? "1.1.1.1" : "") }, remoteAddr: "198.51.100.2:1234" },
      realIP: () => "198.51.100.2"
    };
    expect(lib.extractClientIp(fakeEventNoRay)).toBe("198.51.100.2");

    const fakeEventWithRay = {
      request: {
        header: { get: (k) => (k === "CF-Connecting-IP" ? "1.2.3.4" : k === "CF-Ray" ? "abc-SIN" : "") },
        remoteAddr: "198.51.100.2:1234"
      },
      realIP: () => "198.51.100.2"
    };
    expect(lib.extractClientIp(fakeEventWithRay)).toBe("1.2.3.4");

    // Strict 5-failure threshold for BOTH caddie and admin
    expect(lib.PIN_RATE_LIMIT_CONFIG.maxFailuresBeforeLock).toBe(5);
    expect(lib.computeLockoutSeconds(4, false, "caddie")).toBe(0);
    expect(lib.computeLockoutSeconds(5, false, "caddie")).toBe(120);
    expect(lib.computeLockoutSeconds(6, false, "admin")).toBe(120);
    expect(lib.computeLockoutSeconds(7, false, "caddie")).toBe(300);
    expect(lib.computeLockoutSeconds(9, false, "admin")).toBe(900);

    // Global burst brakes
    expect(lib.computeLockoutSeconds(19, true, "admin")).toBe(0);
    expect(lib.computeLockoutSeconds(20, true, "admin")).toBe(30);
    expect(lib.computeLockoutSeconds(59, true, "caddie")).toBe(0);
    expect(lib.computeLockoutSeconds(60, true, "caddie")).toBe(20);

    // Prototype pollution guards & allowed flight player lookup
    expect(lib.isForbiddenObjectKey("__proto__")).toBe(true);
    expect(lib.isForbiddenObjectKey("constructor")).toBe(true);
    expect(lib.isForbiddenObjectKey("prototype")).toBe(true);
    expect(lib.isForbiddenObjectKey("p1")).toBe(false);

    const flight = makeFakeRecord("fl_pb_1", {
      players: [{ id: "p1", name: "A" }, { id: "__proto__", name: "Evil" }, { id: "p2", name: "B" }]
    });
    const allowed = lib.buildAllowedFlightPlayerIds(flight);
    expect(Object.getPrototypeOf(allowed)).toBeNull();
    expect(allowed.p1).toBe(true);
    expect(allowed.p2).toBe(true);
    expect(allowed.toString).toBeUndefined();
    expect(allowed.__proto__).toBeUndefined();
  });

  it("2. dgl_pin.pb.js locks IP on 5th wrong 3-digit PIN and resets IP counter on successful login", () => {
    const lib = loadDglLib();
    const tourn = makeFakeRecord("t_1", { slug: "cup-pin", settings: { formatType: "stroke_net" } });
    const validHash = lib.computePinHash("cup-pin", "123");
    const claims = [{ id: "c1", slug: "cup-pin", pin_hash: validHash, role: "caddie", entityType: "flight", entityId: "fl_01" }];
    const attemptsStore = new Map();
    const caddiesStore = new Map();

    // Attempts 1..4 -> 401 PIN_INVALID
    for (let i = 1; i <= 4; i++) {
      const { handler, fakeEvent } = runPinLoginHookVm({
        slug: "cup-pin",
        pin: `00${i}`,
        targetRole: "caddie",
        claims,
        attemptsStore,
        caddiesStore,
        tourn
      });
      let caught = null;
      try {
        handler(fakeEvent);
      } catch (err) {
        caught = err;
      }
      expect(caught).not.toBeNull();
      expect(caught.status).toBe(401);
      expect(caught.data.code.code).toBe("PIN_INVALID");
      if (i === 3) expect(caught.message).toContain("còn 2 lần thử");
      if (i === 4) expect(caught.message).toContain("còn 1 lần thử");
    }

    // Attempt 5 -> immediately 429 PIN_RATE_LIMITED
    const fifth = runPinLoginHookVm({
      slug: "cup-pin",
      pin: "999",
      targetRole: "caddie",
      claims,
      attemptsStore,
      caddiesStore,
      tourn
    });
    let err5 = null;
    try {
      fifth.handler(fifth.fakeEvent);
    } catch (err) {
      err5 = err;
    }
    expect(err5.status).toBe(429);
    expect(err5.data.code.code).toBe("PIN_RATE_LIMITED");
    expect(err5.message).toContain("quá 5 lần");

    // Attempt 6 with VALID PIN is STILL blocked while locked
    const sixth = runPinLoginHookVm({
      slug: "cup-pin",
      pin: "123",
      targetRole: "caddie",
      claims,
      attemptsStore,
      caddiesStore,
      tourn
    });
    let err6 = null;
    try {
      sixth.handler(sixth.fakeEvent);
    } catch (err) {
      err6 = err;
    }
    expect(err6.status).toBe(429);

    // Expire lockout -> valid login succeeds AND deletes IP attempt record
    for (const rec of attemptsStore.values()) {
      rec.set("lockedUntil", 0);
    }
    const okRun = runPinLoginHookVm({
      slug: "cup-pin",
      pin: "123",
      targetRole: "caddie",
      claims,
      attemptsStore,
      caddiesStore,
      tourn
    });
    const okRes = okRun.handler(okRun.fakeEvent);
    expect(okRes.ok).toBe(true);
    const devEntries = Array.from(attemptsStore.keys()).filter((k) => k.startsWith("dev:"));
    expect(devEntries).toHaveLength(0);

    // Omitting targetRole MUST enforce admin scope (rejects caddie PIN with WRONG_ROLE and records under :admin:)
    const omittedRun = runPinLoginHookVm({
      slug: "cup-pin",
      pin: "123",
      targetRole: "",
      claims,
      attemptsStore,
      caddiesStore,
      tourn
    });
    let omittedErr = null;
    try {
      omittedRun.handler(omittedRun.fakeEvent);
    } catch (err) {
      omittedErr = err;
    }
    expect(omittedErr.status).toBe(403);
    expect(omittedErr.data.code.code).toBe("WRONG_ROLE");
    expect(Array.from(attemptsStore.keys()).some((k) => k.includes(":admin:"))).toBe(true);

    // Global lockout reset after cooldown expires (no indefinite re-lock on 1 typo)
    const now = Date.now();
    attemptsStore.set(
      "global:cup-pin:caddie",
      makeFakeRecord("gl_1", {
        scope_key: "global:cup-pin:caddie",
        slug: "cup-pin",
        failCount: 65,
        lastAttemptAt: now - 5000,
        lockedUntil: now - 1000
      })
    );
    const afterGlobalRun = runPinLoginHookVm({
      slug: "cup-pin",
      pin: "000",
      targetRole: "caddie",
      claims,
      attemptsStore,
      caddiesStore,
      tourn
    });
    let afterGlobalErr = null;
    try {
      afterGlobalRun.handler(afterGlobalRun.fakeEvent);
    } catch (err) {
      afterGlobalErr = err;
    }
    expect(afterGlobalErr.status).toBe(401);
    expect(attemptsStore.get("global:cup-pin:caddie").getInt("failCount")).toBe(1);
  });

  it("3. dgl_scores.pb.js rejects unknown playerId and __proto__ while accepting valid flight players", () => {
    const tournRec = makeFakeRecord("t_1", { slug: "cup-score", settings: { formatType: "stroke_net" } });
    const flightRec = makeFakeRecord("f_1", {
      flight_id: "fl_01",
      players: [{ id: "p1", name: "Golfer 1" }, { id: "p2", name: "Golfer 2" }],
      scores: {},
      startHole: 1,
      rev: 1
    });
    const actor = { isAdmin: false, isCaddie: true, entityType: "flight", entityId: "fl_01" };

    // Unknown pid -> 400 VALIDATION
    let unknownErr = null;
    try {
      runFlightHoleHookVm({
        body: { slug: "cup-score", flightId: "fl_01", holeKey: "1", playerStrokeMap: { evil_pid: 4 } },
        flightRec,
        tournRec,
        authActor: actor
      });
    } catch (err) {
      unknownErr = err;
    }
    expect(unknownErr).not.toBeNull();
    expect(unknownErr.status).toBe(400);

    // __proto__ via Object.defineProperty -> 400 VALIDATION
    const protoPayload = {};
    Object.defineProperty(protoPayload, "__proto__", { value: 4, enumerable: true });
    let protoErr = null;
    try {
      runFlightHoleHookVm({
        body: { slug: "cup-score", flightId: "fl_01", holeKey: "1", playerStrokeMap: protoPayload },
        flightRec,
        tournRec,
        authActor: actor
      });
    } catch (err) {
      protoErr = err;
    }
    expect(protoErr).not.toBeNull();
    expect(protoErr.status).toBe(400);

    // Too many keys (>16) -> 400 VALIDATION
    const hugeMap = {};
    for (let i = 0; i < 17; i++) hugeMap[`p_${i}`] = 4;
    let hugeErr = null;
    try {
      runFlightHoleHookVm({
        body: { slug: "cup-score", flightId: "fl_01", holeKey: "1", playerStrokeMap: hugeMap },
        flightRec,
        tournRec,
        authActor: actor
      });
    } catch (err) {
      hugeErr = err;
    }
    expect(hugeErr.status).toBe(400);

    // Valid players -> 200 OK
    const ok = runFlightHoleHookVm({
      body: { slug: "cup-score", flightId: "fl_01", holeKey: "3", playerStrokeMap: { p1: 4, p2: 5 } },
      flightRec,
      tournRec,
      authActor: actor
    });
    expect(ok.statusOut).toBe(200);
    expect(ok.savedScores.p1["3"]).toBe(4);
    expect(ok.savedScores.p2["3"]).toBe(5);

    // Mixed offline patch (1 valid player + 1 swapped-out player) -> persists valid player & reports skippedPlayerIds
    const mixed = runFlightHoleHookVm({
      body: { slug: "cup-score", flightId: "fl_01", holeKey: "4", playerStrokeMap: { p1: 3, p_swapped: 6 } },
      flightRec,
      tournRec,
      authActor: actor
    });
    expect(mixed.statusOut).toBe(200);
    expect(mixed.savedScores.p1["4"]).toBe(3);
    expect(mixed.savedScores.p_swapped).toBeUndefined();
    expect(mixed.jsonOut.skippedPlayerIds).toEqual(["p_swapped"]);
  });

  it("4. PocketBase adapter & errors.js map HTTP 429 PIN_RATE_LIMITED to PIN_INVALID with exact Vietnamese countdown", () => {
    const mapped = mapPocketBaseError({
      status: 429,
      data: {
        message: "Nhập sai mã PIN quá 5 lần. Vui lòng thử lại sau 118 giây.",
        data: { code: { code: "PIN_RATE_LIMITED", message: "Locked" } }
      }
    });
    expect(mapped.standardCode).toBe(ERROR_CODES.PIN_INVALID);
    expect(mapped.code).toBe("PIN_RATE_LIMITED");
    expect(mapped.caddieMessage).toContain("118 giây");
    expect(classifyErrorCode("PIN_RATE_LIMITED")).toBe(ERROR_CODES.PIN_INVALID);
    expect(formatErrorForUser(mapped, { audience: "caddie" })).toContain("118 giây");

    // Non-hook HTTP 429 (e.g. WAF/proxy) maps to non-retryable CONFLICT, NOT OFFLINE
    const proxy429 = mapPocketBaseError({ status: 429, data: { message: "Too many requests" } });
    expect(proxy429.standardCode).toBe(ERROR_CODES.CONFLICT);
    expect(proxy429.retryable).toBe(false);
  });

  it("5. public/_worker.js: fresh=1 coalescing (2s FRESH-HIT), scorecard entityId validation & 404 caching, og-image no external redirect", async () => {
    const cache = createMockCache();
    vi.stubGlobal("caches", { default: cache });
    const waitPromises = [];
    const ctx = { waitUntil: (p) => waitPromises.push(p) };
    const env = { POCKETBASE_URL: "https://api.dragonlivescore.com" };

    const upstreamFetch = vi.fn(async (input) => {
      const target = typeof input === "string" ? input : input.url;
      if (target.includes("/api/dgl/public/cup-sec/scorecard/")) {
        return new Response(JSON.stringify({ ok: false, notFound: true }), { status: 404 });
      }
      if (target.includes("/api/dgl/public/cup-sec")) {
        return new Response(
          JSON.stringify({
            ok: true,
            revision: 3,
            data: {
              schemaVersion: 6,
              rev: 3,
              settings: { name: "Sec Cup", formatType: "stroke_net", bannerUrl: "https://evil.example.com/x.png" },
              flights: {},
              matches: {}
            }
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("Not Found", { status: 404 });
    });
    vi.stubGlobal("fetch", upstreamFetch);

    // fresh=1 first call -> BYPASS (fetches upstream)
    const r1 = await worker.fetch(
      new Request("https://dragonlivescore.com/api/leaderboard?slug=cup-sec&engine=pocketbase&fresh=1"),
      env,
      ctx
    );
    await Promise.all(waitPromises);
    expect(r1.headers.get("X-Edge-Cache")).toBe("BYPASS");
    const callsAfterFirstFresh = upstreamFetch.mock.calls.length;

    // fresh=1 second call within 2s -> FRESH-HIT (0 upstream calls)
    const r2 = await worker.fetch(
      new Request("https://dragonlivescore.com/api/leaderboard?slug=cup-sec&engine=pocketbase&fresh=1"),
      env,
      ctx
    );
    expect(r2.headers.get("X-Edge-Cache")).toBe("FRESH-HIT");
    expect(upstreamFetch.mock.calls.length).toBe(callsAfterFirstFresh);

    // /api/scorecard invalid entityId -> 400
    const badSc = await worker.fetch(
      new Request("https://dragonlivescore.com/api/scorecard?slug=cup-sec&id=bad/id/../x"),
      env,
      ctx
    );
    expect(badSc.status).toBe(400);

    // /api/scorecard missing -> 404 cached in caches.default
    const callsBeforeMiss = upstreamFetch.mock.calls.length;
    const miss1 = await worker.fetch(
      new Request("https://dragonlivescore.com/api/scorecard?slug=cup-sec&id=fl_missing"),
      env,
      ctx
    );
    await Promise.all(waitPromises);
    expect(miss1.status).toBe(404);
    const callsAfterMiss = upstreamFetch.mock.calls.length;
    expect(callsAfterMiss).toBeGreaterThan(callsBeforeMiss);

    const miss2 = await worker.fetch(
      new Request("https://dragonlivescore.com/api/scorecard?slug=cup-sec&id=fl_missing"),
      env,
      ctx
    );
    expect(miss2.status).toBe(404);
    expect(miss2.headers.get("X-Edge-Cache")).toBe("HIT");
    expect(upstreamFetch.mock.calls.length).toBe(callsAfterMiss);

    // /api/og-image with external bannerUrl MUST redirect to local fallback logo, NOT evil.example.com
    const ogRes = await worker.fetch(
      new Request("https://dragonlivescore.com/api/og-image?slug=cup-sec"),
      env,
      ctx
    );
    expect(ogRes.status).toBe(302);
    expect(ogRes.headers.get("Location")).toBe("https://dragonlivescore.com/logo-livescore-light.png");
  });

  it("6. backup-tools.copyRtdbRules() matches database.rules.json 100%", async () => {
    let copied = "";
    vi.stubGlobal("window", { FIREBASE_TOURNAMENT_PATH: "dragon_livescore_tournament" });
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: vi.fn(async (txt) => {
          copied = txt;
        })
      }
    });
    await backupToolsMixin.copyRtdbRules.call({ showToast: vi.fn() });
    const generated = JSON.parse(copied);
    const diskRules = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "database.rules.json"), "utf8"));
    expect(generated).toEqual(diskRules);
  });

  it("7. SheetJS loader sets SRI integrity + crossOrigin, _headers enforces CSP+HSTS, README has no raw VPS IP", async () => {
    expect(SHEETJS_CDN_INTEGRITY).toMatch(/^sha384-[A-Za-z0-9+/=]+$/);
    let appendedScript = null;
    vi.stubGlobal("window", {});
    vi.stubGlobal("document", {
      createElement: () => ({}),
      head: {
        appendChild: (el) => {
          appendedScript = el;
          setTimeout(() => el.onload?.(), 0);
        }
      }
    });
    await ensureSheetJsLoaded();
    expect(appendedScript.src).toBe(SHEETJS_CDN_URL);
    expect(appendedScript.integrity).toBe(SHEETJS_CDN_INTEGRITY);
    expect(appendedScript.crossOrigin).toBe("anonymous");

    const headersText = fs.readFileSync(path.resolve(process.cwd(), "public/_headers"), "utf8");
    expect(headersText).not.toContain("Content-Security-Policy-Report-Only:");
    expect(headersText).toContain("Content-Security-Policy:");
    expect(headersText).toContain("https://static.cloudflareinsights.com");
    expect(headersText).toContain("https://cloudflareinsights.com");
    expect(headersText).toContain("object-src 'none'");
    expect(headersText).toContain("Strict-Transport-Security:");

    const readmeText = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/README.md"), "utf8");
    expect(readmeText).not.toContain("161.248.147.4");
    expect(readmeText).toContain("<VPS_IP>");
  });
});
