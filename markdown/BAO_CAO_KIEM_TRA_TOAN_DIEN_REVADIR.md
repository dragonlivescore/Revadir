# Báo Cáo Kiểm Tra Toàn Diện Dự Án Revadir (Dragon Golf Links 27-Hole Live Score)

- **Kho mã nguồn**: `dragonlivescore/Revadir` — nhánh `main` (khảo sát gốc tại commit `572e044`)
- **Phạm vi kiểm tra**: Toàn bộ Frontend SPA, Engine tính điểm (Stroke Play / Match Play / Team / Peoria), PocketBase `pb_hooks` & `pb_migrations`, Cloudflare Pages `_worker.js`, Service Worker PWA, quy trình CI/CD và tương thích trình duyệt khắt khe (**iOS Safari / PWA / Zalo In-App WKWebView**).
- **Trạng thái thực thi**:
  - **Đợt 1 (`C-01`, `C-02`, `C-03`, `H-01`, `H-05`)**: **ĐÃ HOÀN THÀNH 100%, ĐÃ KIỂM TRA ĐỘC LẬP 2 VAI, ĐÃ CẬP NHẬT VPS & DEPLOY FRONTEND** *(chi tiết tại Mục 10 bên dưới)*.
  - **Đợt 2 (`H-03`, `H-04`, `M-01`, `M-02`, `M-03`, `M-04`)**: **CHỜ THỰC THI TIẾP**.
  - **Đợt 3 (`H-02`, `H-06`, `L-01`)**: **CHỜ THỰC THI TIẾP**.

---

## 1. Kết Quả Kiểm Thử Tự Động & Chất Lượng Nền Tảng

Trước khi kiểm tra thủ công từng dòng mã, toàn bộ hệ thống kiểm định tự động đã được chạy thực tế trên máy ảo kiểm thử:

| Hạng mục kiểm định | Lệnh thực thi | Kết quả | Chi tiết ghi nhận |
| :--- | :--- | :---: | :--- |
| **ESLint & Cú pháp Hook/Worker** | `npm run lint` & `node --check` | **ĐẠT** | 0 lỗi cú pháp trên toàn bộ `js/`, [`_worker.js`](../public/_worker.js), `pb_hooks/*.js`, `pb_migrations/*.js`. |
| **Định dạng mã nguồn** | `npm run format:check` | **ĐẠT** | 197/197 tệp chuẩn Prettier. |
| **Unit & Integration Tests** | `npm run test:coverage` | **ĐẠT (489/489)** | 52/52 bộ test Vitest xanh; độ phủ: Statements **64.42%**, Branches **63.25%**, Functions **67.73%**. |
| **Kiểm định Bundle & Ngân sách** | `npm run analyze && npm run budget:check` | **ĐẠT (Sát trần)** | Initial JS Gzip `194.14 KB / 200 KB` (**97.1%**); `core-shell` raw `494.88 KB / 500 KB` (**99.0%**); 4 cảnh báo circular chunk & 1 cảnh báo CSS lỗi cú pháp. |
| **E2E Smoke (Chromium)** | `npx playwright test --browser=chromium` | **ĐẠT (10/10)** | Toàn bộ luồng TV SSE, Caddie nhập điểm, HTTP 409 Dead-Letter, Admin sửa điểm + Audit, Official Export đều xanh (24.7s). |
| **E2E Smoke (WebKit / Safari Engine)** | `npx playwright test --browser=webkit` | **8/10 ĐẠT, 2 LỖI** | Test #1 và #6 thất bại sau khi [`sw.js`](../public/sw.js) kích hoạt trên WebKit (chi tiết ở Mục 6.5 & 7.2). |
| **GitHub Actions (Production)** | `gh run list` | **XANH** | `CI Quality & E2E Gates`, `Auto Deploy`, `Nightly Load Test (Staging)` gần nhất đều thành công. |

> [!TIP]
> **Điểm sáng kiến trúc rất đáng ghi nhận của dự án**:
> - Kiến trúc tách biệt rạch ròi 3 lớp bảo mật cho **Match Play Ngày 2/3** và **Peoria ẩn HDC** từ PocketBase hooks ([`dgl_public.pb.js`](../pocketbase/pb_hooks/dgl_public.pb.js)) đến Cloudflare Edge Cache ([`_worker.js`](../public/_worker.js)) và UI.
> - Tối ưu băng thông cực tốt: Viewer đọc qua Cloudflare Edge Cache (`0 WebSocket`), Caddie chỉ mở SSE hẹp trên đúng 1 bản ghi Flight/Match, và giao diện Caddie v2 patch DOM cục bộ không gây nháy phím.
> - Luồng Quét thẻ điểm giấy AI ([`scorecard-scan-model.js`](../js/ui/admin/scorecard-scan-model.js)) thiết kế đối chiếu toán học 3 tầng (`Gross - Par == Over`, tổng 9/18 hố, khóa số hố thực `"1".."27"` chống tráo sân `CA`) và giải phóng bộ nhớ Canvas/Blob rất bài bản.

---

## 2. Tổng Hợp Danh Mục Vấn Đề Phát Hiện (Phân Loại Theo Mức Độ Nghiêm Trọng)

| Mã | Mức độ | Trạng thái | Trụ cột ảnh hưởng | Tóm tắt vấn đề |
| :---: | :---: | :---: | :--- | :--- |
| **C-01** | **CRITICAL** | **ĐÃ XONG (Đợt 1)** | Vận hành / Admin & Caddie | Admin sửa thông tin golfer / xác nhận thẻ giấy trên PocketBase ghi đè toàn bộ điểm `scores` của cả 36–60 Flight bằng bản chụp bộ nhớ cũ, gây **mất điểm live của Caddie trên sân**. |
| **C-02** | **CRITICAL** | **ĐÃ XONG (Đợt 1)** | Caddie & iOS Safari / Zalo | Tự động khôi phục phiên Caddie (`_tryResumeCaddieSession`) **luôn thất bại 100% khi chạy PocketBase**, đẩy Caddie văng ra màn hình BXH mỗi khi iPhone tải lại tab + nạp thừa 358 KB Firebase SDK. |
| **C-03** | **CRITICAL** | **ĐÃ XONG (Đợt 1)** | Vận hành / Mã PIN | Lỗi mạng thoáng qua khi đọc `private_pins` khiến lệnh lưu của Admin gửi `pinClaims: {}` lên `sync-tournament`, **xóa sạch toàn bộ PIN giải và đá văng mọi Caddie đang chấm điểm**. |
| **H-01** | **HIGH** | **ĐÃ XONG (Đợt 1)** | Caddie / Wi-Fi Clubhouse | Rate-limit PIN gộp theo IP NAT (`5 lần sai / 15 phút`) và không reset `failCount` sau khi hết khóa 2 phút, gây **khóa dây chuyền toàn bộ Caddie dùng chung Wi-Fi Clubhouse / 4G CGNAT** giờ xuất phát. |
| **H-02** | **HIGH** | Chờ Đợt 3 | Vận hành / Excel Import | Thông báo xuất danh sách golfer hướng dẫn *"sửa xong tải lên lại ở bước 2"*, nhưng nạp lại ở chế độ mặc định (`replace`) **xóa trắng 100% điểm các hố (`scores: {}`)**. |
| **H-03** | **HIGH** | Chờ Đợt 2 | Người xem / TV Mode Gala | Mở **TV Mode** từ trình duyệt đã mở khóa Admin làm **lộ toàn bộ HDC ngầm, hạng Net và giải thưởng Peoria** lên màn LED Gala trước giờ công bố. |
| **H-04** | **HIGH** | Chờ Đợt 2 | iOS Safari / Zalo WebView | Còn **27 điểm gọi `window.prompt` / `window.confirm` / `window.alert`** (đặc biệt `window.prompt` gọi trong `setTimeout` khi sửa điểm và `window.confirm` khi Caddie khóa bảng điểm), bị chặn âm thầm trên Zalo WKWebView / iOS. |
| **H-05** | **HIGH** | **ĐÃ XONG (Đợt 1)** | Vận hành / Quét thẻ AI | Script cài đặt VPS [`setup-vps-gemini.ps1`](../scripts/setup-vps-gemini.ps1#L24) đặt mặc định model không tồn tại `gemini-3.5-flash-lite` (HTTP 404). |
| **H-06** | **HIGH** | Chờ Đợt 3 | Vận hành / CI-CD & Failover | `deploy.yml` chạy song song không chờ `ci.yml` pass, restart PocketBase làm rớt SSE và thiếu cơ chế tự tải lại khi lệch hash lazy chunk; auto-failover từng máy sang RTDB có nguy cơ **split-brain 5 phút** và Caddie không có phiên Firebase để ghi tiếp lên RTDB. |
| **M-01** | **MEDIUM** | Chờ Đợt 2 | iOS Safari UX | Các ô tìm kiếm BXH (`#stroke-search-input`) và `<select>` hố xuất phát / sửa điểm quét thẻ dùng cỡ chữ `11px–12px` (`< 16px`), khiến **iOS Safari tự phóng to (auto-zoom) làm vỡ bố cục cố định**. |
| **M-02** | **MEDIUM** | Chờ Đợt 2 | iOS Safari / BFCache & 4G | Sự kiện `pageshow (persisted)` bỏ sót hoàn toàn nhánh PocketBase; sự kiện `online` bỏ qua việc kéo dữ liệu mới khi `view === "caddie"`, dễ treo dữ liệu cũ sau khi iPhone rớt sóng hoặc vuốt Back. |
| **M-03** | **MEDIUM** | Chờ Đợt 2 | Người xem / Match Play & TV | BXH Match Play có logic lọc tìm kiếm nhưng **quên render ô `<input>` tìm kiếm**; tab Ngày 2 đang khóa và bảng Đồng Đội trống trên TV hiện nút **"Mở trang Admin"** cho khán giả công khai. |
| **M-04** | **MEDIUM** | Chờ Đợt 2 | Safari / Clipboard | Nút `"Copy bảng màu cho Excel"` gọi `navigator.clipboard.write()` **sau lệnh `await import()`**, làm mất quyền user-gesture trên Safari/iOS (`NotAllowedError`). |
| **L-01** | **LOW** | Chờ Đợt 3 | Build / CSS / HTML Hygiene | Tailwind quét nhầm regex `[-:·•]` sinh CSS lỗi cú pháp `{-: ·•}`; thẻ `<img src="">` rỗng trong [`index.html`](../index.html#L731-L734); `core-shell` chạm **99.0%** trần ngân sách 500 KB và có 4 vòng lặp circular chunk. |

---

## 3. Phân Tích Chi Tiết — Trải Nghiệm Người Xem & TV Mode

### 3.1. [H-03] Lộ kết quả bí mật Peoria trên màn hình LED / TV Gala khi mở từ máy Admin
- **Vị trí mã nguồn**:
  - [`stroke-view.js`](../js/ui/leaderboard/stroke-view.js#L227-L229) (`renderStrokeLeaderboard`)
  - [`tv-mode.js`](../js/app/tv-mode.js#L95-L157) (`buildTvRotationSequence`) và [`tv-mode.js`](../js/app/tv-mode.js#L436-L537) (`detectTvTickerEvents`)
- **Nguyên nhân gốc**:
  - Tại [`stroke-view.js`](../js/ui/leaderboard/stroke-view.js#L227), cờ `isAdminViewer` chỉ kiểm tra `Boolean(app?.state?.adminUnlocked || app?.state?.systemAdminLoggedIn)` mà **không loại trừ khi `app.state.tvMode === true`**.
  - Ngoài ra, [`detectTvTickerEvents`](../js/app/tv-mode.js#L436-L537) vẫn phát băng rôn ticker *New Leader / Birdie / Eagle* trực tiếp từ `app.state.evaluation` ngay cả khi giải Peoria đang ẩn kết quả.
- **Tác động thực tế**: Trong tiệc Gala Dinner, nhân viên BTC thường dùng chính chiếc laptop cắm dây HDMI ra màn LED sân khấu để đăng nhập Admin kiểm tra bảng điểm lần cuối rồi bấm nút **"Màn hình TV"**. Toàn bộ HDC Peoria bí mật, điểm Net và danh sách người đoạt giải sẽ hiển thị công khai lên màn hình LED trước khi MC công bố (`revealPublic = true` hoặc `OFFICIAL`).
- **Điểm phụ trên TV công khai (chưa đăng nhập Admin)**: Khi giải Peoria đang ẩn, phần thân TV hiển thị thẻ khóa Peoria nhưng [`buildTvRotationSequence`](../js/app/tv-mode.js#L95-L157) vẫn xoay nhãn góc phải `#tv-active-tab-badge` qua *Best Gross → Best Net → Bảng A → Bảng B* mỗi 12 giây trong khi màn hình bên dưới đứng yên một nội dung.
- **Khuyến nghị xử lý**: Khi `app.state.tvMode === true`, luôn cưỡng bức chế độ hiển thị công khai (`isAdminViewer = false`), tắt ticker điểm Net/Leader khi Peoria chưa công bố, và khóa chuỗi xoay vòng TV ở 1 trang thông báo duy nhất cho tới khi `peoriaRevealed === true`.

### 3.2. [M-03] BXH Match Play thiếu ô tìm kiếm Golfer/Trận & lộ nút kêu gọi Admin cho khán giả
- **Vị trí mã nguồn**:
  - [`match-view.js`](../js/ui/leaderboard/match-view.js#L518-L554)
  - [`matchplay-templates.js`](../js/ui/matchplay-templates.js#L8-L40)
  - [`team-view.js`](../js/ui/leaderboard/team-view.js#L437-L448)
  - [`style.css`](../style.css#L689-L695) & [`stroke-view.js`](../js/ui/leaderboard/stroke-view.js#L819-L823)
- **Chi tiết 4 bất cập giao diện Người xem**:
  1. **Thiếu ô tìm kiếm Match Play**: [`match-view.js`](../js/ui/leaderboard/match-view.js#L532) đã viết sẵn bộ lọc `app.state.matchSearchQuery` theo tên golfer và mã trận, nhưng [`matchplay-templates.js`](../js/ui/matchplay-templates.js#L8-L24) **không hề render thẻ `<input>` tìm kiếm**. Với giải CLB Đối kháng 24–40 trận, người xem trên điện thoại phải cuộn rất dài để tìm trận của mình.
  2. **Lộ nút `"Mở trang Admin"` khi bấm tab `"Ngày 2 🔒"`**: Khi khán giả bấm vào tab Ngày 2 đang khóa bảo mật ([`match-view.js`](../js/ui/leaderboard/match-view.js#L522-L528)), hệ thống bật `#matches-empty` kèm nguyên nút cam **`[Mở trang Admin]`** ([`matchplay-templates.js`](../js/ui/matchplay-templates.js#L39)) dẫn thẳng tới hộp thoại nhập PIN Admin.
  3. **TV Mode xoay vào tab Đồng Đội trống**: [`buildTvRotationSequence`](../js/app/tv-mode.js#L144-L149) chỉ kiểm tra `settings.teamCompetition?.enabled` mà không kiểm tra `teamCompetition.totalAssignedGolfers > 0`, khiến màn TV công khai xoay sang thông báo nhắc Admin vào gán đội hình.
  4. **Hộp rỗng `#stroke-leaderboard-body` chiếm nửa màn hình TV khi tab chưa có golfer**: Quy tắc CSS `body.tv-mode #stroke-leaderboard-body { flex: 1 1 0% }` ([`style.css`](../style.css#L689)) không kèm `:not(:empty)`, trong khi [`stroke-view.js`](../js/ui/leaderboard/stroke-view.js#L819-L823) chỉ xóa `innerHTML = ""` mà không thêm class `hidden`, đẩy thông báo `#stroke-empty-state` tụt xuống đáy màn hình TV.

---

## 4. Phân Tích Chi Tiết — Trải Nghiệm Người Nhập Điểm (Caddie & Admin)

### 4.1. [C-01] Admin sửa thông tin Golfer hoặc bấm "Đã đối chiếu thẻ giấy" ghi đè mất điểm Live của Caddie trên toàn sân
- **Vị trí mã nguồn**:
  - [`mutations-stroke.js`](../js/services/data/mutations-stroke.js#L38-L43) (`upsertFlight`), [`#L118-L124`](../js/services/data/mutations-stroke.js#L118-L124) (`updateFlightMeta`), [`#L363-L367`](../js/services/data/mutations-stroke.js#L363-L367) (`swapFlightPlayers`), [`#L473-L478`](../js/services/data/mutations-stroke.js#L473-L478) (`deleteFlight`), [`#L1323-L1327`](../js/services/data/mutations-stroke.js#L1323-L1327) (`batchUpdateFlightTeamDivisions`), [`#L1407-L1411`](../js/services/data/mutations-stroke.js#L1407-L1411) (`batchRenamePlayerClubs`), [`#L1433-L1461`](../js/services/data/mutations-stroke.js#L1433-L1461) (`setFlightPlayersPaperVerified`)
  - [`mutations-match.js`](../js/services/data/mutations-match.js#L80-L85) (`updateMatchMeta`), [`#L157-L161`](../js/services/data/mutations-match.js#L157-L161) (`upsertMatch`), [`#L202-L206`](../js/services/data/mutations-match.js#L202-L206) (`deleteMatch`)
  - [`mutations-common.js`](../js/services/data/mutations-common.js#L1137-L1142) (`setGlobalScoringLock`)
  - [`migration.js`](../js/services/data/migration.js#L161-L168) (`_writeFullTournamentToPocketBase`)
  - [`dgl_public.pb.js`](../pocketbase/pb_hooks/dgl_public.pb.js#L416-L533) (`POST /api/dgl/admin/sync-tournament`)

```mermaid
sequenceDiagram
    participant C as "Caddie Flight 25 (Đang ở Hố 17)"
    participant PB as "PocketBase SQLite (VPS)"
    participant A as "Máy Admin Bàn Thư Ký (Quét thẻ Flight 01)"
    C->>PB: POST /api/dgl/flight-hole (Flight 25 - Hố 17: 4,5,4,4) -> rev = 19
    Note over PB,A: Gói SSE tới máy Admin trễ 1-3 giây (hoặc tab Admin vừa wake)
    A->>PB: Bấm "Xác nhận thẻ sạch" Flight 01 -> gọi updateFlightMeta()
    Note over A,PB: Gửi TOÀN BỘ 36 Flights (kèm Flight 25 bản cũ chưa có Hố 17!)
    PB->>PB: sync-tournament ghi đè rec.set("scores", fl.scores) cho CẢ 36 Flights -> Flight 25 rev = 20 (MẤT HỐ 17!)
    PB-->>C: SSE đẩy rev = 20 về máy Caddie Flight 25 -> Xóa trắng điểm Hố 17 Caddie vừa nhập!
```

- **Nguyên nhân gốc**:
  - Trước đây trên Firebase RTDB, `updateFlightMeta` chỉ `update()` đúng nhánh con `flights/{flightId}/players` mà không chạm vào nhánh `scores`.
  - Khi chuyển sang PocketBase làm DB chính, tất cả các hàm sửa metadata trên lại gọi chung [`_writeFullTournamentToPocketBase(..., { includeEntities: true })`](../js/services/data/migration.js#L161-L168), đóng gói **toàn bộ 36–60 Flight kèm trường `scores` đang lưu trong RAM của máy Admin** gửi vào `/api/dgl/admin/sync-tournament`.
  - Phía server [`dgl_public.pb.js`](../pocketbase/pb_hooks/dgl_public.pb.js#L444-L459) ghi đè thẳng `rec.set("scores", ...)` và tăng `rev` lên cao hơn cho **mọi Flight trong giải**.
  - Nguy hiểm nhất: ở cuối giải (11:00–12:30), khi các nhóm đầu tiên về bàn Thư ký nộp thẻ giấy, Admin bấm **"Duyệt hàng loạt thẻ Xanh"** ([`scoreScanBatchConfirmGreen`](../js/app/admin/scorecard-scan-actions.js#L847) gọi `setFlightPlayersPaperVerified` lặp qua từng Flight!), trong khi 25 nhóm khác ngoài sân vẫn đang bấm điểm hố 16–18. Bất kỳ điểm nào Caddie vừa gửi mà SSE chưa kịp đồng bộ tới RAM máy Admin sẽ bị xóa sổ vĩnh viễn với `rev` mới hơn!
- **Khuyến nghị xử lý**:
  1. Bổ sung endpoint chuyên biệt `POST /api/dgl/admin/entity-meta` trong PocketBase chỉ cập nhật metadata (`players`, `teeTime`, `courseCombo`, `paperVerifiedAt`...) của **đúng 1 `flightId`/`matchId`** bên trong `runInTransaction` mà **giữ nguyên `rec.get("scores")` / `rec.get("holes")` hiện có trên SQLite**.
  2. Ngay cả trong `/api/dgl/admin/sync-tournament`, mặc định bảo toàn `scores` / `holes` hiện có trên DB trừ khi Admin truyền cờ tường minh `overwriteScores: true` (chỉ dùng cho Khôi phục Backup / Reset điểm / Nạp dữ liệu giả lập).

### 4.2. [C-02] Hỏng hoàn toàn tự động khôi phục phiên Caddie (`_tryResumeCaddieSession`) trên PocketBase
- **Vị trí mã nguồn**:
  - [`caddie-actions.js`](../js/app/caddie-actions.js#L30-L46) (`_saveCaddieResumeState`) & [`#L54-L112`](../js/app/caddie-actions.js#L54-L112) (`_tryResumeCaddieSession`)
  - [`pin.js`](../js/services/data/pin.js#L54-L77) (`verifyTournamentPin`)
  - [`auth.js`](../js/services/data/auth.js#L22-L26) & [`#L174-L204`](../js/services/data/auth.js#L174-L204)
- **Nguyên nhân gốc**:
  1. Khi Caddie đăng nhập bằng mã PIN (hoặc mở `"Link nhập thẳng ?pin=..."` từ nhóm Zalo) trên PocketBase, [`pbAdapter.loginWithPin`](../js/services/data/pin.js#L57) lưu JWT vào `localStorage["dgl_pb_auth_v1"]` nhưng **không cập nhật `DataService.authStatus.uid`**. Do đó [`_saveCaddieResumeState`](../js/app/caddie-actions.js#L33) ghi **`uid: ""`** vào `localStorage["dgl_caddie_resume_v1"]` (đồng thời URL cũng đã bị xóa tham số `?pin=` để bảo mật).
  2. Trong suốt 4.5–5 tiếng trên sân, Caddie khóa màn hình bỏ điện thoại vào túi, mở Camera chụp ảnh hoặc nhảy sang Zalo đọc tin nhắn → iOS Safari / Zalo `WKWebView` thường xuyên giải phóng RAM và **tải lại (reload) trang** khi Caddie mở lại.
  3. Khi trang reload: [`auth.js`](../js/services/data/auth.js#L22) thấy có `dgl_caddie_resume_v1` nên tự tải thừa **358 KB Firebase Auth SDK** (dù giải đang chạy PocketBase!), rồi gọi `onAuthStateChanged(null)` đặt `currentUid = ""`. Ngay lập tức [`_tryResumeCaddieSession`](../js/app/caddie-actions.js#L101-L110) chạy kiểm tra `if (!saved.uid || !currentUid || currentUid !== saved.uid)` → **xóa luôn `dgl_caddie_resume_v1` và đẩy Caddie văng ra màn hình BXH công khai**, bắt nhập lại mã PIN nhiều lần giữa nắng gắt!
- **Khuyến nghị xử lý**: Khi `DataService.engine === "pocketbase"`, đối chiếu phiên khôi phục trực tiếp với `pbAdapter.getAuthState()` (`isAuthenticated`, `slug`, `role === "caddie"`, `entityType`, `entityId`, hạn `exp` của JWT trong `dgl_pb_auth_v1`) và **không tải Firebase Auth SDK**.

### 4.3. Đánh giá sâu giao diện Caddie (Điểm mạnh & 2 điểm nhỏ cần lưu ý)
- **Đồng thời 2 Caddie nhập cùng 1 Flight**: Đã kiểm chứng [`caddie-actions.js`](../js/app/caddie-actions.js#L625-L830) và [`dgl_scores.pb.js`](../pocketbase/pb_hooks/dgl_scores.pb.js#L135-L215): cả ở chế độ **Nhập riêng từng Golfer (`single_player`)** lẫn **Nhập cả Flight (`v2`)**, bản nháp `caddiePendingDrafts[flightId][holeNum]` **chỉ gửi đúng các `playerId` được chạm sửa** trong `copyPatch` và gom nguyên tử bên trong `runInTransaction` trên SQLite. Hai caddie trong cùng nhóm 4 người nhập song song cho 2 golfer khác nhau **không hề ghi đè điểm của nhau**.
- **Lưu ý UX 1 — Khóa tự động sau hố 18 (`autoLockDelaySeconds`)**: Khi Caddie nhập xong gậy cuối cùng của hố thứ 18, đồng hồ đếm ngược tự khóa (`finishedAt + autoLockDelaySeconds`) bắt đầu chạy. Hệ thống đã khéo léo nhắc *"Đủ 18 hố — xoay ngang điện thoại để chốt điểm với thẻ giấy ↻"*, tuy nhiên nếu `autoLockDelaySeconds` được BTC cấu hình quá ngắn (ví dụ `< 60–120 giây`), bảng điểm sẽ khóa cứng đúng lúc Caddie đang xoay ngang cộng nhẩm thẻ giấy với golfer trên green 18, khiến phát hiện sai số phải gọi bộ đàm nhờ Admin mở khóa. Nên giữ mặc định tối thiểu `300–600 giây` (5–10 phút) hoặc hiển thị rõ thời gian đếm ngược nhỏ gọn trên thanh trạng thái khi vừa đủ 18 hố (không thêm popup xác nhận để giữ đúng chuẩn tối giản trong `AGENTS.md`).
- **Lưu ý UX 2 — Trang Nhập Điểm Tay Admin (`#score-entry`) với trạng thái thẻ giấy**: Khi Admin sửa lại điểm một golfer đã được đánh dấu *"Đã đối chiếu thẻ giấy"* (`paperVerifiedAt > 0`) từ màn hình [`score-entry-actions.js`](../js/app/admin/score-entry-actions.js#L688-L699), hệ thống gọi `updateFlightMeta` (nếu có sửa tên/HDC) rồi `setFlightBulkScores`. Nếu cả hai chạy liên tiếp, `updateFlightMeta` vẫn chạy qua đường `sync-tournament` nặng nề (dính lỗi **C-01** ở trên).

---

## 5. Phân Tích Chi Tiết — Quy Trình Vận Hành & Nguy Cơ Lỗi Hệ Thống

### 5.1. [C-03] Nguy cơ xóa trắng toàn bộ mã PIN giải đấu khi mạng Admin chập chờn
- **Vị trí mã nguồn**:
  - [`pin.js`](../js/services/data/pin.js#L332-L385) (`_readPrivateVaultRemote`, `_ensurePrivateVaultLoaded`) & [`#L442-L475`](../js/services/data/pin.js#L442-L475) (`_extractVaultFromNormalized`)
  - [`migration.js`](../js/services/data/migration.js#L127-L192) (`_writeFullTournamentToPocketBase`)
  - [`dgl_public.pb.js`](../pocketbase/pb_hooks/dgl_public.pb.js#L535-L611)
- **Nguyên nhân gốc**:
  - Dữ liệu giải công khai trong `this._currentData` luôn được xóa sạch `pin` và `adminPin`. Mã PIN chỉ nằm trong `this._privateVaultCache` sau khi đọc từ collection `private_pins`.
  - Nếu Admin vừa F5 trình duyệt trong lúc Wi-Fi chập chờn khiến `getPrivatePins(cleanSlug)` timeout 1 lần, [`_readPrivateVaultRemote`](../js/services/data/pin.js#L338-L340) bắt `catch (_) { return null; }` và `_privateVaultCache` vẫn là `null`.
  - Ngay sau đó, khi Admin bấm bất kỳ thao tác lưu cài đặt / duyệt thẻ / khóa điểm nào gọi [`_writeFullTournamentToPocketBase`](../js/services/data/migration.js#L170-L192) (mặc định `includePins !== false`), hàm `_extractVaultFromNormalized` sinh ra `flightPins: {}, matchPins: {}, adminPin: ""` → gửi **`pinClaims: {}`** lên server!
  - Hook [`dgl_public.pb.js`](../pocketbase/pb_hooks/dgl_public.pb.js#L571-L611) thấy `body.pinClaims` là object `{}` hợp lệ nên **xóa sạch 100% bảng `pin_claims` và xóa toàn bộ bản ghi auth trong collection `caddies`**, lập tức thu hồi token (HTTP 401) của tất cả 60 Caddie đang chấm điểm ngoài sân!
- **Khuyến nghị xử lý**:
  1. Chỉ truyền `includePins: true` ở các thao tác **thực sự thay đổi mã PIN hoặc khởi tạo Roster**.
  2. Nếu `includePins: true` mà `_ensurePrivateVaultLoaded` thất bại (và không có `options.vaultOverride`), **bắt buộc throw lỗi dừng lại**, tuyệt đối không sinh `pinClaims` rỗng.
  3. Phía server [`dgl_public.pb.js`](../pocketbase/pb_hooks/dgl_public.pb.js#L561): chặn bảo vệ không cho phép xóa trắng toàn bộ `pin_claims` hiện có khi giải đã có Flights/Matches trừ khi có cờ xác nhận tường minh.

### 5.2. [H-01] Khóa PIN dây chuyền toàn Clubhouse giờ Shotgun Tee-Off (Shared NAT IP)
- **Vị trí mã nguồn**: [`dgl_pin.pb.js`](../pocketbase/pb_hooks/dgl_pin.pb.js#L39-L42) & [`#L77-L115`](../pocketbase/pb_hooks/dgl_pin.pb.js#L77-L115); [`dgl_lib.js`](../pocketbase/pb_hooks/dgl_lib.js#L13-L21)
- **Nguyên nhân gốc**:
  - Bộ chống brute-force giới hạn `maxFailuresBeforeLock: 5` lần nhập sai trong `15 phút` theo khóa `ip:${slug}:caddie:${ipHash}`.
  - Lúc 05:45–06:15 sáng trước giờ xuất phát Shotgun, 40–60 Caddie tập trung tại khu vực xuất phát Clubhouse và kết nối chung **1 IP NAT của Wi-Fi Clubhouse** (hoặc chung trạm 4G CGNAT Viettel/Vinaphone). Chỉ cần **5 lượt gõ nhầm tổng cộng trong số 60 người** là IP đó bị khóa cứng 120 giây — mọi Caddie khác gõ **ĐÚNG** mã PIN cũng bị từ chối HTTP 429!
  - Nghiêm trọng hơn, tại dòng [`dgl_pin.pb.js#L104`](../pocketbase/pb_hooks/dgl_pin.pb.js#L104):
    `let nextCount = lockExpired && isGlobal ? 0 : windowExpired ? 0 : rec.getInt("failCount") || 0;`
    Khi hết 2 phút khóa IP (`lockExpired === true` nhưng `isGlobal === false`), **`failCount` KHÔNG được reset về 0** mà giữ nguyên `5`! Chỉ cần 1 Caddie gõ nhầm thêm 1 lần là bị khóa tiếp 2 phút → 5 phút → **15 phút tê liệt đăng nhập toàn khu vực Clubhouse**.
- **Khuyến nghị xử lý**: Kết hợp `ipHash + clientDeviceId` (hoặc fingerprint phiên trình duyệt lưu trong `localStorage`) cho hạn mức 5 lần, đồng thời nâng ngưỡng IP NAT chung của Clubhouse lên `30–40 lần / 5 phút` và reset/giảm bậc `failCount` ngay khi `lockExpired === true`.

### 5.3. [H-02] Bẫy mất sạch điểm khi xuất Excel danh sách Golfer rồi tải lên lại ở Bước 2
- **Vị trí mã nguồn**: [`excel-pins.js`](../js/app/admin/excel-pins.js#L100) & [`#L244-L251`](../js/app/admin/excel-pins.js#L244-L251); [`excel/import.js`](../js/services/excel/import.js#L453-L480)
- **Nguyên nhân gốc**: Khi Admin bấm xuất file Excel danh sách Golfer, thông báo toast hướng dẫn: *"📥 Đã tải: ... — sửa xong có thể tải lên lại ở bước 2"*. Tuy nhiên [`_parseStrokeRosterSheet`](../js/services/excel/import.js#L454-L479) luôn khởi tạo lại `id: "fl_01"`, `players[i].id` mới và **`scores: {}`**. Nếu giữa giải đấu Admin tải file này ra để sửa hàng loạt HDC/CLB rồi nạp lại theo nút mặc định (`mode = "replace"`), toàn bộ điểm các hố đang thi đấu sẽ bị ghi đè về `{}` (phải vào mục Backup khôi phục lại từ snapshot tự động). Còn nếu chọn `mode = "append"`, hệ thống lại nhân đôi danh sách Flight và gọi tuần tự `N` lần `upsertFlight` (mỗi lần đẩy lại toàn bộ giải lên server).
- **Khuyến nghị xử lý**: Khi giải đã có điểm (`countScoredEntries(tournament) > 0`), chế độ nạp lại Excel cần hỗ trợ **"Cập nhật thông tin Golfer (Giữ nguyên 100% điểm & ID)"** khớp theo `Flight + Tên/VGA` hoặc chặn nút Ghi đè toàn bộ bằng cảnh báo đỏ yêu cầu gõ xác nhận.

### 5.4. [H-05] Sai tên Model Gemini mặc định trong script cài đặt VPS
- **Vị trí mã nguồn**: [`setup-vps-gemini.ps1`](../scripts/setup-vps-gemini.ps1#L24) (và [`setup-vps-gemini.bat`](../scripts/setup-vps-gemini.bat))
- **Nguyên nhân gốc**: Tham số mặc định ghi `[string]$Model = "gemini-3.5-flash-lite"` (model không tồn tại trên Google Generative Language API `v1beta`), trong khi ví dụ ở dòng 16 ghi `"gemini-2.5-flash-lite"` và hook backend [`dgl_lib.js`](../pocketbase/pb_hooks/dgl_lib.js#L178) cùng [`_worker.js`](../public/_worker.js#L1591) dùng `"gemini-2.5-flash"`.
- **Tác động**: Khi kỹ thuật viên chạy `setup-vps-gemini.bat` mặc định để cấp/đổi API key trên VPS trước giải, bước test kết nối sẽ báo lỗi HTTP 404 Not Found.

### 5.5. [H-06] Rủi ro trong luồng Auto-Deploy (`deploy.yml`) & Chuyển đổi dự phòng (Auto-Failover)
1. **Auto-Deploy không chờ CI Gate**: [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml#L6-L15) kích hoạt ngay khi `push: main` chạy song song với `ci.yml`. Nếu một commit bị vỡ logic tính điểm hoặc trượt E2E nhưng vẫn chạy qua được `vite build`, mã lỗi vẫn tự động deploy thẳng lên Cloudflare Pages và restart PocketBase VPS.
2. **Đứt gãy Lazy Chunk & SSE khi hotfix giữa giải**:
   - Lệnh `scp -r pocketbase/pb_hooks/*` không dọn file `.pb.js` cũ đã đổi tên/xóa, và `systemctl restart pocketbase` làm ngắt tức thời toàn bộ kết nối SSE.
   - Trên Cloudflare Pages, mỗi lần deploy mới sẽ xóa các chunk JS có mã băm cũ (như `admin-actions-<oldhash>.js`, `caddie-<oldhash>.js`). Các tab đang mở sẵn trên điện thoại golfer/caddie từ đầu buổi sáng khi bấm mở modal Thẻ điểm / Caddie / Admin lần đầu sẽ gặp lỗi `Failed to fetch dynamically imported module` vì [`lazy-loaders.js`](../js/app/lazy-loaders.js#L37-L111) chưa có cơ chế bắt lỗi `ChunkLoadError` để tự động tải lại trang mượt mà.
3. **Nguy cơ Split-Brain khi Auto-Failover từng thiết bị sang Firebase RTDB**:
   - Cron mirror [`dgl_mirror.pb.js`](../pocketbase/pb_hooks/dgl_mirror.pb.js) chỉ đồng bộ PocketBase → RTDB **5 phút/lần** (và dừng mirror khi giải sang `OFFICIAL`).
   - Nếu đường truyền tới VPS chập chờn 15 giây khiến một số máy tự chuyển (`_tryAutoFailoverToRtdb` tại [`failover.js`](../js/services/data/sync/failover.js#L339-L473)) sang đọc RTDB: (a) người xem sẽ thấy điểm bị lùi lại tối đa 5 phút; (b) **Caddie đã đăng nhập bằng JWT của PocketBase không có phiên Firebase Auth + `caddie_sessions/{uid}` trên RTDB**, nên `flushOfflineQueue()` ngay sau failover sẽ bị Firebase Rules từ chối (`PERMISSION_DENIED`) cho tới khi Caddie đăng nhập PIN lại!

---

## 6. Đánh Giá Chuyên Sâu: Tương Thích Trình Duyệt Khắt Khe (iOS Safari, PWA & Zalo In-App WKWebView)

> [!IMPORTANT]
> Thực tế vận hành tại sân golf Việt Nam cho thấy **trên 75% Golfer và Caddie sử dụng iPhone**, và phần lớn truy cập trực tiếp bằng cách **chạm vào link giải đấu hoặc `"Link nhập thẳng ?pin=..."` gửi trong nhóm chat Zalo** (chạy trên nhân `WKWebView` của iOS với giới hạn khắt khe hơn cả Safari).

### 6.1. [H-04] 27 lệnh `window.prompt` / `window.confirm` / `window.alert` bị chặn hoặc hụt gesture trên iOS / Zalo WebView
Dự án đã xây dựng sẵn modal chuẩn `this.showConfirmDialog()` trong [`index.html`](../index.html#L675) và quy định cấm hộp thoại mặc định trong `AGENTS.md`, nhưng qua rà soát vẫn còn **27 vị trí** dùng hộp thoại gốc của trình duyệt:
- **Nguy hiểm nhất (lỗi chức năng trực tiếp)**:
  1. [`caddie-actions.js#L798-L800`](../js/app/caddie-actions.js#L798-L800) (`flushFlightHoleDraft`): Gọi `window.prompt("Nhập lý do Admin chỉnh sửa điểm...")` **bên trong hàm callback của `setTimeout` (`CADDIE_HOLE_BATCH_DELAY_MS`)**! Do đã thoát khỏi luồng chạm tay trực tiếp (transient user activation), iOS `WKWebView` (Zalo/Messenger) và Safari chế độ khắt khe có thể chặn hộp thoại và trả về `null` ngay lập tức → `cleanReason.length < 2` → **hủy âm thầm thao tác sửa điểm**!
  2. [`caddie-actions.js#L1237`](../js/app/caddie-actions.js#L1237) (`lockEntityFromCaddie`): Nút **"🔒 Khóa bảng điểm ngay"** của Caddie gọi `window.confirm(...)` — trong Zalo In-App Browser khi hộp thoại native bị chặn sẽ trả về `false`, khiến Caddie bấm nút không có bất kỳ phản hồi nào.
  3. [`caddie-actions.js#L1111-L1113`](../js/app/caddie-actions.js#L1111-L1113) (`scoreHole` Match Play).
- **Các vị trí còn lại ở trang Admin / Dashboard**: [`excel-pins.js`](../js/app/admin/excel-pins.js#L278) (`#L278, #L440, #L461`), [`dashboard-actions.js`](../js/app/dashboard-actions.js#L217) (`#L217, #L234, #L282, #L326`), [`stroke-roster.js`](../js/app/admin/stroke-roster.js#L197) (`#L197, #L204`), [`match-roster.js`](../js/app/admin/match-roster.js#L356) (`#L356, #L363, #L398, #L404`), [`team-roster.js`](../js/app/admin/team-roster.js#L91), [`tournament-setup.js`](../js/app/admin/tournament-setup.js#L775), và 14 vị trí trong [`backup-tools.js`](../js/app/backup-tools.js#L977).

### 6.2. [M-01] Lỗi iOS Safari tự động phóng to (Auto-Zoom) gây lệch màn hình khi chạm vào ô nhập/chọn `< 16px`
Trên iPhone Safari, thẻ `<meta name="viewport">` không khóa `maximum-scale=1` (đúng chuẩn trợ năng), nên **mọi thẻ `<input>`, `<select>`, `<textarea>` có `font-size < 16px` khi được chạm vào sẽ bị iOS Safari tự động zoom trang lên ~1.33x và KHÔNG tự thu nhỏ lại khi đóng bàn phím**, làm lệch thanh cuộn ngang bảng xếp hạng và bàn phím số đáy:
- **Trực tiếp ảnh hưởng Golfer / Người xem iPhone**:
  - [`index.html#L454-L455`](../index.html#L454-L455): Ô tìm kiếm BXH `#stroke-search-input` đang đặt `text-xs sm:text-sm` (**`12px`** trên iPhone!). Mỗi lần golfer chạm tìm tên mình là trang bị phóng to!
- **Trực tiếp ảnh hưởng Caddie iPhone**:
  - Các thẻ `<select>` chọn Hố xuất phát trong [`stroke-keypad.js#L749-L750`](../js/ui/caddie/stroke-keypad.js#L749-L750) (`text-xs` = `12px`), [`single-player-entry.js#L329-L330`](../js/ui/caddie/single-player-entry.js#L329-L330) (`text-xs`), [`match-entry.js#L84`](../js/ui/caddie/match-entry.js#L84) (`text-xs`), [`stroke-entry.js#L76`](../js/ui/caddie/stroke-entry.js#L76) (`text-[11px]`).
  - *(Điểm tốt: Ô nhập mã PIN `#pin-modal-input` tại [`index.html#L630-L631`](../index.html#L630-L631) đã dùng `text-xl` = `20px` và bàn phím nhập gậy Caddie v2 dùng `<button>` thuần nên hoàn toàn không bị lỗi zoom!)*
- **Trực tiếp ảnh hưởng Thư ký Admin quét thẻ bằng iPhone**:
  - [`scorecard-scan-view.js#L180-L185`](../js/ui/admin/scorecard-scan-view.js#L180-L185) (ô sửa số gậy từng hố trên điện thoại dùng `text-[11px]`), `#L505` (`<select>` gán lại golfer dùng `text-xs`), `#L723` (ô tìm golfer chưa quét thẻ dùng `text-xs`).
- **Khuyến nghị xử lý**: Thêm 1 quy tắc CSS toàn cục cho màn hình cảm ứng iOS (`@supports (-webkit-touch-callout: none)`) hoặc `@media (max-width: 639px)` ép `font-size: 16px` cho `#stroke-search-input` và các thẻ `input, select, textarea` trên mobile (hoặc dùng `text-base sm:text-sm` cho `#stroke-search-input`).

### 6.3. [M-02] Hồi phục kết nối sau khi khóa máy / vuốt Back (BFCache) / ra khỏi vùng mất sóng 4G trên iPhone
- **Vị trí mã nguồn**: [`polling.js`](../js/services/data/sync/polling.js#L137-L211)
- **Hai điểm mù trên WebKit iOS**:
  1. **Vuốt cạnh màn hình iPhone (Swipe Back/Forward — BFCache `pageshow` với `evt.persisted === true`)**: Tại [`polling.js#L178-L187`](../js/services/data/sync/polling.js#L178-L187), handler `pageshow` chỉ khôi phục kết nối cho `engine === "rtdb"` mà **bỏ trống hoàn toàn nhánh `engine === "pocketbase"`**. Khi golfer xem cổng giải đấu → bấm vào giải → vuốt cạnh iPhone quay lại hoặc tiến tới, Safari khôi phục trang đóng băng từ BFCache khiến bộ đếm Eco Polling / SSE PocketBase có thể đứng im không cập nhật điểm mới.
  2. **Caddie đi qua vùng lõm sóng 4G trên sân (ví dụ hố xa Clubhouse)**: Tại [`polling.js#L201-L209`](../js/services/data/sync/polling.js#L201-L209), sự kiện `window.addEventListener("online")` chỉ gọi `fetchPocketBaseOnce(false)` khi `this.clientContext.view !== "caddie"`. Dù hàng đợi điểm offline của Caddie vẫn được đẩy lên (`flushOfflineQueue()`), máy Caddie không chủ động kéo lại bản ghi Flight mới nhất ngay khi có sóng trở lại (phòng trường hợp kết nối SSE `EventSource` trên iOS đang kẹt ở trạng thái half-open socket sau khi đổi trạm 4G).

### 6.4. [M-04] Lỗi mất quyền Copy Clipboard trên Safari / iOS & Xử lý ảnh HEIC từ thư viện iPhone
1. **Copy bảng kết quả màu cho Excel thất bại lần bấm đầu trên Safari**:
   - Tại [`backup-tools.js#L326-L347`](../js/app/backup-tools.js#L326-L347) (`copyHtmlResultForExcel`), hàm gọi `await loadOfficialExportService()` trước rồi mới khởi tạo `new ClipboardItem(...)` và gọi `navigator.clipboard.write(...)`.
   - WebKit/Safari yêu cầu `navigator.clipboard.write` phải được gọi **đồng bộ ngay trong sự kiện click** (truyền `Promise<Blob>` vào bên trong `new ClipboardItem({ "text/html": blobPromise })`). Việc `await` tải chunk JS trước làm hết hạn user-gesture, khiến Safari ném `NotAllowedError` nhảy thẳng xuống `catch` (bỏ qua luôn cả nhánh fallback `document.execCommand("copy")` ở dòng 359!).
2. **Chọn nhiều ảnh thẻ giấy định dạng `.HEIC` từ Thư viện ảnh iPhone**:
   - Khi chụp trực tiếp bằng nút Camera trong phần mềm quét thẻ ([`scorecard-scan-view.js#L327`](../js/ui/admin/scorecard-scan-view.js#L327)), iOS Safari tự chuyển sang JPEG mượt mà và [`compressScorecardImage`](../js/app/admin/scorecard-scan-actions.js#L193-L236) giải phóng RAM Canvas (`canvas.width = 0; canvas.height = 0`) rất chuẩn.
   - Tuy nhiên khi Admin chụp sẵn 20 thẻ bằng app Camera gốc của iPhone rồi bấm **"Chọn nhiều ảnh từ thư viện"** (`accept="image/*" multiple` tại dòng 335), nếu trên Mac Safari hoặc trình duyệt Chrome/Edge Windows nhận ảnh `.heic` gửi qua Zalo/AirDrop, `createImageBitmap` / `<img>` sẽ báo *"Không mở được tệp ảnh đã chọn"* mà chưa giải thích rõ định dạng HEIC (trên iOS Safari trực tiếp thì WebKit giải mã được HEIC, nhưng nên ghi rõ `accept="image/jpeg,image/png,image/webp,image/heic,image/*"` và thông báo hướng dẫn nếu trình duyệt máy tính không đọc được file `.HEIC`).

### 6.5. Các kiểm chứng iOS Safari khác (Đã ĐẠT chuẩn tốt)
- **Tương thích CSS WebKit**: Đã kiểm tra file CSS biên dịch thực tế trong `dist/assets/*.css` — Autoprefixer đã tự sinh đầy đủ **8/8 thuộc tính `-webkit-backdrop-filter`**, có hỗ trợ `100dvh` cho chiều cao động thanh địa chỉ Safari ([`style.css#L39-L43`](../style.css#L39-L43), [`#L597`](../style.css#L597)) và `env(safe-area-inset-bottom)` đầy đủ cho thanh bàn phím số đáy [`stroke-keypad.js#L1108`](../js/ui/caddie/stroke-keypad.js#L1108) cũng như màn hình xoay ngang 22 cột [`landscape-scorecard.js#L354-L356`](../js/ui/caddie/landscape-scorecard.js#L354-L356).
- **Chế độ Duyệt Riêng Tư (Safari Private Browsing) & ITP**: Toàn bộ truy cập `localStorage` và `IndexedDB` ([`offline-queue.js`](../js/services/data/offline-queue.js)) đều có `try/catch` và fallback sang bộ nhớ RAM an toàn, không bao giờ làm trắng trang. *(Lưu ý vận hành: Apple ITP tự xóa dữ liệu script-writable sau 7 ngày không tương tác trên Safari thường, hoàn toàn dư dả cho các giải đấu kéo dài 1–4 ngày).*
- **Phân tích `Date.parse()` trên Safari**: Đã rà soát toàn bộ 28 điểm gọi `new Date()` / `Date.parse()` — tất cả đều dùng chuẩn ISO-8601 (`YYYY-MM-DDTHH:mm:ss.sssZ`), RFC-2822 HTTP `Date` header hoặc Unix timestamp mili-giây; **không có chuỗi ngày kiểu `"YYYY-MM-DD HH:mm:ss"` gây lỗi `NaN` trên Safari**.
- **Giải thích 2 test E2E WebKit thất bại & lưu ý `sw.js`**: Trong bộ test Playwright WebKit, Test #1 và Test #6 thất bại do đặc thù của Playwright trên WebKit không chặn request bên trong Service Worker (`sw.js`) nếu chưa bật `PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS=1`, khiến SW đọc file thật `public/firebase-config.js`. Tuy nhiên, kiểm tra [`public/sw.js#L137-L153`](../public/sw.js#L137-L153) cho thấy hàm Network-First của `/firebase-config.js` đang gọi `fetch(event.request)` mặc định — nên đổi thành `fetch(event.request, { cache: "no-store" })` để đảm bảo Safari iOS không bao giờ trả bản HTTP cache cũ của `/firebase-config.js` khi BTC chuyển đổi khẩn cấp cấu hình DB.

---

## 7. Vệ Sinh Build & Nợ Kỹ Thuật Nhẹ ([L-01])

1. **CSS lỗi cú pháp lọt vào bundle production**: Trong [`js/engines/stroke-play/config.js#L441`](../js/engines/stroke-play/config.js#L441), biểu thức regex chứa `[-:·•]` bị bộ quét Tailwind v3 hiểu nhầm là arbitrary CSS class và xuất ra rule lỗi `.\[-:·•\]{-: ·•}` (gây cảnh báo esbuild ở dòng 3944 khi chạy `npm run build`).
2. **Thẻ `<img src="">` rỗng trong [`index.html#L731-L734`](../index.html#L731-L734)**: Hai thẻ `#tv-banner-overlay-bg` và `#tv-banner-overlay-img` đặt sẵn `src=""` trong HTML tĩnh, trên một số phiên bản Safari/WebKit có thể kích hoạt 1 request ảnh thừa về chính URL trang HTML trước khi JS can thiệp. Chỉ cần bỏ thuộc tính `src=""` mặc định trong HTML tĩnh.
3. **Ngân sách `core-shell` sát trần 99.0% (`494.88 KB / 500 KB`) & 4 vòng lặp Circular Chunk**: Rollup cảnh báo phụ thuộc vòng giữa `engines <-> core-shell <-> leaderboard` và `admin-actions <-> admin-ui`. Chỉ cần thêm ~5.2 KB mã mới vào `core-shell` là CI Gate `npm run budget:check` sẽ chặn đỏ.

---

## 8. Đề Xuất Lộ Trình Khắc Phục Theo Thứ Tự Ưu Tiên (Khi Bạn Sẵn Sàng Thực Thi)

### Đợt 1 — Vá Khẩn Cấp Trước Giải Đấu Tiếp Theo (Chặn mất điểm & văng phiên Caddie) — **[ĐÃ HOÀN THÀNH]**
1. **[x] Khắc phục C-01 & C-03**: Đã tách API cập nhật metadata từng Flight/Match (`POST /api/dgl/admin/entity-meta`) và API cập nhật PIN lẻ/batch (`POST /api/dgl/admin/entity-pins`) trên PocketBase; bảo toàn 100% `scores`/`holes` live của Caddie, đồng thời khóa an toàn `SAFETY_BLOCK` & `strict: true` trên cả PocketBase lẫn Firebase RTDB để không bao giờ gửi/ghi đè `pinClaims` rỗng khi `private_pins` chưa tải thành công.
2. **[x] Khắc phục C-02**: Đã sửa `_saveCaddieResumeState`, `_tryResumeCaddieSession`, `getPocketBaseSessionState` và `_shouldPreloadFirebaseOnBoot` hỗ trợ đầy đủ phiên JWT PocketBase (`dgl_pb_auth_v1`, kiểm tra hạn `exp` và hỗ trợ cả dữ liệu cũ `uid: ""`), ngắt hoàn toàn việc tải thừa 358 KB Firebase SDK khi giải chạy PocketBase.
3. **[x] Khắc phục H-01 & H-05**: Đã tách hạn mức PIN 3 tầng (`dev:` 5 lần/15 phút/thiết bị, `ip:` 38 lần/5 phút cho Caddie & 15 lần/5 phút cho Admin dưới cùng IP NAT Clubhouse, `global:` toàn giải), reset `failCount` ngay khi hết thời gian khóa (`lockExpired`), và sửa model mặc định trong [`setup-vps-gemini.ps1`](../scripts/setup-vps-gemini.ps1#L24) về `gemini-2.5-flash`.

### Đợt 2 — Tối Ưu Tương Thích iPhone Safari / Zalo WebView & An Toàn Hiển Thị Gala TV
4. **Khắc phục H-03 & M-03**: Khóa rò rỉ kết quả Peoria khi mở TV Mode từ máy Admin; bổ sung ô tìm kiếm cho BXH Match Play; ẩn nút *"Mở trang Admin"* khỏi mọi màn hình công khai và TV Mode.
5. **Khắc phục H-04, M-01, M-02 & M-04**: Thay thế các lệnh `window.prompt` / `window.confirm` (đặc biệt trong luồng sửa điểm/khóa điểm Caddie & Admin) bằng `showConfirmDialog` / inline reason; nâng `font-size >= 16px` trên mobile cho `#stroke-search-input` và các `<select>` mobile để triệt tiêu lỗi auto-zoom trên iPhone; bổ sung xử lý `pageshow (BFCache)` và `online` cho PocketBase; sửa `ClipboardItem` tương thích Safari.

### Đợt 3 — Gia Cố Vận Hành Excel, CI/CD & Dọn Dẹp Build
6. **Khắc phục H-02, H-06 & L-01**: Thêm chế độ cập nhật danh sách Excel giữ nguyên điểm số đang đấu; ràng buộc `deploy.yml` chỉ chạy sau khi `ci.yml` vượt qua toàn bộ bài test + tự động tải lại trang khi lệch hash lazy chunk; dọn cảnh báo CSS Tailwind, `<img src="">` và bật `PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS=1` cho E2E WebKit.

---

## 9. Các Quyết Định Đã Chốt Của Chủ Dự Án & Rà Soát Rủi Ro Khi Tách `entity-meta`

### 9.1. Bảng chốt phương án triển khai (để thực thi sau)

| Mục | Nội dung quyết định | Trạng thái |
| :---: | :--- | :---: |
| **1** | **Tách riêng endpoint cập nhật metadata từng Flight/Match (`C-01`, `C-03`)**: Tách `POST /api/dgl/admin/entity-meta` trên PocketBase để không chạm vào `scores`/`holes` của các nhóm khác và không gửi lại toàn bộ `pinClaims` khi không đổi PIN. | **ĐÃ HOÀN THÀNH (Đợt 1)** |
| **2** | **Khôi phục phiên Caddie trên PocketBase & chống khóa IP Wi-Fi Clubhouse (`C-02`, `H-01`)**: Sửa `_tryResumeCaddieSession` đọc thẳng JWT PocketBase (`dgl_pb_auth_v1`) và bỏ nạp thừa Firebase Auth SDK. Với rate-limit PIN tại Clubhouse, tách hạn mức **5 lần sai / thiết bị** kết hợp ngưỡng tổng **35–40 lần sai / 5 phút / IP**, đồng thời reset `failCount` khi hết thời gian khóa. | **ĐÃ HOÀN THÀNH (Đợt 1)** |
| **3** | **Trải nghiệm Safari iPhone / Zalo WKWebView & Màn LED Gala (`H-03`, `H-04`, `M-01` → `M-04`)**: Khóa rò rỉ kết quả Peoria khi mở TV Mode từ máy Admin; thay 27 chỗ gọi `window.prompt`/`window.confirm`/`window.alert` bằng `showConfirmDialog` / nhập lý do inline; ép `font-size >= 16px` trên mobile cho ô tìm kiếm BXH & các `<select>` mobile; bổ sung ô tìm kiếm cho BXH Match Play; sửa `pageshow (BFCache)`, `online` và `ClipboardItem` cho Safari. | **Đã chốt** |
| **4** | **Nạp lại file Excel khi giải đang diễn ra (`H-02`)**: Đặt chế độ **mặc định luôn là "Cập nhật thông tin Golfer & giữ nguyên 100% điểm số đang có"**. Việc ghi đè xóa điểm cũ chỉ xảy ra khi Admin chủ động chọn chế độ riêng và xác nhận rõ ràng. | **Đã chốt** |

### 9.2. Kiểm tra lại: Tách riêng `POST /api/dgl/admin/entity-meta` có gây bất lợi hay nguy cơ lỗi nào khác không?

Về tổng thể, tách riêng `entity-meta` **giảm mạnh rủi ro và tối ưu hiệu năng vượt trội** (từ ghi đè 36–60 Flight + xóa/tạo lại cả bảng `pin_claims` xuống còn ghi đúng **1 bản ghi SQLite**, giảm ~97% thời gian khóa DB và băng thông SSE, đồng thời tự động tương thích với cron mirror [`dgl_mirror.pb.js`](../pocketbase/pb_hooks/dgl_mirror.pb.js) miễn là vẫn tăng `rev` và `updatedAt`).

Tuy nhiên, rà soát kỹ mã nguồn hiện tại cho thấy có **5 bất lợi / nguy cơ lỗi mới tiềm ẩn** cần thiết kế rào chắn ngay khi triển khai:

1. **Va chạm khi 2 Admin cùng sửa metadata của *cùng 1 Flight***:
   - Nếu endpoint vẫn ghi đè nguyên mảng `players: [...]`, tình huống Admin A bấm *"Đã đối chiếu thẻ giấy"* (`paperVerifiedAt`) cho Golfer 1 đúng lúc Admin B sửa HDC Golfer 2 của **cùng nhóm đó** trên [`#score-entry`](../js/app/admin/score-entry-actions.js#L690-L692) thì lệnh sau sẽ đè mất trường của lệnh trước.
   - *Rào chắn khi code*: Hỗ trợ `playerPatches: { [playerId]: { ... } }` (chỉ trộn đúng trường được sửa vào từng golfer trên server) hoặc kiểm tra `expectedRev` trong transaction.
2. **Sót cập nhật cờ `finishedAt` khi Admin bỏ OB / thêm Golfer / đổi tổ hợp sân**:
   - Hiện tại [`mutations-stroke.js`](../js/services/data/mutations-stroke.js#L105-L112) tự xóa `finishedAt = null` ở client khi Admin bỏ OB hoặc thêm người khiến Flight không còn đủ 18 hố. Nếu endpoint mới chỉ sửa `players` mà quên xóa `finishedAt`, nhóm đó có thể bị kẹt mốc `finishedAt` cũ và tự khóa cứng nhầm.
   - *Rào chắn khi code*: Truyền rõ cờ `clearFinishedAt: true` (hoặc kiểm tra lại bên trong `txApp.runInTransaction`) khi thao tác meta ảnh hưởng tới trạng thái hoàn thành vòng đấu.
3. **Thứ tự deploy Client ↔ VPS PocketBase**:
   - Frontend mới gọi `/api/dgl/admin/entity-meta` mà VPS chưa restart nạp file hook mới sẽ bị **HTTP 404** trong khoảng thời gian lệch phiên bản (hoặc trên các máy Admin đã cache bản cũ).
   - *Rào chắn khi code*: Luôn deploy & restart `pb_hooks` trên VPS **trước** khi phát hành Cloudflare Pages (trong [`deploy.yml`](../.github/workflows/deploy.yml) đặt bước backend trước frontend), và có thể giữ kiểm tra nhẹ `404` nếu muốn chuyển đổi không gián đoạn.
4. **Hành vi đổi mã PIN nằm lẫn trong `updateFlightMeta`**:
   - Hiện dòng [`mutations-stroke.js#L121`](../js/services/data/mutations-stroke.js#L121) viết `includePins: Boolean(pinChanged || nextPin)` — tức là dù **không hề đổi PIN**, mỗi lần sửa tên/duyệt thẻ vẫn gửi lại toàn bộ bảng `pin_claims` để server xóa và ghi lại từ đầu!
   - *Rào chắn khi code*: Trong `entity-meta`, **tuyệt đối không chạm vào `pin_claims` / `caddies`**. Chỉ khi `pinChanged === true` mới gọi luồng cập nhật PIN riêng (và có kiểm tra an toàn không rỗng để chặn `C-03`).
5. **Thay đổi số lượng/ID Golfer hoặc trường hợp giải không dùng PocketBase**:
   - Nếu Admin vô tình xóa nhầm 1 golfer trong mảng `players` khi dùng `entity-meta`, điểm cũ của `playerId` đó trong `scores` vẫn giữ nguyên (không mất vĩnh viễn nhưng trở thành điểm mồ côi nếu không cảnh báo). Cần giữ nguyên cơ chế không tự xóa `scores` trừ khi Admin thực sự xóa golfer có xác nhận.
   - Đồng thời, trên nhánh dự phòng Firebase RTDB, `updateFlightMeta` đã vốn patch từng nhánh hẹp `flights/${flightId}/${k}` nên chỉ cần đảm bảo `entity-meta` giữ cùng contract dữ liệu trả về (`rev`, `updatedAt`, `finishedAt`) để không lệch logic giữa 2 engine.

> **Kết luận**: Tách `POST /api/dgl/admin/entity-meta` là **nên làm và rất an toàn**, chỉ cần đi kèm đúng 4 điều kiện nhỏ ở trên (`playerPatches`, xử lý `clearFinishedAt`, tách hẳn `pinChanged === true`, và deploy VPS hook trước Frontend).

---

## 10. Nhật Ký Thực Thi Đợt 1 & Bàn Giao (Để Tiếp Tục Trên Máy Khác)

### 10.1. Những hạng mục đã hoàn thành trong Đợt 1 (`C-01`, `C-02`, `C-03`, `H-01`, `H-05`)

1. **`[C-01]` Chặn mất điểm Live khi Admin sửa Golfer / Duyệt thẻ giấy / Đổi nhóm**:
   - Thêm route `POST /api/dgl/admin/entity-meta` trong [`dgl_public.pb.js`](../pocketbase/pb_hooks/dgl_public.pb.js): cập nhật nguyên tử trong `$app.runInTransaction` cho 1 hoặc nhiều Flight/Match (`upsert`, `patch`, `delete`), hỗ trợ `playerPatches` (trộn từng trường golfer như `paperVerifiedAt`, `club`, `teamDivision` chống 2 Admin đè nhau), `scorePlayerPatches` (chỉ chuyển điểm golfer được đổi nhóm trong `swapFlightPlayers`), `clearFinishedAt` / `nextFinishedAt`, và **giữ nguyên 100% `scores` / `holes` hiện có trên SQLite**.
   - Gia cố `POST /api/dgl/admin/sync-tournament` mặc định **`overwriteScores: false`** cho các Flight/Match đã tồn tại (chỉ ghi đè điểm khi truyền `overwriteScores: true` ở luồng Khôi phục Backup / Reset điểm / Nạp giả lập / Chuyển DB).
   - Chuyển toàn bộ thao tác Admin (`upsertFlight`, `updateFlightMeta`, `swapFlightPlayers`, `deleteFlight`, `batchUpdateFlightTeamDivisions`, `batchRenamePlayerClubs`, `setFlightPlayersPaperVerified`, `_persistFlightClubsFallback`, `updateMatchMeta`, `upsertMatch`, `deleteMatch`, `setGlobalScoringLock`, `transitionResultStatus`) sang dùng `entity-meta` + đồng bộ ngược bản ghi mới nhất từ SQLite về `_serverConfirmedData` của máy Admin.
   - Tách module điều phối Admin PocketBase sang [`js/services/pocketbase-admin-sync.js`](../js/services/pocketbase-admin-sync.js) nằm trong lazy chunk `pocketbase` ([`vite.config.js`](../vite.config.js)), giữ `core-shell` ở `498.20 KB / 500.00 KB`.

2. **`[C-03]` Khóa an toàn tuyệt đối bảng mã PIN (`pin_claims` & `private_pins`)**:
   - Thêm route `POST /api/dgl/admin/entity-pins` trong [`dgl_public.pb.js`](../pocketbase/pb_hooks/dgl_public.pb.js): sửa/xóa/hoán đổi chéo mã PIN (`A <-> B`) ngay trên SQLite, tự thu hồi phiên `caddies` cũ và đặt `mirroredRev = 0` để cron [`dgl_mirror.pb.js`](../pocketbase/pb_hooks/dgl_mirror.pb.js) đồng bộ `pin_claims` + `private_pins` (cùng các thực thể đã xóa `rtdbDeletedFlights` / `rtdbDeletedMatches`) sang Firebase RTDB dự phòng.
   - Khóa 2 đầu (Client + Server): `_ensurePrivateVaultLoaded(..., { strict: true })` chặn fail-closed trên **cả PocketBase lẫn Firebase RTDB `sharded_v2`** khi mạng chập chờn không đọc được `private_pins` (hỗ trợ cả phiên PocketBase System Admin qua `_isAdminVaultAuthorized()`), và `sync-tournament` trên server ném `409 SAFETY_BLOCK` nếu payload định xóa trắng `pin_claims` hoặc làm mất `adminPin` hiện có mà không có cờ xác nhận tường minh.

3. **`[C-02]` Tự động khôi phục phiên Caddie trên PocketBase & ngắt nạp thừa Firebase SDK**:
   - Bổ sung `DataService.getPocketBaseSessionState()` trong [`sync-pocketbase.js`](../js/services/data/sync-pocketbase.js) giải mã trực tiếp hạn `exp` của JWT `localStorage["dgl_pb_auth_v1"]`.
   - Cập nhật `_saveCaddieResumeState` & `_tryResumeCaddieSession` ([`caddie-actions.js`](../js/app/caddie-actions.js), [`main.js`](../js/main.js)) và `_shouldPreloadFirebaseOnBoot` ([`auth.js`](../js/services/data/auth.js)): khôi phục mượt phiên Caddie trên iPhone Safari / Zalo `WKWebView` (tương thích ngược cả bản ghi cũ `uid: ""`) và **0 KB Firebase Auth SDK tải thừa** khi giải chạy PocketBase.

4. **`[H-01]` Tách hạn mức chống dò PIN theo thiết bị dưới Wi-Fi Clubhouse & reset `failCount`**:
   - Tạo và gửi `clientDeviceId` bền vững (`dgl_device_id_v1` trong [`pocketbase-adapter.js`](../js/services/pocketbase-adapter.js)) khi gọi `/api/dgl/pin-login`.
   - Cập nhật [`dgl_lib.js`](../pocketbase/pb_hooks/dgl_lib.js) & [`dgl_pin.pb.js`](../pocketbase/pb_hooks/dgl_pin.pb.js) sang 3 tầng: **5 lần sai / 15 phút / thiết bị** (`dev:`), **38 lần sai / 5 phút / IP NAT cho Caddie** & **15 lần / 5 phút cho Admin** (`ip:`), và ngưỡng toàn giải (`global:`), đồng thời **reset `failCount = 0` ngay khi hết thời gian khóa (`lockExpired`)** ở mọi tầng.

5. **`[H-05]` Chuẩn hóa Model Gemini mặc định trên script cài đặt & `.env` thực tế trên VPS**:
   - Cập nhật `$Model = "gemini-2.5-flash"` trong [`scripts/setup-vps-gemini.ps1`](../scripts/setup-vps-gemini.ps1#L24) và sửa trực tiếp biến `GEMINI_MODEL=gemini-2.5-flash` trong `/opt/pocketbase/.env` trên VPS `161.248.147.4`.

### 10.2. Kết quả Kiểm tra Độc lập 2 Vai & Cổng Kiểm định Đợt 1
- **Reviewer A (Backend, Sync, Security & Regression)** & **Reviewer B (Contracts, Callers, Side-effects & QA)**: Đã rà soát đối kháng độc lập trên toàn bộ `git diff` và vá triệt để mọi điểm biên (**0 CRITICAL, 0 MODERATE** tồn đọng).
- **Unit & Integration Tests**: **53/53** bộ test Vitest (**496/496** bài test PASS, bao gồm bộ test hồi quy mới [`tests/revadir-wave1-fixes.test.js`](../tests/revadir-wave1-fixes.test.js)).
- **E2E Playwright Smoke**: **10/10** kịch bản PASS (đã bổ sung mock `/api/dgl/admin/entity-meta` & `/api/dgl/admin/entity-pins` trong [`tests/e2e/smoke.spec.js`](../tests/e2e/smoke.spec.js)).
- **Lint / Format / Bundle Budget**: `npm run lint` PASS, `npm run format:check` PASS (199 files), `npm run artifacts:check` PASS (`core-shell` `498.20 KB < 500 KB`, Initial JS Gzip `195.32 KB < 200 KB`).
- **Hạ tầng Production**: Đã upload `pb_hooks` mới lên VPS `161.248.147.4` (`/opt/pocketbase/pb_hooks/`), restart `pocketbase.service` xanh `active` trước khi push nhánh `main` lên GitHub để kích hoạt Auto-Deploy Cloudflare Pages.

### 10.3. Công việc tiếp theo khi chuyển sang máy khác
Khi mở dự án trên máy khác, chỉ cần chạy `git pull origin main` rồi yêu cầu thực thi tiếp:
1. **Đợt 2**: `H-03` & `M-03` (khóa lộ kết quả Peoria khi mở TV Mode từ máy Admin, thêm ô tìm kiếm BXH Match Play, ẩn nút *"Mở trang Admin"* khỏi màn công khai/TV) + `H-04`, `M-01`, `M-02`, `M-04` (thay 27 hộp thoại `prompt`/`confirm`/`alert`, chống auto-zoom `< 16px` trên iPhone Safari, xử lý `pageshow` BFCache + `online` cho PocketBase, sửa `ClipboardItem` Safari).
2. **Đợt 3**: `H-02` (mặc định nạp lại Excel giữ nguyên 100% điểm số đang đấu), `H-06` (ràng buộc `deploy.yml` chờ `ci.yml` pass + tự reload khi lệch hash lazy chunk) và `L-01` (dọn cảnh báo CSS regex Tailwind, `<img src="">`, E2E WebKit SW).

