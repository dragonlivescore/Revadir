import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

import worker, {
  computeWeakEtag,
  etagMatchesIfNoneMatch,
  sanitizePublicTournamentPayload
} from "../public/_worker.js";
import { DataService, createBlankTournament } from "../js/services/data-service.js";
import { fetchPublicTournament } from "../js/services/pocketbase-adapter.js";
import { projectPortalIndexEntry } from "../js/services/data/portal-index.js";
import {
  EXPORT_TIMEZONE,
  EXPORT_MANIFEST_SCHEMA_VERSION,
  buildExportManifest
} from "../js/services/export/manifest.js";
import {
  buildOfficialExportModel,
  buildOfficialDocxBytes,
  buildOfficialCsvFallback,
  readZipTextEntries
} from "../js/services/official-export-service.js";
import { ExcelService } from "../js/services/excel-service.js";
import { StrokePlayEngine } from "../js/engines/stroke-play-engine.js";
import {
  PREFLIGHT_STATUS,
  evaluateTournamentPreflight
} from "../js/services/preflight-service.js";
import { adminActionsMixin } from "../js/app/admin-actions.js";
import { backupToolsMixin } from "../js/app/backup-tools.js";
import { modalsUtilsMixin } from "../js/app/modals-utils.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function loadDglLibCjs() {
  const src = fs.readFileSync(path.resolve(__dirname, "../pocketbase/pb_hooks/dgl_lib.js"), "utf8");
  const mod = { exports: {} };
  const fn = new Function("module", "exports", src);
  fn(mod, mod.exports);
  return mod.exports;
}
const dglLib = loadDglLibCjs();

function makeFakeEdgeEnv() {
  const cacheStore = new Map();
  const fakeCache = {
    match: vi.fn(async (req) => cacheStore.get(req.url)?.clone() || undefined),
    put: vi.fn(async (req, resp) => {
      cacheStore.set(req.url, resp.clone());
    })
  };
  const waitPromises = [];
  const ctx = { waitUntil: (p) => waitPromises.push(p) };
  const env = {
    POCKETBASE_URL: "https://api.dragonlivescore.com",
    FIREBASE_RTDB_URL: "https://rtdb.example.com",
    FIREBASE_TOURNAMENT_PATH: "dragon_livescore_tournament"
  };
  return { cacheStore, fakeCache, waitPromises, ctx, env };
}

function makeFakePbRecord(id, fields = {}) {
  return {
    id,
    getString: (k) => {
      const v = fields[k];
      if (v === null || v === undefined) return "";
      return typeof v === "object" ? JSON.stringify(v) : String(v);
    },
    getInt: (k) => parseInt(String(fields[k] ?? 0), 10) || 0,
    getFloat: (k) => Number(fields[k]) || 0,
    getBool: (k) => Boolean(fields[k]),
    get: (k) => fields[k]
  };
}

function makeRichStrokeTournament({ withPins = true } = {}) {
  const t = createBlankTournament({
    name: "Dragon P1 Championship",
    formatType: "stroke_net",
    courseCombo: "AB",
    resultStatus: "OFFICIAL",
    adminPin: withPins ? "998877" : ""
  });
  t.slug = "dragon-p1-champ";
  t.revision = 12;
  t.updatedAt = 1700000123000;
  // Unsorted flight order on purpose to verify deterministic sorting in exports
  t.flights = [
    {
      id: "fl_02",
      order: 2,
      flightNumber: 2,
      flightName: "Flight 02",
      courseCombo: "AB",
      startHole: 1,
      pin: withPins ? "222222" : "",
      players: [
        { id: "p_b1", name: "Nguyen Van B", hdc: 14, club: "CLB B" },
        { id: "p_b2", name: "Le Van C", hdc: 18, club: "CLB B" }
      ],
      scores: {
        p_b1: { "1": 4, "2": 5, "3": 4 },
        p_b2: { "1": 5, "2": 5, "3": 5 }
      },
      updatedAt: 1700000122000
    },
    {
      id: "fl_01",
      order: 1,
      flightNumber: 1,
      flightName: "Flight 01",
      courseCombo: "AB",
      startHole: 1,
      pin: withPins ? "111111" : "",
      players: [
        { id: "p_a1", name: "Tran Van A", hdc: 10, club: "CLB A" },
        { id: "p_a2", name: "Pham Van D", hdc: 12, club: "CLB A" }
      ],
      scores: {
        p_a1: { "1": 3, "2": 4, "3": 4 },
        p_a2: { "1": 4, "2": 4, "3": 4 }
      },
      updatedAt: 1700000123000
    }
  ];
  return DataService.normalizeTournament(t);
}

describe("P1.7 ETag/304, Projection & Match Play Day 2/3 Privacy", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("public/_worker.js supports ETag + If-None-Match -> 304 on Edge HIT & upstream fetch, fresh=1 on PB only, and projection=tv|leaderboard stripping", async () => {
    const { fakeCache, waitPromises, ctx, env } = makeFakeEdgeEnv();
    vi.stubGlobal("caches", { default: fakeCache });

    const bloatedTournament = {
      schemaVersion: 6,
      storageLayout: "sharded_v2",
      rev: 5,
      updatedAt: 1700000005000,
      settings: {
        name: "Edge Projection Cup",
        formatType: "stroke_net",
        courseCombo: "AB",
        adminPin: "SECRET_ADMIN_PIN",
        auditLog: [{ id: "a1", action: "test" }],
        importDraft: [{ row: 1 }],
        caddieScoringMode: "hole",
        autoLockEnabled: true
      },
      flights: {
        fl_01: {
          id: "fl_01",
          flightNumber: 1,
          flightName: "Flight 01",
          pin: "SECRET_FLIGHT_PIN",
          caddieNote: "internal bloat note",
          draftScores: { p1: { "1": 5 } },
          adminUnlockedOverride: true,
          startHoleExplicit: true,
          players: [{ id: "p1", name: "Golfer 1", hdc: 10 }],
          scores: { p1: { "1": 4 } }
        }
      },
      matches: {}
    };

    const upstreamFetch = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, revision: 5, data: bloatedTournament }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    );
    vi.stubGlobal("fetch", upstreamFetch);

    // 1. projection=leaderboard strips settings & entity bloat + pins, returns ETag
    const rLb = await worker.fetch(
      new Request("https://dragonlivescore.com/api/leaderboard?slug=cup-1&engine=pocketbase&projection=leaderboard"),
      env,
      ctx
    );
    await Promise.all(waitPromises);
    expect(rLb.status).toBe(200);
    const etagLb = rLb.headers.get("ETag");
    expect(etagLb).toMatch(/^W\/"/);
    const bodyLb = await rLb.json();
    expect(bodyLb.projection).toBe("leaderboard");
    expect(bodyLb.tournament.settings.adminPin).toBeUndefined();
    expect(bodyLb.tournament.settings.auditLog).toBeUndefined();
    expect(bodyLb.tournament.settings.importDraft).toBeUndefined();
    expect(bodyLb.tournament.flights.fl_01.pin).toBeUndefined();
    expect(bodyLb.tournament.flights.fl_01.caddieNote).toBeUndefined();
    expect(bodyLb.tournament.flights.fl_01.draftScores).toBeUndefined();
    // leaderboard keeps TV-only strip keys
    expect(bodyLb.tournament.settings.autoLockEnabled).toBe(true);

    // 2. If-None-Match on Edge HIT -> 304 Not Modified without calling upstream again
    const callsAfterMiss = upstreamFetch.mock.calls.length;
    const r304Hit = await worker.fetch(
      new Request("https://dragonlivescore.com/api/leaderboard?slug=cup-1&engine=pocketbase&projection=leaderboard", {
        headers: { "If-None-Match": etagLb }
      }),
      env,
      ctx
    );
    expect(r304Hit.status).toBe(304);
    expect(r304Hit.headers.get("X-Edge-Cache")).toBe("HIT");
    expect(r304Hit.headers.get("ETag")).toBe(etagLb);
    expect(upstreamFetch.mock.calls.length).toBe(callsAfterMiss);

    // 3. If-None-Match on upstream fetch (fresh=1 bypass on PB) -> 304 Not Modified with BYPASS
    const r304Upstream = await worker.fetch(
      new Request("https://dragonlivescore.com/api/leaderboard?slug=cup-1&engine=pocketbase&projection=leaderboard&fresh=1", {
        headers: { "If-None-Match": etagLb }
      }),
      env,
      ctx
    );
    await Promise.all(waitPromises);
    expect(r304Upstream.status).toBe(304);
    expect(r304Upstream.headers.get("X-Edge-Cache")).toBe("BYPASS");
    expect(upstreamFetch.mock.calls.length).toBe(callsAfterMiss + 1);

    // 4. projection=tv strips additional TV-only keys (caddieScoringMode, autoLockEnabled, adminUnlockedOverride, startHoleExplicit)
    const rTv = await worker.fetch(
      new Request("https://dragonlivescore.com/api/leaderboard?slug=cup-1&engine=pocketbase&projection=tv"),
      env,
      ctx
    );
    await Promise.all(waitPromises);
    const bodyTv = await rTv.json();
    expect(bodyTv.projection).toBe("tv");
    expect(bodyTv.tournament.settings.caddieScoringMode).toBeUndefined();
    expect(bodyTv.tournament.settings.autoLockEnabled).toBeUndefined();
    expect(bodyTv.tournament.flights.fl_01.adminUnlockedOverride).toBeUndefined();
    expect(bodyTv.tournament.flights.fl_01.startHoleExplicit).toBeUndefined();

    // 5. RTDB ignores fresh=1 (serves cached HIT)
    const rRtdb1 = await worker.fetch(
      new Request("https://dragonlivescore.com/api/leaderboard?slug=cup-rtdb&engine=rtdb"),
      env,
      ctx
    );
    await Promise.all(waitPromises);
    expect(rRtdb1.headers.get("X-Edge-Cache")).toBe("MISS");
    const callsBeforeRtdbFresh = upstreamFetch.mock.calls.length;
    const rRtdb2 = await worker.fetch(
      new Request("https://dragonlivescore.com/api/leaderboard?slug=cup-rtdb&engine=rtdb&fresh=1"),
      env,
      ctx
    );
    expect(rRtdb2.headers.get("X-Edge-Cache")).toBe("HIT");
    expect(upstreamFetch.mock.calls.length).toBe(callsBeforeRtdbFresh);
  });

  it("public/_worker.js redacts hidden Match Play Day 2/3 pairings and returns 403 on /api/scorecard", async () => {
    const { fakeCache, waitPromises, ctx, env } = makeFakeEdgeEnv();
    vi.stubGlobal("caches", { default: fakeCache });

    const hiddenMatchTournament = {
      schemaVersion: 6,
      storageLayout: "sharded_v2",
      rev: 2,
      updatedAt: 1700000002000,
      settings: {
        name: "Match Play Secret Day 2",
        formatType: "match_play",
        multiDayMatchPlay: true,
        showDay2Public: false
      },
      flights: {},
      matches: {
        m_d1: {
          id: "m_d1",
          day: 1,
          matchNumber: 1,
          teamAPlayers: [{ name: "Public A1" }],
          teamBPlayers: [{ name: "Public B1" }],
          holes: { "1": "A" }
        },
        m_d2: {
          id: "m_d2",
          day: 2,
          matchNumber: 1,
          pin: "777777",
          teamAPlayers: [{ name: "SECRET_PLAYER_A" }],
          teamBPlayers: [{ name: "SECRET_PLAYER_B" }],
          holes: { "1": "B" }
        }
      }
    };

    const sanitized = sanitizePublicTournamentPayload(hiddenMatchTournament, "leaderboard");
    expect(sanitized.matches.m_d1.teamAPlayers).toEqual([{ name: "Public A1" }]);
    expect(sanitized.matches.m_d2.hiddenByPrivacy).toBe(true);
    expect(sanitized.matches.m_d2.teamAPlayers).toEqual([]);
    expect(sanitized.matches.m_d2.teamBPlayers).toEqual([]);
    expect(sanitized.matches.m_d2.holes).toEqual({});
    expect(sanitized.matches.m_d2.pin).toBeUndefined();

    // /api/scorecard for hidden Day 2 match returns 403 with redacted data
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        if (String(url).includes("/scorecard/m_d2")) {
          return new Response(
            JSON.stringify({ ok: false, error: "DAY_HIDDEN", entityType: "match", entityId: "m_d2", data: { id: "m_d2", day: 2 } }),
            { status: 403, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(JSON.stringify(hiddenMatchTournament), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      })
    );

    const scResp = await worker.fetch(
      new Request("https://dragonlivescore.com/api/scorecard?slug=mp-secret&id=m_d2&type=match&engine=pocketbase"),
      env,
      ctx
    );
    await Promise.all(waitPromises);
    expect(scResp.status).toBe(403);
    const scJson = await scResp.json();
    expect(scJson.ok).toBe(false);
    expect(scJson.hiddenByPrivacy).toBe(true);
    expect(scJson.data.teamAPlayers).toEqual([]);
    expect(scJson.data.holes).toEqual({});

    // Also verify RTDB fallback path on /api/scorecard returns 403 for hidden Day 2
    const scRtdb = await worker.fetch(
      new Request("https://dragonlivescore.com/api/scorecard?slug=mp-secret&id=m_d2&type=match&engine=rtdb"),
      env,
      ctx
    );
    expect(scRtdb.status).toBe(403);
    const scRtdbJson = await scRtdb.json();
    expect(scRtdbJson.hiddenByPrivacy).toBe(true);
    expect(JSON.stringify(scRtdbJson)).not.toContain("SECRET_PLAYER_A");

    expect(computeWeakEtag("g1", { a: 1 })).toBe(computeWeakEtag("g1", { a: 1 }));
    expect(etagMatchesIfNoneMatch(`"g1-abc", W/"g1-xyz"`, `W/"g1-xyz"`)).toBe(true);
  });

  it("pocketbase/pb_hooks/dgl_lib.js redacts Match Play Day 2/3 when !showDay2Public and computes deterministic ETag", () => {
    const tournRec = makeFakePbRecord("pb_t_mp", {
      slug: "mp-pb-hook",
      schemaVersion: 6,
      storageLayout: "sharded_v2",
      rev: 4,
      updatedAt: 1700000010000,
      settings: {
        name: "PB Hook Match Play",
        formatType: "match_play",
        multiDayMatchPlay: true,
        showDay2Public: false,
        adminPin: "SECRET999"
      }
    });

    const matchD1 = makeFakePbRecord("pb_m1", {
      match_id: "m_01",
      day: 1,
      matchNumber: 1,
      format: "Fourball",
      teamAPlayers: [{ name: "Day1 A" }],
      teamBPlayers: [{ name: "Day1 B" }],
      holes: { "1": "A" },
      rev: 2,
      updatedAt: 1700000011000
    });
    const matchD2 = makeFakePbRecord("pb_m2", {
      match_id: "m_02",
      day: 2,
      matchNumber: 2,
      format: "Single",
      teamAPlayers: [{ name: "Hidden Day2 A" }],
      teamBPlayers: [{ name: "Hidden Day2 B" }],
      holes: { "1": "B" },
      rev: 3,
      updatedAt: 1700000012000
    });

    const fakeApp = {
      findRecordsByFilter: (col) => (col === "matches" ? [matchD1, matchD2] : [])
    };

    // Public (non-admin) -> Day 2 redacted, adminPin stripped
    const pubPayload = dglLib.buildPublicTournamentPayload(fakeApp, tournRec, {
      projection: "leaderboard",
      includePrivateDays: false
    });
    expect(pubPayload.settings.adminPin).toBeUndefined();
    expect(pubPayload.matches.m_01.teamAPlayers).toEqual([{ name: "Day1 A" }]);
    expect(pubPayload.matches.m_02.hiddenByPrivacy).toBe(true);
    expect(pubPayload.matches.m_02.teamAPlayers).toEqual([]);
    expect(pubPayload.matches.m_02.teamBPlayers).toEqual([]);
    expect(pubPayload.matches.m_02.holes).toEqual({});

    // Admin (includePrivateDays: true) -> Day 2 preserved
    const adminPayload = dglLib.buildPublicTournamentPayload(fakeApp, tournRec, {
      projection: "full",
      includePrivateDays: true
    });
    expect(adminPayload.matches.m_02.hiddenByPrivacy).toBeUndefined();
    expect(adminPayload.matches.m_02.teamAPlayers).toEqual([{ name: "Hidden Day2 A" }]);

    // Deterministic ETag & If-None-Match matching
    const etag1 = dglLib.computePublicTournamentEtag(tournRec, [], [matchD1, matchD2], "leaderboard", false);
    const etag2 = dglLib.computePublicTournamentEtag(tournRec, [], [matchD2, matchD1], "leaderboard", false);
    const etagTv = dglLib.computePublicTournamentEtag(tournRec, [], [matchD1, matchD2], "tv", false);
    expect(etag1).toBe(etag2);
    expect(etag1).not.toBe(etagTv);
    expect(dglLib.etagMatchesIfNoneMatch(etag1, etag1)).toBe(true);
    expect(dglLib.etagMatchesIfNoneMatch(`W/"other", ${etag1}`, etag1)).toBe(true);
    expect(dglLib.etagMatchesIfNoneMatch("*", etag1)).toBe(true);
    expect(dglLib.etagMatchesIfNoneMatch(`W/"wrong"`, etag1)).toBe(false);
  });

  it("sync-edge.js and pocketbase-adapter.js send If-None-Match and handle 304 without incrementing edgeFallbackCount", async () => {
    // 1. pocketbase-adapter.js fetchPublicTournament sends If-None-Match and returns { ok: true, notModified: true } on 304
    const fakePbClient = {
      send: vi.fn(async (_path, opts) => {
        expect(opts.headers["If-None-Match"]).toBe('W/"slug-123"');
        const err = new Error("Not Modified");
        err.status = 304;
        err.response = { headers: { etag: 'W/"slug-123"', "x-tournament-revision": "9" } };
        throw err;
      })
    };
    const pbRes = await fetchPublicTournament("giai-etag", {
      client: fakePbClient,
      etag: 'W/"slug-123"'
    });
    expect(pbRes).toEqual({
      ok: true,
      notModified: true,
      etag: 'W/"slug-123"',
      revision: 9
    });

    // 2. sync-edge.js fetchEdgeLeaderboardOnce sends If-None-Match and handles 304 cleanly
    const origSlug = DataService.tournamentSlug;
    const origEngine = DataService.engine;
    const origEdge = DataService._edgeApiSupported;
    const origEtag = DataService._etagCache;
    const origFallback = DataService.stats.edgeFallbackCount;
    const origClientCtx = { ...DataService.clientContext };
    try {
      DataService.tournamentSlug = "giai-etag-edge";
      DataService.engine = "pocketbase";
      DataService._edgeApiSupported = true;
      DataService.clientContext = { ...DataService.clientContext, tvMode: false };
      DataService._etagCache = new Map([
        ["edge:giai-etag-edge:pocketbase:default", 'W/"edge-etag-1"']
      ]);
      DataService.stats.edgeFallbackCount = 0;

      const fetchMock = vi.fn(async (_url, init) => {
        expect(init.headers["If-None-Match"]).toBe('W/"edge-etag-1"');
        return {
          status: 304,
          ok: false,
          headers: {
            get: (k) =>
              k === "ETag"
                ? 'W/"edge-etag-1"'
                : k === "X-Edge-Cache"
                  ? "HIT"
                  : k === "X-Source-Engine"
                    ? "pocketbase"
                    : null
          }
        };
      });
      vi.stubGlobal("fetch", fetchMock);

      const edgeRes = await DataService.fetchEdgeLeaderboardOnce(false);
      expect(edgeRes).toEqual({ handled: true, ok: true, notModified: true, fromCache: true });
      expect(DataService.stats.edgeFallbackCount).toBe(0);
    } finally {
      DataService.tournamentSlug = origSlug;
      DataService.engine = origEngine;
      DataService._edgeApiSupported = origEdge;
      DataService._etagCache = origEtag;
      DataService.stats.edgeFallbackCount = origFallback;
      DataService.clientContext = origClientCtx;
    }
  });
});

describe("P1.8 Portal Index Projection & Pagination", () => {
  let origMode;
  let origEdge;
  let origPortalCache;
  let origEnsure;
  let origLoadIdx;

  beforeEach(() => {
    origMode = DataService.mode;
    origEdge = DataService._edgeApiSupported;
    origPortalCache = DataService._portalPageCache;
    origEnsure = DataService.ensureFirebaseReady;
    origLoadIdx = DataService.loadTournamentsIndex;
    vi.stubGlobal("window", {
      APP_CONFIG: { defaultEngine: "pocketbase", pocketbaseUrl: "https://api.dragonlivescore.com" }
    });
  });

  afterEach(() => {
    DataService.mode = origMode;
    DataService._edgeApiSupported = origEdge;
    DataService._portalPageCache = origPortalCache;
    DataService.ensureFirebaseReady = origEnsure;
    DataService.loadTournamentsIndex = origLoadIdx;
    vi.unstubAllGlobals();
  });

  it("projectPortalIndexEntry keeps lightweight fields and strips heavy flights, matches, auditLog, settings", () => {
    const heavy = {
      slug: "giai-portal-heavy",
      pbId: "pb_123",
      name: "Dragon Autumn Open",
      subtitle: "Dragon Golf Links",
      startDate: "2026-10-10",
      endDate: "2026-10-11",
      formatType: "stroke_net",
      courseCombo: "AB",
      activeCourseCombos: ["AB", "BC"],
      bannerThumbUrl: "https://cdn.example.com/thumb.webp",
      isPublicOnPortal: true,
      status: "active",
      createdAt: 1700000000000,
      updatedAt: 1700000500000,
      flights: [{ id: "fl_01", players: [{ name: "Huge" }] }],
      matches: [{ id: "m_01" }],
      auditLog: [{ id: "a1" }],
      settings: { adminPin: "9999" },
      bannerUrl: "data:image/jpeg;base64," + "A".repeat(50000)
    };

    const slim = projectPortalIndexEntry(heavy);
    expect(slim).toMatchObject({
      slug: "giai-portal-heavy",
      pbId: "pb_123",
      name: "Dragon Autumn Open",
      courseCombo: "AB",
      activeCourseCombos: ["AB", "BC"],
      isPublicOnPortal: true
    });
    expect(slim.flights).toBeUndefined();
    expect(slim.matches).toBeUndefined();
    expect(slim.auditLog).toBeUndefined();
    expect(slim.settings).toBeUndefined();
    expect(slim.bannerUrl).toBeUndefined();
  });

  it("loadPublicPortalPage handles paginated Edge response, ETag/304 cache hit, and client fallback slicing", async () => {
    DataService.mode = "firebase";
    DataService._edgeApiSupported = true;
    DataService._portalPageCache = new Map();
    DataService.ensureFirebaseReady = vi.fn(() => true);

    const page1Items = Array.from({ length: 2 }, (_, i) => ({
      slug: `cup-${i + 1}`,
      name: `Cup ${i + 1}`,
      isPublicOnPortal: true,
      updatedAt: 1700000000000 + i
    }));

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (k) =>
            k === "Content-Type" ? "application/json" : k === "ETag" ? 'W/"portal-1-2"' : null
        },
        json: async () => ({
          ok: true,
          sourceEngine: "pocketbase",
          items: page1Items,
          page: 1,
          perPage: 2,
          totalItems: 5,
          totalPages: 3,
          hasMore: true,
          etag: 'W/"portal-1-2"'
        })
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 304,
        headers: { get: (k) => (k === "ETag" ? 'W/"portal-1-2"' : null) }
      });
    vi.stubGlobal("fetch", fetchMock);

    // 1. Paginated 200 response
    const p1 = await DataService.loadPublicPortalPage({ page: 1, perPage: 2 });
    expect(p1).toMatchObject({
      page: 1,
      perPage: 2,
      totalItems: 5,
      totalPages: 3,
      hasMore: true,
      notModified: false,
      etag: 'W/"portal-1-2"'
    });
    expect(p1.items).toHaveLength(2);

    // 2. Subsequent call sends If-None-Match and receives 304 from cache
    const p1Cached = await DataService.loadPublicPortalPage({ page: 1, perPage: 2 });
    expect(fetchMock.mock.calls[1][1].headers["If-None-Match"]).toBe('W/"portal-1-2"');
    expect(p1Cached.notModified).toBe(true);
    expect(p1Cached.items).toHaveLength(2);
    expect(p1Cached.totalItems).toBe(5);

    // 3. Fallback slicing when Edge API is unsupported (e.g. local Vite)
    DataService._edgeApiSupported = false;
    DataService.loadTournamentsIndex = vi.fn(async () =>
      Array.from({ length: 5 }, (_, i) => ({
        slug: `local-cup-${i + 1}`,
        name: `Local Cup ${i + 1}`,
        isPublicOnPortal: true,
        updatedAt: 1700000000000 + (5 - i) * 1000
      }))
    );

    const fbPage2 = await DataService.loadPublicPortalPage({ page: 2, perPage: 2 });
    expect(fbPage2).toMatchObject({
      page: 2,
      perPage: 2,
      totalItems: 5,
      totalPages: 3,
      hasMore: true,
      notModified: false
    });
    expect(fbPage2.items).toHaveLength(2);
    expect(fbPage2.items[0].slug).toBe("local-cup-3");
  });
});

describe("P1.9 Export Manifest, DOCX/CSV/Excel Integrity & Zero-PIN Guarantee", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("buildExportManifest matches exact P1.9 schema and strips secret/PIN keys from options", () => {
    const t = makeRichStrokeTournament({ withPins: true });
    const manifest = buildExportManifest({
      tournament: t,
      slug: "dragon-p1-champ",
      sourceEngine: "pocketbase",
      officialStatus: "OFFICIAL",
      exportKind: "result",
      generatedAt: "2026-12-13T03:00:00.000Z",
      options: {
        includeScorecards: true,
        pageSize: "A4",
        maxRows: 100,
        adminPin: "998877",
        caddiePin: "111111",
        apiToken: "tok_secret",
        dbPassword: "pw_secret",
        secretKey: "shh"
      }
    });

    expect(manifest).toEqual({
      tournamentSlug: "dragon-p1-champ",
      generatedAt: "2026-12-13T03:00:00.000Z",
      timezone: EXPORT_TIMEZONE,
      officialStatus: "OFFICIAL",
      sourceEngine: "pocketbase",
      revision: 12,
      parityChecksum: expect.stringMatching(/^[0-9a-f]{8}$/),
      exportKind: "result",
      options: {
        includeScorecards: true,
        maxRows: 100,
        pageSize: "A4"
      },
      schemaVersion: EXPORT_MANIFEST_SCHEMA_VERSION
    });
    expect(manifest.timezone).toBe("Asia/Ho_Chi_Minh");
    expect(manifest.schemaVersion).toBe(1);

    const serialized = JSON.stringify(manifest);
    expect(serialized).not.toContain("998877");
    expect(serialized).not.toContain("111111");
    expect(serialized).not.toContain("tok_secret");
    expect(serialized).not.toContain("pw_secret");
    expect(serialized).not.toContain("shh");
  });

  it("buildOfficialDocxBytes embeds dgl-manifest.json with zero PINs and buildOfficialCsvFallback emits UTF-8 BOM CSV with zero PINs", () => {
    const t = makeRichStrokeTournament({ withPins: true });
    const ev = StrokePlayEngine.evaluateTournament(t);
    const model = buildOfficialExportModel(t, ev, {
      slug: "dragon-p1-champ",
      sourceEngine: "pocketbase",
      includeScorecards: true
    });

    const bytes = buildOfficialDocxBytes(model);
    const entries = readZipTextEntries(bytes);
    expect(entries.get("dgl-manifest.json")).toBeDefined();

    const embeddedManifest = JSON.parse(entries.get("dgl-manifest.json"));
    expect(embeddedManifest.tournamentSlug).toBe("dragon-p1-champ");
    expect(embeddedManifest.timezone).toBe("Asia/Ho_Chi_Minh");
    expect(embeddedManifest.schemaVersion).toBe(1);
    expect(embeddedManifest.exportKind).toBe("result");

    // Zero PINs across ALL DOCX archive entries
    const allDocxText = Array.from(entries.values()).join("\n");
    expect(allDocxText).not.toContain("998877");
    expect(allDocxText).not.toContain("111111");
    expect(allDocxText).not.toContain("222222");

    // Official CSV fallback: UTF-8 BOM + deterministic order + zero PINs
    const fixedTs = Date.parse("2026-12-13T03:00:00.000Z");
    const csvBuilt1 = buildOfficialCsvFallback(t, ev, { slug: "dragon-p1-champ", exportedAt: fixedTs });
    const csvBuilt2 = buildOfficialCsvFallback(t, ev, { slug: "dragon-p1-champ", exportedAt: fixedTs });
    expect(csvBuilt1.csv.startsWith("\uFEFF")).toBe(true);
    expect(csvBuilt1.csv).toBe(csvBuilt2.csv);
    expect(csvBuilt1.csv).toContain("EXPORT_MANIFEST");
    expect(csvBuilt1.csv).toContain("Asia/Ho_Chi_Minh");
    expect(csvBuilt1.csv).toContain('"1","Tran Van A"');
    expect(csvBuilt1.csv).toContain('"4","Le Van C"');
    expect(csvBuilt1.csv).not.toContain("998877");
    expect(csvBuilt1.csv).not.toContain("111111");
    expect(csvBuilt1.csv).not.toContain("222222");
  });

  it("Excel downloadGolferRosterExcel & downloadStrokeScoreSummary produce deterministic sorting and zero PINs in 'result' kind", async () => {
    const t = makeRichStrokeTournament({ withPins: true });
    const ev = StrokePlayEngine.evaluateTournament(t);

    const capturedSheets = [];
    const fakeXlsx = {
      utils: {
        book_new: () => ({ SheetNames: [], Sheets: {} }),
        aoa_to_sheet: (aoa) => ({ _aoa: aoa }),
        book_append_sheet: (wb, ws, name) => {
          wb.SheetNames.push(name);
          wb.Sheets[name] = ws;
          capturedSheets.push({ name, aoa: ws._aoa });
        }
      },
      writeFile: vi.fn()
    };
    vi.stubGlobal("window", { XLSX: fakeXlsx });

    // 1. Roster export: deterministic flight sorting (Flight 01 before Flight 02 even though t.flights had Flight 02 first)
    const rosterMeta = await ExcelService.downloadGolferRosterExcel(t, {
      includePins: false,
      includeManifestSheet: true,
      returnMeta: true
    });
    expect(rosterMeta.manifest.exportKind).toBe("roster");
    const rosterDataSheet = capturedSheets[0];
    expect(rosterDataSheet).toBeDefined();
    expect(capturedSheets.some((s) => s.name === "Manifest")).toBe(true);
    // Row 0 is header; first golfer rows belong to Flight 01 (index 1, 2), then Flight 02 (index 3, 4)
    const flightColIdx = rosterDataSheet.aoa[0].findIndex((h) => String(h).toLowerCase().includes("flight"));
    expect(flightColIdx).toBeGreaterThanOrEqual(0);
    expect(String(rosterDataSheet.aoa[1][flightColIdx])).toContain("01");
    expect(String(rosterDataSheet.aoa[3][flightColIdx])).toContain("02");
    expect(JSON.stringify(rosterDataSheet.aoa)).not.toContain("998877");
    expect(JSON.stringify(rosterDataSheet.aoa)).not.toContain("111111");

    // 2. Stroke score summary ("result" kind): deterministic sorting & ZERO PINs
    capturedSheets.length = 0;
    const scoreMeta = await ExcelService.downloadStrokeScoreSummary(t, ev, {
      includeManifestSheet: true,
      returnMeta: true
    });
    expect(scoreMeta.manifest.exportKind).toBe("result");
    const scoreDataSheet = capturedSheets.find((s) => s.name === "Data");
    expect(scoreDataSheet).toBeDefined();
    const allScoreText = JSON.stringify(capturedSheets);
    expect(allScoreText).not.toContain("998877");
    expect(allScoreText).not.toContain("111111");
    expect(allScoreText).not.toContain("222222");
    // Best net golfer (Tran Van A) ranked first deterministically
    expect(scoreDataSheet.aoa[1][2]).toBe("Tran Van A");
  });
});

describe("P1.10 Tournament Preflight Checker (All 10 Checks + Valid App jumpActions)", () => {
  const validAppMethods = new Set([
    ...Object.keys(adminActionsMixin),
    ...Object.keys(backupToolsMixin),
    ...Object.keys(modalsUtilsMixin)
  ]);

  function makeHealthyPreflightContext(nowMs = 1_700_000_000_000) {
    const t = createBlankTournament({
      name: "Preflight Healthy Cup",
      formatType: "stroke_net",
      courseCombo: "AB",
      activeCourseCombos: ["AB"],
      resultStatus: "LIVE"
    });
    t.flights = [
      {
        id: "fl_01",
        flightNumber: 1,
        flightName: "Flight 01",
        courseCombo: "AB",
        startHole: 1,
        pin: "1001",
        players: [
          { id: "p1", name: "Golfer 1", hdc: 12 },
          { id: "p2", name: "Golfer 2", hdc: 16 }
        ],
        scores: { p1: { "1": 4 } }
      },
      {
        id: "fl_02",
        flightNumber: 2,
        flightName: "Flight 02",
        courseCombo: "AB",
        startHole: 10,
        pin: "1002",
        players: [
          { id: "p3", name: "Golfer 3", hdc: 8 },
          { id: "p4", name: "Golfer 4", hdc: 20 }
        ],
        scores: {}
      }
    ];
    return {
      now: nowMs,
      tournament: t,
      privateVault: {
        adminPin: "9999",
        flightPins: { fl_01: "1001", fl_02: "1002" },
        matchPins: {}
      },
      parityReport: {
        inSync: true,
        scoreLag: 0,
        missingInTarget: [],
        extraInTarget: [],
        entityDiffs: [],
        sourceDigest: { checksum: "aaaa1111" },
        targetDigest: { checksum: "aaaa1111" }
      },
      localSnapshots: [{ createdAt: nowMs - 10 * 60 * 1000 }],
      serverBackups: [{ createdAt: nowMs - 5 * 60 * 1000 }],
      endpointHealth: { status: "ok", edgeOk: true, pbOk: true, sseOk: true },
      swStatus: { supported: true, registered: true, active: true, hasUpdate: false, version: "v2.5" }
    };
  }

  it("returns OK across all 10 checks for a clean tournament and every jumpAction matches an App method", () => {
    const res = evaluateTournamentPreflight(makeHealthyPreflightContext());
    expect(res.checks).toHaveLength(10);
    expect(res.overall).toBe(PREFLIGHT_STATUS.OK);
    expect(res.counts).toEqual({ ok: 10, warning: 0, blocked: 0, total: 10 });

    const expectedIds = [
      "missing_handicap",
      "duplicate_golfer_id",
      "empty_flight_or_match",
      "invalid_course_combo",
      "unsynced_pins",
      "engine_parity",
      "latest_backup",
      "endpoint_health",
      "service_worker_version",
      "result_status"
    ];
    expect(res.checks.map((c) => c.id)).toEqual(expectedIds);

    for (const check of res.checks) {
      expect(validAppMethods.has(check.jumpAction)).toBe(true);
    }
  });

  it("detects BLOCKED & WARNING conditions across all 10 checks and NEVER leaks raw PINs in output", () => {
    const nowMs = 1_700_000_000_000;
    const ctx = makeHealthyPreflightContext(nowMs);

    // 1. Missing & invalid handicap (invalid -> BLOCKED; missing only -> WARNING)
    ctx.tournament.flights[0].players[0].hdc = "";
    let res = evaluateTournamentPreflight(ctx);
    expect(res.checks.find((c) => c.id === "missing_handicap").status).toBe(PREFLIGHT_STATUS.WARNING);

    ctx.tournament.flights[0].players[1].hdc = 99; // outside -10..60 -> BLOCKED
    // 2. Duplicate golfer ID -> BLOCKED
    ctx.tournament.flights[1].players[0].id = "p1";
    // 3. Empty flight -> BLOCKED
    ctx.tournament.flights.push({
      id: "fl_empty",
      flightNumber: 3,
      flightName: "Flight 03",
      courseCombo: "ZZ", // 4. Invalid courseCombo -> BLOCKED
      startHole: 99,     // 4. Invalid startHole -> BLOCKED
      pin: "445566",
      players: [],
      scores: {}
    });
    // 5. Duplicate PINs & vault mismatch -> BLOCKED (must NOT leak raw PINs!)
    ctx.tournament.flights[0].pin = "556677";
    ctx.tournament.flights[1].pin = "556677";
    ctx.privateVault.flightPins.fl_01 = "556677";
    ctx.privateVault.flightPins.fl_02 = "889900";
    ctx.privateVault.adminPin = "778899";

    // 6. Engine parity mismatch -> BLOCKED
    ctx.parityReport = {
      inSync: false,
      scoreLag: 3,
      missingInTarget: ["fl_02"],
      extraInTarget: [],
      entityDiffs: [{ id: "fl_01" }],
      sourceDigest: { checksum: "aaaa1111" },
      targetDigest: { checksum: "bbbb2222" }
    };
    // 7. Stale backup (>24h with scored entries) -> WARNING
    ctx.localSnapshots = [{ createdAt: nowMs - 30 * 60 * 60 * 1000 }];
    ctx.serverBackups = [];
    // 8. Endpoint health degraded -> WARNING
    ctx.endpointHealth = { status: "degraded", edgeOk: true, pbOk: false, sseOk: false };
    // 9. SW waiting worker -> WARNING
    ctx.swStatus = { supported: true, registered: true, waiting: true, hasUpdate: true, version: "v2.4" };
    // 10. DRAFT resultStatus -> WARNING
    ctx.tournament.settings.resultStatus = "DRAFT";

    res = evaluateTournamentPreflight(ctx);
    expect(res.overall).toBe(PREFLIGHT_STATUS.BLOCKED);

    const byId = Object.fromEntries(res.checks.map((c) => [c.id, c]));
    expect(byId.missing_handicap.status).toBe(PREFLIGHT_STATUS.BLOCKED);
    expect(byId.duplicate_golfer_id.status).toBe(PREFLIGHT_STATUS.BLOCKED);
    expect(byId.empty_flight_or_match.status).toBe(PREFLIGHT_STATUS.BLOCKED);
    expect(byId.invalid_course_combo.status).toBe(PREFLIGHT_STATUS.BLOCKED);
    expect(byId.unsynced_pins.status).toBe(PREFLIGHT_STATUS.BLOCKED);
    expect(byId.engine_parity.status).toBe(PREFLIGHT_STATUS.BLOCKED);
    expect(byId.latest_backup.status).toBe(PREFLIGHT_STATUS.WARNING);
    expect(byId.endpoint_health.status).toBe(PREFLIGHT_STATUS.WARNING);
    expect(byId.service_worker_version.status).toBe(PREFLIGHT_STATUS.WARNING);
    expect(byId.result_status.status).toBe(PREFLIGHT_STATUS.WARNING);

    // Security invariant: raw PIN strings NEVER appear in preflight report
    const serialized = JSON.stringify(res);
    expect(serialized).not.toContain("556677");
    expect(serialized).not.toContain("889900");
    expect(serialized).not.toContain("778899");
    expect(serialized).not.toContain("445566");

    // Every jumpAction in failure states must still match a real App method
    for (const check of res.checks) {
      expect(validAppMethods.has(check.jumpAction)).toBe(true);
    }

    // Verify endpoint_health BLOCKED, missing backup WARNING, and OFFICIAL status WARNING
    ctx.localSnapshots = [];
    ctx.endpointHealth = { status: "down", edgeOk: false, pbOk: false };
    ctx.tournament.settings.resultStatus = "OFFICIAL";
    const res2 = evaluateTournamentPreflight(ctx);
    const byId2 = Object.fromEntries(res2.checks.map((c) => [c.id, c]));
    expect(byId2.endpoint_health.status).toBe(PREFLIGHT_STATUS.BLOCKED);
    expect(byId2.latest_backup.status).toBe(PREFLIGHT_STATUS.WARNING);
    expect(byId2.result_status.status).toBe(PREFLIGHT_STATUS.WARNING);
  });
});
