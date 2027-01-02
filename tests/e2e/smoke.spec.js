import http from "node:http";
import fs from "node:fs";
import crypto from "node:crypto";
import { test, expect } from "@playwright/test";

const SLUG = "e2e-dragon-cup-2026";
const FLIGHT_PIN = "1801";
const ADMIN_PIN = "83862026";
const FLIGHT_ID = "F01";
const FLIGHT_PB_ID = "pb_flight_01";
const TOURNAMENT_PB_ID = "pb_tourn_1";

function createInitialTournament() {
  const now = Date.now();
  return {
    slug: SLUG,
    pbId: TOURNAMENT_PB_ID,
    rev: 1,
    revision: 1,
    updatedAt: now,
    settings: {
      name: "Dragon Cup E2E 2026",
      subtitle: "Dragon Golf Links • E2E Verification",
      dateRangeText: "13/12/2026",
      formatType: "stroke_net",
      courseCombo: "AB",
      activeCourseCombos: ["AB"],
      isPublicOnPortal: true,
      resultStatus: "LIVE",
      maxHoleScoreRule: "none",
      caddieScoringMode: "flight",
      autoLockEnabled: false,
      netTieBreakMode: "countback",
      divisionTieBreakPriority: "hdc_then_countback",
      primaryEngine: "pocketbase",
      divisions: [
        { name: "Bảng A", code: "A", minHdc: 0, maxHdc: 18 },
        { name: "Bảng B", code: "B", minHdc: 19, maxHdc: 36 }
      ],
      updatedAt: now
    },
    flights: [
      {
        id: FLIGHT_ID,
        pbId: FLIGHT_PB_ID,
        flightNumber: 1,
        order: 1,
        flightName: "Flight 01",
        teeTime: "07:00",
        courseCombo: "AB",
        startHole: 1,
        updatedAt: now,
        players: [
          {
            id: "f1_p1",
            name: "Nguyen Van An",
            vga: "VGA1001",
            club: "Dragon Club",
            hdc: 12,
            division: "A",
            excluded: false
          },
          {
            id: "f1_p2",
            name: "Tran Binh Minh",
            vga: "VGA1002",
            club: "Phoenix Club",
            hdc: 20,
            division: "B",
            excluded: false
          }
        ],
        scores: {
          f1_p1: { 1: 4, 2: 4 },
          f1_p2: { 1: 5, 2: 5 }
        }
      }
    ],
    matches: []
  };
}

function sha256Hex(text) {
  return crypto.createHash("sha256").update(String(text)).digest("hex");
}

function makeFakeJwt(claims) {
  const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const header = b64u({ alg: "HS256", typ: "JWT" });
  const payload = b64u({
    exp: Math.floor(Date.now() / 1000) + 86400,
    type: "auth",
    ...claims
  });
  return `${header}.${payload}.e2e_sig`;
}

function sanitizePublicTournament(tournament) {
  const clone = structuredClone(tournament);
  if (clone.settings) {
    delete clone.settings.adminPin;
    delete clone.settings.pin;
  }
  clone.flights = (clone.flights || []).map((f) => {
    const copy = { ...f };
    delete copy.pin;
    delete copy.pinHash;
    return copy;
  });
  return clone;
}

function buildPortalIndexItem(tournament) {
  return {
    slug: tournament.slug,
    name: tournament.settings.name,
    subtitle: tournament.settings.subtitle,
    dateRangeText: tournament.settings.dateRangeText,
    formatType: tournament.settings.formatType,
    courseCombo: tournament.settings.courseCombo,
    activeCourseCombos: tournament.settings.activeCourseCombos,
    isPublicOnPortal: tournament.settings.isPublicOnPortal !== false,
    status: "active",
    createdAt: tournament.updatedAt,
    updatedAt: tournament.updatedAt,
    pbId: TOURNAMENT_PB_ID
  };
}

function computeWeakEtag(prefix, data) {
  const digest = sha256Hex(JSON.stringify(data)).slice(0, 16);
  return `W/"${prefix}-${digest}"`;
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve({});
      }
    });
  });
}

async function createMockBackend() {
  let state = {
    tournament: createInitialTournament(),
    auditLogs: [],
    presence: [],
    flightHoleMode: "ok", // "ok" | "reject_409" | "error_503"
    sseMode: "ok", // "ok" | "error_503"
    requests: {
      flightHole: [],
      auditPosts: [],
      realtimeConnects: 0,
      realtimeSubscribes: [],
      leaderboardGets: 0,
      publicGets: 0
    }
  };

  /** @type {Set<{ clientId: string, res: import('node:http').ServerResponse, subscriptions: string[] }>} */
  const sseClients = new Set();

  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, If-None-Match",
    "Access-Control-Expose-Headers": "ETag, X-Tournament-Revision, X-Source-Engine, X-Edge-Cache"
  };

  const sendJson = (res, status, body, extraHeaders = {}) => {
    const json = JSON.stringify(body);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders,
      ...extraHeaders
    });
    res.end(json);
  };

  const server = http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }

    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = reqUrl.pathname;

    if (pathname === "/api/health") {
      sendJson(res, 200, { code: 200, message: "API is healthy." });
      return;
    }

    if (pathname === "/api/dgl/stats") {
      sendJson(res, 200, {
        ok: true,
        slug: SLUG,
        rev: state.tournament.rev,
        flights: state.tournament.flights.length,
        matches: 0,
        presenceCount: state.presence.length,
        auditCount: state.auditLogs.length
      });
      return;
    }

    if (pathname === "/api/dgl/portal-index" && req.method === "GET") {
      const item = buildPortalIndexItem(state.tournament);
      const body = {
        ok: true,
        updatedAt: state.tournament.updatedAt,
        totalItems: 1,
        tournaments: [item],
        items: [item]
      };
      sendJson(res, 200, body, { ETag: computeWeakEtag("portal", body) });
      return;
    }

    if (pathname === `/api/dgl/public/${SLUG}` && req.method === "GET") {
      state.requests.publicGets++;
      const publicData = sanitizePublicTournament(state.tournament);
      const etag = computeWeakEtag(`pb-${SLUG}`, {
        rev: state.tournament.rev,
        flights: publicData.flights
      });
      if (req.headers["if-none-match"] && req.headers["if-none-match"] === etag) {
        res.writeHead(304, { ...corsHeaders, ETag: etag, "X-Tournament-Revision": String(state.tournament.rev) });
        res.end();
        return;
      }
      sendJson(
        res,
        200,
        {
          ok: true,
          slug: SLUG,
          revision: state.tournament.rev,
          etag,
          data: publicData
        },
        {
          ETag: etag,
          "X-Tournament-Revision": String(state.tournament.rev)
        }
      );
      return;
    }

    if (pathname.startsWith(`/api/dgl/public/${SLUG}/scorecard/`) && req.method === "GET") {
      const entityId = decodeURIComponent(pathname.split("/").pop() || "");
      const flight = state.tournament.flights.find((f) => f.id === entityId || f.pbId === entityId);
      if (!flight) {
        sendJson(res, 404, { ok: false, error: "NOT_FOUND" });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        entityType: "flight",
        entityId: flight.id,
        revision: state.tournament.rev,
        data: sanitizePublicTournament({ flights: [flight] }).flights[0]
      });
      return;
    }

    if (pathname === "/api/dgl/pin-login" && req.method === "POST") {
      const body = await readJsonBody(req);
      const pin = String(body.pin || "").trim().toUpperCase();
      const targetRole = String(body.targetRole || "caddie");

      if (pin === ADMIN_PIN && (targetRole === "admin" || !targetRole)) {
        const claim = {
          slug: SLUG,
          role: "admin",
          entityType: "tournament",
          entityId: "admin",
          tournamentPbId: TOURNAMENT_PB_ID,
          pinHash: sha256Hex(`admin:${pin}`)
        };
        sendJson(res, 200, {
          ok: true,
          token: makeFakeJwt({ id: "rec_admin_1", collectionId: "caddies", role: "admin" }),
          record: { id: "rec_admin_1", collectionName: "caddies", ...claim, pin_hash: claim.pinHash },
          meta: { claim }
        });
        return;
      }

      if (pin === FLIGHT_PIN) {
        const claim = {
          slug: SLUG,
          role: "caddie",
          entityType: "flight",
          entityId: FLIGHT_ID,
          entityPbId: FLIGHT_PB_ID,
          tournamentPbId: TOURNAMENT_PB_ID,
          pinHash: sha256Hex(`caddie:${pin}`)
        };
        sendJson(res, 200, {
          ok: true,
          token: makeFakeJwt({ id: "rec_caddie_f1", collectionId: "caddies", role: "caddie" }),
          record: { id: "rec_caddie_f1", collectionName: "caddies", ...claim, pin_hash: claim.pinHash },
          meta: { claim }
        });
        return;
      }

      sendJson(res, 401, { code: 401, message: "Mã PIN không chính xác!" });
      return;
    }

    if (pathname === "/api/dgl/flight-hole" && req.method === "POST") {
      const body = await readJsonBody(req);
      state.requests.flightHole.push({ at: Date.now(), body });

      if (state.flightHoleMode === "reject_409") {
        sendJson(res, 409, {
          code: "PERMISSION_DENIED",
          status: 409,
          message: "Hố đã khóa bởi BTC (PERMISSION_DENIED)",
          data: { code: "PERMISSION_DENIED", retryable: false }
        });
        return;
      }
      if (state.flightHoleMode === "error_503") {
        sendJson(res, 503, { code: 503, message: "Service Unavailable" });
        return;
      }

      const flight =
        state.tournament.flights.find((f) => f.id === body.flightId || f.pbId === body.flightPbId) ||
        state.tournament.flights[0];
      if (!flight) {
        sendJson(res, 404, { code: 404, message: "Flight not found" });
        return;
      }

      const now = Date.now();
      const applyHoleMap = (holeNum, strokeMap) => {
        const hStr = String(holeNum);
        if (!flight.scores || typeof flight.scores !== "object") flight.scores = {};
        for (const [playerId, strokes] of Object.entries(strokeMap || {})) {
          const player = flight.players.find((p) => p.id === playerId);
          if (!player) continue;
          if (!flight.scores[playerId] || typeof flight.scores[playerId] !== "object") {
            flight.scores[playerId] = {};
          }
          if (strokes === null || strokes === undefined || strokes === 0) {
            delete flight.scores[playerId][hStr];
          } else {
            flight.scores[playerId][hStr] = Number(strokes);
          }
        }
      };

      const targetHole = body.holeKey ?? body.holeNumber;
      if (body.holeScores && typeof body.holeScores === "object") {
        for (const [hKey, pMap] of Object.entries(body.holeScores)) {
          applyHoleMap(hKey, pMap);
        }
      } else if (targetHole !== undefined && body.playerStrokeMap) {
        applyHoleMap(targetHole, body.playerStrokeMap);
      } else if (body.playerId && targetHole !== undefined) {
        applyHoleMap(targetHole, { [body.playerId]: body.strokes ?? null });
      }

      if (Number.isFinite(Number(body.autoStartHole)) && Number(body.autoStartHole) > 0) {
        flight.startHole = Number(body.autoStartHole);
      }
      if (body.nextFinishedAt !== undefined) {
        flight.finishedAt = body.nextFinishedAt;
      }
      flight.updatedAt = now;
      state.tournament.rev += 1;
      state.tournament.revision = state.tournament.rev;
      state.tournament.updatedAt = now;

      sendJson(res, 200, {
        ok: true,
        rev: state.tournament.rev,
        revision: state.tournament.rev,
        updatedAt: now,
        flight: sanitizePublicTournament({ flights: [flight] }).flights[0]
      });
      return;
    }

    if (pathname === "/api/dgl/lock" && req.method === "POST") {
      const body = await readJsonBody(req);
      const flight = state.tournament.flights.find((f) => f.id === body.entityId || f.pbId === body.entityPbId);
      const now = Date.now();
      if (flight && body.patch) {
        Object.assign(flight, body.patch);
        flight.updatedAt = now;
      }
      state.tournament.rev += 1;
      state.tournament.revision = state.tournament.rev;
      state.tournament.updatedAt = now;
      sendJson(res, 200, { ok: true, rev: state.tournament.rev, updatedAt: now });
      return;
    }

    if (pathname === "/api/dgl/admin/sync-tournament" && req.method === "POST") {
      const body = await readJsonBody(req);
      const now = Date.now();
      const overwriteScores = body.overwriteScores === true;
      if (body.settings && typeof body.settings === "object") {
        state.tournament.settings = { ...state.tournament.settings, ...body.settings, updatedAt: now };
      }
      if (Array.isArray(body.flights)) {
        const prevById = new Map((state.tournament.flights || []).map((f) => [f.id, f]));
        state.tournament.flights = body.flights.map((f) => {
          const prev = prevById.get(f.id);
          return {
            ...f,
            scores: !prev || overwriteScores ? f.scores || {} : prev.scores || {},
            updatedAt: f.updatedAt || now
          };
        });
      }
      if (Array.isArray(body.matches)) {
        const prevById = new Map((state.tournament.matches || []).map((m) => [m.id, m]));
        state.tournament.matches = body.matches.map((m) => {
          const prev = prevById.get(m.id);
          return {
            ...m,
            holes: !prev || overwriteScores ? m.holes || {} : prev.holes || {}
          };
        });
      }
      state.tournament.rev += 1;
      state.tournament.revision = state.tournament.rev;
      state.tournament.updatedAt = now;
      sendJson(res, 200, {
        ok: true,
        pbId: TOURNAMENT_PB_ID,
        tournamentPbId: TOURNAMENT_PB_ID,
        rev: state.tournament.rev,
        revision: state.tournament.rev,
        updatedAt: now
      });
      return;
    }

    if (pathname === "/api/dgl/admin/entity-meta" && req.method === "POST") {
      const body = await readJsonBody(req);
      const now = Date.now();
      const ops = Array.isArray(body.entities) ? body.entities : [body];
      const outEntities = [];

      for (const op of ops) {
        const entityType = String(op.entityType || "flight");
        const entityId = String(op.entityId || "");
        const action = String(op.action || "patch");
        const listKey = entityType === "match" ? "matches" : "flights";
        const list = state.tournament[listKey] || [];
        const idx = list.findIndex((item) => item.id === entityId);

        if (action === "delete") {
          if (idx >= 0) list.splice(idx, 1);
          outEntities.push({ entityType, entityId, deleted: true, updatedAt: now });
          continue;
        }

        let target = idx >= 0 ? list[idx] : null;
        if (!target) {
          target =
            entityType === "match"
              ? { id: entityId, pbId: `pb_m_${entityId}`, holes: {}, rev: 0 }
              : { id: entityId, pbId: `pb_f_${entityId}`, players: [], scores: {}, rev: 0 };
          list.push(target);
        }

        if (op.meta && typeof op.meta === "object") {
          const safeMeta = { ...op.meta };
          delete safeMeta.scores;
          delete safeMeta.holes;
          Object.assign(target, safeMeta);
        }
        if (entityType === "flight" && op.playerPatches && typeof op.playerPatches === "object") {
          target.players = (target.players || []).map((p) =>
            op.playerPatches[p.id] ? { ...p, ...op.playerPatches[p.id] } : p
          );
        }
        if (entityType === "flight" && op.scorePlayerPatches && typeof op.scorePlayerPatches === "object") {
          target.scores = { ...(target.scores || {}) };
          for (const [pid, hMap] of Object.entries(op.scorePlayerPatches)) {
            if (hMap === null) delete target.scores[pid];
            else target.scores[pid] = { ...hMap };
          }
        }
        if (op.clearFinishedAt === true) {
          target.finishedAt = null;
        } else if (Object.prototype.hasOwnProperty.call(op, "nextFinishedAt")) {
          target.finishedAt = op.nextFinishedAt;
        }
        target.rev = (Number(target.rev) || 0) + 1;
        target.updatedAt = now;
        outEntities.push({
          entityType,
          entityId,
          deleted: false,
          pbId: target.pbId,
          rev: target.rev,
          updatedAt: now,
          entity: JSON.parse(JSON.stringify(target))
        });
      }

      state.tournament.rev += 1;
      state.tournament.revision = state.tournament.rev;
      state.tournament.updatedAt = now;
      sendJson(res, 200, {
        ok: true,
        pbId: TOURNAMENT_PB_ID,
        slug: SLUG,
        updatedAt: now,
        entities: outEntities
      });
      return;
    }

    if (pathname === "/api/dgl/admin/entity-pins" && req.method === "POST") {
      const now = Date.now();
      sendJson(res, 200, { ok: true, pbId: TOURNAMENT_PB_ID, slug: SLUG, updatedAt: now });
      return;
    }

    if (pathname === "/api/collections/audit_logs/records") {
      if (req.method === "GET") {
        const sorted = [...state.auditLogs].sort(
          (a, b) => (b.clientTimestamp || b.at || 0) - (a.clientTimestamp || a.at || 0)
        );
        sendJson(res, 200, {
          page: 1,
          perPage: 100,
          totalItems: sorted.length,
          totalPages: 1,
          items: sorted
        });
        return;
      }
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const rec = {
          id: `audit_${state.auditLogs.length + 1}`,
          collectionId: "audit_logs",
          collectionName: "audit_logs",
          created: new Date().toISOString(),
          updated: new Date().toISOString(),
          ...body,
          at: Number(body.at) || Date.now()
        };
        state.auditLogs.push(rec);
        state.requests.auditPosts.push(rec);
        sendJson(res, 200, rec);
        return;
      }
    }

    if (pathname.startsWith("/api/collections/presence/records")) {
      if (req.method === "GET") {
        sendJson(res, 200, {
          page: 1,
          perPage: 50,
          totalItems: state.presence.length,
          totalPages: 1,
          items: state.presence
        });
        return;
      }
      if (req.method === "POST" || req.method === "PATCH") {
        const body = await readJsonBody(req);
        const rec = {
          id: body.id || `pres_${Date.now()}`,
          collectionName: "presence",
          ...body,
          updated: new Date().toISOString()
        };
        state.presence.push(rec);
        sendJson(res, 200, rec);
        return;
      }
    }

    if (pathname === "/api/collections/private_pins/records" && req.method === "GET") {
      sendJson(res, 200, { page: 1, perPage: 10, totalItems: 0, totalPages: 1, items: [] });
      return;
    }

    if (pathname === "/api/realtime" && req.method === "GET") {
      state.requests.realtimeConnects++;
      if (state.sseMode === "error_503") {
        sendJson(res, 503, { code: 503, message: "SSE temporarily unavailable" });
        return;
      }

      const clientId = `e2e_sse_${state.requests.realtimeConnects}`;
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        ...corsHeaders
      });

      const entry = { clientId, res, subscriptions: [] };
      sseClients.add(entry);

      res.write(`id:${clientId}\nevent:PB_CONNECT\ndata:${JSON.stringify({ clientId })}\n\n`);

      req.on("close", () => {
        sseClients.delete(entry);
      });
      return;
    }

    if (pathname === "/api/realtime" && req.method === "POST") {
      const body = await readJsonBody(req);
      const clientId = String(body.clientId || "");
      const subs = Array.isArray(body.subscriptions) ? body.subscriptions : [];
      state.requests.realtimeSubscribes.push({ clientId, subscriptions: subs });
      for (const client of sseClients) {
        if (client.clientId === clientId) {
          client.subscriptions = subs;
        }
      }
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }

    sendJson(res, 404, { code: 404, message: `Unhandled mock route: ${req.method} ${pathname}` });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    getState: () => state,
    reset() {
      for (const client of sseClients) {
        try {
          client.res.end();
        } catch {}
      }
      sseClients.clear();
      state = {
        tournament: createInitialTournament(),
        auditLogs: [],
        presence: [],
        flightHoleMode: "ok",
        sseMode: "ok",
        requests: {
          flightHole: [],
          auditPosts: [],
          realtimeConnects: 0,
          realtimeSubscribes: [],
          leaderboardGets: 0,
          publicGets: 0
        }
      };
    },
    setScore(playerId, holeNum, strokes) {
      const flight = state.tournament.flights[0];
      const player = flight.players.find((p) => p.id === playerId);
      if (player) {
        if (!flight.scores) flight.scores = {};
        if (!flight.scores[playerId]) flight.scores[playerId] = {};
        flight.scores[playerId][String(holeNum)] = strokes;
        flight.updatedAt = Date.now();
        state.tournament.rev += 1;
        state.tournament.revision = state.tournament.rev;
        state.tournament.updatedAt = flight.updatedAt;
      }
      return flight;
    },
    pushSseFlightUpdate(flight) {
      const cleanFlight = sanitizePublicTournament({ flights: [flight] }).flights[0];
      const record = {
        id: FLIGHT_PB_ID,
        collectionId: "flights",
        collectionName: "flights",
        slug: SLUG,
        flight_id: flight.id,
        order: cleanFlight.order,
        day: cleanFlight.day || 1,
        flightNumber: cleanFlight.flightNumber,
        flightName: cleanFlight.flightName,
        teeTime: cleanFlight.teeTime,
        courseCombo: cleanFlight.courseCombo,
        startHole: cleanFlight.startHole,
        players: cleanFlight.players,
        scores: cleanFlight.scores,
        updatedAt: flight.updatedAt,
        rev: state.tournament.rev
      };
      for (const client of sseClients) {
        const flightTopic = client.subscriptions.find((t) => t.startsWith("flights"));
        if (!flightTopic) continue;
        try {
          client.res.write(
            `event:${flightTopic}\ndata:${JSON.stringify({ action: "update", record })}\n\n`
          );
        } catch {}
      }
    },
    dropAllSseConnections({ blockReconnect = false } = {}) {
      if (blockReconnect) {
        state.sseMode = "error_503";
      }
      for (const client of sseClients) {
        try {
          client.res.destroy();
        } catch {}
      }
      sseClients.clear();
    },
    async close() {
      for (const client of sseClients) {
        try {
          client.res.destroy();
        } catch {}
      }
      sseClients.clear();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

let mockBackend;

test.beforeAll(async () => {
  mockBackend = await createMockBackend();
});

test.afterAll(async () => {
  if (mockBackend) {
    await mockBackend.close();
  }
});

test.beforeEach(async ({ context }) => {
  mockBackend.reset();
  await context.setOffline(false);

  await context.route("**/firebase-config.js*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/javascript; charset=utf-8",
      headers: { "Cache-Control": "no-store" },
      body: [
        "window.FIREBASE_CONFIG = {};",
        `window.FIREBASE_TOURNAMENT_PATH = ${JSON.stringify("dragon_livescore_tournament")};`,
        `window.APP_CONFIG = { defaultEngine: "pocketbase", engine: "pocketbase", pocketbaseUrl: ${JSON.stringify(mockBackend.baseUrl)} };`
      ].join("\n")
    });
  });

  await context.route("http://127.0.0.1:4173/api/portal-index*", async (route) => {
    const state = mockBackend.getState();
    const item = buildPortalIndexItem(state.tournament);
    const body = {
      ok: true,
      source: "pocketbase",
      updatedAt: state.tournament.updatedAt,
      totalItems: 1,
      items: [item],
      tournaments: [item]
    };
    await route.fulfill({
      status: 200,
      contentType: "application/json; charset=utf-8",
      headers: {
        ETag: computeWeakEtag("edge-portal", body),
        "X-Source-Engine": "pocketbase",
        "X-Edge-Cache": "MISS"
      },
      body: JSON.stringify(body)
    });
  });

  await context.route("http://127.0.0.1:4173/api/leaderboard*", async (route) => {
    const state = mockBackend.getState();
    state.requests.leaderboardGets++;
    const reqUrl = new URL(route.request().url());
    const proj = reqUrl.searchParams.get("projection") || "full";
    const sanitized = sanitizePublicTournament(state.tournament);
    const etag = computeWeakEtag(`edge-${SLUG}`, {
      rev: state.tournament.rev,
      flights: sanitized.flights
    });
    const ifNoneMatch = route.request().headers()["if-none-match"] || "";
    if (ifNoneMatch && ifNoneMatch === etag) {
      await route.fulfill({
        status: 304,
        headers: {
          ETag: etag,
          "X-Tournament-Revision": String(state.tournament.rev),
          "X-Source-Engine": "pocketbase"
        }
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json; charset=utf-8",
      headers: {
        ETag: etag,
        "X-Tournament-Revision": String(state.tournament.rev),
        "X-Source-Engine": "pocketbase",
        "X-Edge-Cache": "MISS"
      },
      body: JSON.stringify({
        ok: true,
        slug: SLUG,
        sourceEngine: "pocketbase",
        revision: state.tournament.rev,
        etag,
        projection: proj,
        cachedAt: Date.now(),
        tournament: sanitized
      })
    });
  });

  await context.route("http://127.0.0.1:4173/api/scorecard*", async (route) => {
    const state = mockBackend.getState();
    const flight = sanitizePublicTournament(state.tournament).flights[0];
    await route.fulfill({
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({
        ok: true,
        slug: SLUG,
        sourceEngine: "pocketbase",
        entityType: "flight",
        entityId: flight.id,
        revision: state.tournament.rev,
        data: flight
      })
    });
  });

  // Chan 100% external hosts de E2E khong bao gio cham mang that
  await context.route("https://api.dragonlivescore.com/**", (route) => route.abort());
  await context.route("**/*.firebasedatabase.app/**", (route) => route.abort());
  await context.route("**/*.firebaseio.com/**", (route) => route.abort());
  await context.route("**/*.googleapis.com/**", (route) => route.abort());
  await context.route("**/*.gstatic.com/**", (route) => route.abort());
  await context.route("https://cdn.sheetjs.com/**", (route) => route.abort());
});

async function openCaddieWithPin(page, pin = FLIGHT_PIN) {
  await page.goto(`/${SLUG}`);
  await expect(page.locator("#view-leaderboard")).toBeVisible();
  await page.locator('#main-navbar button[onclick*="openPinModal(\'caddie\')"]').click();
  await expect(page.locator("#modal-pin")).toBeVisible();
  await page.locator("#pin-modal-input").fill(pin);
  await page.locator("#pin-modal-submit-btn").click();
  await expect(page.locator("#view-caddie")).toBeVisible();
  await expect(page.locator("#caddie-v2-keypad-dock")).toBeVisible();
}

async function openAdminWithPin(page, pin = ADMIN_PIN) {
  await page.goto(`/${SLUG}`);
  await expect(page.locator("#view-leaderboard")).toBeVisible();
  await page.locator('#main-navbar button[onclick*="openPinModal(\'admin\')"]').click();
  await expect(page.locator("#modal-pin")).toBeVisible();
  await page.locator("#pin-modal-input").fill(pin);
  await page.locator("#pin-modal-submit-btn").click();
  await expect(page.locator("#view-admin")).toBeVisible();
}

test.describe("Section 4.2 E2E Smoke Flows", () => {
  test("1. Portal privacy & direct link -> public click shows BTC notice without leaking slug; direct slug opens leaderboard", async ({ page }) => {
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto("/");
    const card = page.locator("#portal-public-list article").first();
    await expect(card).toBeVisible();
    await expect(card).toContainText("Dragon Cup E2E 2026");
    await expect(card).not.toContainText(`/${SLUG}`);

    // Khách công khai bấm vào giải ở Trang chủ -> hiện hộp thoại liên hệ BTC, không lộ link
    await card.click();
    await expect(page.locator("#modal-app-confirm")).toBeVisible();
    await expect(page.locator("#confirm-dialog-message")).toContainText("Ban Tổ Chức");
    await page.locator("#confirm-dialog-ok").click();
    await expect(page).toHaveURL(/\/$/);

    // Người có đường dẫn giải trực tiếp vẫn truy cập Leaderboard bình thường
    await page.goto(`/${SLUG}`);
    await expect(page.locator("#view-leaderboard")).toBeVisible();
    await expect(page.locator("#stroke-leaderboard-body")).toContainText("Nguyen Van An");
    await expect(page.locator("#stroke-leaderboard-body")).toContainText("Tran Binh Minh");
    expect(errors).toEqual([]);
  });

  test("2. Public polling (PocketBase): public view polls updates without opening SSE", async ({ page }) => {
    await page.goto(`/${SLUG}`);
    await expect(page.locator("#stroke-leaderboard-body")).toContainText("Nguyen Van An");
    expect(mockBackend.getState().requests.realtimeConnects).toBe(0);

    // Server cap nhat diem ho 3 cua Nguyen Van An = 3 (Birdie)
    mockBackend.setScore("f1_p1", 3, 3);
    await page.locator("#btn-manual-refresh").click();

    await expect.poll(() => mockBackend.getState().requests.leaderboardGets + mockBackend.getState().requests.publicGets).toBeGreaterThan(1);
    await expect(page.locator("#stroke-leaderboard-body")).toContainText("Nguyen Van An");
    await expect(page.locator("#leaderboard-freshness-text")).toBeVisible();
    // Verifying Thru advances from 2 -> 3 holes on the leaderboard row
    await expect(page.locator("#stroke-leaderboard-body")).toContainText("Thru 3");
    expect(mockBackend.getState().requests.realtimeConnects).toBe(0);
  });

  test("3. TV Mode -> SSE attach: entering TV mode attaches SSE and applies realtime push", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/${SLUG}`);
    await expect(page.locator("#view-leaderboard")).toBeVisible();

    await page.locator("#btn-tv-mode").click();
    await expect(page.locator("body")).toHaveClass(/tv-mode/);
    await expect(page.locator("#tv-footer")).toBeVisible();

    await expect.poll(() => mockBackend.getState().requests.realtimeConnects).toBeGreaterThanOrEqual(1);
    await expect
      .poll(() =>
        mockBackend
          .getState()
          .requests.realtimeSubscribes.some((sub) => sub.subscriptions.some((t) => t.startsWith("flights")))
      )
      .toBe(true);

    const updatedFlight = mockBackend.setScore("f1_p1", 3, 2);
    mockBackend.pushSseFlightUpdate(updatedFlight);

    await expect(page.locator("#tv-conn-text")).toContainText("Trực tiếp SSE");
    await expect(page.locator("#stroke-leaderboard-body")).toContainText("Thru 3");
  });

  test("4. SSE error -> polling fallback: TV mode automatically falls back to polling and updates when SSE fails", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/${SLUG}`);
    await page.locator("#btn-tv-mode").click();
    await expect(page.locator("body")).toHaveClass(/tv-mode/);
    await expect.poll(() => mockBackend.getState().requests.realtimeConnects).toBeGreaterThanOrEqual(1);
    await expect(page.locator("#tv-conn-text")).toContainText("Trực tiếp SSE");

    // Ngat SSE & chan reconnect -> app phai TU DONG chuyen ve polling (khong goi manualRefresh)
    const readsBefore =
      mockBackend.getState().requests.leaderboardGets + mockBackend.getState().requests.publicGets;
    mockBackend.dropAllSseConnections({ blockReconnect: true });
    mockBackend.setScore("f1_p1", 3, 4);

    // Cho onDisconnect tu dong chuyen transport va chu ky Eco TV Polling (5s) fetch ban moi
    await expect(page.locator("#tv-conn-text")).not.toContainText("Trực tiếp SSE", { timeout: 15_000 });
    await expect
      .poll(
        () => mockBackend.getState().requests.leaderboardGets + mockBackend.getState().requests.publicGets,
        { timeout: 15_000 }
      )
      .toBeGreaterThan(readsBefore);
    await expect(page.locator("#stroke-leaderboard-body")).toContainText("Thru 3", { timeout: 15_000 });
  });

  test("5. Caddie score online: tap keypad saves score via /api/dgl/flight-hole", async ({ page }) => {
    await openCaddieWithPin(page, FLIGHT_PIN);

    // Ho tiep theo chua nhap la ho 3 -> chon ro tung golfer va nhap so 4 & 5 tren ban phim v2
    await page.locator('[data-v2-player-row="f1_p1"]').click();
    await page.locator('#caddie-v2-keypad-dock button[data-action="keypad-digit"][data-value="4"]').click();
    await page.locator('[data-v2-player-row="f1_p2"]').click();
    await page.locator('#caddie-v2-keypad-dock button[data-action="keypad-digit"][data-value="5"]').click();

    await expect
      .poll(() => {
        const s = mockBackend.getState().tournament.flights[0].scores;
        return Boolean(s?.f1_p1?.["3"] === 4 && s?.f1_p2?.["3"] === 5);
      })
      .toBe(true);
    const hole3Writes = mockBackend
      .getState()
      .requests.flightHole.filter((w) => String(w.body.holeKey ?? w.body.holeNumber) === "3");
    expect(hole3Writes.length).toBeGreaterThanOrEqual(1);
    await expect(page.locator("#caddie-sync-text")).toHaveText("Đã lưu");
  });

  test("6. Caddie offline -> reload -> online -> sync: preserves queued scores across reload and flushes online", async ({
    page,
    context
  }) => {
    await page.goto(`/${SLUG}`);
    await expect(page.locator("#view-leaderboard")).toBeVisible();

    // Kich hoat Service Worker va reload online de SW cache app shell + Vite /assets/* truoc khi ngat mang
    await page.evaluate(async () => {
      if ("serviceWorker" in navigator) {
        await navigator.serviceWorker.ready;
      }
    });
    if (!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))) {
      await page.reload();
      await page.evaluate(async () => {
        if ("serviceWorker" in navigator) {
          await navigator.serviceWorker.ready;
        }
      });
    }

    // Vao man hinh Caddie khi dang controlled boi SW de chunk caddie-*.js duoc SW cache
    await openCaddieWithPin(page, FLIGHT_PIN);

    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));

    await page.locator('[data-v2-player-row="f1_p1"]').click();
    await page.locator('#caddie-v2-keypad-dock button[data-action="keypad-digit"][data-value="4"]').click();
    await page.locator('[data-v2-player-row="f1_p2"]').click();
    await page.locator('#caddie-v2-keypad-dock button[data-action="keypad-digit"][data-value="5"]').click();

    await expect
      .poll(async () =>
        page.evaluate((slug) => {
          const qRaw = localStorage.getItem(`dragon_ls_offline_queue_${slug}`);
          return qRaw ? JSON.parse(qRaw).length : 0;
        }, SLUG)
      )
      .toBeGreaterThan(0);

    // Reload trinh duyet ngay trong trang thai OFFLINE va xac nhan UI app boot tu SW cache
    await page.reload();
    await expect(page.locator("#view-leaderboard")).toBeVisible();
    await expect(page.locator("#stroke-leaderboard-body")).toContainText("Nguyen Van An");

    const persistedAfterReload = await page.evaluate((slug) => {
      const qRaw = localStorage.getItem(`dragon_ls_offline_queue_${slug}`);
      return qRaw ? JSON.parse(qRaw).length : 0;
    }, SLUG);
    expect(persistedAfterReload).toBeGreaterThan(0);

    // Khoi phuc mang tren CHINH trang vua reload (KHONG openCaddieWithPin / page.goto lai) -> tu dong flush queue
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));

    await expect.poll(() => mockBackend.getState().requests.flightHole.length).toBeGreaterThanOrEqual(1);
    const serverScores = mockBackend.getState().tournament.flights[0].scores;
    expect(serverScores.f1_p1["3"]).toBe(4);
    expect(serverScores.f1_p2["3"]).toBe(5);
    await expect
      .poll(() =>
        page.evaluate((slug) => {
          const raw = localStorage.getItem(`dragon_ls_offline_queue_${slug}`);
          return raw ? JSON.parse(raw).length : 0;
        }, SLUG)
      )
      .toBe(0);
  });

  test("7. Server reject -> review/retry: HTTP 409 enters dead-letter queue without infinite retry loop and allows review/recovery", async ({
    page,
    context
  }) => {
    await openCaddieWithPin(page, FLIGHT_PIN);

    // Xep hang thao tac offline truoc -> sau do mo mang va de Server tra 409 PERMISSION_DENIED
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await page.locator('[data-v2-player-row="f1_p1"]').click();
    await page.locator('#caddie-v2-keypad-dock button[data-action="keypad-digit"][data-value="4"]').click();
    await page.locator('[data-v2-player-row="f1_p2"]').click();
    await page.locator('#caddie-v2-keypad-dock button[data-action="keypad-digit"][data-value="5"]').click();
    await expect
      .poll(() =>
        page.evaluate((slug) => {
          const raw = localStorage.getItem(`dragon_ls_offline_queue_${slug}`);
          return raw ? JSON.parse(raw).length : 0;
        }, SLUG)
      )
      .toBeGreaterThan(0);

    mockBackend.getState().flightHoleMode = "reject_409";
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));

    await expect.poll(() => mockBackend.getState().requests.flightHole.length).toBeGreaterThanOrEqual(1);
    await expect(page.locator("#caddie-sync-text")).toContainText("Bị từ chối:");
    await expect(page.locator("#caddie-sync-pill")).toHaveAttribute("title", /từ chối/);

    const rejected = await page.evaluate((slug) => {
      const raw = localStorage.getItem(`dragon_ls_offline_rejected_${slug}`);
      return raw ? JSON.parse(raw) : [];
    }, SLUG);
    expect(rejected.length).toBeGreaterThanOrEqual(1);
    expect(rejected[0].retryable).toBe(false);
    expect(rejected[0].errorCode).toBeTruthy();

    // Kiem tra khong retry vo han sau 1.5 giay
    const countRightAfter = mockBackend.getState().requests.flightHole.length;
    await page.waitForTimeout(1500);
    expect(mockBackend.getState().requests.flightHole.length).toBe(countRightAfter);

    // Review & xac nhan phuc hoi khi server mo khoa tro lai -> chon ro golfer va nhap lai ho 3 qua ban phim UI thanh cong
    mockBackend.getState().flightHoleMode = "ok";
    await page.evaluate((slug) => {
      localStorage.removeItem(`dragon_ls_offline_rejected_${slug}`);
    }, SLUG);
    await page.locator('[data-v2-player-row="f1_p1"]').click();
    await page.locator('#caddie-v2-keypad-dock button[data-action="keypad-digit"][data-value="4"]').click();
    await page.locator('[data-v2-player-row="f1_p2"]').click();
    await page.locator('#caddie-v2-keypad-dock button[data-action="keypad-digit"][data-value="5"]').click();
    await expect
      .poll(() => {
        const scores = mockBackend.getState().tournament.flights[0].scores;
        return Boolean(scores?.f1_p1?.["3"] === 4 && scores?.f1_p2?.["3"] === 5);
      })
      .toBe(true);
    const remainingQueue = await page.evaluate((slug) => {
      const raw = localStorage.getItem(`dragon_ls_offline_queue_${slug}`);
      return raw ? JSON.parse(raw).length : 0;
    }, SLUG);
    expect(remainingQueue).toBe(0);
  });

  test("8. Admin edit score -> audit: bulk score edit writes audit reason visible in Audit modal", async ({ page }) => {
    await openAdminWithPin(page, ADMIN_PIN);

    await page.locator("#btn-admin-score-entry").click();
    await expect(page.locator("#view-admin-score-entry")).toBeVisible();

    const firstCell = page.locator('#se-grid [data-se-cell][data-p="0"][data-i="0"]');
    await firstCell.click();
    await firstCell.press("3");

    // Bam Luu nhom lan dau khi sua diem da luu -> bat buoc hien o nhap ly do (#se-reason)
    await page.locator('#se-footer button:has-text("Lưu nhóm")').click();
    await expect(page.locator("#se-reason")).toBeVisible();
    await page.locator("#se-reason").fill("Doi chieu phieu giay E2E");
    await page.locator('#se-footer button:has-text("Lưu nhóm")').click();

    const confirmBtn = page.locator("#confirm-dialog-ok");
    if (await confirmBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
      await confirmBtn.click();
    }

    await expect.poll(() => mockBackend.getState().requests.auditPosts.length).toBeGreaterThanOrEqual(1);
    expect(mockBackend.getState().tournament.flights[0].scores.f1_p1["1"]).toBe(3);

    await page.locator('#view-admin-score-entry button:has-text("Quản trị")').click();
    await expect(page.locator("#view-admin")).toBeVisible();

    await page.locator("#btn-admin-audit-log").click();
    await expect(page.locator("#modal-audit-log")).toBeVisible();
    await expect(page.locator("#modal-audit-body")).toContainText("Doi chieu phieu giay E2E");
  });

  test("9. Export official snapshot: preview and CSV fallback contain golfers/scores and never leak PINs", async ({
    page
  }) => {
    await openAdminWithPin(page, ADMIN_PIN);

    // Gan truc tiep adminPin & flight.pin vao state client de chung minh Export tu dong loc sach PIN
    await page.evaluate(
      ({ adminPin, flightPin }) => {
        if (window.App?.state?.tournament?.settings) {
          window.App.state.tournament.settings.adminPin = adminPin;
        }
        if (window.App?.state?.tournament?.flights?.[0]) {
          window.App.state.tournament.flights[0].pin = flightPin;
        }
      },
      { adminPin: ADMIN_PIN, flightPin: FLIGHT_PIN }
    );

    await page.locator("#btn-admin-official-export").click();
    await expect(page.locator("#modal-official-export")).toBeVisible();
    const previewStage = page.locator("#official-export-preview-stage");
    await expect(previewStage).toBeVisible();
    await expect(previewStage).toContainText("Nguyen Van An");
    await expect(page.locator("#modal-official-export-body")).toContainText("Checksum");

    const modalText = await page.locator("#modal-official-export-body").innerText();
    expect(modalText).not.toContain(FLIGHT_PIN);
    expect(modalText).not.toContain(ADMIN_PIN);

    const downloadPromise = page.waitForEvent("download");
    await page.locator('#modal-official-export-body button:has-text("Xuất CSV dự phòng")').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.csv$/i);

    const downloadedPath = await download.path();
    expect(downloadedPath).toBeTruthy();
    const csvContent = fs.readFileSync(downloadedPath, "utf8");
    expect(csvContent).toContain("Nguyen Van An");
    expect(csvContent).not.toContain(FLIGHT_PIN);
    expect(csvContent).not.toContain(ADMIN_PIN);
  });

  test("10. Service Worker update preserves draft: applying SW update flushes pending caddie draft before SKIP_WAITING", async ({
    page
  }) => {
    let writeCountAtSkipWaiting = -1;
    await page.exposeFunction("__e2eRecordSkipWaiting", () => {
      writeCountAtSkipWaiting = mockBackend.getState().requests.flightHole.length;
    });

    await openCaddieWithPin(page, FLIGHT_PIN);

    // Nhap diem bang ban phim UI that (tao pending draft truoc khi het 850ms) va bat SW update banner
    await page.locator('#caddie-v2-keypad-dock button[data-action="keypad-digit"][data-value="4"]').click();
    await page.evaluate(() => {
      window.__e2eSwMessages = [];
      const fakeWorker = {
        state: "installed",
        postMessage(msg) {
          window.__e2eSwMessages.push(msg);
          if (msg && msg.type === "SKIP_WAITING") {
            window.__e2eRecordSkipWaiting();
          }
        }
      };
      window.App._promptServiceWorkerUpdate(fakeWorker);
    });

    await expect(page.locator("#sw-update-banner")).toBeVisible();
    await page.locator("#btn-sw-apply-update").click();

    await expect
      .poll(() => page.evaluate(() => window.__e2eSwMessages || []))
      .toContainEqual({ type: "SKIP_WAITING" });
    // Chung minh flight-hole da gui XONG len Server TRUOC khi SKIP_WAITING duoc goi
    expect(writeCountAtSkipWaiting).toBeGreaterThanOrEqual(1);
    expect(mockBackend.getState().tournament.flights[0].scores.f1_p1["3"]).toBe(4);
  });
});
