/**
 * Tổ hợp các module đồng bộ dữ liệu:
 * - `sync-lifecycle.js` : Kết nối giải, vòng đời ẩn tab/idle, failover & đổi DB nóng
 * - `sync-rtdb.js`      : RTDB REST 0-WebSocket, Caddie nhánh hẹp, Control & Presence
 * - `sync-firestore.js` : Cloudflare Edge Cache, Firestore Delta Sync & Realtime
 */

import { syncLifecycleMixin } from "./sync-lifecycle.js";
import { syncRtdbMixin } from "./sync-rtdb.js";
import { syncFirestoreMixin } from "./sync-firestore.js";
import { syncPocketbaseMixin } from "./sync-pocketbase.js";
import { rtdbRestMixin } from "./rtdb-rest.js";

export const syncMixin = {
  ...rtdbRestMixin,
  ...syncLifecycleMixin,
  ...syncRtdbMixin,
  ...syncFirestoreMixin,
  ...syncPocketbaseMixin
};
