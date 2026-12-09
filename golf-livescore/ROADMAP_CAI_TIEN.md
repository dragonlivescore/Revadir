# LỘ TRÌNH CẢI TIẾN — DRAGON GOLF LIVESCORE

> Tài liệu giao việc cho các AI model / dev. **Mỗi task là một đơn vị độc lập**, làm xong task nào thì build + test task đó rồi mới sang task khác.
> Giai đoạn hiện tại: **test nội bộ** → ưu tiên tốc độ, độ ổn định, trải nghiệm Caddie. Phần bảo mật PIN để cuối (Giai đoạn 5).

---

## 0. BỐI CẢNH CHUNG (mọi model phải đọc trước khi làm)

### Kiến trúc
- Thư mục dự án: `golf-livescore/` (Vite 6 + Tailwind 3, JS thuần, không framework).
- Build: chạy `build.bat` (dùng Node portable trong `node-v*/`) hoặc `npm run build` → xuất ra `dist/`. Dev: `dev.bat` / `npm run dev` (cổng 5173).
- Deploy: Cloudflare Pages (thư mục `dist/`), có `public/_worker.js` phục vụ `/api/*` (cache dữ liệu công khai, lọc PIN).
- Backend: Firebase gói Spark (miễn phí) — **Firestore + Realtime Database (RTDB)** chạy song song, chọn engine qua `DataService.engine` (`"firestore"` | `"rtdb"` | `"local"`).
- Firebase SDK **compat v10.14.1** nạp từ CDN `gstatic` trong `index.html` (biến toàn cục `window.firebase`). Cấu hình ở `public/firebase-config.js` (không bundle).

### File chính
| File | Vai trò | Kích thước |
|---|---|---|
| `js/main.js` | Đối tượng `App` điều phối UI, state, điều hướng (`window.App`) | ~3.660 dòng |
| `js/services/data-service.js` | `DataService`: Firebase, auth, PIN, sync, offline queue, backup | ~5.320 dòng |
| `js/ui/caddie-ui.js` | Màn hình nhập điểm Caddie | |
| `js/ui/admin-ui.js` | Màn hình quản trị | ~2.200 dòng |
| `js/ui/leaderboard-ui.js` | Bảng xếp hạng | ~1.590 dòng |
| `js/engines/stroke-play-engine.js`, `match-play-engine.js` | Logic tính điểm | |
| `js/services/excel-service.js` | Import/Export Excel | |
| `js/utils/dom.js` | `escapeHtml` và tiện ích DOM | |
| `index.html` | Toàn bộ khung HTML + modal (~92 KB) | |
| `public/sw.js` | Service Worker PWA | |
| `firestore.rules`, `database.rules.json` | Security Rules | |

### Quy tắc bắt buộc cho mọi task
1. **Không đổi cấu trúc dữ liệu Firebase** (đường dẫn, tên field) trừ khi task ghi rõ. Giải đang chạy phải đọc được.
2. **Không sửa `firestore.rules` / `database.rules.json`** trừ khi task ghi rõ.
3. Giữ nguyên giao diện tiếng Việt, giữ tên hàm public trên `App` (vì `index.html` gọi qua `onclick="App.xxx()"`).
4. Sau khi sửa: chạy `npm run build` phải **thành công, không warning mới**; mở `npm run preview` kiểm tra luồng liên quan.
5. Mỗi task kết thúc bằng một đoạn ghi chú ngắn: đã sửa file nào, test thế nào, còn rủi ro gì.

---

## GIAI ĐOẠN 1 — TRẢI NGHIỆM CADDIE (làm trước, tác động lớn nhất)

### Task 1.1 — Giảm độ khựng khi xác thực PIN
**Vấn đề:** `DataService.verifyTournamentPin()` (data-service.js ~dòng 1097–1260) ghi `caddie_sessions/{uid}` **tuần tự** lên Firestore rồi RTDB, mỗi lần `await` một round-trip mạng → khựng 1–2 giây.

**Yêu cầu:**
- Ghi phiên lên **engine đang hoạt động** (`this.engine`) trước và `await` nó (vì cần biết lỗi để báo Caddie).
- Engine còn lại ghi **nền, không await** (fire-and-forget, `.catch` log warning) — vẫn cần ghi để khi đổi engine giữa giải không bị lỗi quyền.
- Tra `pin_claims`: tra engine đang hoạt động trước; chỉ fallback sang engine kia khi không tìm thấy/lỗi (giữ logic hiện tại nhưng đảo thứ tự theo `this.engine`).
- Giữ nguyên toàn bộ mã lỗi trả về (`AUTH_ERR`, `RULES_DENIED`, `NETWORK_ERR`, `CLAIM_NOT_FOUND`…).

**Nghiệm thu:** Nhập PIN đúng → vào màn hình Caddie nhanh hơn rõ rệt (đo `console.time` trước/sau, ghi kết quả vào ghi chú). PIN sai vẫn báo lỗi đúng. Ghi điểm sau khi vào vẫn thành công trên cả 2 engine.

---

### Task 1.2 — Trạng thái "Đang xác thực…" cho modal PIN
**Vấn đề:** `App.submitPinModal()` (main.js ~dòng 3570) chỉ `disabled` nút, không có phản hồi thị giác → Caddie bấm lại nhiều lần.

**Yêu cầu:**
- Khi đang xác thực: nút submit đổi chữ thành `Đang xác thực…` kèm spinner (Tailwind `animate-spin`), input bị `readonly`.
- Chặn submit trùng: thêm cờ `this._pinSubmitting`; phím Enter trong `#pin-modal-input` (index.html ~dòng 1075) cũng phải tôn trọng cờ này.
- Khôi phục chữ gốc của nút trong `finally`.
- Áp dụng tương tự cho luồng deep-link `?pin=` (main.js ~dòng 1067): hiện toast `Đang xác thực mã PIN…`.

**Nghiệm thu:** Bấm submit liên tục chỉ gửi 1 request. Throttle mạng "Slow 4G" trong DevTools thấy spinner rõ ràng.

---

### Task 1.3 — Giữ màn hình Caddie khi reload trang
**Vấn đề:** `activeCaddieFlightId` / `activeCaddieMatchId` chỉ ở RAM (main.js `enterCaddieFlight`/`enterCaddieMatch` ~dòng 1331–1347). Reload, trình duyệt kill tab nền, hay vuốt refresh → về Leaderboard, phải nhập PIN lại.

**Yêu cầu:**
- Khi vào Caddie: lưu `{ slug, entityType, entityId, uid, savedAt }` vào `localStorage` key `dgl_caddie_resume_v1`.
- `exitCaddieMode()` → xóa key.
- Khi tải xong dữ liệu giải (nơi xử lý `_pendingUrlPin` trong main.js ~dòng 1066): nếu có key hợp lệ, cùng `slug`, `savedAt` < 24 giờ, và `DataService.auth.currentUser?.uid === uid` → **tự gọi `enterCaddieFlight/Match`** mà không cần PIN (phiên `caddie_sessions/{uid}` trên server vẫn còn hiệu lực).
- Kiểm tra entity vẫn tồn tại trong `tournament.flights/matches`; không tồn tại → xóa key.
- Phải chờ `onAuthStateChanged` trả user (Firebase Auth khôi phục bất đồng bộ) trước khi so uid — dùng `DataService.onSystemAuthStateChange`.

**Nghiệm thu:** Vào Caddie → F5 → tự quay lại đúng flight, ghi điểm được. Bấm thoát → F5 → về Leaderboard. Đổi sang giải khác → không tự vào.

---

### Task 1.4 — Kiểm tra trải nghiệm mất sóng
**Yêu cầu (chủ yếu kiểm tra + sửa lỗi nếu có):**
- DevTools → Offline khi đang ở màn hình Caddie: nhập điểm 2–3 hố → bật lại mạng → điểm phải đẩy lên đúng (offline queue trong data-service.js ~dòng 680–720).
- Hiển thị rõ badge trạng thái: `Đã lưu` / `Đang chờ gửi (n)` / `Mất kết nối` trên màn hình Caddie (nếu đã có thì kiểm tra hoạt động đúng).
- Reload khi offline: Service Worker phải trả app shell, không màn hình trắng.

**Nghiệm thu:** Ghi lại kịch bản test + kết quả. Không mất điểm nào.

---

## GIAI ĐOẠN 2 — SERVICE WORKER & TRIỂN KHAI

### Task 2.1 — Version cache tự động theo build
**Vấn đề:** `public/sw.js` có `CACHE_NAME = "dragon-livescore-shell-v3"` cố định; file `/assets/*` cũ (hash) tích tụ mãi trong cache sau mỗi lần deploy.

**Yêu cầu:**
- Viết plugin Vite nhỏ trong `vite.config.js` (hook `closeBundle` hoặc `writeBundle`) thay chuỗi `__BUILD_VERSION__` trong `dist/sw.js` bằng timestamp/hash build. Trong `public/sw.js` dùng `const CACHE_NAME = "dragon-livescore-shell-__BUILD_VERSION__";`.
- Khi `activate`, xóa mọi cache khác `CACHE_NAME` (đã có, giữ nguyên).
- Không cache-first các response lỗi / opaque.

**Nghiệm thu:** Build 2 lần → `dist/sw.js` có version khác nhau. Deploy bản mới → DevTools > Application > Cache Storage chỉ còn 1 cache.

---

### Task 2.2 — Thông báo "Có phiên bản mới"
**Vấn đề:** SW dùng `skipWaiting()` + `clients.claim()` → nếu deploy giữa giải, tab Caddie có thể lẫn HTML mới với JS cũ.

**Yêu cầu:**
- Bỏ `self.skipWaiting()` tự động trong `install`; thay bằng lắng nghe message `{ type: "SKIP_WAITING" }`.
- Trong main.js (chỗ `navigator.serviceWorker.register` ~dòng 176): phát hiện `registration.waiting` / `updatefound` → hiện banner nhỏ `Có phiên bản mới — Bấm để cập nhật`. Bấm → gửi `SKIP_WAITING` → `controllerchange` → `location.reload()`.
- **Trước khi reload phải gọi `App.flushAllPendingCaddieDrafts()`** nếu đang ở màn hình Caddie.
- Kết hợp Task 1.3 để reload xong quay lại đúng màn hình.

**Nghiệm thu:** Deploy bản mới khi đang mở app → banner xuất hiện, không tự reload; bấm → lên bản mới, không mất điểm nháp.

---

### Task 2.3 — Header bảo mật & cache cho Cloudflare Pages
**Yêu cầu:** Tạo `public/_headers`:
- Cho mọi route: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: SAMEORIGIN`, `Permissions-Policy` tắt camera/mic/geolocation nếu không dùng.
- `/assets/*`: `Cache-Control: public, max-age=31536000, immutable`.
- `/index.html`, `/sw.js`, `/firebase-config.js`: `Cache-Control: no-cache`.
- CSP: **bắt đầu ở chế độ `Content-Security-Policy-Report-Only`** (vì app dùng nhiều `onclick` inline → cần `'unsafe-inline'` cho script-src lúc này). Whitelist: `self`, `www.gstatic.com`, `fonts.googleapis.com`, `fonts.gstatic.com`, `cdn.sheetjs.com`, `*.googleapis.com`, `*.firebaseio.com`, `*.firebasedatabase.app`, `wss://*.firebasedatabase.app`, `*.firebaseapp.com`.

**Nghiệm thu:** Deploy preview, Console không có lỗi CSP chặn chức năng (Report-Only chỉ cảnh báo). Liệt kê các vi phạm CSP còn lại vào ghi chú để xử lý sau.

---

### Task 2.4 — Dọn dẹp thư mục dự án
- Kiểm tra `.gitignore` đã loại `node-v*/`, `dist/`, `node_modules/`. Thêm `*.zip` (hiện chỉ có `dragonlivescore.zip`, còn `../golf-livescore.zip`).
- Thư mục `old version/` ở gốc: chuyển ra ngoài repo hoặc thêm vào ignore (hỏi chủ dự án trước khi xóa).
- Cập nhật `watch.ignored` trong `vite.config.js` cho khớp.

---

## GIAI ĐOẠN 3 — HIỆU NĂNG TẢI TRANG

### Task 3.1 — Chuyển Firebase compat (CDN) → modular SDK (npm)
**Vấn đề:** 4 file compat từ `gstatic` (~300 KB gzip), không tree-shake, tải tuần tự, phụ thuộc CDN ngoài.

**Yêu cầu:**
- `npm i firebase` (v10.x hoặc v11.x), import modular (`firebase/app`, `firebase/auth`, `firebase/firestore`, `firebase/database`).
- **Cách an toàn:** tạo lớp adapter `js/services/firebase-adapter.js` cung cấp đúng các API mà data-service.js đang dùng (`db.collection().doc().get()`, `rtdb.ref().get/set/on`, `auth.signInAnonymously`, `onAuthStateChanged`…) để **không phải viết lại toàn bộ data-service.js trong một lần**. Hoặc dùng `firebase/compat/*` qua npm làm bước trung gian (vẫn bundle, bỏ CDN) — chấp nhận được cho bước đầu.
- Xóa 4 thẻ `<script src="https://www.gstatic.com/firebasejs/...">` trong `index.html`; giữ `firebase-config.js`.
- Cập nhật `sw.js` (bỏ rule cache gstatic nếu không còn dùng).

**Nghiệm thu:** Toàn bộ luồng chạy được: xem Leaderboard, nhập PIN, ghi điểm (cả Firestore và RTDB), đăng nhập Admin, import Excel, backup. So sánh tổng dung lượng tải trang trước/sau (DevTools Network, ghi vào ghi chú).

> ⚠️ Task rủi ro cao nhất. Làm trên nhánh riêng, test kỹ toàn bộ chức năng trước khi merge.

---

### Task 3.2 — Tách code (lazy load) phần Admin và Excel
**Yêu cầu:**
- `admin-ui.js` và `excel-service.js` chỉ cần khi vào Admin → chuyển sang `await import("./ui/admin-ui.js")` khi `navigate("admin")` hoặc mở modal liên quan.
- SheetJS (`cdn.sheetjs.com`) chỉ nạp khi bấm Import/Export.
- Đảm bảo các `onclick="App.xxx()"` của Admin vẫn hoạt động (App gọi qua module đã load).

**Nghiệm thu:** `dist/assets/` có chunk riêng cho admin; trang Leaderboard/Caddie không tải chunk admin (kiểm tra Network).

---

### Task 3.3 — Giảm kích thước `index.html`
- Rà soát các modal chỉ dùng cho Admin trong `index.html` → chuyển sang render bằng JS trong `admin-ui.js` (đi cùng Task 3.2).
- Mục tiêu: `index.html` < 40 KB. Không thay đổi giao diện.

---

## GIAI ĐOẠN 4 — CHẤT LƯỢNG MÃ NGUỒN

### Task 4.1 — Unit test cho engine tính điểm
**Yêu cầu:**
- `npm i -D vitest`, thêm script `"test": "vitest run"`.
- Viết test cho `stroke-play-engine.js` và `match-play-engine.js`: gross/net, handicap phân bổ theo stroke index, giới hạn điểm (adjusted gross / cap), hố chưa nhập, xếp hạng đồng điểm, match play (up/down, dormie, kết thúc sớm "3&2", halved), bắt đầu từ hố khác 1 (`startHole`), sân 27 hố (`js/config/courses.js`).
- **Không sửa logic engine** trong task này; nếu phát hiện bug → ghi vào ghi chú, đánh dấu test `it.todo`/`it.fails`, báo chủ dự án.

**Nghiệm thu:** `npm test` xanh; độ phủ các hàm export chính.

---

### Task 4.2 — Rà soát XSS ở `innerHTML`
- Có ~64 chỗ dùng `innerHTML`. Rà từng chỗ: mọi dữ liệu do người dùng nhập (tên golfer, tên giải, tên flight, đội, ghi chú, dữ liệu Excel) **phải qua `escapeHtml`** (`js/utils/dom.js`).
- Xuất danh sách chỗ đã sửa. Test bằng cách đặt tên golfer `<img src=x onerror=alert(1)>` → không được bật alert ở Leaderboard, Caddie, Admin, scorecard modal, file Excel xuất ra.

---

### Task 4.3 — Tách `data-service.js` thành module
**Yêu cầu:** Tách theo nhóm chức năng, **giữ nguyên API của đối tượng `DataService`** (dùng mixin/`Object.assign`):
- `services/data/auth.js` (auth, system admin)
- `services/data/pin.js` (verifyTournamentPin, computePinHash, vault)
- `services/data/sync.js` (subscribe/listen Firestore & RTDB)
- `services/data/offline-queue.js`
- `services/data/backup.js`
- `services/data/migration.js` (legacy_v1 → sharded_v2)

Làm **sau** Task 4.1 (có test làm lưới an toàn) và **sau** Task 3.1. Không đổi hành vi.

### Task 4.4 — Tách `main.js` tương tự
- Nhóm: điều hướng/view, caddie actions, admin actions, modal, tiện ích. Giữ `window.App` với đủ method cũ.

### Task 4.5 (cân nhắc) — Chọn một engine dữ liệu duy nhất
- Hiện chạy song song Firestore + RTDB → logic và Rules gấp đôi. Đánh giá (chỉ viết báo cáo, **chưa thực thi**): chi phí đọc/ghi gói Spark cho 1 giải ~36 Caddie + ~200 khán giả, độ trễ, độ phức tạp. Đề xuất giữ engine nào và kế hoạch chuyển đổi.

---

## GIAI ĐOẠN 5 — BẢO MẬT PIN (làm sau cùng, trước khi dùng cho giải thật công khai)

> Lý do để cuối: hiện test nội bộ. Nhưng **bắt buộc hoàn thành trước giải thật** vì PIN Caddie hiện có thể bị dò ra (4 số tuần tự + công thức băm công khai + `pin_claims` đọc được bởi mọi user ẩn danh).

### Task 5.1 — Sinh PIN ngẫu nhiên, khó đoán
- Thay logic sinh PIN tuần tự `1800 + n` (admin-ui.js ~dòng 651–653, và nơi tạo match trong data-service.js) bằng PIN ngẫu nhiên **6 ký tự** từ bảng chữ `23456789ABCDEFGHJKMNPQRSTUVWXYZ` (bỏ 0/O/1/I/L), dùng `crypto.getRandomValues`, đảm bảo không trùng trong giải.
- Thêm nút Admin "Sinh lại toàn bộ PIN ngẫu nhiên" (cập nhật cả `private_pins/vault` và `pin_claims` qua hàm đồng bộ PIN sẵn có).
- `_normalizePinValue` đã uppercase + bỏ khoảng trắng → giữ nguyên.
- Kiểm tra in phiếu PIN / xuất Excel PIN vẫn đúng.

### Task 5.2 — Salt bí mật theo giải trong hash PIN
- Hiện hash = `SHA256("dgl_pin_v2:{slug}:{pin}")` — công thức lộ trong bundle.
- Thêm `pinSalt` ngẫu nhiên (32 ký tự) lưu trong `private_pins/vault` (chỉ admin đọc). Công thức mới: `dgl_pin_v3:{slug}:{pinSalt}:{pin}`.
- ⚠️ Vấn đề: Caddie không đọc được salt → **không tự tính hash được**. Giải pháp khả thi trên gói Spark: dùng **Cloudflare Worker** (`public/_worker.js`) endpoint `POST /api/pin-hash` giữ salt (biến môi trường Cloudflare, không phải trong Firestore) trả về hash; có rate-limit theo IP. Model làm task này phải **viết đề xuất thiết kế trước, chờ duyệt rồi mới code**.

### Task 5.3 — Bật Firebase App Check
- Bật App Check với reCAPTCHA Enterprise / v3 cho Web, thêm khởi tạo App Check trong client.
- Chạy chế độ "monitor" 1–2 tuần, sau đó "enforce" cho Firestore, RTDB, Auth.
- Hướng dẫn cấu hình Console ghi vào `HUONG_DAN_FIREBASE_CLOUDFLARE.md`.

### Task 5.4 — Tăng cường PIN Admin giải
- Bắt buộc PIN Admin ≥ 8 ký tự (kiểm tra ở form tạo giải admin-ui.js ~dòng 2143 và cài đặt giải).
- Xóa / đổi mặc định `adminPin: "8386"` trong dữ liệu giải mẫu (data-service.js ~dòng 186) sang giá trị ngẫu nhiên. `DEFAULT_LOCAL_DEMO_PASS` (dòng 51) chỉ dùng Local Mode — giữ nhưng ghi chú rõ.
- Cân nhắc: cho phép tắt hẳn đăng nhập Admin bằng PIN, chỉ dùng Email/Password (tuỳ chọn trong settings).

### Task 5.5 — Loại bỏ chế độ `legacy_v1`
- Fallback trong `verifyTournamentPin` (data-service.js ~dòng 1303+) so PIN với dữ liệu công khai của giải cũ.
- Liệt kê các giải còn `legacy_v1`, migrate sang `sharded_v2` bằng công cụ sẵn có trong Admin, sau đó xóa nhánh fallback (giữ cho Local Mode).

### Task 5.6 — Hạn chế dò PIN qua Rules
- Thêm thời hạn cho `caddie_sessions` (field `expiresAt`, Rules kiểm tra `request.time < expiresAt`, ví dụ 18 giờ) — client gia hạn khi Caddie còn hoạt động (kết hợp Task 1.3).
- Cập nhật cả `firestore.rules` và `database.rules.json`, test bằng Firebase Emulator trước khi deploy Rules.

---

## GIAI ĐOẠN 6 — TỐI ƯU CODE & KIỂM THỬ MỞ RỘNG (LÀM SAU)

### Task 6.1 — Tách các module lớn & gom helper ghi 3 DB *(Đã hoàn thành)*
- Tách `js/services/data/mutations.js` (1.673 dòng) thành `mutations-common.js` (kèm helper chung `_writeEntityPatchRemote` & `_applyEntityLockPatch` cho cả 3 nhánh RTDB / Firestore Sharded v2 / Legacy v1), `mutations-stroke.js`, `mutations-match.js`.
- Tách `js/services/data/sync.js` (1.661 dòng) thành `sync-lifecycle.js`, `sync-rtdb.js`, `sync-firestore.js`.
- Tách `js/ui/leaderboard-ui.js` (1.928 dòng) thành `js/ui/leaderboard/{helpers,stroke-view,match-view,scorecard-modal}.js`.
- Tách `js/ui/admin-ui.js` (2.580 dòng) thành `js/ui/admin/{helpers,setup-view,roster-view,tools-view,dashboard-create}.js`.

### Task 6.2 — Tăng khả năng tách rời & kiểm thử (Pure Functions + cân nhắc bỏ `onclick` inline)
- **Mức độ ưu tiên:** Thấp — chỉ thực hiện khi đã ổn định qua vài giải hoặc chuẩn bị bật CSP strict (bỏ `unsafe-inline`).
- **Bước 1 (An toàn, làm trước):** Tách các đoạn logic nghiệp vụ phức tạp trong `DataService` (mixin) ra thành **hàm thuần (pure function)** không phụ thuộc `this` / `window` / `localStorage`, ví dụ:
  - `mergeOfflineQueueOp(prevOp, incomingOp)`
  - `resolveRtdbTransportMode(clientContext, authStatus)`
  - `buildEntityLockUpdates(entityType, entityId, lockPatch, isAdmin)`
  - Thêm helper `DataService.resetForTesting()` để viết unit test sạch không cần mock thủ công nhiều biến trạng thái.
- **Bước 2 (Tùy chọn dài hạn — chi phí cao):** Chuyển dần các `onclick="App.xxx()"` / `oninput="App.xxx()"` inline trong `index.html`, `admin-templates.js`, `leaderboard/*`, `admin/*`, `caddie-ui.js` sang **Event Delegation** (`data-action="..."` + 1 listener cấp root) để đủ điều kiện siết CSP `script-src` bỏ `'unsafe-inline'`.
- **Lưu ý rủi ro:** Không làm Bước 2 ngay trước ngày có giải vì chạm hàng trăm nút bấm UI; cần test thủ công toàn bộ modal và form khi thực hiện.

### Task 6.3 — Mở rộng bộ Unit Test cho Offline Queue & Luồng Caddie
- **Hiện trạng:** Đã có `tests/offline-reliability.test.js` (8 test phủ `flushFlightHoleDraft`, `commitFlightHoleAndAdvance`, race `flushOfflineQueue`, gộp `nextFinishedAt`/`autoStartHole`, server reject, xóa queue sau ghi trực tiếp, `isTransientNetworkError`, `QuotaExceededError` + fallback RAM).
- **Cần bổ sung thêm để khóa chặt 100% luồng ngoại tuyến:**
  1. Test luồng `scoreHole` (Match Play) khi mất mạng (enqueue `match_hole`), khi timeout 8s rồi sửa lại điểm mới, và khi server trả `MATCH_LOCKED` / `permission-denied`.
  2. Test `_applyOfflineQueueOverlay` khi tải lại trang hoặc nhận bản dữ liệu cũ từ server giữa lúc mất sóng (đảm bảo điểm offline trong queue không bị ghi đè ngược trên màn hình Caddie).
  3. Test `flushAllPendingCaddieDrafts` khi Caddie thoát màn hình nhập điểm hoặc khi trình duyệt nhận sự kiện `beforeunload` / cập nhật Service Worker.
  4. Test `mutations-stroke.js` & `mutations-match.js` đi qua helper `_writeEntityPatchRemote` trên cả 3 chế độ (`rtdb`, `firestore sharded_v2`, `firestore legacy_v1`) và rollback phẫu thuật đúng 1 hố khi server từ chối.

---

## THỨ TỰ ĐỀ XUẤT & PHỤ THUỘC

```mermaid
flowchart LR
  T11["1.1 Giảm khựng PIN"] --> T12["1.2 Spinner PIN"]
  T12 --> T13["1.3 Giữ màn hình khi reload"]
  T13 --> T14["1.4 Test mất sóng"]
  T13 --> T22["2.2 Banner bản mới"]
  T21["2.1 Version cache SW"] --> T22
  T23["2.3 _headers"]
  T24["2.4 Dọn thư mục"]
  T41["4.1 Unit test engine"] --> T43["4.3 Tách data-service"]
  T31["3.1 Firebase modular"] --> T32["3.2 Lazy load Admin"]
  T32 --> T33["3.3 Thu gọn index.html"]
  T31 --> T43
  T43 --> T44["4.4 Tách main.js"]
  T42["4.2 Rà XSS"]
  T44 --> P5["Giai đoạn 5: Bảo mật PIN"]
```

| Có thể làm song song | Ghi chú |
|---|---|
| 1.1, 2.1, 2.3, 2.4, 4.1, 4.2 | Ít đụng file chung |
| 1.2 + 1.3 | Cùng sửa `main.js` → giao cho **cùng một model** hoặc làm tuần tự |
| 3.1 | Làm riêng một nhánh, không chạy song song với 4.3 |

## MẪU GIAO VIỆC CHO MODEL

```
Bạn đang làm việc trên dự án golf-livescore (d:\Projects\golf-livescore-framework\golf-livescore).
Đọc file ROADMAP_CAI_TIEN.md, mục "0. BỐI CẢNH CHUNG" và thực hiện DUY NHẤT Task <X.Y>.
Tuân thủ "Quy tắc bắt buộc". Không làm task khác. Khi xong: chạy npm run build,
tóm tắt các file đã sửa, cách test, rủi ro còn lại, và đánh dấu [x] task trong bảng tiến độ bên dưới.
```

## BẢNG TIẾN ĐỘ

- [x] 1.1 Giảm khựng xác thực PIN
- [x] 1.2 Trạng thái "Đang xác thực…"
- [x] 1.3 Giữ màn hình Caddie khi reload
- [x] 1.4 Kiểm tra mất sóng & sửa lỗi ngoại tuyến
- [x] 2.1 Version cache SW tự động
- [x] 2.2 Banner "Có phiên bản mới"
- [x] 2.3 `_headers` bảo mật & cache
- [x] 2.4 Dọn thư mục dự án
- [x] 3.1 Firebase modular SDK
- [x] 3.2 Lazy load Admin/Excel
- [x] 3.3 Thu gọn index.html
- [x] 4.1 Unit test engine
- [x] 4.2 Rà soát XSS
- [x] 4.3 Tách data-service.js
- [x] 4.4 Tách main.js
- [x] 4.5 Báo cáo chọn 1 engine
- [ ] 5.1 PIN ngẫu nhiên
- [ ] 5.2 Salt hash PIN (thiết kế trước)
- [ ] 5.3 App Check
- [ ] 5.4 PIN Admin mạnh
- [ ] 5.5 Bỏ legacy_v1
- [ ] 5.6 Thời hạn caddie_sessions
- [x] 6.1 Tách module lớn (`mutations`, `sync`, `leaderboard-ui`, `admin-ui`) & gom helper ghi 3 DB
- [ ] 6.2 Tách pure functions & cân nhắc bỏ `onclick` inline (CSP strict)
- [ ] 6.3 Mở rộng unit test Match Play offline, overlay & rollback phẫu thuật
