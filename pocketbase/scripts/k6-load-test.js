/**
 * ============================================================================
 * k6 Load Test — Dragon Golf Links (PocketBase VPS + Cloudflare Edge Cache)
 * ============================================================================
 * Mô phỏng 2 nhóm tải thực tế trong ngày thi đấu:
 *   1. `spectators_edge` : 300 khán giả đọc `/api/leaderboard?engine=pocketbase`
 *                          qua Cloudflare Edge Cache mỗi ~15 giây (0 SSE).
 *   2. `caddies_write`   : 40 Caddie đăng nhập PIN và ghi điểm liên tục vào
 *                          `POST /api/dgl/flight-hole` trên PocketBase VPS.
 *
 * Cài k6 trên Windows (PowerShell):
 *   winget install k6 --source winget
 *
 * Chạy thử nhanh 2 phút (chỉ dùng trên GIẢI TEST, không chạy lên giải thật!):
 *   k6 run -e SLUG=giai-test -e CADDIE_PINS="FL01:fl_01:p1,FL02:fl_02:p2" -e DURATION=2m pocketbase/scripts/k6-load-test.js
 *
 * Chạy full 15 phút (300 khán giả + 40 caddie):
 *   k6 run -e SLUG=giai-test -e CADDIE_PINS="FL01:fl_01:p1,..." -e SPECTATORS=300 -e CADDIES=40 -e DURATION=15m pocketbase/scripts/k6-load-test.js
 */

import http from "k6/http";
import { check, sleep } from "k6";
import { Rate, Trend } from "k6/metrics";

const SITE_URL = (__ENV.SITE_URL || "https://dragonlivescore.pages.dev").replace(/\/+$/, "");
const PB_URL = (__ENV.PB_URL || "https://api.dragonlivescore.com").replace(/\/+$/, "");
const SLUG = __ENV.SLUG || "giai-test";
const DURATION = __ENV.DURATION || "5m";
const SPECTATORS = parseInt(__ENV.SPECTATORS || "300", 10);
const CADDIES = parseInt(__ENV.CADDIES || "40", 10);

// Format: "PIN1:fl_01:p1,PIN2:fl_02:p2" (mỗi mục = PIN:flightId:playerId)
const RAW_PINS = (__ENV.CADDIE_PINS || "").trim();

const edgeLatency = new Trend("dgl_edge_leaderboard_ms", true);
const writeLatency = new Trend("dgl_pb_flight_hole_ms", true);
const writeFailRate = new Rate("dgl_write_failed");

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
  scenarios: Object.assign(
    {
      spectators_edge: {
        executor: "constant-vus",
        exec: "spectatorFlow",
        vus: SPECTATORS,
        duration: DURATION
      }
    },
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
    http_req_failed: ["rate<0.01"],
    dgl_edge_leaderboard_ms: ["p(95)<500"],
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

  return { sessions };
}

export function spectatorFlow() {
  const url = `${SITE_URL}/api/leaderboard?slug=${encodeURIComponent(SLUG)}&engine=pocketbase`;
  const res = http.get(url, { headers: { Accept: "application/json" } });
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

export function caddieWriteFlow(data) {
  const sessions = (data && data.sessions) || [];
  if (sessions.length === 0) {
    sleep(5);
    return;
  }

  const sess = sessions[(__VU - 1) % sessions.length];
  const hole = String(((__ITER % 18) + 1));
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
      }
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
