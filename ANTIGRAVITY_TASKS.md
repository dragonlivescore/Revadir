# Dragon Golf Links Live Score — Yêu cầu chỉnh sửa (giao cho Antigravity)

> Dự án: `golf-livescore` (Vite + Tailwind 3 + Firebase, JS thuần dạng mixin `App.xxx()`, test bằng Vitest).
> Ngôn ngữ giao diện: **tiếng Việt**. Mọi chuỗi hiển thị mới phải bằng tiếng Việt có dấu, cùng văn phong với giao diện hiện tại.

## 0. Hai ràng buộc bắt buộc

1. **KHÔNG bỏ badge credit** ("Dragon Golf Links • by phihung", phần tử `.dragon-corner-credit` trong `index.html`, khoảng dòng 584). Chỉ **dời vị trí** để không còn đè lên bất kỳ nút/ô nhập nào. Chi tiết ở Phần B.
2. **Thêm tính năng xuất Excel danh sách golfer của giải đấu — file xuất phải CÙNG ĐỊNH DẠNG với file Excel mẫu** (cùng tên cột, cùng thứ tự cột, cùng sheet), để BTC có thể tải xuống → sửa → **nạp lại nguyên file** mà không lỗi và không mất dữ liệu. Chi tiết ở Phần C.

Ngoài ra thực hiện cải tiến giao diện trang Admin ở Phần A.

**Không làm trong đợt này:** không đụng tới phần bảo mật (rules, đăng nhập, PIN logic), không sửa engine tính điểm (`js/engines/*`), không đổi cấu trúc dữ liệu Firebase.

---

## 1. Chuẩn bị & quy tắc làm việc

- Cài và chạy kiểm tra nền trước khi sửa: `npm install && npm test && npm run build`. Hiện tại **174/174 test qua** và build thành công — sau khi sửa phải giữ nguyên trạng thái này.
- File zip gốc đang **thiếu `postcss.config.js` và thư mục `public/`** (chứa `firebase-config.js`, `logo-dragon.jpg`, `manifest.webmanifest`, `sw.js`, `_headers`, `_redirects`, `_routes.json`, `_worker.js`). Nếu trong repo thật chúng đã có thì giữ nguyên; nếu thiếu thì **tạo lại `postcss.config.js`**:
  ```js
  export default { plugins: { tailwindcss: {}, autoprefixer: {} } };
  ```
  (Bản build có file này cho CSS ~89 KB đúng như `dist/` hiện tại; thiếu nó CSS chỉ còn ~11 KB và mất toàn bộ style Tailwind.) Không xóa/ghi đè `firebase-config.js` thật.
- Tailwind quét `./index.html` và `./js/**/*.js`: class mới phải viết **nguyên chuỗi đầy đủ** trong template, không ghép chuỗi động kiểu `` `bg-${color}-600` ``.
- **Giữ nguyên toàn bộ `id` hiện có** của các nút/phần tử trong trang Admin, vì code JS cập nhật chúng trực tiếp (ví dụ `btn-admin-global-lock-top`, `btn-admin-quick-engine`, `btn-admin-ops-dashboard`, `btn-admin-ops-badge`, `btn-admin-audit-badge`, `btn-admin-quick-add`, `admin-rtdb-presence-pill`, `admin-header-title`, `admin-header-eyebrow`, `acc-badge-*`, `acc-chevron-*`, `acc-panel-*`). Trước khi di chuyển nút, chạy `grep -rn "<id>" js tests` để biết nơi nào dùng. Có thể di chuyển phần tử, nhưng không đổi/xóa id.
- Mọi `onclick="App.xxx()"` phải tiếp tục trỏ tới hàm có thật (đã kiểm: 206 handler hiện đều hợp lệ). Nếu đổi tên handler phải đổi đồng bộ.
- Đã kiểm sạch: không có `console.log`, `alert/confirm/prompt`, ID trùng. Giữ như vậy (dùng `this.showToast(...)` và modal có sẵn của dự án để xác nhận).

File chính cần sửa:

| Việc | File |
|---|---|
| Khung trang Admin (thanh nút, accordion, form thêm nhóm) | `js/ui/admin-templates.js` (`ADMIN_VIEW_INNER_HTML`) |
| Danh sách Flight / roster | `js/ui/admin/roster-view.js`, `js/ui/admin/team-roster-view.js` |
| Cập nhật nhãn/trạng thái nút Admin | `js/app/navigation.js`, `js/ui/admin/tools-view.js`, `js/ui/admin/ops-view.js` |
| Badge credit | `index.html` (~dòng 584), `style.css` (`.dragon-corner-credit`) |
| Excel | `js/services/excel/export.js`, `js/services/excel-service.js`, `js/app/admin/excel-pins.js` |

---

## Phần A — Cải tiến giao diện Admin

### Vấn đề hiện tại (trang `/<slug>` → chế độ Admin)

1. Có **10 nút lớn cùng kích cỡ, ~9 màu khác nhau** (cam, đỏ, xanh lá, đen, tím, xanh dương, navy-vàng…), không có thứ bậc ưu tiên.
2. **Nút trùng chức năng:** "Cấu Hình Giải" ↔ accordion "Thiết Lập Cơ Cấu Giải Đấu Mới"; "Khóa Sửa Điểm Toàn Giải" ↔ accordion "Khóa Sửa Điểm & Tự Động Khóa"; "+ Thêm Flight Mới" ↔ form "Thêm Nhanh Nhóm Đấu" ngay trên trang.
3. Nút **hiếm dùng / nguy hiểm** (Chuyển đổi DB, Khóa toàn giải màu đỏ) đứng ngang hàng thao tác hằng ngày → dễ bấm nhầm.
4. **Điều hướng lẫn thao tác:** "← Danh sách giải đấu" và "← Bảng Xếp Hạng" cũng là nút màu như nút hành động.
5. **Cột trái:** viền cam đậm cố định dù accordion đang đóng; mỗi icon một màu; tiêu đề bị cắt ("Thiết Lập Cơ Cấu Giải Đấu Mới / Th…").
6. **Cột phải:** form "Thêm Nhanh Nhóm Đấu" chiếm cả màn hình đầu, **danh sách Flight (dùng nhiều hơn) bị đẩy xuống dưới**; càng nhiều Flight càng phải cuộn qua form.
7. **Chữ bị cắt:** ô chọn "Sân BC (H…", "Hố 10 (Mặ…", placeholder "HDC (Trố…", "Họ và Tên Golfer (bỏ trố…". Hàng 5 ô (Tên nhóm / Cụm sân / Hố xuất phát / Giờ tee-off / Mã PIN) quá chật.
8. **Tên giải lặp 2 lần** (thanh trên cùng và tiêu đề lớn).
9. **Mobile (390px):** cụm nút chiếm gần hết màn hình đầu, phải cuộn mới thấy khu làm việc.

### Việc cần làm — Ưu tiên 1 (làm trước, ít rủi ro)

**A1. Chia thanh nút thành 3 tầng**

- *Tầng điều hướng* (chữ nhạt, không nền đặc, kiểu link/ghost): `← Danh sách giải đấu` và `Bảng Xếp Hạng ↗`.
- *Hành động chính* (tối đa 3 nút nền xanh thương hiệu `emerald-700`): `⌨️ Nhập Điểm Tay`, `📜 Audit & Chốt Kết Quả` (giữ badge `btn-admin-audit-badge`), `📄 Xuất Kết Quả Word`.
- *Vận hành* (nút xám viền mảnh `bg-white border-slate-300 text-slate-800`, hoặc gom vào menu `⋯ Thêm`): `📡 Giám Sát Vận Hành` (giữ badge online `btn-admin-ops-badge`), `🏆 Cấu Hình Giải`.
- `📥 Tải Danh Sách Golfer (.xlsx)` (Phần C) đặt trong nhóm hành động chính hoặc ngay cạnh "Xuất Kết Quả Word" (nhóm "Xuất file").

**A2. "Khóa Sửa Điểm Toàn Giải" → chip trạng thái**
Thay nút đỏ lớn bằng chip nhỏ hiển thị trạng thái (`🔓 Đang mở` nền xanh nhạt / `🔒 Đã khóa` nền đỏ nhạt). Bấm vào vẫn gọi `App.toggleGlobalScoringLock()` nhưng **phải có bước xác nhận** (dùng modal sẵn có của dự án). Giữ id `btn-admin-global-lock-top` và đảm bảo `tools-view.js` / `navigation.js` vẫn cập nhật được nhãn. Màu đỏ chỉ dùng cho trạng thái đã khóa và hành động xóa.

**A3. Dời "Chuyển đổi DB"**
Chuyển nút `btn-admin-quick-engine` vào accordion "Công Cụ BTC" (cột trái) — vẫn gọi `App.openEngineModal()`, vẫn hiện nhãn `⚡ Chuyển đổi DB (RTDB/Firestore)` do `navigation.js` cập nhật. Pill `admin-rtdb-presence-pill` (số thiết bị đang kết nối) giữ nguyên vị trí vì đang bấm mở cùng modal.

**A4. Bỏ trùng lặp**
- "+ Thêm Flight Mới" (`btn-admin-quick-add`): bỏ khỏi thanh nút **hoặc** đổi thành "cuộn tới & focus vào form thêm nhóm". Nếu bỏ, đảm bảo nhãn động của nút này (Đấu Gậy: "Flight", Đối Kháng: "Trận"…) vẫn còn nơi hiển thị tương đương (tiêu đề form/danh sách).
- "Cấu Hình Giải" trên thanh nút: gộp thành lối tắt mở accordion "Thiết lập giải" và cuộn tới đó, hoặc bỏ nếu accordion đã đủ rõ.

**A5. Bảng màu thống nhất (tối đa 4 vai trò)**
Xanh thương hiệu = hành động chính; xám/trắng viền = phụ; đỏ = nguy hiểm/đã khóa; vàng = cảnh báo. Bỏ các nút tím/xanh dương/navy-vàng/đen đặc ở thanh nút.

**A6. Sửa chữ bị cắt và lặp**
- Rút gọn placeholder: `Họ và tên golfer`, `Mã VGA`, `CLB / Đội`, `HDC` (giải thích "trống = tự động System 36" đưa vào `title`/dòng gợi ý nhỏ dưới form, không nhét vào placeholder).
- Ô `select` "Cụm sân"/"Hố xuất phát": rút nhãn option (vd `AB • Hố 1–18`) và/hoặc cho form chia **2 hàng** (hàng 1: Tên nhóm + Mã PIN; hàng 2: Cụm sân + Hố xuất phát + Giờ tee-off) để không bị cắt.
- Thanh trên cùng đã có tên giải → tiêu đề lớn bên dưới giữ **một** nơi (ưu tiên giữ h1 trong trang, thanh trên cùng chỉ hiển thị tên hệ thống/"Admin"), tránh lặp ở 1465px.
- Tiêu đề accordion ngắn gọn, không bị cắt: "Thiết lập giải & thể thức", "Excel & nạp danh sách", "Khóa sửa điểm", "Sao lưu & khôi phục", "Công cụ BTC".

### Ưu tiên 2 (bố cục)

**A7. Cột trái**
Icon cùng một kiểu (một màu thương hiệu thay vì mỗi mục một màu); bỏ viền cam cố định, chỉ viền nổi bật cho mục đang mở; badge không bị cắt; chia 2 nhóm có nhãn nhỏ: **"Thiết lập"** (Cơ cấu giải, Excel) và **"Vận hành"** (Khóa điểm, Sao lưu, Công cụ BTC).

**A8. Cột phải**
Đưa **"Danh Sách Nhóm Đấu" lên trước**, kèm ô tìm kiếm (theo tên golfer/flight/PIN) nếu dữ liệu cho phép. Form "Thêm Nhanh Nhóm Đấu" thu thành **thẻ đóng/mở** (mặc định đóng khi đã có ≥1 Flight, mở khi giải chưa có Flight nào). Nút "Thêm Flight" trên thanh nút (nếu giữ) sẽ mở thẻ này và focus ô đầu tiên.

**A9. Mobile**
Thanh nút chuyển thành một hàng **cuộn ngang** hoặc nút `Menu` mở bottom-sheet; khu làm việc (danh sách Flight/form) phải hiện ngay trong màn hình đầu. Tuỳ chọn: thanh dưới màn hình cố định với 2–3 thao tác chính (Nhập điểm tay, Xuất Excel…) — nếu làm, **phải tránh badge credit và toast** (xem Phần B).

---

## Phần B — Badge credit: dời vị trí, KHÔNG xóa

**Hiện trạng:** `index.html` có phần tử
```html
<div class="hidden sm:inline-flex fixed bottom-2.5 right-3.5 z-30 pointer-events-none select-none ... dragon-corner-credit text-[11px]">…by phihung…</div>
```
cố định góc dưới-phải (chỉ hiện từ breakpoint `sm`), nên đè lên nút như "+ Lưu Flight Mới" ở trang Admin. Ngoài ra `index.html` còn các dòng credit "by phihung" trong footer (dòng ~449, ~580, ~588) — **giữ nguyên các chỗ đó**.

**Yêu cầu:**
1. Badge vẫn hiển thị ở mọi màn hình đang hiển thị hiện tại (Portal, Dashboard, Admin, Leaderboard…; TV mode nếu hiện nay có).
2. **Không được đè lên bất kỳ nút, ô nhập, thanh cuộn hay toast nào** ở các độ rộng 390 / 768 / 1024 / 1465px.
3. Cách làm gợi ý (chọn cách đơn giản nhất đạt yêu cầu 2):
   - **Cách ưu tiên:** chuyển badge thành phần tử **trong luồng trang** (`static`/`relative`, không `fixed`) đặt cuối mỗi view (hoặc trong footer có sẵn), căn phải hoặc giữa. Không còn gì để đè.
   - Nếu vẫn muốn giữ dạng nổi: đổi sang **góc dưới-trái** hoặc đặt cao hơn vùng thao tác, **và** thêm `padding-bottom` cho các view để nội dung cuối trang không bị che; cân nhắc `max-md:hidden` đã có; hạ `z-index` thấp hơn modal/toast (`z-[60]`/`z-[65]`) và thấp hơn mọi thanh dưới màn hình cố định.
   - Cần tránh cả `#toast` (`bottom-5 left-1/2`) và `#sw-update-banner` (`bottom-16 sm:bottom-5 left-1/2`) — hai phần tử này ở giữa đáy màn hình.
4. Giữ `pointer-events-none select-none` nếu vẫn là phần tử nổi.
5. Cách kiểm: chụp ảnh (Playwright) trang Admin (có Flight và chưa có Flight), Leaderboard, Dashboard ở 4 độ rộng trên, xác nhận badge không chồng lên nút nào (có thể kiểm bằng `getBoundingClientRect()` giao nhau với các `button, input, select`).

---

## Phần C — Tính năng mới: Xuất Excel danh sách golfer (cùng định dạng file mẫu, nạp lại được)

### C0. Quy trình thực tế của BTC (đây là yêu cầu cốt lõi)

1. Tải **file Excel mẫu** → điền hàng loạt → **nạp lên** (Admin → Xem trước → Xác nhận). Web tự điền chỗ thiếu (tên Flight, mã PIN nối tiếp, chia bảng theo HDC, System 36…). *Phần này đã có, không sửa.*
2. Khi cần sửa lớn: **tải file danh sách hiện tại xuống** (đã chứa dữ liệu web tự điền: Flight, PIN…) → sửa trong Excel → **nạp lại**.

⇒ File xuất **phải nạp lại được y như file mẫu**. Đây là tiêu chí số 1, quan trọng hơn mọi trang trí hay thống kê thêm.

### C1. Hiện trạng cần biết (đã kiểm trong code)

- `ExcelService.downloadDynamicTemplate(tournament)` (`js/services/excel/export.js`) **đã xuất đúng định dạng nạp lại** và, khi giải đã có Flight/Trận, nó xuất **dữ liệu thật** của giải (kể cả PIN, giờ tee-off, hố xuất phát do web điền). Khi giải **chưa có** Flight thì nó điền **dữ liệu mẫu giả** — đây là điểm khác chính so với "xuất danh sách".
- Phần nạp (`js/services/excel/import.js`):
  - **Chỉ đọc sheet đầu tiên** (`wb.SheetNames[0]`) ⇒ dữ liệu phải nằm ở **sheet 1**; các sheet thêm phía sau (hướng dẫn, tổng hợp) được bỏ qua an toàn.
  - Nhận diện cột bằng **so khớp chuỗi con trên tiêu đề đã bỏ dấu/viết thường** (vd chứa `flight`/`nhom`, `pin`/`ma nhom`, `ten`/`golfer`, `vga`, `hdc`, `bang`, `clb`/`club`, `tee`/`gio`, `xuat phat`, `cum san`, `dong doi`). Tiêu đề lạ có thể bị nhận nhầm cột ⇒ **không được thêm cột mới và không đổi tên cột**. Đặc biệt **không đặt tiêu đề chứa "he thong", `match_id`, `flight_id`** (sẽ bị coi là sheet chỉ cập nhật PIN).
  - Giá trị rỗng có ý nghĩa: **HDC trống = tự tính System 36**, **Bảng đấu trống = tự chia bảng**. Vì vậy file xuất phải để **trống** đúng như `downloadStrokePlayTemplate` đang làm (`blankSys36 ? "" : hdc`, `p.isAutoDivision ? "" : tên bảng`). **Không** ghi chữ như `System 36` / `(Tự động)` vì nạp lại sẽ thành giá trị sai/báo lỗi.
- Nạp lại có chế độ thay thế/gộp (`applyPendingExcelImport(mode)`) và tự `captureSnapshot` trước khi nạp — giữ nguyên.
- SheetJS tải động từ `https://cdn.sheetjs.com/xlsx-0.20.3/...` (`ensureSheetJsLoaded`); không có thì rơi về `downloadCsvFallback`.

### C2. Hướng triển khai: MỘT nguồn sự thật cho file mẫu và file xuất

Để file xuất **không bao giờ lệch** file mẫu, **không viết bộ dựng cột thứ hai**. Thay vào đó:

1. Trong `js/services/excel/export.js`, tách phần dựng dữ liệu của `downloadStrokePlayTemplate` và `downloadMatchPlayTemplate` thành hàm thuần dùng chung, ví dụ:
   ```js
   buildStrokeSheetData(tournament, { allowSample })  // -> { headers, rows, sheetData, guideData, colWidths, xlsxName, csvName, hasData }
   buildMatchSheetData(tournament, { allowSample })   // tương tự
   ```
   - `allowSample: true` = hành vi hiện tại của **file mẫu** (giải rỗng → dữ liệu mẫu giả).
   - `allowSample: false` = **file xuất**: giải rỗng → `hasData: false`, **không** dựng dữ liệu giả.
   - Hành vi và nội dung của **file mẫu không được thay đổi** (kiểm bằng test snapshot header/dòng trước & sau khi refactor).
2. Thêm hàm công khai:
   ```js
   async downloadRosterExport(tournament, { includePins = true } = {})
   // -> tên file đã tải, hoặc null nếu giải chưa có golfer/trận
   ```
   Nó gọi `ensureSheetJsLoaded()`, dùng `build…SheetData(tournament, { allowSample: false })`, rồi ghi file giống phần cuối của hàm mẫu (`!cols`, sheet 1 = dữ liệu, sheet 2 = `Huong_Dan`, `writeFile`, rơi về CSV nếu không có SheetJS).
3. `js/app/admin/excel-pins.js`: thêm action `async exportGolferRosterExcel()` (đọc `this.state.tournament`, gọi `loadExcelService().downloadRosterExport(...)`, toast như `downloadDynamicExcelTemplate`). `adminExcelPinsMixin` đã được gộp vào `App`, không cần đăng ký thêm (xem `tests/module-facades.test.js` nếu có kiểm danh sách hàm).
4. Mọi ô văn bản đi qua `sanitizeSheetRows` (chống công thức độc hại) — đã có sẵn trong luồng mẫu, giữ nguyên.

### C3. Nội dung file xuất (= file mẫu, chỉ khác ở chỗ dữ liệu là dữ liệu thật)

**Sheet 1 — tên giống file mẫu:** `Danh_Sach_Golfer` (Đấu Gậy) / `Danh_Sach_Tran_Dau` (Đối Kháng).
Tiêu đề, **thứ tự cột** và cách ghi từng ô **y hệt** hàm mẫu hiện tại:

- *Đấu Gậy:* `Nhóm (Flight) | Cụm Sân (AB/BC/CA) | Giờ Tee-off | Hố Xuất Phát | Mã Nhóm / PIN Caddie | Họ và Tên Golfer | Mã VGA | HDC Sân | Bảng Đấu | CLB / Đội` + `Đồng Đội (…)` **chỉ khi giải đồng đội đang bật**. Mỗi golfer một dòng, theo thứ tự Flight rồi thứ tự trong Flight. HDC/Bảng đấu để trống nếu đang ở chế độ tự động.
- *Đối Kháng:* `Ngày | Số Trận | Cụm Sân (AB/BC/CA) | Thể Thức 4B/SM | Giờ Tee-off | Hố Xuất Phát | Mã Trận PIN | Golfer Đội A | HDC A | Golfer Đội B | HDC B | UP Chấp`. **Một dòng một trận**, tên/HDC hai người ngăn bằng ` & `, `UP Chấp` ghi dạng **số** (như mẫu) để Excel không báo lỗi công thức.
- **Không thêm** cột STT, không thêm cột phụ nào, không hàng tiêu đề/tiêu đề giải ở trên cùng (import tự dò dòng tiêu đề trong 8 dòng đầu, nhưng giữ nguyên như mẫu cho chắc).
- **Mã PIN luôn được ghi** (vì thiếu PIN thì nạp lại sẽ bị sinh PIN mới, Caddie mất mã cũ). Ép kiểu text cho PIN và Mã VGA như hàm mẫu đang làm để giữ số 0 đầu.

**Sheet 2 — `Huong_Dan`:** giữ nguyên hướng dẫn của file mẫu (dùng chung `guideData`).

**Sheet 3 (tuỳ chọn) — `Tong_Hop`:** tên giải, ngày xuất, tổng Flight/Trận, tổng golfer, thống kê theo Bảng đấu và theo CLB. Đặt **sau** sheet dữ liệu nên import bỏ qua; có thể bỏ nếu muốn file giống mẫu 100%.

**Tên file:** `<slug>_DanhSachGolfer_YYYYMMDD.xlsx` (`.csv` nếu rơi về CSV). Tên khác với file mẫu để BTC dễ phân biệt; nội dung nạp lại được như nhau.

### C4. Giao diện (Admin)

Thêm nút **`📥 Tải Danh Sách Golfer Hiện Tại (.xlsx)`** ở:
1. Accordion "Excel & nạp danh sách": thành mục ngay dưới "1. Tải File Excel Mẫu" và "2. Tải Lên…". Mô tả nhỏ: *"Danh sách thật của giải (đã gồm Flight, PIN do hệ thống điền). Sửa xong có thể tải lên lại ở bước 2."*
2. Tiêu đề thẻ **"Danh Sách Nhóm Đấu (N Flight • M Golfer)"**, cạnh nút "👁 Hiện mã PIN" (`js/ui/admin-templates.js` ~dòng 327; render ở `js/ui/admin/roster-view.js` ~dòng 300). Nút này cũng hiện trên thanh nút theo Phần A1 nếu thiết kế cho phép.

Hành vi:
- Giải chưa có golfer/trận: `showToast("⚠️ Chưa có golfer nào để xuất. Hãy tải file mẫu để điền danh sách.")`, **không tải file**.
- Đang xử lý: toast "⏳ Đang chuẩn bị…", nút `disabled` chống bấm đúp; xong: "📥 Đã tải: <tên file> — sửa xong có thể tải lên lại ở bước 2".
- **Tuỳ chọn phụ (mặc định TẮT):** ô "Ẩn mã PIN (chỉ để in/gửi, KHÔNG dùng để nạp lại)". Nếu bật, ghi trống cột PIN và nêu rõ cảnh báo trong toast/mô tả. Nếu thấy phức tạp có thể bỏ tuỳ chọn này; mặc định phải luôn là **có PIN**.

### C5. Test bắt buộc (`tests/roster-export.test.js`)

Dùng hàm thuần `build…SheetData` và `ExcelService.validateAndParseRows(rawRows, tournament)` (hàm nhận mảng dòng thô, không cần file/trình duyệt):

1. **Round-trip Đấu Gậy (quan trọng nhất):** dựng một giải có nhiều Flight (có golfer HDC tự động System 36, có HDC số, có bảng tự động và bảng chỉ định, có CLB, có/không bật đồng đội) → `build…SheetData(..., { allowSample: false })` → đưa `sheetData` vào `validateAndParseRows` → kết quả `valid === true` và **khớp dữ liệu gốc**: số Flight, tên, VGA (giữ số 0 đầu), HDC (và trạng thái auto), bảng đấu, CLB, giờ tee-off, hố xuất phát, **PIN từng Flight không đổi**, bảng đồng đội.
2. **Round-trip Đối Kháng:** tương tự (ngày, số trận, thể thức 4B/SM, 2 người/đội, HDC, UP chấp, PIN trận).
3. **Tiêu đề và thứ tự cột của file xuất == file mẫu** (so sánh với `build…SheetData(..., { allowSample: true })` trên cùng giải): bằng nhau từng phần tử. Thêm test snapshot đảm bảo **file mẫu không đổi** sau refactor.
4. Giải rỗng (`allowSample: false`) → `hasData: false` / `downloadRosterExport` trả `null`, **không** ghi file; file mẫu (`allowSample: true`) vẫn ra dữ liệu mẫu như cũ.
5. Tên golfer/CLB bắt đầu bằng `=`, `+`, `-`, `@` bị vô hiệu hóa công thức (tiền tố `'`) **và** nạp lại vẫn ra đúng tên gốc (import đã `replace(/^'/, "")`).
6. Không có `window.XLSX` → rơi về CSV (có BOM UTF‑8).
7. Sheet dữ liệu là sheet **đầu tiên** trong workbook (stub `XLSX.utils.book_append_sheet` để kiểm thứ tự).
8. (Kiểm tay) Mở file trong Excel: tiếng Việt không lỗi font; tải lên lại trong Admin → bảng Xem trước báo hợp lệ và không thay đổi dữ liệu.

### C6. Lưu ý
- Hành động chỉ nằm trong trang Admin (đã yêu cầu đăng nhập BTC); không thêm vào Leaderboard/trang công khai.
- Không sửa `import.js` trừ khi test round-trip phát hiện lỗi thật; nếu phải sửa, ghi rõ trong báo cáo và không làm đổi cách đọc file mẫu hiện có.
- Không có mạng (không tải được SheetJS) thì chỉ xuất được CSV; nên nêu rõ trong toast khi rơi về CSV.

---

## Phần D — Tiêu chí nghiệm thu

1. `npm test` toàn bộ xanh (≥174 test cũ + test mới của Phần C, gồm test round-trip); `npm run build` không lỗi.
2. Trang Admin ở 1465px: thanh nút gọn, có thứ bậc rõ (điều hướng / hành động chính / vận hành), không quá 3 nút xanh đặc, không còn nút đỏ lớn "Khóa toàn giải", tên giải không lặp, không còn chữ bị cắt ở form thêm nhóm.
3. Trang Admin ở 390px: nhìn thấy khu làm việc ngay màn hình đầu; không tràn ngang (`document.documentElement.scrollWidth <= innerWidth`).
4. Badge credit vẫn hiển thị, **không đè lên bất kỳ nút/ô nhập/toast nào** ở 390/768/1024/1465px.
5. Nút "Tải Danh Sách Golfer" hoạt động cho cả Đấu Gậy và Đối Kháng; **file xuất cùng tiêu đề/thứ tự cột với file mẫu, có PIN, và tải lên lại thành công (round-trip không mất/đổi dữ liệu)**; chặn khi giải rỗng; luồng "Tải file mẫu" và "Nạp Excel" hiện có không đổi hành vi.
6. Tất cả handler `App.*` trong template vẫn tồn tại; không có `console.log`/`alert`/`confirm` mới; không trùng `id`.
7. Chụp ảnh **trước/sau** trang Admin (desktop + mobile) đính kèm vào báo cáo thay đổi.

### Cách kiểm tra giao diện nhanh
Dự án có chế độ **Demo Local** khi `firebase-config.js` để trống (`window.FIREBASE_CONFIG = {}`): chạy `npm run dev`, đăng nhập admin, tạo giải, mở `/<slug>` ở chế độ Admin để chụp ảnh và thử nghiệm mà không cần Firebase thật. (Không commit `firebase-config.js` demo đè lên file cấu hình thật.)
