# KẾ HOẠCH TRIỂN KHAI TÍNH NĂNG "UPLOAD DANH SÁCH GOLFER" (NHẬN DIỆN CỘT & Ô MERGE THÔNG MINH)

> **Tài liệu kế hoạch thực thi chi tiết** cho dự án **Dragon Golf Links Live Score** — trình duyệt trước khi code.  
> Đã khảo sát đối chiếu mã nguồn phần mềm dán xe (`App_Golf.py` / `GolfStickerMaker_v0.4.py` đóng gói ra `App_Golf.exe`), cơ chế `ExcelService` hiện tại (`js/services/excel/*`) và các file Excel thực tế của BTC tại Dragon Golf Links (`Sáng 6h30 Giải HPĐ`, `Chiều 12h30 Giải HPĐ`, `DS Lady 19.10`, `Danh sách staff - ĐHG-Dán xe`).

---

## 1. Phân tích bất cập hiện tại & Bài học từ `App_Golf.exe` + File BTC thực tế

Qua đối chiếu luồng nạp Excel hiện có (`js/services/excel/import.js`) với thuật toán trong `App_Golf.exe` và 4 mẫu file Excel thật của BTC, có **6 điểm nghẽn** khiến vận hành phải copy-paste thủ công sang file mẫu:

1. **Quét dòng tiêu đề quá nông & chỉ đọc Sheet đầu tiên**:
   - Hiện tại chỉ quét **8 dòng đầu** của `wb.SheetNames[0]`.
   - Thực tế: File BTC thường gộp banner tiêu đề 6–8 dòng đầu (`A1:L6`, `A7:L7`), kèm **bảng thống kê phụ bên phải** (size áo `S, M, L, XL`, đếm bảng `A, B, C, KM` ở cột `M1..R7`), hoặc để danh sách chính ở sheet thứ 2 (`Danh sách`, `Sheet2`).`App_Golf.exe` quét tự động qua **tất cả các sheet** và sâu **20–30 dòng đầu** cho tới khi bắt trúng dòng chứa đồng thời tiêu đề cột khách/nhóm.
2. **Chưa giải nén vùng ô gộp (`ws['!merges']`) và chưa kế thừa dòng (`ffill`)**:
   - Khi BTC gộp ô cột `Fly` (`B9:B12 = Fly 1`, `B13:B15 = Fly 2`, `B16:B20 = Fly 3`) và gộp ô cột `Hố` (`C9:C12 = 10A`), thư viện SheetJS chỉ đặt giá trị ở ô trên cùng (`B9`, `C9`), còn `B10..B12` và `C10..C12` trả về chuỗi rỗng `""`.
   - `import.js` hiện tại lọc bỏ dòng trống **trước** khi xử lý merge và khi gặp ô `Flight` rỗng thì tự cắt cứng `4 người / Flight` (`Math.floor(...) / 4 + 1`), làm **sai lệch toàn bộ nhóm 3 người hoặc 5 người**!
   - Trong `App_Golf.exe` (`flight_series = df_data.iloc[:, fly_idx].ffill()`), giá trị `Fly` được truyền xuống các dòng gộp/trống bên dưới để gom nhóm chính xác 100% dù Flight có 2, 3, 4 hay 5 golfer.
3. **Từ khóa nhận diện cột còn hẹp**:
   - Cột nhóm: File BTC hay ghi `Fly`, `FL`, `Group` → hiện tại `import.js` chỉ bắt `"flight"` hoặc `"nhom"`, bỏ sót `"fly"`, `"fl"`, `"group"`!
   - Cột hố xuất phát: File BTC hay ghi `Hố`, `Hole`, `Tee` (chứa mã hố) → hiện tại `import.js` chỉ bắt `"xuat phat"` hoặc `"start"`, bỏ sót hoàn toàn `"ho"` và `"hole"`!
4. **Ký hiệu Hố xuất phát kiểu Shotgun (`10A`, `10B`, `18A`, `18B`, `1A`, `1B`)**:
   - Trong giải Shotgun thực tế tại sân 27 hố Dragon Golf Links, 2 nhóm cùng xuất phát tại Hố 10 được BTC ghi `10A` và `10B` (hoặc `18A`, `18B`, `Hố 10`, `Hole 10`). Cần bóc chính xác số hố (`10`, `18`) và phân biệt rõ với ký hiệu `A1..A9` / `B1..B9` / `C1..C9` (chữ đứng trước + số `1..9`).
5. **Dữ liệu nhiễu, dòng tổng kết cuối bảng & cột phụ của BTC**:
   - File BTC thường có thêm hàng chục cột phụ (`STT`, `Giới tính/GT`, `Size áo`, `SĐT`, `Phí hội`, `Mã nhập điểm` riêng từng cá nhân `001, 002, 003...`, `Ghi chú`) và dòng chân trang (`TỔNG`, `GHI CHÚ`, `LƯU Ý`) hoặc dòng trống xen kẽ. Cần tự động bỏ qua cột thừa và cắt dòng rác thông minh như `App_Golf.exe`.
6. **Khách mời (`KM`) ghi trực tiếp ở cột `Bảng`**:
   - Nhiều file BTC ghi `KM` hoặc `Khách mời` ngay tại cột `Bảng` (thay vì cột `CLB / Đội`). Hệ thống cần tự hiểu để xử lý đúng quy chế Khách mời của giải.

---

## 2. Mục tiêu & Phạm vi Yêu cầu Đã Chốt

1. **Thêm tính năng mới tên gọi `"Upload danh sách golfer"`**:
   - Chỉ cần tải thẳng file Excel/CSV gốc từ BTC (`.xlsx`, `.xls`, `.csv`) mà **không cần copy sang file mẫu**.
   - Hệ thống tự động quét sheet, tìm dòng tiêu đề, đọc tên từng cột để ánh xạ vào đúng trường dữ liệu của hệ thống.
2. **Đọc chuẩn ô Merge + Lọc sạch ô trống + Bộ từ điển từ khóa rộng**:
   - Giải nén chính xác `ws['!merges']` của Excel kết hợp `ffill` có kiểm soát cho cột cấp Nhóm (`Fly/Flight`, `Hố/Hole`, `Giờ Tee`, `Cụm sân`) để chia Fly và gán Hố xuất phát chuẩn xác kể cả nhóm 1–5+ người.
   - Lọc sạch dòng trống, cột trống, khoảng trắng thừa, dòng tiêu đề lặp lại và dòng tổng kết cuối bảng.
3. **Giữ nguyên quy tắc HDC trống → mặc định `System 36` (`Sys36`)**:
   - Nếu file không có cột HDC, hoặc ô HDC của golfer để trống / ghi `-`, `N/A`, `Sys36`, `Auto` → tự động gán `AUTO_SYS36_HDC_SENTINEL` (`useSystem36: true`, hiển thị `Sys36`), giữ nguyên 100% hành vi tính điểm hiện có.
4. **Giữ nguyên 100% các tính năng Import / Export Excel hiện có**:
   - Không xóa, không đổi hành vi của các nút cũ trong mục **Import / Export Excel** (`1. Tải File Excel Mẫu Theo Thể Thức`, `2. Tải Lên File Excel / CSV Đã Điền`, `📥 Tải Danh Sách Golfer Hiện Tại`, `📊 Xuất excel kết quả điểm`, `🎲 Tạo Nhanh Mã PIN 4 Chữ Số Ngẫu Nhiên`).
   - Chỉ **bổ sung** nút & luồng **"Upload danh sách golfer"** (kèm bảng Xem trước & cho phép chỉnh tay ánh xạ cột nếu file BTC đặt tên cột quá lạ).

---

## 3. Thiết kế Chi tiết Thuật toán Nhận diện Thông minh (`js/services/excel/smart-roster.js`)

### 3.1. Bước 1 — Chọn Sheet tự động & Đọc lưới thô giữ nguyên tọa độ Merge
- Khi mở Workbook bằng SheetJS (`window.XLSX.read(data, { type: "array", codepage: 65001, cellDates: true })`):
  - Duyệt qua toàn bộ `wb.SheetNames` (bỏ qua các sheet hướng dẫn/hệ thống như `Huong_Dan`, `Tong_Hop`, `dgl-manifest`).
  - Trên mỗi sheet, đọc lưới 2 chiều **không xóa dòng rỗng trước** (`sheet_to_json(ws, { header: 1, defval: "", raw: false, blankrows: true })`) để chỉ số dòng `r` và cột `c` khớp tuyệt đối 1:1 với mảng `ws["!merges"]`.
  - Chấm điểm từng sheet theo **Điểm nhận diện dòng Header** (mục 3.2) và tự động chọn sheet có điểm khớp cao nhất (đồng thời lưu danh sách các sheet hợp lệ để Admin có thể đổi sheet chỉ bằng 1 cú click trên khung Preview nếu file có nhiều sheet `Danh sách Sáng` / `Danh sách Chiều`).

### 3.2. Bước 2 — Thuật toán chấm điểm tìm Dòng Tiêu Đề (Quét 35 dòng đầu + Hỗ trợ Header gộp 2 dòng)
- Quét từ dòng `0` đến `Math.min(35, rawRows.length - 1)`.
- **Xử lý Header gộp nhiều dòng** (VD dòng 7 gộp dọc `STT`, `Fly`, `Hố` xuống dòng 8, còn `Thông tin khách` gộp ngang trên `Họ và tên | VGA | HDC`):
  - Nếu một dòng ứng viên nằm trong vùng merge dọc `s.r <= r <= e.r` (với `e.r - s.r <= 2`) mà ô `(r, c)` rỗng thì lấy nhãn từ ô gốc `(s.r, c)` để ghép thành thanh tiêu đề phẳng hoàn chỉnh.
- **Chấm điểm dòng Header**:
  - Bắt buộc khớp được cột **Họ tên khách** (`+5 điểm`) — hoặc với giải Đối kháng là cặp cột Đội A / Đội B (hoặc danh sách phẳng có cột Đội).
  - Cộng điểm cho mỗi cột nghiệp vụ nhận diện được trên cùng dòng: `Flight/Fly` (`+3`), `HDC` (`+3`), `VGA` (`+3`), `Hố/Hole` (`+2`), `Bảng/Division` (`+2`), `STT/No` (`+1`), `Giờ Tee` (`+1`), `CLB/Đội` (`+1`).
  - Loại trừ các dòng chỉ là bảng thống kê phụ bên lề (VD dòng `Nam | S | M | L | XL` hoặc `A | B | C | D | KM` không có cột `Họ tên`).
  - Chọn dòng đầu tiên đạt ngưỡng điểm chuẩn (`>= 6 điểm`, hoặc `>= 5 điểm` nếu bảng tối giản chỉ có cột `Họ và tên` đơn lẻ).

### 3.3. Bước 3 — Bộ Từ Điển Từ Khóa Nhận Diện Cột (Chuẩn hóa bỏ dấu, chữ thường, nén khoảng trắng)

Hàm `normalizeHeaderKey(cell)` sẽ bỏ dấu tiếng Việt (`đ → d`), chuyển chữ thường, thay ký tự xuống dòng `\r\n` và ký tự đặc biệt bằng khoảng trắng đơn. Thứ tự ưu tiên khớp từ chính xác (`exact`) → cụm từ (`phrase/token`) để không bao giờ nhận nhầm cột:

| Trường dữ liệu | Từ khóa khớp ưu tiên (Tiếng Việt & Tiếng Anh) | Quy tắc chống nhận nhầm |
| :--- | :--- | :--- |
| **1. Họ tên khách** (`nameCol`) — *Bắt buộc* | `ho va ten`, `ho ten`, `ho & ten`, `ten golfer`, `ten khach`, `ten khach hang`, `ten vdv`, `ten nguoi choi`, `player name`, `golfer name`, `full name`, `fullname`, `player`, `golfer`, `khach hang`, `vdv`, `name`, `ten` | Không khớp `ten doi`, `ten clb`, `ten giai`, `ten san`, `ten bang`. Nếu có tách riêng cột `Họ` (`first/last name`) và `Tên` liền kề thì hỗ trợ ghép `Họ + Tên`. |
| **2. Nhóm / Fly** (`flightCol`) | `flight`, `fly`, `fl`, `flt`, `group`, `nhom`, `nhom dau`, `so fly`, `so flight`, `flight no`, `fly no` | Loại trừ `ma nhom` (dành cho PIN) và `nhom/bang` nếu đã là cột Bảng. |
| **3. Hố xuất phát** (`startHoleCol`) | `ho`, `ho xp`, `ho xuat phat`, `xuat phat`, `hole`, `hole no`, `start hole`, `starting hole`, `start`, `tee hole`, `tee box`, `tee/hole` | Nếu cột tên là `Tee` chung chung: tự lấy mẫu 10 ô dữ liệu đầu — nếu có dạng giờ (`06:30`, `12h30`, `AM/PM`) → gán làm **Giờ Tee**; nếu có dạng mã hố (`1`, `10`, `10A`, `18B`) → gán làm **Hố xuất phát**. |
| **4. Mã VGA** (`vgaCol`) | `vga`, `ma vga`, `so vga`, `vga id`, `vga code`, `vga no`, `id vga`, `ghin`, `handicap id` | Giữ nguyên định dạng chuỗi (không mất số `0` ở đầu). Không lấy nhầm cột `SĐT / Điện thoại` (10 số bắt đầu bằng `09/03/08/07`). |
| **5. Handicap** (`hdcCol`) | `hdc`, `hdc san`, `handicap`, `course hdc`, `course handicap`, `chdc`, `hcp`, `hdc index`, `handicap index`, `index`, `diem chap` | Loại trừ `vga` / `handicap id`. Hỗ trợ số thập phân dấu chấm hoặc dấu phẩy (`15.2`, `15,2` → làm tròn số nguyên `15` theo chuẩn Stroke Play hiện tại). Ô trống → **Sys36**. |
| **6. Bảng đấu** (`divCol`) | `bang`, `bang dau`, `division`, `div`, `hang bang` | Loại trừ `bang dd`, `bang dong doi` (ưu tiên cho `teamDivCol`). |
| **7. CLB / Đội** (`clubCol`) | `clb`, `cau lac bo`, `club`, `clb / doi`, `doi / clb`, `don vi`, `cong ty`, `organization`, `doi`, `team` | Loại trừ `team div` / `bang dong doi`. |
| **8. Giờ xuất phát** (`teeCol`) | `tee time`, `teetime`, `gio`, `gio tee`, `gio xp`, `gio xuat phat`, `start time`, `time`, hoặc `tee` (khi dữ liệu là giờ) | Chuẩn hóa qua `normalizeTeeTimeCell` (`6h30`, `0.27083`, `6:30 AM` → `06:30`). |
| **9. Cụm sân** (`courseCol`) | `cum san`, `san`, `san dau`, `duong`, `duong san`, `course`, `course combo` | Nhận diện `AB`, `BC`, `CA` qua `parseCourseComboInput`. Nếu không có cột này, tự suy ra cụm sân từ **Hố xuất phát** và cấu hình giải. |
| **10. Mã PIN nhóm** (`pinCol`) | `ma pin`, `pin`, `pin caddie`, `ma nhom` | **Chống bẫy thực tế**: Không khớp `ma nhap diem` / `id` cá nhân. Nếu phát hiện mỗi golfer trong cùng 1 ô gộp Flight lại có mã tăng dần khác nhau (`001, 002, 003, 004`), tự động cảnh báo & bỏ qua cột đó để tự sinh PIN nhóm an toàn (`101, 102...`), không báo lỗi chặn import. |
| **11. Bảng Đồng Đội** (`teamDivCol`) | `dong doi`, `bang dd`, `bang dong doi`, `doi hinh`, `team div`, `team group`, `team roster` | Giữ tương thích với giải Đồng đội CLB. |

### 3.4. Bước 4 — Xử lý Ô Gộp (`ws['!merges']`) & Kế thừa Dòng (`ffill`) Chuẩn Xác

1. **Giải nén vùng Merge thực sự từ Excel (`ws['!merges']`)**:
   - Với các cột cấp Nhóm (`flightCol`, `startHoleCol`, `teeCol`, `courseCol`, `pinCol`):
     - Nếu có vùng gộp dọc `(s.r .. e.r, c)` nằm dưới dòng tiêu đề (`s.r > headerRowIdx`): sao chép giá trị từ ô gốc `(s.r, c)` xuống toàn bộ các dòng `s.r .. e.r`, đồng thời gắn nhãn `mergeGroupId` cho dải dòng đó.
   - **Tuyệt đối KHÔNG** lan truyền giá trị merge dọc cho các cột cá nhân (`nameCol`, `vgaCol`, `hdcCol`).
2. **Kế thừa dòng không gộp (`ffill` kiểu `App_Golf.exe`)**:
   - Nhiều BTC không bấm nút `Merge & Center` mà chỉ gõ `Fly 1` ở dòng đầu nhóm rồi để trống 3 dòng dưới (hoặc lưu ra `.csv` làm mất metadata merge).
   - Khi cột `flightCol` tồn tại: nếu dòng hiện tại có `Họ tên` hợp lệ nhưng ô `Fly` trống → kế thừa `Fly` của dòng golfer liền trước (`ffill`).
   - Khi một nhóm `Fly` đã được xác định (nhờ Merge hoặc `ffill` hoặc trùng mã `Fly 1`): các thuộc tính cấp Nhóm (`Hố xuất phát`, `Giờ Tee`, `Cụm sân`, `Mã PIN`) nếu chỉ ghi ở dòng đầu của `Fly` đó sẽ tự động áp dụng cho cả `Fly`.
3. **Trường hợp file KHÔNG có cột `Fly/Flight`, nhưng CÓ gộp ô cột `Hố` (hoặc ghi mã hố Shotgun `10A`, `10B`, `11A`)**:
   - Nếu `startHoleCol` có vùng merge dọc → mỗi khối merge tạo thành 1 Flight riêng (`Flight 01`, `Flight 02`...).
   - Nếu không merge nhưng cột `Hố` ghi mã phân nhóm Shotgun (`10A` cho 4 người đầu, `10B` cho 4 người tiếp) → gom theo mã `10A`, `10B` thành từng Flight riêng.
   - Chỉ khi file **chỉ có danh sách tên phẳng** (không có cả cột `Fly` lẫn khối gộp `Hố`) mới tự động chia mặc định `4 golfer / Flight` (cho phép chọn `3` hoặc `4` golfer/Flight ngay trên hộp thoại Xem trước!).

### 3.5. Bước 5 — Chuẩn hóa Hố xuất phát, Tên Flight, Khách mời & Lọc Dòng Rác

- **Lọc dòng rác & ô trống**:
  - Bỏ qua hoàn toàn dòng có ô `Họ tên` rỗng, chỉ chứa dấu gạch `-`, `nan`, `none`, `null`, hoặc chỉ toàn chữ số.
  - Tự động nhận diện và dừng/bỏ qua dòng tiêu đề lặp lại giữa trang in (khi ô `Họ tên` trùng lại từ khóa `"Họ và tên"` / `"Player Name"`) và dòng tổng kết cuối bảng (`"TỔNG"`, `"TỔNG CỘNG"`, `"TOTAL"`, `"GHI CHÚ"`, `"LƯU Ý"`, `"BAN TỔ CHỨC"`, hoặc giống `App_Golf.exe`: khi đang có cột `Fly` đánh số mà gặp dòng chữ tổng kết dài ở cột đầu không phải dữ liệu golfer).
  - Chuẩn hóa khoảng trắng tên golfer (`"Phạm Tuấn   Hiệp "` → `"Phạm Tuấn Hiệp"`), loại bỏ tiền tố nháy đơn `'`.
- **Chuẩn hóa nhãn Flight**:
  - Nhận mọi kiểu ghi của BTC: `"1"`, `"01"`, `"F1"`, `"F01"`, `"Fly 1"`, `"FLY 01"`, `"Flight 1"`, `"Group 1"`, `"Nhóm 1"` → chuẩn hóa đồng nhất về **`Flight 01`**, **`Flight 02`**... (nếu nhãn đặc biệt không phải số thuần túy như `"VIP A"` thì giữ nguyên `"VIP A"`).
  - Sắp xếp thứ tự Flight theo giá trị số tự nhiên (`Flight 01, 02 ... 10`, không bị xếp `1, 10, 2` như `App_Golf.exe` đã xử lý).
- **Giải mã Hố xuất phát thông minh (`parseSmartStartHole`)**:
  - Hỗ trợ số thuần & nhãn: `"10"`, `"Hố 10"`, `"Hole 10"`, `"#10"` → Hố `10`.
  - Hỗ trợ hậu tố làn Shotgun tại Dragon Golf Links (số đứng trước + chữ làn đứng sau): `"1A"`, `"1B"` → Hố `1`; `"10A"`, `"10B"` → Hố `10`; `"18A"`, `"18B"` → Hố `18`; `"19A"`, `"19B"` → Hố `19`. *(Lưu ý: dùng hậu tố `A/B` để tách riêng 2 Flight `10A` và `10B` nếu file không có cột Fly, nhưng cả 2 Flight đều nhận `startHole = 10` chuẩn xác!).*
  - Hỗ trợ tiền tố đường sân 9 hố (chữ `A/B/C` đứng trước + số `1..9` đứng sau): `"A1".."A9"` → Hố `1..9`; `"B1".."B9"` → Hố `10..18`; `"C1".."C9"` → Hố `19..27`.
  - Tự động suy luận `courseCombo` (`AB`, `BC`, `CA`) từ số hố nếu file không có cột Cụm sân (ưu tiên trong `settings.activeCourseCombos` của giải).
- **Xử lý HDC trống → `Sys36` & Khách mời (`KM`)**:
  - Ô HDC trống / `-` / `N/A` / `Sys36` → `hdc = AUTO_SYS36_HDC_SENTINEL` (`useSystem36: true`), giữ nguyên 100% logic hiện tại.
  - Nếu cột `Bảng` ghi `"KM"`, `"Khách mời"`, `"Guest"`:
    - Nếu giải có một bảng đấu tên là `Khách mời` / `KM` → xếp vào bảng đó.
    - Nếu giải không có bảng riêng tên `KM`, tự động gắn thẻ `KM` vào trường `club` (nếu `club` đang trống) để kích hoạt đúng cơ chế Khách mời (`guestConfig` / `OB` hoặc xét giải bình thường theo cấu hình giải) và tự phân bảng theo HDC (hoặc `Sys36` nếu không có HDC).

---

## 4. Thiết kế Giao diện & Trải nghiệm Người dùng (UI/UX)

### 4.1. Giữ nguyên tính năng cũ — Bổ sung nút `"Upload danh sách golfer"`
1. **Trong thẻ Accordion `📊 Import / Export Excel` (`js/ui/admin-templates.js`)**:
   - Đặt khối nổi bật đầu tiên: **`📤 Upload danh sách golfer`** (nút chọn file / kéo thả `.xlsx, .xls, .csv` với mô tả ngắn: *"Tải thẳng file danh sách gốc từ BTC — tự nhận diện cột, đọc ô gộp Fly/Hố, trống HDC → Sys36"*).
   - Bên dưới **giữ nguyên đầy đủ** toàn bộ các nút hiện có:
     - `1. Tải File Excel Mẫu Theo Thể Thức (.xlsx)`
     - `2. Tải Lên File Excel / CSV Đã Điền`
     - `📥 Tải Danh Sách Golfer Hiện Tại (.xlsx)` + tùy chọn `Ẩn mã PIN`
     - `📊 Xuất excel kết quả điểm (.xlsx)`
     - `🎲 Tạo Nhanh Mã PIN 4 Chữ Số Ngẫu Nhiên`
2. **Nút thao tác nhanh trên thanh công cụ Danh sách Nhóm đấu & Header Admin**:
   - Đặt thêm nút gọn **`📤 Upload danh sách golfer`** ngay cạnh nút `📥 Tải DS Golfer (.xlsx)` ở khu vực Danh Sách Nhóm Đấu để Admin bấm tải lên ngay mà không cần mở menu cột trái.

### 4.2. Modal Xem Trước & Tinh Chỉnh Ánh Xạ Cột (`#modal-smart-roster-upload`)
Ngay khi chọn file Excel/CSV, mở Modal Xem trước trực quan gồm 4 phần gọn gàng:
1. **Thanh Sheet & Dòng Tiêu Đề** (chỉ hiện chọn Sheet khi file có `>= 2` sheet dữ liệu): cho phép chuyển nhanh giữa các sheet trong workbook.
2. ** Sơ đồ Nhận diện Cột Tự động (Auto-Mapping Pills + Dropdown chỉnh nhanh)**:
   - Hiển thị rõ hệ thống đã bắt cột nào của file Excel vào trường nào:
     - `Họ tên khách` ← **[D: HỌ VÀ TÊN]** ✓
     - `Flight / Nhóm` ← **[B: FLY]** *(đã đọc 26 ô gộp)* ✓
     - `Hố xuất phát` ← **[C: HỐ]** ✓
     - `Mã VGA` ← **[E: VGA]** ✓
     - `HDC` ← **[F: HDC]** *(4 trống → Sys36)* ✓
     - `Bảng đấu` ← **[G: BẢNG]** ✓
     - Các trường tùy chọn (`Giờ Tee`, `CLB / Đội`, `Cụm sân`, `Mã PIN`): hiển thị `(Tự động / Không có cột)` hoặc cột tương ứng.
   - Mỗi trường là một `<select>` nhỏ gọn: 99% trường hợp Admin không cần chạm vào vì hệ thống đã chọn sẵn; nhưng nếu gặp file BTC đặt tiêu đề bất thường (VD ghi `"Ghi chú 1"` cho CLB), Admin đổi dropdown 1 giây là dữ liệu tự parse lại tức thì trên trình duyệt!
3. **Thống kê tổng hợp & Cảnh báo**:
   - Tổng số Flight • Tổng số Golfer • Số lượng từng Bảng đấu • Số golfer `System 36` (trống HDC) • Phân bổ Cụm sân & Hố xuất phát • Cảnh báo (nếu có).
4. **Bảng Xem Trước Danh Sách Nhóm & Golfer (Scrollable Preview)**:
   - Hiển thị danh sách các Flight đã gom (`Flight 01 • Sân BC • Hố 10 • PIN 101` → danh sách golfer, VGA, HDC/`Sys36`, Bảng) để Admin kiểm chứng mắt thường việc tách ô merge `Fly` & `Hố` đã chuẩn 100%.
5. **3 Nút Hành động chốt dữ liệu** (tái sử dụng trọn vẹn pipeline lưu an toàn + tự tạo Snapshot trước khi ghi của `applyPendingExcelImport`):
   - `✅ Xác Nhận Nạp Lên Server (Thay Danh Sách Cũ)`
   - `➕ Nối Thêm Vào Danh Sách Đang Có (Giữ Điểm Nhóm Cũ)` *(hiện khi giải đang có sẵn Flight)*
   - `Hủy bỏ`

> **Hỗ trợ cho giải Đối Kháng (Match Play)**: Nếu Admin bấm `"Upload danh sách golfer"` trong giải Đối kháng, bộ nhận diện cũng tự quét tất cả các sheet, giải nén ô merge (`Ngày`, `Số trận`, `Hố`, `Giờ Tee`, `Thể thức 4B/SM`) và bắt linh hoạt tên cột 2 đội (`Đội A / Team A / <Tên đội 1>` vs `Đội B / Team B / <Tên đội 2>`, `HDC A`, `HDC B`, `Chấp UP`).

---

## 5. Phân bổ Tệp tin & Bảo toàn Bundle Budget / Guardrails

Toàn bộ logic mới đặt trong các **lazy chunks** (`excel-service`, `admin-ui`, `admin-actions`), **không làm phình Initial JS Gzip** (hiện tại `189.43 KB / 200.00 KB`):

1. **`js/services/excel/smart-roster.js`** *(Tạo mới — thuộc lazy chunk `excel-service`)*:
   - Đọc multi-sheet giữ tọa độ thô, giải nén `ws["!merges"]`, chấm điểm tìm dòng header, bộ từ điển khớp cột tiếng Việt/Anh, `ffill` nhóm/hố, `parseSmartStartHole`, lọc dòng rác/tổng kết, xử lý `HDC trống → Sys36` & `Bảng = KM`, hỗ trợ re-parse tức thì khi người dùng đổi dropdown mapping cột hoặc đổi sheet.
2. **`js/services/excel-service.js`** *(Cập nhật nhẹ)*:
   - Export gộp `smartRosterMixin` vào `ExcelService` (0 circular imports).
3. **`js/ui/admin-templates.js`** *(Cập nhật)*:
   - Thêm nút `📤 Upload danh sách golfer` (kèm `<input id="smart-golfer-roster-upload" type="file" ...>`) vào panel `Import / Export Excel` và thanh công cụ Danh sách Nhóm đấu, giữ nguyên toàn bộ nút và ID cũ (`requiredAdminIds`).
   - Thêm khung `#modal-smart-roster-upload` vào `ADMIN_MODALS_HTML`.
4. **`js/ui/admin/smart-upload-view.js`** *(Tạo mới — thuộc lazy chunk `admin-ui`, gộp qua `js/ui/admin-ui.js`)*:
   - Render giao diện Modal Xem trước, dropdown ánh xạ cột, chuyển đổi sheet, thống kê bảng đấu/`Sys36` và bảng danh sách Flight/Golfer xem trước (100% static Tailwind classes, tiếng Việt chuẩn, `escapeHtml` đầy đủ).
5. **`js/app/admin/excel-pins.js` & `js/main.js`** *(Cập nhật)*:
   - Bổ sung các action: `triggerSmartRosterUpload`, `handleSmartRosterUpload`, `selectSmartRosterSheet`, `updateSmartRosterColumnMap`, `updateSmartRosterDefaultGroupSize`, `applySmartRosterImport`, `closeSmartRosterUploadModal`.
   - Khai báo stub tương ứng trong `js/main.js` để vượt qua 100% bài kiểm tra hợp đồng giao diện `tests/roster-export.test.js` Test #8.
6. **`tests/smart-roster-upload.test.js`** *(Tạo mới)*:
   - Bộ unit & integration tests mô phỏng sát các mẫu file BTC thực tế:
     1. File có banner tiêu đề gộp 7 dòng đầu + bảng phụ size áo bên phải (`M1..R7`) + header ở dòng 8 (`STT | Fly | Hố | Họ và tên | VGA | HDC | Bảng`).
     2. File có ô gộp dọc `ws["!merges"]` ở cột `Fly` và cột `Hố` với số lượng golfer mỗi nhóm không đều (nhóm 3 người, nhóm 4 người, nhóm 5 người) + ký hiệu hố Shotgun `10A`, `10B`, `18B` và tiền tố `A1`, `B1`, `C1`.
     3. File không merge nhưng để trống các dòng dưới của cùng `Fly` (`ffill` kiểu `App_Golf.exe`) + dòng tổng kết `TỔNG CỘNG` / `GHI CHÚ` ở cuối bảng.
     4. File có cột `MÃ NHẬP ĐIỂM` cá nhân (`001..015`) không bị nhận nhầm thành PIN nhóm; tự sinh PIN nhóm nối tiếp `101, 102...`.
     5. Kiểm chứng golfer để trống `HDC` (hoặc không có cột `HDC`) tự động nhận `AUTO_SYS36_HDC_SENTINEL` (`Sys36`), và `Bảng = KM` xử lý chuẩn Khách mời.
     6. Kiểm chứng đổi ánh xạ cột thủ công trên Modal Preview cập nhật lại kết quả parse chính xác.

---

## 6. Quy trình Kiểm thử & Nghiệm thu (Checklist)

Sau khi được duyệt và triển khai code, chạy đầy đủ các cổng kiểm định trên Windows PowerShell:
- [ ] `npm.cmd test` — Pass 100% toàn bộ test cũ + `tests/smart-roster-upload.test.js` mới (bao gồm kiểm tra 0 circular imports và Test #8 không trùng ID / không thiếu `App.*` handler).
- [ ] `npm.cmd run format:check` — Đạt chuẩn định dạng code.
- [ ] `npm.cmd run build` + `npm.cmd run budget:check` + `npm.cmd run artifacts:check` — Đảm bảo Initial JS Gzip dưới ngưỡng `200.00 KB`.
