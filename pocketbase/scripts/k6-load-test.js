/**
 * ============================================================================
 * k6 Load Test — Dragon Golf Links (PocketBase VPS + Cloudflare Edge Cache)
 * ============================================================================
 * Mô phỏng 3 nhóm tải thực tế trong ngày thi đấu (hỗ trợ profile `smoke`, `300_40`, `1000_100`
 * và payload test `144` / `500` / `1000` golfer):
 *   1. `spectators_edge`   : 300–1000 khán giả đọc `/api/leaderboard?engine=pocketbase`
 *                            qua Cloudflare Edge Cache mỗi ~15 giây (0 SSE).
 *   2. `caddies_write`     : 40–100 Caddie đăng nhập PIN và ghi điểm liên tục vào
 *                            `POST /api/dgl/flight-hole` trên PocketBase VPS.
 *   3. `tv_sse_reconnect`  : Màn hình TV đọc projection `tv` + kiểm tra `/api/realtime` SSE
 *                            reconnect không tạo kết nối trùng và độ trễ stale <= 60s.
 *
 * Cài k6 trên Windows (PowerShell):
 *   winget install k6 --source winget
 *
 * Chạy profile chuẩn 300 khán giả + 40 caddie (chỉ dùng trên GIẢI TEST!):
 *   k6 run -e PROFILE=300_40 -e PAYLOAD_SIZE=500 -e SLUG=giai-test -e CADDIE_PINS="FL01:fl_01:p1,FL02:fl_02:p2" pocketbase/scripts/k6-load-test.js
 *
 * Chạy stress profile 1000 khán giả + 100 caddie:
 *   k6 run -e PROFILE=1000_100 -e PAYLOAD_SIZE=1000 -e SLUG=giai-test -e CADDIE_PINS="FL01:fl_01:p1,..." pocketbase/scripts/k6-load-test.js
 */

import http from "k6/http";
import { check, sleep } from "k6";
import { Rate, Trend } from "k6/metrics";

export const LOAD_PROFILES = {
  smoke: { spectators: 10, caddies: 2, tvVus: 2, duration: "30s" },
  "300_40": { spectators: 300, caddies: 40, tvVus: 10, duration: "5m" },
  "1000_100": { spectators: 1000, caddies: 100, tvVus: 25, duration: "10m" }
};

const PROFILE_NAME = LOAD_PROFILES[__ENV.PROFILE] ? __ENV.PROFILE : "300_40";
const PROFILE_CFG = LOAD_PROFILES[PROFILE_NAME];
const PAYLOAD_SIZE = ["144", "500", "1000"].includes(String(__ENV.PAYLOAD_SIZE || ""))
  ? String(__ENV.PAYLOAD_SIZE)
  : "144";

const SITE_URL = (__ENV.SITE_URL || "https://dragonlivescore.pages.dev").replace(/\/+$/, "");
const PB_URL = (__ENV.PB_URL || "https://api.dragonlivescore.com").replace(/\/+$/, "");
const SLUG = __ENV.SLUG || "giai-test";
const DURATION = __ENV.DURATION || PROFILE_CFG.duration;
const SPECTATORS = parseInt(__ENV.SPECTATORS || String(PROFILE_CFG.spectators), 10);
const CADDIES = parseInt(__ENV.CADDIES || String(PROFILE_CFG.caddies), 10);
const TV_VUS = parseInt(__ENV.TV_VUS || String(PROFILE_CFG.tvVus), 10);

// Format: "PIN1:fl_01:p1,PIN2:fl_02:p2" (mỗi mục = PIN:flightId:playerId)
const RAW_PINS = (__ENV.CADDIE_PINS || "").trim();

const edgeLatency = new Trend("dgl_edge_leaderboard_ms", true);
const writeLatency = new Trend("dgl_pb_flight_hole_ms", true);
const writeFailRate = new Rate("dgl_write_failed");
const tvStaleOver60Rate = new Rate("dgl_tv_stale_over_60s");
const tvSseConnectFailRate = new Rate("dgl_tv_sse_failed");

function parseCaddieSpecs(raw) {
  if (!raw) return [];
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const [pin, flightId, playerId] = item.split(":").map((s) => (s || "").trim());
      return { pin, flightId: flightId || "fl_01", playerId: playerId || "p1" };
    })
    .filter((x) => x.pin);
}

const HAS_CADDIE_PINS = parseCaddieSpecs(RAW_PINS).length > 0;

export const options = {
  tags: {
    profile: PROFILE_NAME,
    payload_size: PAYLOAD_SIZE
  },
  scenarios: Object.assign(
    {
      spectators_edge: {
        executor: "constant-vus",
        exec: "spectatorFlow",
        vus: SPECTATORS,
        duration: DURATION
      }
    },
    TV_VUS > 0
      ? {
          tv_sse_reconnect: {
            executor: "constant-vus",
            exec: "tvSseReconnectFlow",
            vus: TV_VUS,
            duration: DURATION
          }
        }
      : {},
    HAS_CADDIE_PINS
      ? {
          caddies_write: {
            executor: "constant-vus",
            exec: "caddieWriteFlow",
            vus: CADDIES,
            duration: DURATION
          }
        }
      : {}
  ),
  thresholds: {
    'http_req_failed{sse_probe!="1"}': ["rate<0.01"],
    dgl_edge_leaderboard_ms: ["p(95)<500"],
    ...(TV_VUS > 0
      ? {
          dgl_tv_stale_over_60s: ["rate<0.01"],
          dgl_tv_sse_failed: ["rate<0.05"]
        }
      : {}),
    ...(HAS_CADDIE_PINS
      ? {
          dgl_pb_flight_hole_ms: ["p(95)<800"],
          dgl_write_failed: ["rate<0.01"]
        }
      : {})
  }
};

export function setup() {
  const specs = parseCaddieSpecs(RAW_PINS);
  const sessions = [];

  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const res = http.post(
      `${PB_URL}/api/dgl/pin-login`,
      JSON.stringify({ slug: SLUG, pin: spec.pin, targetRole: "caddie" }),
      { headers: { "Content-Type": "application/json" } }
    );
    if (res.status === 200) {
      const body = res.json();
      if (body && body.token) {
        sessions.push({
          token: body.token,
          flightId: spec.flightId,
          playerId: spec.playerId
        });
      }
    }
  }

  if (HAS_CADDIE_PINS && sessions.length === 0) {
    throw new Error(`k6 setup aborted: failed to authenticate any CADDIE_PINS (${specs.length} spec(s)) against ${PB_URL}`);
  }

  return { sessions };
}

export function spectatorFlow() {
  const url = `${SITE_URL}/api/leaderboard?slug=${encodeURIComponent(SLUG)}&engine=pocketbase`;
  const res = http.get(url, {
    headers: { Accept: "application/json" },
    tags: { profile: PROFILE_NAME, payload_size: PAYLOAD_SIZE }
  });
  edgeLatency.add(res.timings.duration);

  check(res, {
    "edge status 200": (r) => r.status === 200,
    "edge json ok": (r) => {
      try {
        return r.json("ok") === true;
      } catch (_) {
        return false;
      }
    }
  });

  // Đúng nhịp Eco Polling 15s ± jitter nhỏ
  sleep(13 + Math.random() * 4);
}

export function tvSseReconnectFlow() {
  const tvUrl = `${SITE_URL}/api/leaderboard?slug=${encodeURIComponent(SLUG)}&engine=pocketbase&projection=tv`;
  const res = http.get(tvUrl, {
    headers: { Accept: "application/json" },
    tags: { profile: PROFILE_NAME, payload_size: PAYLOAD_SIZE }
  });
  edgeLatency.add(res.timings.duration);

  let isStale = true;
  check(res, {
    "tv edge status 200": (r) => r.status === 200,
    "tv projection ok": (r) => {
      try {
        const rawCachedAt = Number(r.json("cachedAt"));
        if (!Number.isFinite(rawCachedAt) || rawCachedAt <= 0) {
          isStale = true;
          return false;
        }
        isStale = Date.now() - rawCachedAt > 60_000;
        return r.json("ok") === true && !isStale;
      } catch (_) {
        isStale = true;
        return false;
      }
    }
  });
  tvStaleOver60Rate.add(isStale);

  // Kiểm tra endpoint SSE handshake (/api/realtime) + đăng ký subscription không trùng lặp
  // Lưu ý: stream SSE giữ kết nối mở quá timeout "2s" nên k6 có thể trả error_code 1050 kèm dữ liệu PB_CONNECT
  const sseRes = http.get(`${PB_URL}/api/realtime`, {
    timeout: "2s",
    headers: { Accept: "text/event-stream" },
    tags: { profile: PROFILE_NAME, payload_size: PAYLOAD_SIZE, sse_probe: "1" }
  });
  const sseBody = String(sseRes.body || "");
  const clientMatch = sseBody.match(/"clientId"\s*:\s*"([^"]+)"/);
  const hasConnectPayload = sseBody.includes("PB_CONNECT") && Boolean(clientMatch?.[1]);
  const isStreamTimeoutWithData = sseRes.error_code === 1050 && sseBody.length > 0;
  let sseHealthy = sseRes.status === 200 || isStreamTimeoutWithData || hasConnectPayload;

  if (clientMatch?.[1]) {
    const subRes = http.post(
      `${PB_URL}/api/realtime`,
      JSON.stringify({
        clientId: clientMatch[1],
        subscriptions: ["flights/*"]
      }),
      {
        headers: { "Content-Type": "application/json" },
        tags: { profile: PROFILE_NAME, payload_size: PAYLOAD_SIZE }
      }
    );
    if (subRes.status !== 204 && subRes.status !== 200) {
      sseHealthy = false;
    }
  }
  tvSseConnectFailRate.add(!sseHealthy);

  sleep(20 + Math.random() * 5);
}

export function caddieWriteFlow(data) {
  const sessions = (data && data.sessions) || [];
  if (sessions.length === 0) {
    sleep(5);
    return;
  }

  const sess = sessions[(__VU - 1) % sessions.length];
  const hole = String((__ITER % 18) + 1);
  const strokes = 3 + ((__VU + __ITER) % 4); // 3..6 gậy hợp lệ
  const opId = `k6_${__VU}_${__ITER}_${Date.now()}`;

  const res = http.post(
    `${PB_URL}/api/dgl/flight-hole`,
    JSON.stringify({
      slug: SLUG,
      flightId: sess.flightId,
      holeKey: hole,
      playerStrokeMap: { [sess.playerId]: strokes },
      opId
    }),
    {
      headers: {
        "Content-Type": "application/json",
        Authorization: sess.token
      },
      tags: { profile: PROFILE_NAME, payload_size: PAYLOAD_SIZE }
    }
  );

  writeLatency.add(res.timings.duration);
  const ok = check(res, {
    "pb write status 200": (r) => r.status === 200,
    "pb write ok": (r) => {
      try {
        return r.json("ok") === true;
      } catch (_) {
        return false;
      }
    }
  });
  writeFailRate.add(!ok);

  // Mỗi caddie nhập 1 hố mỗi ~10–14s (cao hơn thực tế để ép tải)
  sleep(10 + Math.random() * 4);
}
