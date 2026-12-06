# KẾ HOẠCH GIAO VIỆC CHO AI — DRAGON GOLF LIVESCORE

> **Mục đích:** Tài liệu này dùng để giao từng task độc lập cho các model/agent khác nhau. Mỗi model chỉ được làm đúng task được giao, không tự ý mở rộng phạm vi. Sau mỗi task, model phải build, test, ghi lại thay đổi và rủi ro để người kiểm tra cuối cùng đánh giá.
>
> **Người kiểm tra cuối cùng:** Claude — kiểm tra diff, build, test, hành vi và sự tương thích trước khi task được đánh dấu hoàn thành.
>
> **Phạm vi tài liệu:** Ưu tiên ổn định vận hành, trải nghiệm Caddie, khả năng quan sát giải đấu, audit/chốt kết quả, offline reliability, tối ưu code và các tính năng có giá trị cao. Bảo mật chuyên sâu được xếp sau giai đoạn ổn định vận hành, trừ các vấn đề có thể làm sai hoặc mất điểm.

---

## 1. QUY TẮC BẮT BUỘC CHO MỌI MODEL

### 1.1. Trước khi bắt đầu

Model phải đọc:

1. File này.
2. Phần kiến trúc trong [ROADMAP_CAI_TIEN.md](ROADMAP_CAI_TIEN.md).
3. Các file liên quan trực tiếp đến task được giao.
4. Test hiện có trong `tests/` nếu task liên quan đến logic hoặc dữ liệu.

Model phải xác định rõ:

- Task ID đang làm.
- Những file dự kiến sửa.
- Những file không được sửa.
- Cách kiểm thử.
- Rủi ro tương thích.

Nếu task yêu cầu thay đổi cấu trúc dữ liệu Firebase, giao diện công khai hoặc API public nhưng tài liệu task không cho phép, **phải dừng và báo cáo**, không tự ý thiết kế lại.

### 1.2. Không được làm ngoài phạm vi

- Chỉ làm **một Task ID** trong một lần giao việc.
- Không sửa các task khác vì thấy tiện.
- Không đổi tên hàm public đang được `window.App` hoặc `index.html` gọi.
- Không đổi cấu trúc dữ liệu Firebase nếu task không ghi rõ.
- Không xóa dữ liệu mẫu, `legacy_v1`, rules hoặc fallback nếu task không yêu cầu.
- Không thay đổi giao diện hiện tại ngoài phạm vi nghiệm thu.
- Caddie handover không còn là tính năng bắt buộc. Mô hình vận hành cho phép nhiều thiết bị dùng cùng mã PIN nhập điểm cho một Flight/Match; không được tự ý triển khai cơ chế bàn giao/thu hồi độc quyền.
- Không nâng cấp dependency tùy tiện.
- Không thêm thư viện mới nếu chưa giải thích lý do và ảnh hưởng bundle.
- Không commit, push hoặc tạo pull request nếu người giao việc không yêu cầu.

### 1.3. Quy tắc code

- Giữ giao diện và thông báo tiếng Việt.
- Dữ liệu người dùng phải được escape/sanitize đúng ngữ cảnh.
- Không dùng `innerHTML` cho dữ liệu chưa kiểm tra.
- Không nuốt lỗi quan trọng bằng `catch {}` nếu người dùng hoặc hệ thống cần biết lỗi.
- Giữ tương thích với Local Mode, RTDB và Firestore nếu task chưa loại bỏ engine nào.
- Không thay đổi hành vi tính điểm chỉ để làm code ngắn hơn.
- Logic nghiệp vụ nên được tách thành hàm thuần nếu có thể.
- Thay đổi async/sync phải kiểm tra race condition, retry và offline queue.

### 1.4. Kiểm tra bắt buộc sau khi sửa

Mỗi task phải chạy:

```powershell
npm test
```

```powershell
npm run build
```

Nếu task liên quan giao diện hoặc luồng runtime, phải chạy thêm:

```powershell
npm run dev
```

Sau đó kiểm tra thủ công đúng luồng liên quan. Nếu không thể chạy vì thiếu Firebase/config/môi trường, phải ghi rõ **chưa kiểm tra được**, không được báo là đã hoàn thành.

### 1.5. Mẫu báo cáo bắt buộc

Model kết thúc task bằng báo cáo theo mẫu:

```text
TASK: <ID và tên task>

ĐÃ LÀM:
- ...

FILE ĐÃ SỬA:
- ...

FILE KHÔNG SỬA NHƯNG ĐÃ KIỂM TRA:
- ...

KIỂM TRA:
- npm test: PASS/FAIL — <kết quả>
- npm run build: PASS/FAIL — <kết quả>
- Kiểm tra thủ công: PASS/FAIL/CHƯA THỰC HIỆN — <chi tiết>

TƯƠNG THÍCH:
- Local Mode: ...
- RTDB: ...
- Firestore: ...
- Offline: ...

RỦI RO CÒN LẠI:
- ...

ĐỀ XUẤT CHO NGƯỜI KIỂM TRA CUỐI:
- ...
```

---

## 2. BỐI CẢNH KIẾN TRÚC HIỆN TẠI

- Frontend: Vite 6, JavaScript thuần, Tailwind/PostCSS.
- UI chính: `index.html`, `js/main.js`, `js/app/`, `js/ui/`.
- Engine: `js/engines/stroke-play-engine.js`, `js/engines/match-play-engine.js`.
- Data layer: `js/services/data-service.js` và các mixin trong `js/services/data/`.
- Backend: Firebase RTDB + Firestore đang chạy song song.
- Public data: Cloudflare Pages Worker trong `public/_worker.js`.
- Offline: `js/services/data/offline-queue.js` và `public/sw.js`.
- Giải kỹ thuật: không hiển thị trên các trang live/public/TV của ứng dụng; được nhập riêng bên ngoài và chỉ để trống trong preview export kết quả để BTC điền thủ công.
- Nhập điểm Caddie: bất kỳ thiết bị nào có mã PIN hợp lệ của nhóm đều có thể vào nhập cho cùng Flight/Match; không có quy trình handover/thu hồi thiết bị cũ.
- Test: Vitest trong `tests/`.
- Build output: `dist/` — không sửa trực tiếp, chỉ sinh bằng build.

### Các module lớn cần cẩn trọng

- `js/services/excel-service.js`
- `js/app/admin-actions.js`
- `js/engines/stroke-play-engine.js`
- `js/services/data/sync-lifecycle.js`
- `js/ui/caddie-ui.js`
- `js/ui/leaderboard/stroke-view.js`

### Chỉ số baseline hiện tại

- Build production hiện đã thành công.
- Test hiện tại: 6 test files, 40 tests passed.
- HTML production khoảng 40 KB raw.
- Main JS khoảng 104 KB gzip.
- Firestore chunk khoảng 56 KB gzip.
- RTDB chunk khoảng 41 KB gzip.
- Có khoảng 81 vị trí dùng `innerHTML` trong `js/`.
- Có nhiều đoạn sử dụng `JSON.parse(JSON.stringify(...))` để clone dữ liệu.

Không được làm tăng đáng kể các chỉ số trên nếu task không có lý do rõ ràng.

---

# 3. THỨ TỰ ƯU TIÊN TỔNG THỂ

## P0 — Bắt buộc trước khi chạy giải thật

1. Hoàn thiện offline/retry/rollback.
2. Dashboard giám sát Caddie và đồng bộ.
3. Audit log và chốt kết quả chính thức.
4. Kiểm tra reload, mất mạng, đổi phiên bản giữa giải.
5. Kiểm tra thực tế trên thiết bị mobile/tablet.

## P1 — Giá trị cao, làm sau P0

1. Chọn và chuẩn hóa engine dữ liệu chính.
2. Tối ưu DOM leaderboard.
3. Tách module lớn theo miền nghiệp vụ.
4. Chuẩn hóa logging và error state.
5. Export kết quả chính thức.
6. TV Mode auto-rotation.

## P2 — Nâng cấp sản phẩm

1. Template giải đấu.
2. Multi-tenant branding.
3. Import golfer có preview/rollback.
4. Phát hiện dữ liệu bất thường.
5. Preview/export kết quả theo file mẫu Word, có khu vực Giải kỹ thuật để trống cho BTC điền bên ngoài.

## P3 — Bảo mật chuyên sâu sau khi luồng nghiệp vụ ổn định

1. PIN ngẫu nhiên.
2. Salt hash PIN.
3. App Check.
4. Session expiration.
5. Loại bỏ `legacy_v1` sau khi migrate đủ dữ liệu.

---

# 4. BA TASK CÓ GIÁ TRỊ CAO NHẤT

## TASK P0.1 — Dashboard giám sát vận hành giải đấu

### Mục tiêu

Tạo màn hình để BTC biết ngay tình trạng các Caddie, Flight/Match, kết nối và queue offline trong thời gian giải đang diễn ra.

### Phạm vi chức năng

Dashboard phải hiển thị tối thiểu:

- Tổng số Caddie đang online.
- Danh sách Caddie đang online/offline.
- Flight/Match mà mỗi Caddie đang phụ trách.
- Thời điểm heartbeat/sync gần nhất.
- Flight/Match chưa nhập đủ hố.
- Flight/Match đang có queue pending.
- Số mutation bị reject.
- Engine hiện tại: Local/RTDB/Firestore.
- Thời điểm dữ liệu cuối cùng được cập nhật.
- Trạng thái failover nếu có.
- Cảnh báo scoring lock/auto-lock.

### Ràng buộc

- Không tạo một kênh realtime riêng cho từng bảng nếu có thể dùng presence/control hiện tại.
- Không làm tăng đáng kể số kết nối RTDB.
- Không cho Caddie đọc dữ liệu admin không cần thiết.
- Dashboard lỗi không được làm ảnh hưởng luồng nhập điểm.
- Nếu thiếu dữ liệu, hiển thị `Chưa xác định`, không hiển thị số liệu giả.

### File có thể liên quan

- `js/app/dashboard-actions.js`
- `js/app/backup-tools.js`
- `js/services/data/sync-rtdb.js`
- `js/services/data/sync-lifecycle.js`
- `js/services/data-service.js`
- `js/ui/admin/`
- `index.html`
- `tests/`

### Nghiệm thu

- Mở dashboard thấy số Caddie và trạng thái chính xác.
- Caddie đổi màn hình hoặc mất kết nối thì dashboard cập nhật.
- Queue pending được hiển thị đúng.
- Dashboard không mở thêm WebSocket cho khán giả.
- Khi dashboard lỗi, Caddie vẫn nhập và đồng bộ điểm bình thường.
- Có test cho việc tổng hợp trạng thái và dữ liệu thiếu.

### Không thuộc task này

- Không sửa PIN.
- Không đổi Firebase Rules.
- Không xây hệ thống notification mới.
- Không làm audit log chi tiết — đó là TASK P0.2.

---

## TASK P0.2 — Audit log và chốt kết quả chính thức

### Mục tiêu

Lưu lại lịch sử thay đổi điểm và phân biệt rõ kết quả đang nhập, tạm thời và chính thức.

### Phần A — Audit log

Mỗi thay đổi điểm quan trọng nên có:

- `eventId`.
- `tournamentSlug`.
- `entityType`: flight hoặc match.
- `entityId`.
- `holeNumber` hoặc phạm vi thay đổi.
- Golfer/player liên quan.
- Giá trị cũ.
- Giá trị mới.
- Người/UID thực hiện.
- Role: caddie/admin/system.
- Thời gian client và server nếu có.
- Nguồn: realtime, offline queue, retry, admin correction.
- Lý do chỉnh sửa nếu là admin.

### Phần B — Trạng thái kết quả

Thiết kế trạng thái rõ ràng:

```text
DRAFT → LIVE → PROVISIONAL → OFFICIAL → ARCHIVED
```

Yêu cầu:

- `DRAFT`: đang cấu hình.
- `LIVE`: đang nhập điểm.
- `PROVISIONAL`: đã hoàn thành nhưng đang chờ BTC xác nhận.
- `OFFICIAL`: đã chốt, chỉ admin có quyền mở khóa.
- `ARCHIVED`: giải đã đóng và chỉ đọc.

### Ràng buộc dữ liệu

- Không phá dữ liệu giải cũ.
- Nếu cần thêm field, phải có default tương thích khi field chưa tồn tại.
- Không cho Caddie tự chuyển sang `OFFICIAL`.
- Không được xóa audit log khi sửa điểm.
- Ghi audit phải fail-safe: nếu audit thất bại, phải có cảnh báo rõ ràng; không âm thầm coi thao tác là đã lưu đầy đủ.

### File có thể liên quan

- `js/services/data/mutations-common.js`
- `js/services/data/mutations-stroke.js`
- `js/services/data/mutations-match.js`
- `js/services/data/sync-rtdb.js`
- `js/services/data/sync-firestore.js`
- `js/app/admin-actions.js`
- `js/app/backup-tools.js`
- `firestore.rules`
- `database.rules.json`
- `tests/`

### Nghiệm thu

- Sửa một điểm tạo được audit event.
- Retry offline không tạo audit event trùng ngoài ý muốn.
- Admin correction yêu cầu lý do.
- Kết quả `OFFICIAL` không thể sửa bằng luồng Caddie.
- Giải cũ không có field mới vẫn mở được.
- Có test cho ghi điểm, retry, reject và chốt/mở khóa.

### Cảnh báo

Đây là task có thể thay đổi cấu trúc dữ liệu. Model phải lập kế hoạch field/schema trước, ghi rõ migration/default behavior và chỉ code sau khi chắc chắn không phá dữ liệu cũ.

---

## TASK P0.3 — Hoàn thiện offline, retry và rollback

### Mục tiêu

Đảm bảo không mất điểm khi mất sóng, reload, chuyển tab, cập nhật Service Worker hoặc server từ chối mutation.

### Phải kiểm tra và bổ sung

1. Match Play mất mạng: enqueue `match_hole`.
2. Timeout rồi nhập lại điểm mới.
3. Server trả `MATCH_LOCKED`.
4. Server trả `permission-denied`.
5. `_applyOfflineQueueOverlay` không để dữ liệu server cũ ghi đè điểm offline.
6. Flush khi thoát màn hình Caddie.
7. Flush trước khi reload cập nhật Service Worker.
8. Flush ở `visibilitychange` và `beforeunload` trong giới hạn browser cho phép.
9. Rollback đúng một hố khi server từ chối.
10. Không mất queue khi `localStorage` đầy.
11. Không xử lý cùng một operation hai lần khi retry.
12. Không tạo điểm nhảy ngược khi nhận snapshot cũ.

### File chính

- `js/services/data/offline-queue.js`
- `js/app/caddie-actions.js`
- `js/services/data/mutations-common.js`
- `js/services/data/mutations-stroke.js`
- `js/services/data/mutations-match.js`
- `js/app/modals-utils.js`
- `public/sw.js`
- `tests/offline-reliability.test.js`

### Nghiệm thu

- Bổ sung ít nhất các test còn thiếu trong roadmap.
- `npm test` xanh.
- Mỗi loại lỗi có trạng thái UI phù hợp.
- Queue không bị xóa trước khi server xác nhận.
- Operation đã thành công không bị gửi lại ngoài ý muốn.
- Build không có warning mới.

---

# 5. CÁC TASK ƯU TIÊN CAO TIẾP THEO

## TASK P1.1 — Chuẩn hóa một engine dữ liệu chính

### Mục tiêu

Giảm nhánh code và rủi ro lệch dữ liệu do chạy đồng thời RTDB + Firestore.

### Hướng mặc định được khuyến nghị

- RTDB là primary engine cho Spark Free và quy mô hiện tại.
- Firestore là fallback trong giai đoạn chuyển tiếp.
- Không xóa Firestore ngay.

### Công việc

1. Đo peak concurrent connections.
2. Đo băng thông RTDB.
3. Đo Firestore reads/writes.
4. Kiểm tra Edge Cache hit/miss.
5. Kiểm tra failover khi một engine lỗi.
6. Xác định dữ liệu nào cần mirror.
7. Viết migration/export/import kiểm chứng được.
8. Chỉ sau khi có số liệu mới đề xuất xóa engine còn lại.

### Nghiệm thu

- Có báo cáo số liệu ít nhất một giải test.
- Không mất dữ liệu khi chuyển engine.
- Caddie, Admin, Portal, TV và Backup đều hoạt động.
- Có phương án rollback.

---

## TASK P1.2 — Tối ưu render Leaderboard bằng keyed patching

### Mục tiêu

Không render lại toàn bộ `tbody` khi chỉ một golfer hoặc match thay đổi.

### Yêu cầu

- Mỗi row có key ổn định: `golferId`, `matchId` hoặc key nghiệp vụ tương đương.
- Giữ lại node không thay đổi.
- Chỉ cập nhật cell bị thay đổi.
- Không mất event handler, focus, scroll position hoặc trạng thái filter.
- Khi đổi filter/division vẫn có thể render lại toàn bộ có chủ đích.
- Có debounce/batch nếu nhiều event đến trong cùng tick.

### File có thể liên quan

- `js/ui/leaderboard/`
- `js/app/navigation.js`
- `js/main.js`
- `tests/`

### Nghiệm thu

- Cập nhật một điểm chỉ thay đổi row/cell liên quan.
- Scroll không bị nhảy về đầu.
- Filter/search vẫn đúng.
- Có benchmark đơn giản với 144 golfer.
- Không giảm độ chính xác xếp hạng.

---

## TASK P1.3 — Tách module lớn theo miền nghiệp vụ

### Mục tiêu

Giảm chi phí bảo trì mà không đổi public API.

### Thứ tự khuyến nghị

1. `excel-service.js` → import/export/schema/validation.
2. `stroke-play-engine.js` → scoring/handicap/countback/prize.
3. `sync-lifecycle.js` → connection/polling/failover/visibility.
4. `caddie-ui.js` → score entry/hole navigation/status.
5. `admin-actions.js` → tournament/roster/tools/backup.

### Quy tắc

- Giữ nguyên export hiện tại hoặc tạo facade tương thích.
- Không đổi field dữ liệu.
- Không trộn refactor với thay đổi nghiệp vụ.
- Mỗi lần chỉ tách một module.
- Sau mỗi lần tách phải chạy test/build.

### Nghiệm thu

- Test cũ vẫn xanh.
- Bundle không tăng bất thường.
- Không còn import vòng.
- Public method của `App` và `DataService` vẫn hoạt động.

---

## TASK P1.4 — Chuẩn hóa logging và trạng thái lỗi

### Mục tiêu

Phân biệt log debug, warning, lỗi nghiệp vụ và lỗi cần người dùng xử lý.

### Yêu cầu

Tạo logger hoặc quy ước thống nhất với các cấp:

```text
DEBUG
INFO
WARN
ERROR
USER_ACTION_REQUIRED
```

Các lỗi phải có:

- `code` ổn định.
- Thông báo cho người dùng.
- Thông tin kỹ thuật cho console/monitoring.
- Có hoặc không retry.
- Có ảnh hưởng dữ liệu hay không.

Không hiển thị stack trace hoặc thông tin kỹ thuật dài cho Caddie.

### Nghiệm thu

- Offline, timeout, permission denied, lock, quota và validation có mã riêng.
- Test có thể kiểm tra error code thay vì phụ thuộc chuỗi message.
- Log test không gây nhiễu không cần thiết.

---

## TASK P1.5 — Export kết quả chính thức

### Mục tiêu

Tạo kết quả có thể dùng để công bố và trao giải, không chỉ export dữ liệu kỹ thuật.

### Output đề xuất

- Kết quả Gross.
- Kết quả Net.
- Kết quả theo division.
- Kết quả Match Play theo ngày.
- Khu vực giải kỹ thuật để trống trong preview, cho phép BTC chọn hiển thị và tự điền sau trong file Word bên ngoài.
- Phiếu kết quả golfer.
- Bảng tổng hợp trao giải.
- Bản in có logo, ngày, sân, format và thời điểm chốt.

### Yêu cầu bắt buộc về file mẫu và preview Word

Khi giao task, người giao việc sẽ cung cấp một file Word mẫu. Model phải:

1. Đọc và phân tích bố cục, placeholder, bảng, tiêu đề, logo và thứ tự nội dung của file mẫu.
2. Tạo cửa sổ preview trước khi export chính thức.
3. Cho phép BTC chọn các phần kết quả muốn đưa vào file Word preview/export.
4. Trong cửa sổ preview vẫn phải có tùy chọn hiển thị mục **Giải kỹ thuật**, nhưng mục này là khu vực để trống/placeholder để BTC nhập thủ công bên ngoài ứng dụng.
5. Không tự tạo hoặc đồng bộ dữ liệu giải kỹ thuật live vào Leaderboard, TV Mode hay các trang khác.
6. Export Word phải giữ đúng bố cục file mẫu trong phạm vi kỹ thuật cho phép; nếu có điểm không thể giữ nguyên, model phải nêu rõ trong báo cáo.
7. Nếu không có dữ liệu hoặc file mẫu trong môi trường phát triển, phải tạo fixture/test tối thiểu và ghi rõ phần chưa kiểm tra được.

### Nghiệm thu

- Có preview trước khi tải file Word.
- Kết quả export khớp Leaderboard tại thời điểm chốt.
- Người dùng có thể bật/tắt các phần export, gồm cả khu vực Giải kỹ thuật để trống.
- Vị trí/khu vực Giải kỹ thuật xuất hiện trong Word nhưng không bị điền dữ liệu live tự động.
- Không xuất PIN hoặc dữ liệu nhạy cảm.
- Có tên file ổn định.
- Có test dữ liệu rỗng, đồng điểm, giải nhiều ngày và 27 hố.
- Có test hoặc kiểm tra đối chiếu với file Word mẫu được giao.

---

## TASK P1.6 — TV Mode auto-rotation

### Mục tiêu

Biến TV Mode thành màn hình broadcast chạy ổn định không cần thao tác liên tục.

### Các tab tối thiểu

1. Best Gross.
2. Best Net.
3. Division A.
4. Division B.
5. Division C.
6. Match Play.

Không thêm tab hoặc dữ liệu Giải kỹ thuật vào TV Mode. Giải kỹ thuật được xử lý riêng bên ngoài ứng dụng và chỉ có khu vực placeholder trong preview/export Word.

### Yêu cầu

- Tự chuyển tab theo chu kỳ cấu hình được.
- Tự cuộn danh sách dài.
- Tạm dừng khi người dùng tương tác.
- Tự tiếp tục sau thời gian chờ.
- Có đồng hồ và trạng thái live.
- Highlight thay đổi thứ hạng.
- Không làm ảnh hưởng màn hình Caddie/Admin.
- Có fallback khi tab không có dữ liệu.

### Nghiệm thu

- Chạy liên tục tối thiểu 30 phút không leak timer rõ rệt.
- Không tạo nhiều timer trùng khi bật/tắt TV Mode.
- Reload vẫn khôi phục được TV Mode nếu đã chọn.
- Màn hình 16:9 và tablet đều đọc được.

---

# 6. CÁC TASK TÍNH NĂNG SẢN PHẨM

## TASK P2.1 — Template giải đấu

Lưu và tạo lại:

- Format.
- Cụm sân.
- Division.
- Luật handicap.
- Countback.
- Prize config.
- Auto-lock.
- Branding.

Template không được chứa PIN thật hoặc dữ liệu golfer của giải cũ.

## TASK P2.2 — Import golfer có preview và rollback

Luồng bắt buộc:

```text
Chọn file → Đọc thử → Mapping cột → Validate → Preview → Xác nhận → Commit
```

Nếu lỗi trong lúc commit, phải có cách báo rõ dữ liệu nào đã ghi và dữ liệu nào chưa ghi.

## TASK P2.3 — Multi-tenant branding

Tách các giá trị hard-code của Dragon Golf Links thành cấu hình branding nhưng vẫn giữ default hiện tại.

Không được làm thay đổi giao diện mặc định nếu chưa cấu hình branding mới.

## TASK P2.4 — Phát hiện dữ liệu bất thường

Cảnh báo:

- Golfer trùng.
- HDC không hợp lệ.
- Điểm vượt cap.
- Flight hoàn thành nhưng còn hố trống.
- Match đã kết thúc nhưng vẫn có mutation.
- Điểm thay đổi liên tục bất thường.
- Golfer xuất hiện nhiều flight.

Đây là cảnh báo cho BTC, không tự động sửa dữ liệu.

### Nguyên tắc nhập điểm từ nhiều thiết bị

- Bất kỳ thiết bị nào có mã PIN nhập điểm hợp lệ của nhóm đều được phép mở cùng Flight/Match để nhập điểm.
- Một Caddie có thể nhập cho cả Flight; không giả định mỗi thiết bị có quyền sở hữu độc quyền.
- Khi thiết bị Caddie gặp sự cố, thiết bị khác trong cùng nhóm chỉ cần dùng mã PIN đã được cấp để tiếp tục nhập.
- Không tạo task Caddie handover, không yêu cầu mã bàn giao một lần, không thu hồi session cũ chỉ vì đổi thiết bị.
- Phải giữ nguyên điểm đã nhập khi nhiều thiết bị lần lượt hoặc đồng thời truy cập.
- Nếu hai thiết bị cùng sửa một hố, hệ thống phải xử lý theo quy tắc hiện tại của ứng dụng và báo lỗi/xung đột rõ ràng nếu không thể xác định giá trị cuối; không tự ý thêm mô hình khóa độc quyền mới.
- Các task sync/offline phải kiểm tra retry, deduplication và race condition trong mô hình nhiều thiết bị cùng PIN.

---

# 7. TASK TỐI ƯU CODE VÀ CSP

## TASK P2.7 — Giảm clone toàn bộ dữ liệu

Thay dần `JSON.parse(JSON.stringify(...))` bằng:

- `structuredClone()` khi phù hợp.
- Clone từng nhánh.
- Patch theo entity.
- Không clone nếu chỉ đọc.

Phải benchmark trước/sau và bảo đảm không mất kiểu dữ liệu cần thiết.

## TASK P2.8 — Rà soát `innerHTML`

Phân loại toàn bộ các điểm sử dụng `innerHTML`:

1. Template tĩnh an toàn.
2. Template có dữ liệu người dùng.
3. SVG/icon cố định.
4. Nội dung cần chuyển sang `textContent`.
5. Nội dung cần sanitizer riêng.

Không sửa hàng loạt mù quáng. Mỗi thay đổi phải có test XSS hoặc test output tương ứng.

## TASK P2.9 — Chuyển inline event sang Event Delegation

Thực hiện theo từng khu vực, không chuyển toàn bộ trong một lần.

Thứ tự:

1. Portal.
2. Leaderboard.
3. Caddie.
4. Admin.
5. Modal.

Dùng `data-action`, `data-id`, `data-role` và listener cấp root. Giữ facade `App.xxx()` trong giai đoạn chuyển tiếp.

## TASK P2.10 — Unit test mở rộng

Bổ sung test cho:

- Stroke Play toàn bộ format.
- Match Play 0.5 UP, Dormie, X&Y, halved.
- Countback khác Par giữa AB/BC/CA.
- System 36.
- Stableford.
- Max Score Cap.
- Start hole shotgun.
- Offline queue.
- Rollback.
- Audit log.
- Chốt kết quả.
- Import/export.
- TV mode timer lifecycle.

---

# 8. BẢO MẬT PIN — LÀM SAU KHI LUỒNG NGHIỆP VỤ ỔN ĐỊNH

Các task dưới đây không được tự ý làm chung với task hiệu năng hoặc refactor lớn.

## TASK P3.1 — PIN Caddie ngẫu nhiên

- Dùng `crypto.getRandomValues`.
- PIN 6 ký tự dễ đọc.
- Không dùng chuỗi tuần tự `1800 + n`.
- Không trùng trong cùng giải.
- Export/in PIN vẫn đúng.

## TASK P3.2 — Salt hash PIN

Trước khi code phải viết thiết kế.

Thiết kế phải giải quyết:

- Salt được lưu ở đâu.
- Client tính hash thế nào.
- Cloudflare Worker endpoint ra sao.
- Rate limit thế nào.
- Fallback khi Worker lỗi.
- Migration hash cũ.
- Không làm lộ salt trong bundle.

## TASK P3.3 — App Check và session expiry

- Monitor trước enforce.
- Có kế hoạch rollback.
- Session có thời hạn.
- Client gia hạn hợp lệ.
- Không làm Caddie đang nhập điểm bị logout đột ngột.

## TASK P3.4 — Loại bỏ legacy_v1

Chỉ làm sau khi:

- Liệt kê toàn bộ giải cũ.
- Backup thành công.
- Migrate và mở đọc kiểm tra.
- Có rollback.
- Có test dữ liệu cũ.

---

# 9. QUY TRÌNH REVIEW CUỐI CÙNG

Sau khi model báo hoàn thành, người kiểm tra cuối phải làm theo thứ tự:

1. Đọc báo cáo của model.
2. Xem `git diff` hoặc toàn bộ file đã sửa.
3. Kiểm tra task có làm đúng phạm vi không.
4. Chạy `npm test`.
5. Chạy `npm run build`.
6. Kiểm tra warning mới.
7. Đọc test mới và xem test có thực sự bắt lỗi hay chỉ kiểm tra implementation.
8. Kiểm tra tương thích Local/RTDB/Firestore.
9. Kiểm tra offline nếu task liên quan sync.
10. Kiểm tra UI runtime nếu task liên quan giao diện.
11. Kiểm tra dữ liệu cũ nếu task thay đổi schema.
12. Đánh dấu task chỉ khi nghiệm thu đầy đủ.

### Không chấp nhận báo cáo dạng

- “Đã sửa xong” nhưng không có file cụ thể.
- “Test pass” nhưng không có lệnh/kết quả.
- “Không ảnh hưởng” nhưng không có kiểm tra.
- “Đã tối ưu” nhưng không có baseline hoặc so sánh.
- “Tương thích” nhưng không kiểm tra Local/RTDB/Firestore.

### Khi phát hiện lỗi lặp lại

Nếu một lỗi xuất hiện lại sau nhiều lần sửa:

1. Dừng việc vá tiếp theo kiểu đoán.
2. Ghi lại reproduction tối thiểu.
3. Xác định layer gây lỗi: UI, state, mutation, sync, rules hay cache.
4. Viết regression test trước.
5. Chỉ sửa sau khi test tái hiện lỗi đã đỏ.
6. Chạy lại toàn bộ test sau khi sửa.
7. Nếu vẫn không giải quyết được, chuyển báo cáo đầy đủ cho người kiểm tra cuối.

---

# 10. MẪU PROMPT GIAO VIỆC CHO MODEL

Copy mẫu dưới đây và thay `<TASK_ID>`:

```text
Bạn đang làm việc trong dự án golf-livescore.

Hãy đọc file KE_HOACH_GIAO_VIEC_AI.md và thực hiện DUY NHẤT TASK <TASK_ID>.
Không làm task khác, không refactor ngoài phạm vi, không thay đổi cấu trúc dữ liệu Firebase nếu task không yêu cầu.

Trước khi code:
1. Đọc phần bối cảnh chung.
2. Đọc các file liên quan trực tiếp.
3. Nêu ngắn gọn file sẽ sửa và tiêu chí nghiệm thu.

Trong khi code:
- Giữ tương thích với API public hiện tại.
- Giữ giao diện và dữ liệu cũ.
- Thêm hoặc cập nhật test phù hợp.
- Không sửa dist trực tiếp.

Sau khi code:
1. Chạy npm test.
2. Chạy npm run build.
3. Nếu là task UI/sync, kiểm tra thủ công luồng liên quan.
4. Báo cáo đúng mẫu ở mục 1.5.
5. Nêu rõ phần nào chưa kiểm tra được và rủi ro còn lại.

Không tự ý commit, push hoặc tạo pull request.
```

---

# 11. BẢNG TIẾN ĐỘ

## P0 — Ổn định vận hành

- [ ] P0.1 Dashboard giám sát vận hành.
- [ ] P0.2 Audit log và trạng thái chốt kết quả.
- [ ] P0.3 Offline/retry/rollback hoàn chỉnh.
- [ ] P0.4 Kiểm tra thực tế trên thiết bị mobile/tablet.
- [ ] P0.5 Kiểm tra cập nhật Service Worker giữa giải.

## P1 — Tối ưu và vận hành nâng cao

- [ ] P1.1 Chuẩn hóa engine dữ liệu chính.
- [ ] P1.2 Keyed patching cho Leaderboard.
- [ ] P1.3 Tách module lớn.
- [ ] P1.4 Chuẩn hóa logging/error state.
- [ ] P1.5 Export kết quả chính thức.
- [ ] P1.6 TV Mode auto-rotation.

## P2 — Tính năng sản phẩm

- [ ] P2.1 Template giải đấu.
- [ ] P2.2 Multi-tenant branding.
- [ ] P2.3 Import golfer preview/rollback.
- [ ] P2.4 Phát hiện dữ liệu bất thường.
- [ ] P2.5 Preview/export Word theo file mẫu, có placeholder Giải kỹ thuật.
- [ ] P2.6 Giảm clone dữ liệu.
- [ ] P2.7 Rà soát innerHTML.
- [ ] P2.8 Event Delegation/CSP strict.
- [ ] P2.9 Unit test mở rộng.

## P3 — Bảo mật sau cùng

- [ ] P3.1 PIN Caddie ngẫu nhiên.
- [ ] P3.2 Salt hash PIN.
- [ ] P3.3 App Check và session expiry.
- [ ] P3.4 PIN Admin mạnh.
- [ ] P3.5 Loại bỏ legacy_v1.

---

# 12. NGUYÊN TẮC KẾT THÚC MỘT TASK

Một task chỉ được đánh dấu hoàn thành khi:

- Đúng phạm vi.
- Có test hoặc kiểm tra phù hợp.
- `npm test` xanh.
- `npm run build` thành công.
- Không có warning mới chưa giải thích.
- Không phá Local Mode.
- Không phá RTDB/Firestore nếu vẫn còn hỗ trợ.
- Không làm mất dữ liệu offline.
- Không phá giao diện hoặc public API.
- Có báo cáo file/rủi ro rõ ràng.
- Người kiểm tra cuối đã xem xét và chấp nhận.
