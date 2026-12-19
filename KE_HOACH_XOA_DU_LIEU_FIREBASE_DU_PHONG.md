# KẾ HOẠCH TRIỂN KHAI TÍNH NĂNG DỌN DẸP DỮ LIỆU FIREBASE RTDB & DỰ PHÒNG NÓNG CÓ KIỂM SOÁT

> **Tài liệu kế hoạch kỹ thuật chi tiết** cho dự án **Dragon Golf Links Live Score** — trình duyệt trước khi viết mã nguồn.  
> Thiết kế theo mục tiêu **tối thiểu hóa nguy cơ lỗi (Zero-Regression)**, bảo vệ tuyệt đối dữ liệu gốc trên VPS PocketBase, không làm gián đoạn cơ chế dự phòng nóng (Warm-Standby / Failover) khi giải đấu đang diễn ra, và **đã đối chiếu đồng bộ 100% với đợt nâng cấp bảo mật Wave 3** (`database.rules.json`, `1765900000_dgl_harden_rest_and_ratelimit.js`, `dgl_lib.js`, `public/_headers`, `public/_worker.js`).

---

## 1. Mục tiêu & Quyết định Kiến trúc Đã Chốt

1. **Mục tiêu kép**:
   - **Quyền riêng tư dữ liệu**: Không lưu trữ lâu dài dữ liệu cá nhân (tên golfer, CLB, mã VGA, lịch sử điểm, nhật ký chỉnh sửa) ở máy chủ nước ngoài (Firebase Realtime Database). Cho phép Quản trị viên Hệ thống (System Admin) chủ động xóa sạch dữ liệu giải đấu trên Firebase bất cứ khi nào cần thiết từ một khu vực đặt sâu trong Admin.
   - **Đảm bảo dự phòng nóng khi VPS sập**: Trong thời gian giải đấu đang diễn ra, Firebase RTDB vẫn đóng vai trò dự phòng ấm đầy đủ (có cả điểm số, cấu hình lẫn bảng băm mã PIN để Caddie/Admin tiếp tục vận hành ngay lập tức nếu VPS gặp sự cố).
2. **Hai quyết định đã chốt**:
   - **Quyết định 1**: Triển khai đồng bộ cả **PocketBase Hooks trên VPS** (`dgl_lib.js`, `dgl_mirror.pb.js`, `dgl_public.pb.js`) và **Frontend Admin**. Thực hiện lệnh xóa từ phía VPS bằng `RTDB_SECRET` để xóa sạch 100% (bao gồm cả `audit_logs` append-only và `caddie_sessions`) mà **không cần sửa đổi hay nới lỏng `database.rules.json`**.
   - **Quyết định 2**: Chính sách đồng bộ tự động (Cron 5 phút `dgl_mirror_rtdb`) **chỉ mirror các giải đang ở trạng thái `LIVE` hoặc `PROVISIONAL`**. Tuyệt đối bỏ qua các giải ở trạng thái `DRAFT`, `OFFICIAL`, `ARCHIVED`.

---

## 2. Bản đồ 11 Nhánh Dữ liệu trên Firebase RTDB & Chính sách Xóa / Giữ

Toàn bộ dữ liệu trên Firebase RTDB nằm dưới đường dẫn gốc `${rtdbPath}` (mặc định `dragon_livescore_tournament`):

| STT | Nhánh trên Firebase RTDB | Nội dung lưu trữ | Chính sách khi Dọn dẹp | Lý do kỹ thuật |
| :-: | :--- | :--- | :--- | :--- |
| **1** | `system_admins/{uid}` | UID & email tài khoản Chủ hệ thống | **GIỮ NGUYÊN 100%** *(Cấm xóa)* | Không chứa dữ liệu golfer/giải đấu; dùng để xác thực quyền System Admin trên Firebase khi cần Failover. |
| **2** | `tournaments/{slug}` | Tên golfer, VGA, CLB, bảng đấu, Flight/Trận, điểm số | **XÓA** *(theo chế độ chọn)* | Chứa dữ liệu cá nhân chính của golfer trong giải. |
| **3** | `private_matches/{slug}` | Đội hình & cặp đấu Match Play Ngày 2/3 đang ẩn | **XÓA** *(theo chế độ chọn)* | Chứa thông tin golfer trong trận ẩn. |
| **4** | `private_pins/{slug}` | Kho mã PIN gốc của giải đấu & từng Flight/Trận | **XÓA** *(theo chế độ chọn)* | Dữ liệu bảo mật của giải đấu. |
| **5** | `pin_claims/{slug}` | Bảng băm SHA-256 mã PIN phục vụ Caddie đăng nhập | **XÓA** *(theo chế độ chọn)* | Dấu vết xác thực của giải đấu. |
| **6** | `control/{slug}` | Cờ điều khiển `preferredEngine`, khóa điểm | **XÓA** *(theo chế độ chọn)* | Metadata vận hành giải đấu. |
| **7** | `tournament_backups/{slug}` | Các bản sao lưu JSON toàn giải trên RTDB | **XÓA** *(theo chế độ chọn)* | Bản sao lưu chứa đầy đủ danh sách golfer & mã PIN. |
| **8** | `audit_logs/{slug}` | Nhật ký sửa điểm (chứa tên golfer, hành động) | **XÓA** *(nhờ `RTDB_SECRET` trên VPS)* | `database.rules.json` chặn client xóa để chống sửa log, nhưng VPS dùng `RTDB_SECRET` xóa sạch 100%. |
| **9** | `caddie_sessions/{slug}` | Phiên đăng nhập ẩn danh của thiết bị Caddie | **XÓA** *(nhờ `RTDB_SECRET` trên VPS)* | Dọn sạch phiên cũ trên Firebase. |
| **10** | `presence/{slug}` | Trạng thái kết nối thiết bị theo giải | **XÓA** *(theo chế độ chọn)* | Dọn sạch dấu vết thiết bị kết nối. |
| **11** | `system_config/tournaments_index` | Danh mục giải đấu hiển thị ngoài Portal | **LÀM SẠCH / LỌC CHỈ GIỮ `LIVE` & `PROVISIONAL`** | Không để lộ tên/thông tin các giải cũ trên Firebase. |

---

## 3. Sáu "Bẫy Lỗi Ngầm" Đã Phát Hiện (Bao Gồm Đối Chiếu Bảo Mật Wave 3) & Cơ Chế Hóa Giải

Qua rà soát từng dòng mã nguồn hiện tại cùng các thay đổi nâng cao bảo mật Wave 3 vừa cập nhật, có **6 nguy cơ gây lỗi hoặc xung đột bảo mật** nếu không xử lý đồng bộ. Kế hoạch này hóa giải dứt điểm cả 6 điểm:

### Bẫy 1 — Mất hiển thị danh sách giải trên PocketBase do `sAt > pAt` khi RTDB rỗng
- **Nguyên nhân trong code hiện tại (`js/services/data/portal-index.js`, dòng 253–280)**:
  Trong `_pickBestIndexReadResult(primaryRes, secondaryRes)`, nếu sau khi xóa Firebase mà ta ghi `{ initialized: true, items: [], updatedAt: Date.now() }` lên RTDB, thì RTDB (`secondaryRes`) sẽ có `sExists = true`, `sLen = 0` nhưng `sAt (vừa xóa) > pAt (giải trên PocketBase cập nhật từ hôm qua)`. Code hiện tại sẽ lọt xuống nhánh `if (sAt > pAt) return secondaryRes` → trả về danh sách rỗng `[]` và làm ẩn toàn bộ các giải đang lưu trên VPS PocketBase!
- **Cơ chế hóa giải kép**:
  1. Khi trên Firebase không còn giải `LIVE` / `PROVISIONAL` nào, **xóa hẳn node `system_config/tournaments_index` về `null`** (lúc này `sExists === false`, `_pickBestIndexReadResult` luôn chọn `primaryRes` là PocketBase).
  2. Gia cố trực tiếp `_pickBestIndexReadResult`: Nếu một bên có `list.length === 0` và bên còn lại có `list.length > 0`, **luôn ưu tiên bên có dữ liệu**, bất kể `updatedAt` cao hay thấp. Đồng thời khi `effectiveEngine === "pocketbase"` và PocketBase đọc thành công (`primaryRes.ok`), PocketBase luôn là nguồn chân lý (authoritative) cho danh mục giải.

### Bẫy 2 — Đồng bộ thiếu dữ liệu hoặc thiếu mã PIN Caddie (Partial Mirror) khi Failover
- **Nguyên nhân trong code hiện tại (`pocketbase/pb_hooks/dgl_mirror.pb.js`)**:
  - Cron hiện tại chỉ quét các bản ghi có `rev > mirroredRev` và chỉ chép `tournaments`, `flights`, `matches`, `private_matches` — **chưa chép `pin_claims` và `private_pins`**.
  - Nếu giải được tạo ở trạng thái `DRAFT` (hoặc vừa bị xóa trắng trên Firebase), sau đó chuyển sang `LIVE` và chỉ có 1 Flight nhập điểm mới, cron chỉ đẩy lẻ 1 Flight đó sang RTDB → nếu VPS sập, Firebase sẽ **thiếu các Flight còn lại và thiếu `pin_claims` (khiến Caddie nhập PIN báo lỗi `[CLAIM_NOT_FOUND]`)**!
- **Cơ chế hóa giải (Full Bootstrap Mirror)**:
  - Đối với giải không đủ điều kiện mirror (`DRAFT`, `OFFICIAL`, `ARCHIVED`), cron bỏ qua hoàn toàn và **không tăng `mirroredRev`**.
  - Khi một giải đủ điều kiện (`LIVE` hoặc `PROVISIONAL`) có `tournaments.mirroredRev === 0` (lần đầu lên sóng `LIVE` hoặc sau khi mở lại dự phòng hậu xóa trắng), cron tự động kích hoạt **Full Bootstrap cho giải đó**: đọc toàn bộ `settings` + 100% `flights` + 100% `matches` + `private_matches` + **`pin_claims` + `private_pins`** của giải đó trên PocketBase, đóng gói vào 1 lệnh `PATCH` nguyên tử đẩy sang RTDB, đồng thời cập nhật `system_config/tournaments_index` (chỉ chứa các giải `LIVE` / `PROVISIONAL`).

### Bẫy 3 — Xóa trắng xong 5 phút sau giải đang mở tự động "mọc lại" trên Firebase
- **Nguyên nhân**: Nhiều khi giải đã đánh xong nhưng BTC chưa bấm chốt `OFFICIAL` (vẫn để trạng thái `LIVE`). Nếu Admin chủ động chọn **"Xóa TRẮNG 100% toàn bộ Firebase"** mà cron 5 phút vẫn thấy giải đang `LIVE`, 5 phút sau cron sẽ tự đẩy giải đó lên lại Firebase khiến Admin tưởng tính năng xóa bị lỗi.
- **Cơ chế hóa giải**:
  - Cung cấp **2 chế độ xóa tách bạch**:
    - **Chế độ 1 (Mặc định — An toàn trong ngày giải):** *"Chỉ xóa giải đã kết thúc / giải nháp — Giữ nguyên dự phòng cho giải đang LIVE / PROVISIONAL"*.
    - **Chế độ 2 (Làm sạch tuyệt đối):** *"Xóa TRẮNG 100% toàn bộ dữ liệu trên Firebase (kể cả giải đang LIVE)"*.
  - Ở **Chế độ 2**, VPS sẽ gắn cờ `meta.rtdbPurgedAt = nowMs` và đặt `mirroredRev = 0` trên các giải đang `LIVE`/`PROVISIONAL`. Cron 5 phút sẽ tạm dừng mirror giải có `meta.rtdbPurgedAt` để Firebase giữ nguyên trạng thái **0 byte dữ liệu**.
  - Ngay khi Admin cần bật lại dự phòng cho giải đó (bấm nút **"🔄 Chép dự phòng sang RTDB"** hoặc chuyển lại trạng thái giải sang `LIVE` / `PROVISIONAL` mới), hệ thống tự động gỡ `meta.rtdbPurgedAt` và chạy **Full Bootstrap Mirror** đẩy đủ 100% giải lên lại Firebase.

### Bẫy 4 — Trình duyệt Client âm thầm ghi lại danh mục giải cũ lên Firebase
- **Nguyên nhân trong code hiện tại (`js/services/data/portal-index.js`, dòng 687)**:
  Hàm `saveTournamentsIndex(list)` hiện luôn ghi toàn bộ mảng `list` (gồm cả các giải `OFFICIAL`, `ARCHIVED`, `DRAFT`) lên `system_config/tournaments_index` của RTDB mỗi khi Admin sửa thông tin giải trên PocketBase.
- **Cơ chế hóa giải**:
  - Khi đang vận hành trên engine `pocketbase` (`this.getEffectiveEngine() === "pocketbase"` và `this.isPocketBaseConfigured()`): `saveTournamentsIndex()` chỉ lọc các mục giải đấu có trạng thái `LIVE` hoặc `PROVISIONAL` để ghi lên RTDB; nếu không có giải nào đang `LIVE`/`PROVISIONAL` thì gọi `.remove()` để giữ `tournaments_index` trên RTDB sạch hoàn toàn. (Trên PocketBase, danh mục giải được lưu trực tiếp trong bảng `tournaments` của SQLite nên không bị ảnh hưởng).

### Bẫy 5 — Bấm xóa nhầm đúng lúc VPS đang sập (hệ thống đang chạy dự phòng trên Firebase)
- **Cơ chế hóa giải (4 chốt chặn cứng cả ở UI và Service)**:
  1. **Chốt 1 (Phân quyền)**: Chỉ tài khoản **System Admin** mới nhìn thấy UI và gọi được API xóa (Admin mở khóa bằng mã PIN giải đấu không có quyền).
  2. **Chốt 2 (Engine đang chạy)**: Nếu `DataService.engine === "rtdb"` hoặc `failoverState.active === true`, khóa cứng nút xóa và từ chối thực thi ngay từ tầng `DataService`.
  3. **Chốt 3 (Sức khỏe VPS & Hàng đợi Offline)**: Trước khi xóa Firebase, bắt buộc kiểm tra hàng đợi `offlineQueue` trống (`pending === 0`) và ping trực tiếp PocketBase VPS thành công. Nếu VPS đang chập chờn/mất kết nối → hủy lệnh xóa ngay lập tức để bảo toàn bản dự phòng trên Firebase.
  4. **Chốt 4 (Xác nhận chủ đích)**: Bắt buộc gõ chính xác cụm từ `XOA FIREBASE` (không phân biệt hoa thường thừa khoảng trắng hai đầu, nhưng phải khớp đúng chữ `XOA FIREBASE`) nút xóa mới mở khóa.

### Bẫy 6 — Ghi đè mất cờ `meta.rtdbPurgedAt` hoặc leo thang quyền từ Tournament PIN Admin (Phát hiện từ bản vá bảo mật Wave 3)
- **Nguyên nhân trong code hiện tại (`pocketbase/pb_hooks/dgl_public.pb.js`, dòng 291 & 328)**:
  - Đợt nâng cấp bảo mật Wave 3 đã khóa `tournaments.updateRule` chỉ cho **System Admin (`@request.auth.collectionName = "admins"`)** và chỉ cho `actor.isSystemAdmin` đổi `isPublicOnPortal` trong `POST /api/dgl/admin/sync-tournament`.
  - Tuy nhiên, trong `sync-tournament`, dòng `const meta = body.meta && typeof body.meta === "object" ? body.meta : {}; tourn.set("meta", meta);` hiện vẫn ghi đè nguyên object `meta` do client gửi lên (vốn chỉ gồm `name, subtitle, startDate...`), làm **bay mất trường nội bộ `meta.rtdbPurgedAt`** trên server! Nguy hiểm hơn, một **Tournament PIN Admin** (chỉ mở khóa bằng mã PIN giải, không phải System Admin) khi sửa cài đặt giải qua `sync-tournament` sẽ vô tình xóa mất cờ `rtdbPurgedAt` và kích hoạt đẩy lại dữ liệu cá nhân ra Firebase trái lệnh của System Admin!
- **Cơ chế hóa giải chuẩn Wave 3**:
  1. Trong `POST /api/dgl/admin/sync-tournament`, luôn đọc `existingMeta = lib.readJsonField(tourn, "meta", {})` trước khi hợp nhất `body.meta` (lọc bỏ khóa nguy hiểm qua `lib.isForbiddenObjectKey` mới của Wave 3) và **mặc định bảo toàn `existingMeta.rtdbPurgedAt`**.
  2. **Khóa quyền gỡ cờ theo System Admin**: **Chỉ khi `actor.isSystemAdmin === true`** (kèm `body.clearRtdbPurgePause === true` hoặc khi System Admin chủ động chuyển trạng thái giải sang `LIVE` / `PROVISIONAL` mới), server mới xóa `rtdbPurgedAt` và reset `mirroredRev = 0`. Tournament PIN Admin tuyệt đối không thể tự mở khóa đồng bộ dữ liệu ra Firebase.

---

## 4. Thiết Kế Chi Tiết Theo Từng Tệp Mã Nguồn (File-by-File Blueprint)

### 4.1. Tầng PocketBase Hooks trên VPS (`pocketbase/pb_hooks/`)

#### A. `pocketbase/pb_hooks/dgl_lib.js`
Bổ sung 2 hàm tiện ích dùng chung cho `dgl_mirror.pb.js` và `dgl_public.pb.js`:
- `isMirrorEligibleStatus(settings)`: Chuẩn hóa `settings?.resultStatus` (mặc định `"LIVE"` nếu trống); trả về `true` chỉ khi giá trị thuộc `["LIVE", "PROVISIONAL"]`.
- `isTournamentMirrorPaused(tournRecord, settings)`: Đọc `meta = readJsonField(tournRecord, "meta", {})`. Nếu `Number(meta.rtdbPurgedAt) > 0` và `Number(settings?.resultStatusUpdatedAt || 0) <= Number(meta.rtdbPurgedAt)`, trả về `true` (đang tạm dừng sau lệnh Xóa trắng 100%).

#### B. `pocketbase/pb_hooks/dgl_mirror.pb.js`
Nâng cấp cron `dgl_mirror_rtdb` (`*/5 * * * *`) — **giữ nguyên 100% cron `dgl_cleanup_ops` mới của Wave 3** (bao gồm lệnh dọn bảng `pin_login_attempts`):
1. **Chống Prototype Pollution chuẩn Wave 3**:
   - Toàn bộ bảng băm động trong cron (`bySlug`, `eligibleBySlug`, `settingsBySlug`, `hideLaterDaysBySlug`, `hidePeoriaBySlug`, `pinClaimsMap`) đều khởi tạo bằng `Object.create(null)` và kiểm tra qua `lib.isForbiddenObjectKey(...)` + `lib.sanitizeSlug(...)` trước khi gán khóa vào payload `PATCH`.
2. **Lọc giải hợp lệ**:
   - Đọc tất cả bản ghi `tournaments` để lập bảng tra `eligibleBySlug`: chỉ những giải có `lib.isMirrorEligibleStatus(settings) && !lib.isTournamentMirrorPaused(tRec, settings)` mới được đưa vào `bySlug`.
   - Mọi bản ghi `dirtyFlights` / `dirtyMatches` thuộc giải không nằm trong `eligibleBySlug` sẽ bị bỏ qua (không đẩy lên RTDB, không sửa `mirroredRev`).
3. **Full Bootstrap khi `tRec.getInt("mirroredRev") === 0`**:
   - Với giải nằm trong `eligibleBySlug` có `mirroredRev === 0` (hoặc có thay đổi ở `dirtyTournaments`):
     - Nếu `mirroredRev === 0`: tự động tải toàn bộ `flights` và `matches` của giải đó (kể cả những bản ghi có `mirroredRev > 0` từ trước) để đảm bảo RTDB nhận đủ 100% thực thể; đồng thời lọc sạch khóa `scores` / `holes` qua `lib.isForbiddenObjectKey` để khớp tuyệt đối với `.validate` mới trong `database.rules.json`.
     - Đọc thêm collection `pin_claims` (`slug = {:slug}`) và `private_pins` (`slug = {:slug}`) của giải đó để ghi kèm vào `bucket.patch["pin_claims/" + slug]` và `bucket.patch["private_pins/" + slug]`.
4. **Đồng bộ `system_config/tournaments_index` gọn sạch**:
   - Khi có ít nhất 1 giải vừa được mirror thành công, cập nhật `system_config/tournaments_index` trên RTDB **chỉ gồm các giải đang thuộc `eligibleBySlug`** (nếu danh sách rỗng thì gán `null`).

#### C. `pocketbase/pb_hooks/dgl_public.pb.js`
1. **Cập nhật `POST /api/dgl/admin/sync-tournament` (tương thích phân quyền System Admin của Wave 3)**:
   - Hợp nhất `body.meta` trên nền `existingMeta = lib.readJsonField(tourn, "meta", {})` (lọc `lib.isForbiddenObjectKey`), mặc định giữ nguyên `existingMeta.rtdbPurgedAt`.
   - **Chỉ khi `actor.isSystemAdmin === true`** và (`body.clearRtdbPurgePause === true` hoặc `cleanSettings.resultStatus` chuyển mới sang `"LIVE"` / `"PROVISIONAL"` hoặc tạo giải mới): xóa `meta.rtdbPurgedAt` và đặt `tourn.set("mirroredRev", 0)` để giải được Full Mirror đầy đủ.
2. **Thêm `GET /api/dgl/admin/firebase-inspect`** (`$apis.requireAuth()`):
   - Kiểm tra `actor.isSystemAdmin` (403 nếu không phải System Admin).
   - Kiểm tra cấu hình `RTDB_URL` và `RTDB_SECRET`. Nếu chưa cấu hình trong `.env`, trả về `{ ok: true, configuredOnVps: false }` để client dùng chế độ quét fallback.
   - Gọi HTTP `GET ${rtdbUrl}/${rtdbPath}.json?auth=${rtdbSecret}&shallow=true` và `GET ${rtdbUrl}/${rtdbPath}/tournaments.json?auth=${rtdbSecret}&shallow=true` (chỉ đọc danh sách key cấp 1, tốn < 2 KB băng thông!).
   - Đối chiếu với danh sách giải trên PocketBase (lọc key qua `lib.isForbiddenObjectKey` & `lib.sanitizeSlug`) để trả về báo cáo chi tiết:
     - `rtdbSlugs`: Danh sách các slug giải đấu đang nằm trên Firebase RTDB.
     - `activeLiveSlugs`: Danh sách các slug đang `LIVE` / `PROVISIONAL` (và chưa pause) trên PocketBase.
     - `inactiveOrOrphanSlugs`: Các slug trên Firebase đã `OFFICIAL` / `ARCHIVED` / `DRAFT` hoặc đã xóa khỏi PocketBase.
     - `activeBranches`: Các nhánh trong 10 nhánh dữ liệu giải đấu đang có dữ liệu trên Firebase (luôn báo rõ `system_admins` được bảo vệ riêng).
3. **Thêm `POST /api/dgl/admin/firebase-purge`** (`$apis.requireAuth()`):
   - Kiểm tra `actor.isSystemAdmin` + kiểm tra `String(body.confirmToken || "").trim().toUpperCase() === "XOA FIREBASE"`.
   - Cooldown an toàn 5 giây giữa 2 lệnh xóa liên tiếp (nếu bấm dồn trả HTTP `429` — nhờ `mapPocketBaseError` mới của Wave 3 ánh xạ `429 → ERROR_CODES.CONFLICT`, `retryable: false`, nên **tuyệt đối không kích hoạt nhầm Auto-Failover**!).
   - **`mode === "all"` (Xóa trắng 100%)**:
     - Gửi 1 lệnh `PATCH` lên `${rtdbUrl}/${rtdbPath}.json?auth=${rtdbSecret}` với body gán `null` cho đúng 10 nhánh: `tournaments`, `private_matches`, `private_pins`, `pin_claims`, `control`, `tournament_backups`, `presence`, `caddie_sessions`, `audit_logs`, và `system_config/tournaments_index` (**tuyệt đối không có `system_admins`**).
     - Trong transaction SQLite PocketBase: đặt `mirroredRev = 0` cho toàn bộ `tournaments`, `flights`, `matches`; với các giải đang `LIVE` / `PROVISIONAL`, ghi nhận `meta.rtdbPurgedAt = nowMs` để cron 5 phút không tự ý đẩy lại cho tới khi System Admin chủ động bật lại.
   - **`mode === "inactive_only"` (Chỉ xóa giải không còn LIVE / PROVISIONAL)**:
     - Quét `shallow=true` trên 9 nhánh theo `$slug` của RTDB để lấy tập hợp mọi `slug` đang tồn tại trên Firebase.
     - Giữ lại hoàn toàn các `slug` đang `LIVE` / `PROVISIONAL` trên PocketBase; lập payload `PATCH` (null-prototype, kiểm tra `lib.isForbiddenObjectKey`) gán `null` cho `${branch}/${slug}` của tất cả các `slug` còn lại trên cả 9 nhánh.
     - Cập nhật `system_config/tournaments_index` trên RTDB chỉ giữ lại các mục thuộc nhóm `LIVE` / `PROVISIONAL` (hoặc `null` nếu không có giải nào).

---

### 4.2. Tầng Services & Data Layer (`js/services/`)

#### A. `js/services/pocketbase-adapter.js`
- Thêm 2 hàm gọi API quản trị có timeout an toàn:
  - `inspectFirebaseStandbyAdmin(options = {})` → `GET /api/dgl/admin/firebase-inspect`
  - `purgeFirebaseStandbyAdmin(payload, options = {})` → `POST /api/dgl/admin/firebase-purge`
- Export đầy đủ vào default object & named exports của adapter.

#### B. `js/services/data/portal-index.js`
- Gia cố `_pickBestIndexReadResult()` chống bẫy `sLen === 0 && sAt > pAt` (Mục 3 - Bẫy 1).
- Cập nhật `saveTournamentsIndex(list)`:
  - Khi `this.getEffectiveEngine() === "pocketbase"` và `this.isPocketBaseConfigured()`: chỉ lọc các mục có `status` là `"LIVE"` hoặc `"PROVISIONAL"` để đồng bộ sang RTDB `system_config/tournaments_index` (nếu mảng sau lọc rỗng thì gọi `.remove()`).
  - Khi `this.getEffectiveEngine() === "rtdb"`: giữ nguyên 100% hành vi hiện tại.

#### C. `js/services/data/sync/engine-switch.js`
- Trong `syncToStandbyDatabase()` (khi chép dự phòng từ PocketBase sang RTDB):
  - Ngoài việc ghi đầy đủ giải hiện tại sang RTDB (`_writeFullShardedTournamentRemote` đã bao gồm cả `pin_claims` & `private_pins`), nếu giải đang ở `LIVE` / `PROVISIONAL`, cập nhật luôn mục của giải vào `system_config/tournaments_index` trên RTDB và gửi `clearRtdbPurgePause: true` về PocketBase để mở lại cron 5 phút tự động.
- Bổ sung 2 phương thức nghiệp vụ mới:
  1. `inspectFirebaseRtdbData()`:
     - Kiểm tra quyền System Admin.
     - Ưu tiên gọi `pbAdapter.inspectFirebaseStandbyAdmin()`.
     - Fallback tự động qua Firebase RTDB Client SDK (nếu VPS chưa cập nhật `.env` `RTDB_SECRET` mà trình duyệt đã đăng nhập Firebase `system_admins`): đọc `tournaments` và `system_config/tournaments_index` để thống kê danh sách slug.
  2. `purgeFirebaseRtdbData({ mode = "inactive_only", confirmToken = "" })`:
     - Kiểm tra đủ **4 chốt chặn an toàn**:
       - Phải là System Admin (`authStatus.isSystemAdmin` hoặc `pbAuth.isSystemAdmin`).
       - Không được đang chạy trên `rtdb` (`this.engine !== "rtdb"` và `!this.failoverState?.active`).
       - Không còn thao tác điểm chưa đồng bộ trong `offlineQueue`.
       - Ping kiểm tra PocketBase VPS (`fetchPortalIndex` / `fetchPublicTournament`) phải phản hồi `ok` trước khi xóa.
       - `confirmToken` chuẩn hóa phải khớp `"XOA FIREBASE"`.
     - Ưu tiên gọi `pbAdapter.purgeFirebaseStandbyAdmin({ mode, confirmToken })` để xóa sạch 100% cả 10 nhánh.
     - Fallback qua Firebase Client SDK nếu VPS báo `configuredOnVps === false`:
       - Xóa từng `$slug` trên `tournaments`, `private_matches`, `private_pins`, `pin_claims`, `control`, `tournament_backups`.
       - **Tương thích `database.rules.json` Wave 3 cho `presence`**: Do rule bảo mật mới chỉ cấp quyền `.write` cho `system_admins` tại cấp con `presence/$slug/$sessionId` (không mở `.write` ở cấp cha `presence/$slug`), nhánh fallback đọc danh sách `$sessionId` dưới `presence/$slug` rồi xóa từng `$sessionId` để không bị `PERMISSION_DENIED`.
       - Thông báo rõ nếu còn `audit_logs` / `caddie_sessions` cần cấu hình `RTDB_SECRET` trên VPS để xóa triệt để.
     - **Tương thích Edge Cache 404 Coalescing (`public/_worker.js` Wave 3)**: Khi kiểm chứng `verifyEngineParity` hoặc `syncToStandbyDatabase` sau khi xóa trắng, luôn đọc/ghi trực tiếp qua RTDB SDK/REST (không đi qua `/api/leaderboard?engine=rtdb` vốn có cache 404 ngắn hạn 2–8 giây của Wave 3), đảm bảo không bao giờ đọc nhầm 404 cũ từ Edge.
     - Cập nhật lại `this.standbyState` (nếu giải hiện tại nằm trong diện bị xóa trắng thì đánh dấu `standbyState.inSync = false`, `standbyState.error = "STANDBY_PURGED"` để huy hiệu trong Modal phản ánh trung thực trạng thái *"Firebase đang trống — bấm Chép dự phòng khi cần"*).

---

### 4.3. Tầng Giao diện Admin & App Actions (`js/ui/admin/tools-view.js`, `js/app/backup-tools.js`, `js/main.js`)

#### A. Vị trí & Giao diện (`js/ui/admin/tools-view.js`)
- Đặt ở **cuối cùng bên trong Modal `⚡ Chuyển đổi DB & Dự phòng` (`#modal-engine-switch`)** — nơi chỉ mở khi bấm nút cuối tab Công cụ hoặc nhấn `Alt+D`.
- Chỉ render khối này khi người dùng là **System Admin** (`DataService.authStatus?.isSystemAdmin || DataService.getPocketBaseAuthSummary?.()?.isSystemAdmin`).
- Đặt trong thẻ `<details id="admin-firebase-purge-details">` (mặc định **đóng gọn**), tiêu đề:  
  `🛡️ Quyền riêng tư & Dọn sạch dữ liệu Firebase RTDB (Nâng cao)`
- Bên trong gồm:
  1. **Trạng thái bảo vệ**:
     - Nếu đang chạy trên `rtdb`: Hiện hộp cảnh báo đỏ *"Đang vận hành trực tiếp trên Firebase RTDB — Đã khóa chức năng xóa để bảo vệ giải đấu. Vui lòng chuyển hệ thống về PocketBase (VPS) trước."* và `disabled` toàn bộ nút xóa.
     - Nếu đang chạy trên `pocketbase`: Hiện giải thích rõ `system_admins` luôn được giữ nguyên và dữ liệu gốc trên VPS Việt Nam an toàn 100%.
  2. **Khung Quét kiểm tra trước khi xóa**:
     - Nút `🔍 Quét dữ liệu đang lưu trên Firebase` (`onclick="App.inspectFirebasePurgeTargets()"`).
     - Hiển thị rõ số giải đấu đang nằm trên Firebase: giải nào đang `LIVE` / `PROVISIONAL` (được giữ dự phòng ở Chế độ 1), giải nào đã kết thúc / giải cũ sẽ bị xóa.
  3. **2 lựa chọn Chế độ xóa**:
     - Radio 1 *(Mặc định)*: **Chỉ xóa giải cũ / đã kết thúc** — Giữ nguyên dự phòng nóng cho giải đang `LIVE` / `PROVISIONAL`.
     - Radio 2: **Xóa TRẮNG 100% mọi giải đấu trên Firebase** — Làm sạch hoàn toàn Firebase (tạm dừng mirror giải hiện tại cho đến khi bấm *"🔄 Chép dự phòng sang RTDB"*).
  4. **Ô xác nhận & Nút thực thi**:
     - Ô input nhập chữ `XOA FIREBASE` (`oninput="App.onFirebasePurgeConfirmInput(this.value)"`).
     - Nút `🗑️ Thực thi xóa dữ liệu Firebase RTDB` (`onclick="App.executeFirebasePurge()"`), chỉ sáng lên khi gõ đúng `XOA FIREBASE` và đang chạy trên PocketBase.

#### B. Tuân thủ nghiêm ngặt Hợp đồng UI, Kiến trúc & Bảo mật Wave 3 (`AGENTS.md` & `tests/wave3-security-hardening.test.js`)
- **Không chạm `database.rules.json` và `copyRtdbRules()`** trong `js/app/backup-tools.js` để giữ nguyên 100% ràng buộc đối chiếu 1:1 trong `tests/wave3-security-hardening.test.js`.
- **Tương thích Enforced `Content-Security-Policy` (`public/_headers` Wave 3)**: Toàn bộ lời gọi mạng mới chỉ kết nối tới `PocketBase URL` (`https://api.dragonlivescore.com`) và Firebase RTDB (`*.firebasedatabase.app` / `*.firebaseio.com`) đã được whitelist sẵn trong `connect-src`; không nạp tài nguyên/script ngoài.
- Mọi chuỗi hiển thị 100% tiếng Việt có dấu chuẩn; chỉ dùng **full static Tailwind class names** (không ghép chuỗi class động).
- Không trùng `id="..."` với `index.html` và `js/ui/admin-templates.js`; giữ nguyên toàn bộ `requiredAdminIds`.
- Mọi hàm gắn trong `onclick` / `onchange` / `oninput` (`App.inspectFirebasePurgeTargets`, `App.setFirebasePurgeMode`, `App.onFirebasePurgeConfirmInput`, `App.executeFirebasePurge`) đều được khai báo đầy đủ trong `js/app/backup-tools.js` (đã được trộn vào `App` tại `js/main.js`) để pass tuyệt đối `tests/roster-export.test.js` (Test #8).
- Không dùng `alert` / `confirm` / `prompt` / `console.log` (dùng hệ thống Toast + xác nhận inline ngay trong panel).
- Giữ **0 circular imports** trên toàn bộ `js/**/*.js` (`tests/module-facades.test.js`).

---

## 5. Kế Hoạch Kiểm Thử & Phòng Ngừa Lỗi Trước Khi Bàn Giao

Trước khi hoàn tất, toàn bộ thay đổi phải vượt qua 3 lớp kiểm định tự động:

1. **Kiểm tra cú pháp Edge & PocketBase Hooks**:
   - Chạy `node --check` cho:
     - `pocketbase/pb_hooks/dgl_lib.js`
     - `pocketbase/pb_hooks/dgl_mirror.pb.js`
     - `pocketbase/pb_hooks/dgl_public.pb.js`
     - `public/_worker.js`
2. **Viết bộ Unit Test chuyên biệt mới (`tests/firebase-purge-standby.test.js`)** kiểm chứng 9 kịch bản:
   - **Test 1**: Chặn tuyệt đối lệnh xóa khi `DataService.engine === "rtdb"` hoặc `failoverState.active === true`.
   - **Test 2**: Chặn lệnh xóa khi người gọi chỉ là Caddie hoặc Admin mở khóa bằng PIN giải đấu (không phải System Admin), hoặc nhập sai mã `XOA FIREBASE`.
   - **Test 3**: Chặn lệnh xóa khi PocketBase VPS không phản hồi kiểm tra kết nối hoặc còn `offlineQueue` chưa đồng bộ xong.
   - **Test 4**: Chế độ `inactive_only` chỉ xóa các giải `DRAFT` / `OFFICIAL` / `ARCHIVED` và giải mồ côi trên Firebase, giữ nguyên vẹn 100% giải đang `LIVE` / `PROVISIONAL`.
   - **Test 5**: Chế độ `all` xóa sạch toàn bộ 10 nhánh giải đấu, giữ nguyên `system_admins`, cập nhật `standbyState` về trạng thái đã dọn sạch.
   - **Test 6**: **Bảo vệ phân quyền Wave 3 trên `meta.rtdbPurgedAt`**: Sau khi System Admin xóa trắng, Tournament PIN Admin gọi `/api/dgl/admin/sync-tournament` sửa cài đặt giải vẫn **không thể làm mất cờ `rtdbPurgedAt`**; chỉ khi System Admin gọi `syncToStandbyDatabase` (hoặc chuyển giải sang `LIVE` mới) thì cờ mới được gỡ và đẩy đủ `settings`, `flights`/`matches`, `pin_claims`, `private_pins` lên RTDB.
   - **Test 7**: Chống Prototype Pollution (`__proto__`, `constructor`, `prototype`) trong `dgl_mirror.pb.js` và `firebase-purge` theo chuẩn `lib.isForbiddenObjectKey` của Wave 3.
   - **Test 8**: Chống bẫy hồi quy `_pickBestIndexReadResult`: khi RTDB trống (`sLen === 0`, kể cả `sAt > pAt`), `loadTournamentsIndex()` trên PocketBase vẫn trả về đầy đủ 100% danh sách giải trên VPS.
   - **Test 9**: `saveTournamentsIndex()` khi đang chạy trên PocketBase chỉ đồng bộ các giải `LIVE` / `PROVISIONAL` lên RTDB (không làm lộ giải `OFFICIAL` / `ARCHIVED` / `DRAFT` lên Firebase).
3. **Chạy toàn bộ bộ kiểm thử & build của dự án**:
   - `npm.cmd test` (đảm bảo 100% test cũ + `wave3-security-hardening.test.js` + test mới đều xanh, bao gồm `roster-export.test.js` và `module-facades.test.js`).
   - `npm.cmd run build` (đảm bảo Vite bundle sạch, không vượt ngân sách dung lượng).

---

## 6. Quy Trình Cập Nhật Lên VPS Sau Khi Triển Khai Code (Chuẩn Bảo Mật `pocketbase/README.md`)

1. Copy đầy đủ cả `pb_migrations` (bao gồm bản vá Wave 3 `1765900000_dgl_harden_rest_and_ratelimit.js`) và `pb_hooks` (`dgl_lib.js`, `dgl_mirror.pb.js`, `dgl_public.pb.js`, `dgl_pin.pb.js`, `dgl_scores.pb.js`) lên `/opt/pocketbase/` trên `<VPS_IP>`.
2. Đảm bảo trong `/opt/pocketbase/.env` (quyền `600`) đã có `RTDB_URL`, `RTDB_PATH`, `RTDB_SECRET` rồi chạy `chown -R pocketbase:pocketbase /opt/pocketbase && systemctl restart pocketbase`.
3. Deploy bản build Frontend mới lên Cloudflare Pages như bình thường.
