/**
 * Facade vòng đời kết nối giải đấu, tối ưu polling, tự failover & chuyển đổi nóng PocketBase <-> RTDB.
 * Tách theo miền nghiệp vụ trong `js/services/data/sync/`:
 * - `connection.js`    : Kết nối giải, metadata engine, clientContext & ngắt kết nối
 * - `polling.js`       : Vòng đời ẩn tab, online/offline, Eco Polling & manualRefresh
 * - `failover.js`      : Auto-failover 2 chiều PocketBase (chính) <-> RTDB (dự phòng)
 * - `engine-switch.js` : Đối chiếu 2 DB, chép dự phòng, chuyển đổi nóng & rollback
 */

import { syncConnectionMixin } from "./sync/connection.js";
import { syncPollingMixin } from "./sync/polling.js";
import { syncFailoverMixin } from "./sync/failover.js";
import { syncEngineSwitchMixin } from "./sync/engine-switch.js";

export const syncLifecycleMixin = {
  ...syncConnectionMixin,
  ...syncPollingMixin,
  ...syncFailoverMixin,
  ...syncEngineSwitchMixin
};
