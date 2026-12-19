# Kế hoạch tối ưu hiệu năng và cải tiến tính năng

> **Mục đích:** Tài liệu giao việc sau đợt cải tiến tốc độ hiển thị Leaderboard bằng PocketBase/Cloudflare Edge/Polling/SSE.
>
> **Phạm vi:** Hiệu năng, độ tin cậy đồng bộ, vận hành, UX và kiểm thử. Không bao gồm đánh giá bảo mật.
>
> **Nguyên tắc sản phẩm:** Caddie phải thao tác nhanh và ít quyết định nhất có thể. Không thêm chức năng ghi chú tại hố, không thêm form nhập liệu phụ trong luồng ghi điểm.

---

## 1. Trạng thái hiện tại sau đợt cải tiến Leaderboard

Các hạng mục dưới đây được xem là **đã triển khai**, không lặp lại như công việc mới:

### 1.1. PocketBase public viewer

Các file liên quan:

- `js/services/data/constants.js`
- `js/services/data/sync/polling.js`
- `js/services/data/sync-pocketbase.js`
- `js/services/data/sync-edge.js`
- `public/_worker.js`
- `js/app/tv-mode.js`
- `js/services/ops-monitor.js`
- `js/ui/admin/tools-view.js`

Đã có:

- PocketBase public polling nhanh hơn RTDB:
  - active: `8s`;
  - semi-idle: `20s`;
  - deep-idle: `30s`, vẫn duy trì polling nền;
  - TV fallback: `5s`.
- RTDB fallback vẫn giữ nhịp tiết kiệm quota cũ:
  - active: `30s`;
  - semi-idle: `75s`;
  - deep-idle: dừng polling thường;
  - TV: `20s`.
- Khi quay lại tab Leaderboard trên PocketBase, ngưỡng fetch lại giảm còn `3s`.
- `fetchPocketBaseOnce()` hỗ trợ `skipEdge` để tránh đọc Edge lặp lại khi đang chuẩn bị gắn SSE.
- Khi PocketBase TV SSE đang hoạt động, eco polling được tắt để tránh request dư.
- Khi SSE lỗi, hệ thống tự quay lại Edge/REST polling.
- Khi thoát TV Mode, hệ thống unsubscribe SSE và trở lại Edge/REST.

### 1.2. Cloudflare Edge Cache

Trong `public/_worker.js`:

- PocketBase:
  - `s-maxage=4`;
  - `stale-while-revalidate=5`;
  - browser `max-age=0`.
- RTDB:
  - `s-maxage=15`;
  - `stale-while-revalidate=30`;
  - browser `max-age=5`.
- Portal PocketBase index dùng cache ngắn hơn Portal RTDB.
- Manual refresh PocketBase truyền `fresh=1` để:
  - bỏ qua cache cũ khi đọc;
  - lấy dữ liệu mới từ upstream;
  - cập nhật lại cache dùng chung;
  - trả `X-Edge-Cache: BYPASS` cho request hiện tại.
- RTDB không bypass bằng `fresh=1` để tránh tăng quota Firebase Spark.

### 1.3. TV Mode realtime

PocketBase TV Mode hiện ưu tiên `tv_sse` cho:

- Stroke Play public;
- Match Play public khi các ngày sau đã được phép công khai.

Match Play đang ẩn Day 2/3 vẫn phải dùng Edge/REST polling để không làm lộ dữ liệu chưa công khai qua luồng realtime.

### 1.4. Test đã bổ sung

File:

- `tests/leaderboard-realtime-hybrid.test.js`

Cần giữ và mở rộng các test cho:

- khoảng polling PocketBase/RTDB;
- TV SSE attach/detach;
- fallback về polling khi SSE lỗi;
- Match Play ẩn Day 2/3 không được attach SSE;
- manual refresh không gọi Edge cũ khi TV SSE đang hoạt động.

---

## 2. Điều chỉnh roadmap: những việc không làm lại

Không giao lại các công việc sau như một hạng mục mới:

1. Giảm TTL Edge cho PocketBase.
2. Thêm `fresh=1` cho manual refresh PocketBase.
3. Tăng tốc eco polling PocketBase.
4. Giảm thời gian resume khi quay lại tab.
5. Bật SSE cho TV Mode PocketBase.
6. Fallback SSE → Edge/REST polling.
7. Giữ RTDB polling thận trọng để bảo vệ quota.

Các hạng mục trên chỉ cần **kiểm thử hồi quy, đo metrics và sửa lỗi nếu phát hiện**, không triển khai lại theo cách khác.

---

## 3. Roadmap mới theo thứ tự ưu tiên

## P0 — Độ tin cậy dữ liệu offline

### P0.1. Sửa eviction snapshot khi localStorage đầy

File:

- `js/services/data/offline-queue.js`

Khu vực cần xem:

- `_evictStaleLocalStorage()`;
- đoạn xử lý các key bắt đầu bằng `dragon_ls_snapshots_`.

Hiện trạng cần sửa:

```js
if (Array.isArray(parsed) && parsed.length > 2) {
  localStorage.setItem(k, JSON.stringify(parsed.slice(0, 2)));
} else {
  localStorage.removeItem(k);
}
```

Với 1 hoặc 2 snapshot hợp lệ, code đang xóa cả key. Điều này làm mất khả năng phục hồi local dù vẫn còn snapshot dùng được.

Yêu cầu triển khai:

1. Giữ lại snapshot mới nhất nếu parse thành công.
2. Khi có nhiều snapshot, xóa snapshot cũ nhất trước.
3. Ưu tiên dọn theo TTL/LRU.
4. Không xóa cache của tournament hiện tại.
5. Không xóa offline queue khi chỉ đang dọn snapshot.
6. Nếu không thể parse một key hỏng, chỉ xóa key hỏng đó.
7. Ghi log lý do eviction để Ops Monitor biết đây là dọn quota.

Pseudo-code đề xuất:

```js
function evictSnapshotsSafely(parsed, maxSnapshots = 2) {
  if (!Array.isArray(parsed)) return [];
  if (parsed.length <= maxSnapshots) return parsed;

  return parsed
    .slice()
    .sort((a, b) => Number(b?.updatedAt || b?.savedAt || 0) - Number(a?.updatedAt || a?.savedAt || 0))
    .slice(0, maxSnapshots);
}
```

Test bắt buộc:

- 0 snapshot;
- 1 snapshot: không được xóa;
- 2 snapshot: không được xóa;
- 3 snapshot: giữ 2 snapshot mới nhất;
- JSON hỏng: chỉ xóa key hỏng;
- quota failure khi đang ghi queue;
- active tournament cache không bị dọn.

### P0.2. Đảm bảo offline queue tiếp tục flush sau giới hạn an toàn

File:

- `js/services/data/offline-queue.js`

Khu vực cần xem:

- hàm flush queue;
- biến giới hạn `safetyIterations`;
- `_scheduleOfflineQueueFlush()`;
- các nhánh transient error và rejected mutation.

Vấn đề cần xử lý:

- Queue có thể còn item sau khi chạm giới hạn 200 vòng.
- Sau đó phải có lịch flush tiếp theo, không được phụ thuộc vào một event mới.

Yêu cầu:

1. Nếu queue còn item sau giới hạn vòng lặp, schedule lần tiếp theo.
2. Ghi rõ lý do kết thúc là `limit_reached`.
3. Không tạo nhiều timer flush trùng nhau.
4. Dùng exponential backoff có cap và jitter.
5. Mutation bị server reject vĩnh viễn phải chuyển sang rejected/dead-letter history, không retry vô hạn.
6. Hiển thị `oldestQueuedAt`, `retryCount`, `nextRetryAt` trong telemetry.

Pseudo-code:

```js
if (queueStillHasItems && !flushStoppedByPermanentReject) {
  this._scheduleOfflineQueueFlush({
    reason: "limit_reached",
    delayMs: computeRetryDelay(queue)
  });
}
```

Backoff đề xuất:

```text
attempt 0: 1s
attempt 1: 2s
attempt 2: 4s
attempt 3: 8s
...
max: 60s
jitter: ±20%
```

Test bắt buộc:

- queue trên 200 operations;
- queue còn item sau vòng 200;
- item phát sinh trong lúc flush đang await;
- transient error nhiều lần;
- permanent reject;
- reload trình duyệt rồi tiếp tục flush;
- hai tab cùng yêu cầu flush nhưng chỉ có một single-flight.

### P0.3. Caddie sync status tối giản

Files:

- `js/ui/caddie/status.js`
- `js/app/caddie-actions.js`
- `js/services/data/offline-queue.js`

Mục tiêu UX:

- Caddie chỉ cần biết điểm đã được lưu hay chưa.
- Không thêm ghi chú tại hố.
- Không thêm form hay thao tác phụ trong scorecard.

Trạng thái tối thiểu cần hiển thị:

```text
Đã lưu
Đang gửi...
Chờ gửi: 2
Mất mạng
Bị từ chối: 1
```

Yêu cầu:

1. Sticky status bar nhỏ, không che keypad/scorecard.
2. Dùng text và `aria-live`, không chỉ dùng màu/icon.
3. Hiển thị số hố đang chờ gửi.
4. Khi bị từ chối, hiển thị lý do ngắn và nút `Thử lại`.
5. Nút `Thử lại` chỉ xuất hiện khi mutation có thể retry.
6. Có nút mở lại đúng flight/hole bị lỗi.
7. Không hiển thị trường “ghi chú tại hố”.
8. Không yêu cầu Caddie xác nhận nhiều lần cho một lần nhập điểm thành công.
9. Không làm thay đổi luồng nhập điểm hiện tại: chọn golfer → nhập điểm → lưu → sang hố tiếp.

Test UI cần có:

- online → saving → saved;
- offline → queued;
- queued → synced;
- server reject → rejected;
- retry sau khi server mở khóa;
- reload khi còn queue;
- status screen reader bằng `aria-live`.

---

## P1 — Kiểm chứng và làm chắc cải tiến Realtime mới

### P1.1. Kiểm thử PocketBase TV SSE thực tế

Files:

- `js/services/data/sync-pocketbase.js`
- `js/services/pocketbase-adapter.js`
- `js/app/tv-mode.js`
- `tests/leaderboard-realtime-hybrid.test.js`

Cần kiểm tra:

1. SSE attach chỉ xảy ra khi `tvMode === true`.
2. Public viewer không vào nhánh admin SSE.
3. Khi TV Mode tắt, tất cả subscription được unsubscribe.
4. Khi route đổi slug, subscription cũ không được cập nhật vào giải mới.
5. Khi SSE disconnect, hệ thống chuyển về polling.
6. Khi SSE reconnect, không tạo subscription trùng.
7. Khi event đến trễ sau unsubscribe, event bị bỏ qua.
8. Match Play ẩn Day 2/3 không bao giờ attach public match SSE.
9. Khi SSE đang hoạt động, manual refresh không gọi Edge cũ.
10. Khi polling fallback hoạt động, không bị tạo nhiều timer.

Cần thêm test event ordering:

```text
settings event → flight event → stale flight event → reconnect event
```

Kết quả mong muốn:

- stale event không ghi đè revision mới hơn;
- reconnect không nhân đôi dữ liệu;
- leaderboard chỉ render phần thay đổi cần thiết.

### P1.2. Đo hiệu năng thật thay vì chỉ đo khoảng polling

Bổ sung metrics trong `js/services/engine-telemetry.js` và `js/services/ops-monitor.js`:

- `fetchLatencyMs`: p50/p95;
- `sseReconnectCount`;
- `sseConnectedDurationMs`;
- `lastEventAt`;
- `leaderboardFreshnessMs`;
- `fullRenderCount`;
- `incrementalRenderCount`;
- `renderDurationMs`;
- `edgeHitCount`/`edgeMissCount`/`edgeBypassCount`;
- `fallbackCount`;
- `offlineQueueOldestAgeMs`.

Cần phân biệt theo:

```text
engine: pocketbase | rtdb
transport: tv_sse | edge_rest | caddie_sse | caddie_rest
view: leaderboard | tv | caddie | admin
visibility: visible | hidden
```

Không nên chỉ ghi một biến tổng như `lastSyncAt` nếu không thể biết request nào tạo ra nó.

### P1.3. Cảnh báo freshness cho TV/Leaderboard

UI nên hiển thị:

```text
Trực tiếp SSE • 1 giây trước
Cập nhật Edge • 4 giây trước
Dữ liệu có thể đã cũ • 65 giây trước
```

Ngưỡng đề xuất:

- SSE healthy: dưới 5s;
- Edge healthy: dưới 15s;
- warning: trên 30s;
- critical: trên 60s.

Cảnh báo phải có text rõ ràng, không chỉ đổi màu chấm trạng thái.

---

## P1 — Tối ưu pipeline dữ liệu sau khi tốc độ hiển thị đã cải thiện

### P1.4. Tránh xử lý toàn bộ tournament cho một entity event

Các khu vực cần khảo sát:

- `js/services/data/sync-pocketbase.js`;
- `js/services/data/sync-rtdb.js`;
- `js/services/data/mutations-common.js`;
- `js/services/data-service.js`;
- `js/app/navigation.js`.

Vấn đề mục tiêu:

```text
một hole event
→ clone toàn tournament
→ normalize toàn tournament
→ JSON.stringify toàn tournament
→ writeLocal toàn tournament
→ evaluate toàn tournament
→ render
```

Thiết kế cần hướng tới:

```text
một hole event
→ patch flight/match tương ứng
→ tăng entity revision
→ evaluate phần bị ảnh hưởng
→ patch leaderboard rows tương ứng
→ persistence theo revision hoặc shard
```

Không cần triển khai toàn bộ một lần. Chia thành các bước:

1. Bổ sung `revision` cho tournament/entity.
2. Tách entity map theo ID.
3. Patch narrow update bằng structural sharing.
4. Cache evaluation theo revision.
5. Chỉ fallback full evaluate khi cấu hình scoring thay đổi.
6. Đo benchmark với 144, 500 và 1.000 golfer.

### P1.5. Giảm deep clone và stringify trên hot path

Các pattern cần thay dần:

```js
JSON.parse(JSON.stringify(normalized))
JSON.stringify(settingsAndFlightsAndMatches)
localStorage.setItem(key, JSON.stringify(fullTournament))
```

Quy tắc:

- Backup/export/undo: có thể clone đầy đủ.
- Realtime entity update: patch theo entity.
- Offline mutation: ghi bền vững ngay.
- Snapshot public đọc định kỳ: debounce persistence.
- Signature: dùng `revision`, `updatedAt`, ETag hoặc hash increment.

`structuredClone()` chỉ là cải tiến phụ. Nó không giải quyết chi phí O(n) nếu vẫn clone toàn tournament.

### P1.6. Persistence không chặn main thread

Hiện trạng cần đo:

- thời gian `JSON.stringify`;
- thời gian `localStorage.setItem`;
- kích thước snapshot;
- số lần write mỗi phút.

Hướng triển khai:

1. Bỏ qua write nếu revision không đổi.
2. Debounce snapshot read khoảng 250–1.000ms.
3. Mutation ghi ngay, không debounce.
4. Cân nhắc IndexedDB cho snapshot lớn.
5. Có thể lưu shard theo `flights/{id}` và `matches/{id}`.
6. Không ghi full tournament khi chỉ nhận được SSE event một flight.

---

## P1 — Leaderboard quy mô lớn

Files:

- `js/ui/leaderboard/keyed-patcher.js`
- `js/ui/leaderboard/stroke-view.js`
- `js/ui/leaderboard/match-view.js`
- `js/ui/leaderboard/team-view.js`

Đã có keyed patching và batching, cần giữ nguyên.

Công việc tiếp theo:

1. Benchmark với 500 và 1.000 golfer.
2. Cache filter/sort theo data revision.
3. Cache danh sách TV đã sort.
4. Không dựng lại HTML của row không đổi.
5. Chuyển excluded list sang keyed patch.
6. Tách shell static khỏi rows dynamic.
7. Cân nhắc virtualization khi vượt ngưỡng 500–1.000 row.
8. Giữ scroll/focus khi đổi filter.
9. Hiển thị freshness và nút refresh.
10. Cho phép deep link tới golfer/flight/filter.

Không thay keyed patch bằng full `innerHTML` rebuild trừ khi có benchmark chứng minh tốt hơn.

---

## P1 — Cache và payload

### P1.7. Conditional request và payload projection

Files:

- `public/_worker.js`
- `js/services/data/sync-edge.js`
- `pocketbase/pb_hooks/dgl_public.pb.js`
- `js/services/data/sync-pocketbase.js`

Đợt hiện tại đã tối ưu tần suất và TTL. Bước tiếp theo là giảm kích thước dữ liệu mỗi lần đọc:

1. Thêm `ETag` hoặc revision header.
2. Client gửi `If-None-Match`.
3. Nếu dữ liệu không đổi, server trả `304`.
4. Public endpoint chỉ trả projection cần cho Leaderboard.
5. Scorecard chi tiết tải riêng khi người dùng mở.
6. TV payload có thể dùng danh sách compact.
7. Caddie tiếp tục dùng entity narrow.

Không làm giảm privacy behavior hiện tại của Match Play Day 2/3.

### P1.8. Portal index

File:

- `js/services/data/portal-index.js`
- `public/_worker.js`

Không đọc toàn bộ `/tournaments` nếu số giải tăng. Dùng index nhẹ có:

```text
slug
name
subtitle
startDate
endDate
formatType
courseCombo
bannerThumbUrl
isPublicOnPortal
status
updatedAt
```

Bổ sung pagination nếu danh mục lớn.

---

## P1 — Export và vận hành

### P1.9. Export snapshot có manifest

Files:

- `js/services/excel/export.js`
- `js/services/export/official-model.js`
- `js/services/export/zip-writer.js`
- `js/ui/admin/export-view.js`

Mỗi export chính thức nên kèm metadata:

```json
{
  "tournamentSlug": "...",
  "generatedAt": "2026-12-13T00:00:00.000Z",
  "timezone": "Asia/Ho_Chi_Minh",
  "officialStatus": "OFFICIAL",
  "sourceEngine": "pocketbase",
  "revision": 123,
  "parityChecksum": "...",
  "options": {},
  "schemaVersion": 1
}
```

Yêu cầu:

- deterministic sorting;
- tên file ổn định;
- progress khi file lớn;
- retry/fallback CSV;
- phân biệt export template và export kết quả;
- không đưa PIN vào export kết quả thông thường;
- có checksum để đối chiếu.

### P1.10. Preflight trước khi bắt đầu giải

Thêm công cụ Admin kiểm tra:

- golfer thiếu handicap;
- golfer trùng ID;
- flight thiếu golfer;
- course combo không hợp lệ;
- PIN chưa đồng bộ;
- PocketBase/RTDB parity;
- backup gần nhất;
- SSE/Edge endpoint hoạt động;
- Service Worker và asset version;
- kết quả đang ở trạng thái draft hay official.

Kết quả phải hiển thị theo `OK`, `WARNING`, `BLOCKED`, có nút mở tới phần cần sửa.

### P1.11. Failover state machine

Files:

- `js/services/data/sync/engine-switch.js`
- `js/services/data/sync/failover.js`
- `js/services/engine-telemetry.js`
- `js/services/ops-monitor.js`

Thiết kế trạng thái:

```text
healthy
  → degraded
  → failover_pending
  → failed_over
  → recovering
  → healthy
```

Yêu cầu:

- hysteresis tránh flapping;
- cooldown trước khi chuyển engine;
- last known good checksum;
- dry-run parity check;
- nút sync standby trước failback;
- log rõ lý do chuyển engine;
- không tự failback ngay khi upstream chỉ vừa hồi phục một request.

---

## P2 — Bundle và kiến trúc dài hạn

### P2.1. Tách bundle theo view

File:

- `vite.config.js`

Build hiện đã tách Firebase và một số module lazy-load, nhưng chunk chính vẫn khoảng 900 KB minified. Cần đo lại sau thay đổi mới và tách thêm:

```text
core-shell
leaderboard
caddie
admin
excel
official-export
engines
firebase
pocketbase
```

Ưu tiên lazy-load:

- Admin UI;
- Excel;
- Official export;
- TV-only controls;
- scorecard chi tiết;
- team leaderboard nếu chưa cần ngay.

Đặt budget cho CI:

```text
Initial JS gzip: < 180 KB
Initial CSS gzip: < 30 KB
Main chunk minified: < 500 KB
```

### P2.2. Tập trung lifecycle timer

Các timer hiện nằm ở nhiều module:

- polling;
- presence;
- stats;
- backup;
- ops refresh;
- TV clock.

Nên có scheduler/disposer chung để:

- tránh timer trùng;
- pause khi hidden/idle;
- abort request đang chờ;
- log số timer active;
- test được route/engine transition.

### P2.3. Tách facade khỏi singleton mutable state

Giữ `DataService` và `App` làm facade tương thích, nhưng tách dần:

```text
TournamentRepository
SyncCoordinator
OfflineMutationQueue
PresenceService
AuditRepository
BackupService
EngineFailoverController
```

Mỗi service cần `start()`, `stop()` hoặc disposer rõ ràng.

---

## 4. Kiểm thử và CI

### 4.1. Lệnh nên bổ sung

Trong `package.json`:

```json
{
  "scripts": {
    "test": "vitest run",
    "test:watch": "vitest",
    "test:coverage": "vitest run --coverage",
    "build": "vite build",
    "lint": "eslint .",
    "format:check": "prettier --check .",
    "analyze": "vite build --mode analyze"
  }
}
```

Không bắt buộc cài tất cả trong một PR. Có thể triển khai theo thứ tự:

1. coverage;
2. build artifact check;
3. bundle budget;
4. browser smoke;
5. load test nightly.

### 4.2. Browser E2E tối thiểu

Cần có các flow:

1. Portal → mở Leaderboard.
2. PocketBase public polling.
3. TV Mode → SSE attach.
4. SSE lỗi → polling fallback.
5. Caddie nhập điểm online.
6. Caddie nhập điểm offline → reload → online → sync.
7. Server reject → review/retry.
8. Admin sửa điểm → audit.
9. Export official snapshot.
10. Service Worker update không làm mất draft.

### 4.3. Load benchmark

Dùng `pocketbase/scripts/k6-load-test.js` cho:

- 300 spectators;
- 1.000 spectators;
- 40 Caddie;
- 100 Caddie;
- TV SSE reconnect;
- payload 144/500/1.000 golfer.

Tiêu chí đề xuất:

```text
Edge p95: < 500ms
PocketBase write p95: < 800ms
HTTP failure rate: < 1%
Leaderboard stale warning: không quá 60s khi upstream healthy
Không có duplicate SSE subscription
Không có queue item bị bỏ lại sau restart
```

---

## 5. Hạng mục Caddie bị loại khỏi roadmap

Hạng mục sau **không triển khai**:

- ghi chú tại hố;
- ghi chú penalty/provisional ball trong scorecard;
- form metadata phụ cho từng hố;
- thao tác xác nhận bổ sung không cần thiết.

Lý do:

- Caddie cần thao tác nhanh trong điều kiện ngoài sân;
- giảm số lượng quyết định trên màn hình nhỏ;
- giảm dữ liệu phải đồng bộ;
- giảm khả năng nhập sai;
- giữ scorecard tập trung vào nhập và xác nhận điểm.

Nếu BTC cần ghi nhận sự cố hoặc lý do chỉnh sửa, chức năng đó nên đặt ở **Admin/Audit**, không đặt trong luồng thao tác Caddie.

---

## 6. Thứ tự giao việc khuyến nghị

### Sprint 1 — Ổn định offline và hồi quy realtime

1. Sửa snapshot eviction.
2. Sửa reschedule offline queue sau giới hạn 200 vòng.
3. Thêm Caddie sync status tối giản.
4. Thêm test rejected/retry/reload.
5. Test SSE attach/detach/reconnect/fallback.

### Sprint 2 — Đo lường và tối ưu pipeline

1. Thêm latency/freshness telemetry.
2. Benchmark 144/500/1.000 golfer.
3. Đo clone/stringify/localStorage.
4. Thêm revision và bỏ stringify dedupe trên hot path.
5. Debounce snapshot persistence.

### Sprint 3 — Giảm payload và tăng khả năng vận hành

1. ETag/304 hoặc delta endpoint.
2. Public leaderboard projection.
3. Portal index pagination.
4. Preflight checker.
5. Failover state machine.
6. Export manifest/checksum.

### Sprint 4 — Tái cấu trúc và mở rộng quy mô

1. Virtualization leaderboard.
2. Route-level bundle splitting.
3. Scheduler lifecycle chung.
4. Tách DataService thành các service nhỏ.
5. Browser E2E và load test vào CI.

---

## 7. Tiêu chí hoàn thành tổng thể

Roadmap được xem là đạt khi:

- PocketBase public Leaderboard hiển thị nhanh mà không tạo SSE dư cho khán giả thường.
- TV Mode PocketBase nhận cập nhật realtime và tự fallback an toàn.
- Match Play ẩn Day 2/3 không bị lộ qua SSE/public payload.
- Caddie nhập điểm qua tối thiểu thao tác, không có ghi chú tại hố.
- Offline queue không mất snapshot mới nhất.
- Queue còn backlog sau giới hạn flush vẫn tự tiếp tục.
- Caddie biết rõ trạng thái `Đã lưu / Đang gửi / Chờ gửi / Bị từ chối`.
- Leaderboard không phải clone/evaluate toàn bộ tournament cho mọi entity event khi đạt quy mô lớn.
- Có metrics để phân biệt Edge hit, Edge bypass, SSE, polling, fallback và stale data.
- Export chính thức có revision/checksum/manifest.
- Có E2E smoke và load benchmark trong quy trình phát hành.
