/**
 * Tổ hợp các module đồng bộ dữ liệu (PocketBase CHÍNH ⇄ Firebase RTDB DỰ PHÒNG):
 * - `sync-lifecycle.js`  : Kết nối giải, vòng đời ẩn tab/idle, failover 2 chiều & đổi DB nóng
 * - `sync-pocketbase.js` : PocketBase VPS (SSE hẹp Caddie/Admin + Edge Cache khán giả)
 * - `sync-rtdb.js`       : RTDB REST 0-WebSocket, Caddie nhánh hẹp, Control & Presence
 * - `sync-edge.js`       : Cloudflare Pages Edge Cache Leaderboard (`/api/leaderboard`)
 */

import { syncLifecycleMixin } from "./sync-lifecycle.js";
import { syncRtdbMixin } from "./sync-rtdb.js";
import { syncEdgeMixin } from "./sync-edge.js";
import { syncPocketbaseMixin } from "./sync-pocketbase.js";
import { rtdbRestMixin } from "./rtdb-rest.js";

export const syncMixin = {
  ...rtdbRestMixin,
  ...syncLifecycleMixin,
  ...syncRtdbMixin,
  ...syncEdgeMixin,
  ...syncPocketbaseMixin
};
