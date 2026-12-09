# Dragon Golf Links Live Score — Nâng cấp TV Mode (giao cho Antigravity)

> Dự án: `golf-livescore` (Vite + Tailwind 3 + Firebase, JS thuần dạng mixin `App.xxx()`, test bằng Vitest).
> Giao diện **tiếng Việt**: mọi chuỗi hiển thị mới phải tiếng Việt có dấu, cùng văn phong hiện có.
> File này **độc lập** với `ANTIGRAVITY_TASKS.md` (Admin + xuất Excel). Hai file có chung một ràng buộc về badge credit (xem mục 1).

---

## 1. Ràng buộc bắt buộc

1. **Không bỏ badge credit** ("Dragon Golf Links • by phihung", `.dragon-corner-credit` trong `index.html`). Trong TV mode hiện nó **đè lên cột "Danh hiệu dự kiến"** của bảng (đã chụp ở 1080p). Chỉ được **dời chỗ** để không đè lên bất kỳ nội dung nào (xem mục 4.9).
2. **Không đụng phần bảo mật** (rules, đăng nhập, PIN logic), **không sửa engine tính điểm** (`js/engines/*`), **không đổi cấu trúc dữ liệu Firebase**.
3. **Không phá cơ chế cập nhật từng phần của bảng xếp hạng** (`changedIds`, `data-slot-key`, `match-flash`; có `tests/leaderboard-patching.test.js`). Tự cuộn/chia trang phải làm ở **tầng hiển thị** (cuộn, ẩn/hiện, CSS), **không render lại DOM theo từng trang**.
4. **Giữ nguyên `id` hiện có** (`btn-tv-mode`, `btn-tv-mode-label`, `main-navbar`, `demo-banner`, `view-leaderboard`, `leaderboard-strokeplay-section`, `leaderboard-matchplay-section`, `stroke-division-tabs`, `stroke-competition-tabs`, `lb-day-tabs`, `lb-filter-tabs`, `sw-update-banner`, `toast`…) vì code JS cập nhật chúng trực tiếp.
5. Tailwind quét `./index.html` và `./js/**/*.js`: class mới phải viết **nguyên chuỗi đầy đủ**, không ghép động kiểu `` `text-${size}` ``.
6. Không thêm `console.log`, `alert/confirm/prompt` (dùng `showToast` và modal xác nhận có sẵn). Không trùng `id`. Mọi `onclick="App.xxx()"` phải trỏ tới hàm có thật.
7. Cơ sở hiện tại: `npm test` **174/174 qua**, `npm run build` thành công — sau khi sửa phải giữ nguyên.
8. File zip gốc **thiếu `postcss.config.js` và thư mục `public/`**. Nếu repo thật đã có thì giữ nguyên; nếu thiếu thì tạo lại `postcss.config.js`: `export default { plugins: { tailwindcss: {}, autoprefixer: {} } };` (thiếu file này CSS chỉ còn ~11 KB, mất toàn bộ Tailwind). Không ghi đè `firebase-config.js` thật.

---

## 2. Hiện trạng (đã chạy thử, có số đo)

Cách tái hiện: chạy `npm run dev` với `firebase-config.js` rỗng (`window.FIREBASE_CONFIG = {}` → chế độ Demo Local) → đăng nhập quản trị → tạo giải → Admin → "Chạy thử điểm giả lập" (`App.loadSimulatedScores()`, tạo 12 golfer) → mở Leaderboard → `App.setTvMode(true)`.

### 2.1 Cách TV mode hoạt động hiện nay

- Bật bằng nút `btn-tv-mode` trên `main-navbar` (`index.html` ~dòng 237; chỉ hiện từ breakpoint `sm`, chỉ ở view leaderboard) → `App.toggleTvMode()` → `setTvMode()` trong `js/app/navigation.js` (~dòng 836): thêm class `tv-mode` vào `<body>`, đặt `DataService.setClientContext({ tvMode })`, reset các bộ lọc về "all", render lại, `requestFullscreen()`.
- CSS TV nằm ở `style.css` (~dòng 307–420: nền `#060d18`, `.tv-hide`, các lớp `tv-surface`, `tv-subtext`, `tv-divider`, `tv-pill-bg`, `tv-under-par`…; `.stroke-desktop-table` luôn hiện; lưới trận `minmax(410px, 1fr)`).
- Poll dữ liệu khi TV mode: 20 giây (`ECO_TV_POLL_MS` trong `js/services/data/constants.js`), không bị ngắt khi idle (`js/services/data/sync/polling.js`).

### 2.2 Vấn đề đã xác nhận

| # | Vấn đề | Bằng chứng |
|---|---|---|
| 1 | **Chữ quá nhỏ cho TV, không co giãn theo độ phân giải** | Đo ở 1080p: 56 phần tử cỡ 10px, 64 cỡ 11px, 65 cỡ 14px, 17 cỡ 12px, nhỏ nhất 9px. Ở 4K bố cục **không phóng to**, bảng chỉ chiếm ~2/3 chiều cao màn hình, chữ li ti. |
| 2 | **Không tự cuộn / chia trang** | Ở 1080p chỉ thấy ~6/12 hàng; `scrollHeight` = 1617px. TV không có chuột để cuộn; giải thật có hàng trăm golfer. |
| 3 | **Giao diện còn thiết kế cho chuột** | Thanh điều hướng, nút cam "Caddie Nhập Điểm" (không có `tv-hide`), banner demo, thanh tab lọc, ô tìm kiếm vẫn hiện. Phần hero chỉ rộng ~940px ở giữa nhưng bảng tràn 100% → lệch; tên golfer ở tận trái, "Danh hiệu dự kiến" ở tận phải. |
| 4 | **Thoát TV mode không trọn vẹn** | Nhấn Esc / thoát toàn màn hình thì `body.tv-mode` **vẫn bật** (đã kiểm: sau `document.exitFullscreen()` vẫn `true`). Không có listener `fullscreenchange`. Cách thoát duy nhất là nút nhỏ trên navbar. |
| 5 | **Badge credit đè lên bảng** | Ảnh 1080p: badge che cột "Danh hiệu dự kiến" hàng 6. |
| 6 | **Không có Wake Lock** | `grep wakeLock` chỉ thấy một dòng ghi chú ở `pocket-guard.js` (Caddie, không áp dụng). TV có thể tắt màn hình giữa giải. |
| 7 | **Không có đường dẫn tự vào TV mode** | Không có xử lý `?tv=1`; Smart TV/TV box khó bấm nút. |
| 8 | **Không có giờ "cập nhật lúc" / chỉ báo mất kết nối trên TV** | Khi mất mạng, khán giả không biết số đang cũ. |
| 9 | **Không tự luân phiên nội dung** | Phải bấm tab Best Gross / Bảng A / B / C / Đồng đội (Đấu Gậy) hay tab ngày / bộ lọc (Đối Kháng). |
| 10 | **Báo điểm mới chưa phù hợp TV** | Có `match-flash` nháy hàng khi điểm đổi, nhưng hàng nằm ngoài khung nhìn thì không ai thấy. |
| 11 | **Chưa kiểm** | Banner `sw-update-banner` (cập nhật hệ thống) có hiện đè lên TV không; TV mode của giải Đối Kháng (dùng chung CSS/cách bật nên khả năng cao có cùng vấn đề 1–3). |

---

## 3. Mục tiêu

Biến TV mode từ "bảng xếp hạng tối màu" thành **màn hình phát sóng chạy không cần người điều khiển**: đọc được từ 3–5 m, luôn hiển thị đủ nội dung bằng tự chuyển trang/luân phiên, không cần chuột/bàn phím, không tắt màn hình, và cho khán giả biết dữ liệu mới hay cũ.

---

## 4. Yêu cầu chi tiết

### Ưu tiên 1 — bắt buộc (làm trước)

#### 4.1 Phóng chữ/bố cục theo độ phân giải

- Trong TV mode tính **hệ số tỉ lệ** `--tv-scale` theo kích thước cửa sổ, cập nhật khi `resize`/`fullscreenchange`. Gợi ý: lấy mốc 1920×1080 làm chuẩn, `scale = clamp(min(innerWidth/1920, innerHeight/1080) * K, 1, 3)` (chọn `K` sao cho đạt tiêu chí chữ ở 4.1c). Áp dụng bằng CSS `zoom` trên `#view-leaderboard` (và thanh header TV) — `zoom` chạy trên Chrome/Edge/Safari và Firefox ≥126; **cần có phương án dự phòng** (`transform: scale()` với kích thước bù, hoặc đổi cỡ chữ gốc) cho trình duyệt TV cũ.
- Lưu ý khi dùng `zoom`: các chiều cao dạng `100vh` phải chia cho hệ số (`calc(100vh / var(--tv-scale))`), nếu không bố cục sẽ tràn.
- **a.** Nhiều chỗ dùng cỡ chữ cố định px (`text-[10px]`, `text-[11px]`…), nên chỉ đổi `font-size` gốc là **không đủ**; scale toàn khối là cách chắc chắn.
- **b.** Phóng to thôi chưa đủ vì bảng 9 cột sẽ không còn chỗ: TV cần **bố cục bảng gọn riêng**: giữ các cột chính (Hạng, Golfer, Bảng, Thru, Gross, +/- Par, Net, Danh hiệu), **ẩn thông tin phụ** bằng `tv-hide` (dòng VGA, "Flight/Sân/Hố", ghi chú dài, mô tả dưới tiêu đề bảng…) hoặc gom lại cho gọn.
- **c. Tiêu chí đo được:** ở 1920×1080, **chữ dữ liệu chính (tên, Gross, Net, +/-Par, Hạng) ≥ 28px hiệu dụng, mọi chữ còn hiển thị ≥ 18px hiệu dụng** (trừ badge credit). Ở 3840×2160 thì tỉ lệ tương ứng (≥ 2× ở 4K). Dùng đoạn đo ở mục 7.

#### 4.2 Tự chia trang / tự cuộn (không cần chuột)

- Trong TV mode, bảng nằm trong một **vùng cao cố định = phần còn lại của màn hình** (sau header, trước thanh chân), `overflow: hidden`, **không cuộn trang** (`body` không có thanh cuộn).
- **Chia trang bằng cuộn** (không render lại): đo chiều cao hàng → `hàng mỗi trang = floor(chiều cao vùng / chiều cao hàng)`; cứ **N giây** (mặc định 12 giây) cuộn mượt tới trang kế (`scrollTo({ top, behavior: "smooth" })` hoặc `requestAnimationFrame`), hết trang thì quay về đầu. Tiêu đề cột (`thead`) **dính cố định** (`sticky`) trên vùng cuộn.
- Có **chỉ báo trang** ("Trang 2/5" + thanh tiến trình nhỏ) ở thanh chân.
- Nếu toàn bộ hàng vừa một màn hình → **không cuộn** và không hiện chỉ báo trang.
- Khi dữ liệu đổi và số hàng thay đổi: tính lại số trang, không nhảy lung tung (giữ vị trí hiện tại nếu còn hợp lệ).
- Hỗ trợ `prefers-reduced-motion` (nhảy trang thay vì cuộn mượt).
- Viết phần tính toán thành **hàm thuần** (vd `computeTvPages(totalRows, rowsPerPage)`, `nextTvPage(...)`) để test không cần trình duyệt.

#### 4.3 Bố cục TV riêng, chiếm 100% màn hình

- Ẩn trong TV mode: thanh điều hướng `main-navbar` thông thường, `demo-banner`, nút "Caddie Nhập Điểm", ô tìm kiếm, **thanh tab/bộ lọc tương tác** (`stroke-division-tabs`, `stroke-status-filters`, `stroke-course-filters`, `lb-filter-tabs`… — việc luân phiên do TV tự làm, xem 4.4), các câu hướng dẫn kiểu "Bấm vào tên Golfer để mở Scorecard".
- **Header TV gọn một hàng** (cao ~64–80px đã scale): logo, tên giải, ngày/cụm sân, **đồng hồ** (HH:MM), tên tab đang hiển thị.
- Phần hero (Dẫn đầu Best Gross/Bảng A/B/C, số golfer đang đánh/đã xong) **thu gọn thành một dải ngang** chiếm cả bề ngang, hoặc đưa vào header; không để lệch ở giữa với bảng 100% rộng bên dưới.
- **Căn lại cột bảng** để mắt dò hàng dễ: đặt `max-width` hợp lý cho vùng bảng hoặc nhóm cột "Danh hiệu" sát cột Net; zebra rõ hơn (nền hàng xen kẽ) và đường kẻ ngang đủ tương phản.
- **Thanh chân (footer bar) TV** cố định đáy, chứa: "Cập nhật lúc HH:MM:SS", chấm trạng thái kết nối (4.6), chỉ báo trang (4.2), và **badge credit** (4.9).
- Màn hình có tỉ lệ khác 16:9 (vd 4:3, dọc) vẫn phải không tràn/không vỡ — chấp nhận bố cục thấp hơn nhưng không mất dữ liệu.

#### 4.4 Tự luân phiên nội dung

- **Đấu Gậy:** vòng lặp qua các tab đang có dữ liệu: Best Gross → Bảng A → Bảng B → Bảng C… → **Đồng đội** (chỉ khi giải đồng đội bật). Mỗi tab giữ lại đến khi cuộn hết các trang của nó, rồi chuyển tab kế (tối thiểu `rotate` giây nếu chỉ một trang). Gọi các hàm trạng thái sẵn có (`setStrokeCompetitionTab`, `setLeaderboardFilter` / bộ lọc Bảng ở `js/ui/leaderboard/stroke-view.js` ~dòng 340, `setStrokeTeamViewMode`…) thay vì viết logic song song; **bỏ qua tab rỗng**.
- **Đối Kháng:** luân phiên theo ngày (`setLeaderboardDay`) và/hoặc nhóm trận; **ưu tiên trận đang đấu** (đưa lên đầu hoặc trang đầu), trận đã kết thúc ở các trang sau. Lưới thẻ trận hiện `minmax(410px, 1fr)` cố định → phải co theo `--tv-scale` và cũng được chia trang như bảng.
- Cấu hình qua tham số URL (không đổi dữ liệu giải): `?tv=1&page=12&rotate=1` (`page` = giây/trang, `rotate=1|0` = bật/tắt luân phiên tab, mặc định bật). Giá trị lạ → dùng mặc định, giới hạn `page` trong 5–60 giây.
- Khi có thao tác chuột/chạm/phím (người đứng gần TV), **tạm dừng tự chuyển 30 giây** rồi tự chạy lại.

#### 4.5 Thoát TV mode đúng cách

- Lắng nghe `document` `fullscreenchange`: khi người dùng thoát toàn màn hình (Esc hoặc nút của trình duyệt) mà `state.tvMode` vẫn `true` → gọi `setTvMode(false)`. (Cẩn thận vòng lặp: `setTvMode(false)` tự gọi `exitFullscreen`; chỉ gọi khi `document.fullscreenElement` còn tồn tại.)
- Hỗ trợ phím **Esc** và phím **T** để thoát/bật; khi thoát phải khôi phục: navbar, banner, bộ lọc, vị trí cuộn trang, và dừng toàn bộ timer tự cuộn/luân phiên.
- Trong TV mode: khi di chuột/chạm thì hiện một **nút thoát nổi** ở góc (không đè nội dung chính), tự ẩn sau ~3 giây không thao tác; đồng thời **ẩn con trỏ chuột** (`cursor: none`) sau thời gian đó.
- `setTvMode(false)` còn tự gọi khi rời view leaderboard (đã có ở `navigation.js` ~dòng 750) — giữ nguyên.

### Ưu tiên 2 — nên có

#### 4.6 Giờ cập nhật + chỉ báo kết nối (thanh chân)

- Hiển thị **"Cập nhật lúc HH:MM:SS"** = thời điểm nhận dữ liệu mới nhất (lấy từ callback dữ liệu của `DataService`, không dùng đồng hồ máy làm "dữ liệu mới nhất").
- Chấm trạng thái: **xanh** = realtime/poll đều; **vàng** = chậm hơn bình thường (quá ~2× chu kỳ poll); **đỏ** + dòng chữ "Mất kết nối — dữ liệu lúc HH:MM:SS" khi offline (`navigator.onLine === false` hoặc `DataService` báo `connected: false` qua `_emitConnection` trong `js/services/data/sync/connection.js`). Tìm nơi giao diện hiện đang nhận sự kiện kết nối (`grep -rn "onConnection\|connection" js/app js/ui`) và dùng lại.
- Khi mạng trở lại: tự cập nhật, chấm về xanh, không cần thao tác.

#### 4.7 Giữ màn hình luôn sáng (Wake Lock)

- Chỉ trong TV mode: `navigator.wakeLock.request("screen")` khi bật; **xin lại** khi `visibilitychange` → `visible` (khóa tự nhả khi tab ẩn); `release()` khi thoát TV mode. Bọc `try/catch`, trình duyệt không hỗ trợ thì bỏ qua êm (có thể hiện ghi chú nhỏ trong cài đặt TV, không toast gây rối). **Không** thêm Wake Lock cho Caddie (module Caddie cố ý không dùng).

#### 4.8 Tự vào TV mode bằng URL (cho Smart TV/TV box)

- Hỗ trợ `/<slug>?tv=1`: khi vào view leaderboard thì tự `setTvMode(true)`. Bộ phân tích query hiện ở `js/app/navigation.js` (~dòng 77, 92, 125; `search` được giữ khi điều hướng). Đảm bảo `?tv=1` **không làm hỏng** `?pin=` deep link (xử lý Caddie ở ~dòng 563) và không bị mất khi app `replaceState`.
- Trình duyệt chỉ cho `requestFullscreen()` sau một thao tác người dùng, nên: vẫn chạy bố cục TV ngay (không chờ toàn màn hình); nếu xin toàn màn hình bị từ chối thì hiện lớp phủ nhỏ "Nhấn OK/Enter để vào toàn màn hình" (Enter/click kích hoạt), tự biến mất khi đã vào.
- Admin: thêm nút **"📺 Sao chép link TV"** (ví dụ cạnh các nút xuất/chia sẻ trong trang Admin; có thể là một dòng trong mục "Công Cụ BTC") sinh đúng URL `…/<slug>?tv=1`, có thể kèm tuỳ chọn `page`/`rotate`. Phối hợp bố cục với phần cải tiến Admin ở `ANTIGRAVITY_TASKS.md` nếu thực hiện cùng đợt.
- Hỗ trợ điều khiển bằng remote TV (mũi tên trái/phải = trang trước/sau, Enter/OK = tạm dừng/chạy) — tuỳ chọn.

#### 4.9 Badge credit trong TV mode (giữ, không đè)

- Giữ badge, chuyển vào **thanh chân TV** (hoặc góc header TV) dạng **trong luồng bố cục**, không `fixed` đè lên bảng. Giữ phong cách riêng của TV đã có (`body.tv-mode .dragon-corner-credit`, `style.css` ~dòng 76). Kích thước nhỏ nhưng đọc được; ngoại lệ duy nhất khỏi tiêu chí chữ ≥18px ở 4.1c.
- Thống nhất cách làm với phần "Badge credit" trong `ANTIGRAVITY_TASKS.md` (Phần B) để hai việc không xung đột CSS.

#### 4.10 Banner cập nhật hệ thống và toast

- `#sw-update-banner` (`index.html` ~dòng 558): trong TV mode **không hiện nút bấm chờ người dùng**; hoặc tự áp dụng bản cập nhật vào thời điểm yên (ví dụ lúc chuyển trang/tab), hoặc ẩn banner và áp dụng khi thoát TV/tự tải lại ngoài giờ tải cao. Kiểm tra trước thực tế hành vi, sửa tối thiểu.
- `#toast` (`bottom-5 left-1/2`) không được che thanh chân TV; trong TV mode ẩn các toast thông thường (trừ cảnh báo kết nối đã nằm trong thanh chân).

### Ưu tiên 3 — kiểu truyền hình (làm sau)

#### 4.11 Băng báo sự kiện (ticker)

- So sánh snapshot điểm trước/sau mỗi lần dữ liệu về (trong phiên TV hiện tại), sinh sự kiện: **birdie/eagle/albatross/hole-in-one**, **đổi người dẫn đầu**, **vào Top 3**. Hiện **một băng chữ** tối đa ~6 giây mỗi sự kiện, hàng đợi tối đa 5, bỏ sự kiện cũ nếu tồn quá lâu. Không hiện ở lần nạp dữ liệu đầu tiên (tránh "bắn" sự kiện giả khi vừa mở TV).
- Mũi tên ▲▼ cạnh Hạng khi thứ hạng đổi (giữ vài chục giây), bổ sung cho `match-flash` hiện có; khi hàng đổi nằm ngoài trang đang hiển thị thì dùng ticker để báo.

#### 4.12 Khác

- Slide logo nhà tài trợ (`tournament.logos`) xen kẽ giữa các vòng luân phiên (đã có dữ liệu logo giải trong `tests/tournament-multi-logos.test.js`).
- Bảng màu/tương phản trên TV: kiểm tra từng cặp chữ–nền (WCAG AA tối thiểu); tăng độ sáng chữ phụ ở những chỗ `tv-subtext` (#94a3b8) trên nền tối vẫn mờ khi nhìn xa.

---

## 5. File dự kiến phải sửa

| Việc | File |
|---|---|
| Bật/tắt TV mode, `fullscreenchange`, Esc/T, Wake Lock, `?tv=1`, timer tự cuộn/luân phiên | `js/app/navigation.js` (`setTvMode`, `toggleTvMode`); có thể tách module mới `js/app/tv-mode.js` rồi gộp mixin cho `App` (xem cách đăng ký mixin ở `js/main.js` và `tests/module-facades.test.js`) |
| Bố cục TV, scale, header/footer, ẩn thành phần, vùng cuộn | `style.css` (khối TV ~dòng 307+), `index.html` (thêm header/footer TV), `js/ui/leaderboard-ui.js`, `js/ui/leaderboard/stroke-view.js`, `match-view.js`, `team-view.js`, `helpers.js` |
| Mở rộng lớp `tv-hide` cho thông tin phụ | các template leaderboard ở trên, `js/ui/matchplay-templates.js` |
| Trạng thái kết nối + giờ cập nhật | `js/services/data/sync/connection.js`, `js/services/data-service.js`, `js/app/navigation.js` |
| Nút "Sao chép link TV" | `js/ui/admin-templates.js`, action mới trong `js/app/admin/` |
| Banner cập nhật hệ thống | `js/main.js` (`_registerServiceWorker`), `index.html` |

---

## 6. Test cần thêm (`tests/tv-mode.test.js`)

Dùng hàm thuần và stub DOM/jsdom giống các test hiện có:

1. `setTvMode(true)` thêm class `tv-mode`, đặt `clientContext.tvMode`, bật timer; `setTvMode(false)` gỡ class, **dọn sạch mọi timer/listener**, trả trạng thái ban đầu (navbar, bộ lọc).
2. `fullscreenchange` (với `document.fullscreenElement` rỗng) khi `tvMode` đang bật → `tvMode` tắt; không lặp vô hạn.
3. Phím Esc/T bật/tắt đúng; không tác động khi đang mở modal xác nhận (`confirmDialogOpen`).
4. `computeTvPages`/`nextTvPage`: 0 hàng, vừa một trang, nhiều trang, dữ liệu đổi số hàng giữa chừng; vòng lặp về trang đầu.
5. Luân phiên tab: bỏ qua tab rỗng, không có Đồng đội khi giải không bật; chỉ có một tab thì không chuyển; tham số `page` ngoài 5–60 được kẹp lại.
6. Tạm dừng 30 giây khi có thao tác, rồi tự chạy lại (dùng `vi.useFakeTimers()`).
7. Tham số URL: `?tv=1` vào TV mode; `?tv=1&pin=...` vẫn xử lý `pin` bình thường; giá trị `?tv=abc`/`page=-5` an toàn.
8. Wake Lock (mock `navigator.wakeLock.request`): xin khi bật, xin lại khi `visibilitychange`→visible, `release` khi thoát; không hỗ trợ thì không ném lỗi.
9. Trạng thái kết nối: xanh/vàng/đỏ đúng theo `connected` và tuổi dữ liệu; hiển thị đúng giờ cập nhật.
10. Ticker (nếu làm): không sinh sự kiện ở lần nạp đầu, hàng đợi giới hạn 5, một sự kiện/lần.
11. **Hồi quy:** `tests/leaderboard-patching.test.js` và toàn bộ test cũ vẫn xanh (chia trang/cuộn không làm đổi cách vá DOM theo `changedIds`).

---

## 7. Cách kiểm tra bằng mắt và bằng số (Playwright)

Chụp ảnh và đo ở **1280×720, 1920×1080, 3840×2160** (thêm một tỉ lệ 4:3, ví dụ 1024×768), cho cả giải **Đấu Gậy** (có và không có Đồng đội) và **Đối Kháng**, với nhiều dữ liệu (≥ 60 golfer; dùng `App.loadSimulatedScores()` và/hoặc nhân bản dữ liệu giả).

Đo cỡ chữ nhỏ nhất đang hiển thị (không tính badge credit):

```js
() => {
  const els = [...document.querySelectorAll('#view-leaderboard *, #tv-header *, #tv-footer *')]
    .filter(e => e.offsetParent && e.children.length === 0 && e.textContent.trim()
      && !e.closest('.dragon-corner-credit'));
  const z = parseFloat(getComputedStyle(document.body).zoom) || 1;   // hiệu dụng = font-size × zoom
  const sizes = els.map(e => parseFloat(getComputedStyle(e).fontSize) * z);
  return { min: Math.min(...sizes), count: sizes.length,
           noPageScroll: document.documentElement.scrollHeight <= innerHeight + 1,
           noHScroll: document.documentElement.scrollWidth <= innerWidth + 1 };
}
```

(Nếu dùng cơ chế scale khác `zoom`, điều chỉnh công thức đo cho đúng kích thước hiệu dụng trên màn hình.)

Mô phỏng thoát toàn màn hình: `document.exitFullscreen()` rồi kiểm `document.body.classList.contains('tv-mode') === false`.

---

## 8. Tiêu chí nghiệm thu

1. `npm test` toàn bộ xanh (≥174 test cũ + test mới ở mục 6); `npm run build` không lỗi.
2. Ở 1920×1080: chữ dữ liệu chính ≥ 28px hiệu dụng, mọi chữ khác đang hiển thị ≥ 18px (trừ badge credit); ở 3840×2160 bố cục **lấp đầy màn hình** (không còn 1/3 màn hình trống, không bị co nhỏ ở giữa).
3. TV mode **không có thanh cuộn** (cả dọc và ngang) ở mọi độ phân giải kiểm; bảng 12 hàng và bảng ≥60 hàng đều xem được đủ nhờ chia trang tự động; chỉ báo "Trang x/y" đúng.
4. Đấu Gậy tự luân phiên Best Gross → các Bảng → Đồng đội (nếu bật); Đối Kháng tự luân phiên ngày/nhóm trận, trận đang đấu được ưu tiên; thao tác chuột tạm dừng 30 giây rồi chạy lại.
5. Esc hoặc thoát toàn màn hình **tắt hẳn TV mode** và khôi phục giao diện thường; có nút thoát nổi khi di chuột; con trỏ tự ẩn.
6. `/<slug>?tv=1` tự vào TV mode (kể cả khi chưa toàn màn hình, có lớp phủ gợi ý); `?pin=` vẫn dùng bình thường.
7. Màn hình không tự tắt khi TV mode đang chạy (Wake Lock; trình duyệt không hỗ trợ thì không lỗi).
8. Thanh chân hiển thị đúng "Cập nhật lúc", trạng thái kết nối (xanh/vàng/đỏ, có chữ khi mất mạng) và **badge credit vẫn hiện nhưng không đè lên bất kỳ nội dung nào** ở các độ phân giải kiểm.
9. `sw-update-banner` và `toast` không che nội dung TV; không có `console.log`/`alert`/`confirm` mới; không trùng `id`; toàn bộ handler `App.*` trong template vẫn tồn tại.
10. Chụp ảnh **trước/sau** (1920×1080 và 3840×2160) cho Đấu Gậy và Đối Kháng, đính kèm báo cáo thay đổi.

## 9. Thứ tự đề xuất triển khai

1. 4.5 (thoát đúng cách) và 4.3 (bố cục TV riêng) — nền tảng, ít rủi ro.
2. 4.1 (scale + bảng gọn) rồi 4.2 (chia trang) — hai việc ảnh hưởng nhiều nhất tới trải nghiệm.
3. 4.4 (luân phiên) → 4.6, 4.7, 4.8, 4.9, 4.10.
4. 4.11–4.12 nếu còn thời gian.
Mỗi bước xong chạy lại test + chụp ảnh đối chiếu trước khi sang bước sau.
