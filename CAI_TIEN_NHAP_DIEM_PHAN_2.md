# CẢI TIẾN NHẬP ĐIỂM — PHẦN 2 (Màn nhập điểm gọn, Thẻ điểm gọn, Chế độ chốt điểm xoay ngang)

> Bổ sung cho `CAI_TIEN_NHAP_DIEM.md` (phần 1). Antigravity làm **sau** khi phần 1 đã chạy được. Làm tuần tự theo mục 6; mỗi giai đoạn xong chạy `npm test` và `npm run build` sạch rồi mới sang giai đoạn sau.
>
> Tên hàm, id và class trong tài liệu lấy từ bản build `dist` (chưa có file `.js` nguồn trong tay người viết). Khi code, tìm đúng file nguồn tương ứng trong repo. Nếu tên khác thì bám theo ý nghĩa.

---

## 1. Các quyết định đã chốt (không đổi)

1. **Thẻ điểm giữ chiều ngang giống thẻ giấy:** golfer là hàng, hố là cột. **Không xoay bảng** thành hố là hàng, vì caddie đối chiếu bằng mắt với thẻ ghi tay dạng ngang.
2. **Cột tên chỉ hiện số thứ tự** (1, 2, 3, 4), không hiện tên. Số thứ tự khớp với số ở các dòng golfer ở tab Nhập điểm. Đây là cách tiết kiệm chiều ngang nhất.
3. **Bỏ dòng SI** ở thẻ điểm (và ở thanh hố của màn nhập điểm, cho đồng nhất).
4. **Giữ cột TOT** (cùng OUT và IN) để so với tổng ghi tay.
5. **Thêm chế độ chốt điểm khi xoay ngang điện thoại.** Dùng ở bước cuối vòng, khi điểm đã nhập xong hết và caddie đối chiếu với thẻ giấy.
6. **Giữ nguyên:** khóa mềm theo hố, Khóa túi (Pocket Guard), cờ UI v2. **Không** dùng chống tắt màn hình (`wakeLock`) vì caddie bỏ điện thoại vào túi giữa các hố.
7. **Không đụng tầng dữ liệu:** `setGolferHoleStroke`, `setFlightHoleScores`, nháp, hàng đợi offline, audit đều giữ nguyên.

---

## 2. Công nghệ sử dụng

**Không thêm thư viện.** Dùng stack hiện có (JS ES Modules thuần, Vite 6, Tailwind 3.4 + `style.css`, Firebase 11, Vitest 3).

| Hạng mục | Công nghệ | Dùng để |
|---|---|---|
| Bố cục thẻ điểm | CSS Grid hoặc `<table style="table-layout:fixed">` + `<colgroup>` | Cột hố chia đều, không tràn ngang |
| Co giãn theo màn hình | `minmax(0, 1fr)`, `clamp()`, đơn vị `dvh` | Vừa mọi cỡ máy, không phụ thuộc thanh địa chỉ |
| Nhận biết xoay ngang | CSS `@media (orientation: landscape) and (max-height: 520px)` và `window.matchMedia(...)` + sự kiện `change` | Bật chế độ chốt điểm |
| Đo chiều cao bàn phím đáy | `ResizeObserver` | Gán biến CSS `--caddie-dock-h`, thay giá trị cố định 17.5rem |
| Cuộn tới dòng đang chọn | `Element.scrollIntoView({ block: "nearest" })` + CSS `scroll-margin-bottom` | Dòng golfer đang nhập không bị bàn phím che |
| Vùng an toàn (tai thỏ, thanh cử chỉ) | `viewport-fit=cover` trong `<meta viewport>` + `env(safe-area-inset-*)` | Đúng cả dọc lẫn ngang |
| PWA | `manifest.webmanifest` | Đổi `orientation`, dùng chế độ `standalone` để lấy lại chỗ của thanh trình duyệt |
| Gắn sự kiện (code mới) | Event Delegation `data-action` trên `#view-caddie` | Như phần 1, không thêm `onclick` mới |
| Giữ để xóa | Pointer Events (đã có, `Rs = 500`ms) | Giữ nguyên cơ chế |
| Test | Vitest 3 | Hàm thuần + kiểm tra chuỗi HTML |

---

## 3. PHẦN A — Sửa màn nhập điểm (theo ảnh chụp trên máy thật)

### 3.1. Hiện trạng ảnh chụp và vì sao "không ổn"

Ảnh chụp màn hình 1080×2340 (nếu DPR = 3 thì khoảng 360×780 CSS px, là trường hợp **chặt nhất**, hãy lấy làm chuẩn). Ước tính từ ảnh, trong vùng hiển thị của trình duyệt (khoảng 637px giữa thanh địa chỉ và thanh điều hướng):

| Thành phần | Chiều cao ước tính | Ghi chú |
|---|---:|---|
| Header dính (nút, 4 chip tổng điểm 2×2, tab, chọn hố) | ~177px | 3 hàng, chữ bị xuống dòng |
| Thanh hố + dòng trạng thái khóa | ~108px | Hai khối riêng |
| Bàn phím đáy (dock) | ~250px | Vẫn hiện nguyên bàn phím dù hố đã khóa |
| **Còn lại cho các dòng golfer** | **~100px** | **Chỉ thấy khoảng 1 trên 4 golfer** |

Các lỗi cụ thể quan sát được:

1. **Header dính quá cao** (~177px): nút "Bảng Xếp Hạng" xuống 2 dòng, "Flight 0…" bị cắt, hai tab "Nhập điểm" và "Thẻ điểm" xuống 2 dòng, 4 chip tổng điểm 2×2 luôn hiện.
2. **Hố đã khóa mềm mà dock vẫn hiện đủ bàn phím** (các phím mờ không bấm được) và nút "Giữ xóa ô này" cũng mờ. Phí khoảng 150px.
3. **Trùng lặp:** nút "Mở sửa" xuất hiện 2 lần (thẻ trạng thái và dock). Thông báo khóa xuất hiện 2 lần (một cái bị cắt "…").
4. **Ô "Hố 24" ở header gây nhầm:** đó là hố xuất phát nhưng đang xem Hố 26. Nhãn không nói rõ.
5. **Thanh hố còn SI** ("SI 17") và thêm dòng "Lượt 3/18" tách riêng.
6. **Dòng golfer cuối bị bàn phím che**, và khi con trỏ tự nhảy sang golfer kế tiếp thì dòng đó có thể nằm sau bàn phím.

### 3.2. Ngân sách chiều cao mục tiêu (viewport ~637px)

| Thành phần | Mục tiêu |
|---|---:|
| Header dính | ≤ 96px (2 hàng) |
| Thanh hố (gộp trạng thái) | ≤ 52px |
| Dock — trạng thái **đang nhập** | ≤ 150px |
| Dock — trạng thái **đã khóa mềm** | ≤ 72px |
| Dock — trạng thái **đang sửa sau Mở sửa** | ≤ 215px |
| Vùng golfer còn lại (đang nhập) | ≥ 339px → thấy đủ 4 dòng × ~72px |

**Tiêu chí:** ở viewport 360×780 có thanh trình duyệt, khi đang nhập phải thấy đủ 4 dòng golfer **không cần cuộn**.

### 3.3. A1 — Header dính gọn còn 2 hàng

Sửa `#view-caddie` (khối `sticky top-0 z-40` trong `index.html`) và `#caddie-header-stroke-box`:

**Hàng 1 (cao 44px):** `[‹] [Flight 01] [● Đã lưu] [🔒]`
- Nút quay về: **chỉ biểu tượng ‹** (vùng chạm 44×44, thêm `aria-label="Về bảng xếp hạng"`), bỏ chữ "Bảng Xếp Hạng".
- Nhãn flight: `#caddie-match-label` cho phép co (`min-w-0 truncate`), ưu tiên đủ chữ.
- Nút Khóa túi `#btn-caddie-pocket-lock`: **chỉ biểu tượng 🔒**, vùng chạm 44×44 (thay vì chữ "Khóa túi" cao 36px). Giữ `title`/`aria-label`.
- Chip đồng bộ `#caddie-sync-pill`: giữ.

**Hàng 2 (cao 44px):** `[ ⌨ Nhập điểm | 📋 Thẻ điểm ]  [Thru 4/18]`
- Hai tab thành **thanh phân đoạn một dòng** (`whitespace-nowrap`, chữ `text-sm`, mỗi tab `flex-1`).
- Chip `Thru x/18` nằm cùng hàng.

**Chuyển ra khỏi header:**
- **4 chip tổng điểm 2×2** → chuyển vào từng dòng golfer (xem A4).
- **Ô chọn "Hố xuất phát"** → chuyển vào panel "chọn hố" (xem A5), ghi rõ nhãn.

**Header của Match Play** (`#caddie-header-match-box`) giữ như hiện tại (đã nâng chữ ở phần 1), chỉ áp dụng quy tắc hàng 1 (nút biểu tượng).

### 3.4. A2 — Bàn phím đáy co lại theo trạng thái

Tạo **hàm thuần** `getDockMode(ctx)` trong `js/ui/caddie/` (ví dụ `dock-mode.js`), trả về một trong các giá trị sau. Dùng trong `_renderV2KeypadDock`.

| Mode | Điều kiện | Nội dung dock |
|---|---|---|
| `entry` | Hố chưa khóa mềm và còn ô trống | Dòng gợi ý 1 dòng + bàn phím 2 hàng (`1–5`, `6–9`, `10+`) |
| `confirm` | Đủ điểm cả nhóm, **chưa** khóa mềm (đang chờ lưu hoặc chưa lưu) | Dòng tóm tắt + nút **Xác nhận → Hố tiếp**; bàn phím ẩn. Chạm một dòng golfer thì về `entry` cho người đó |
| `locked` | Đã lưu đủ và khóa mềm | **Chỉ một hàng:** `[🔓 Mở sửa] [Xác nhận → Hố tiếp]` |
| `editing` | Sau khi bấm Mở sửa | Nút `🔒 Lưu & Khóa Hố` + bàn phím |
| `readonly` | `isLocked` (bảng điểm khóa/OFFICIAL/ARCHIVED) hoặc admin chưa mở | Dải thông báo 1 dòng, không bàn phím |

Phác thảo:

```
Mode "entry" (≈150px)             Mode "locked" (≈72px)
┌───────────────────────────┐    ┌───────────────────────────┐
│ Hố 26 · chọn điểm cho Trang│    │ [🔓 Mở sửa][Xác nhận → 27]│
│ [1] [2] [3] [4] [5]       │    └───────────────────────────┘
│ [6] [7] [8] [9] [10+]     │
└───────────────────────────┘
```

**Ghi chú triển khai:**
- Hàng phím cao 52px (≥ 48px theo phần 1), khoảng cách 6px.
- Hàng xác nhận ở `locked`: nút `Xác nhận` chiếm phần lớn, nút `Mở sửa` bên trái như hiện tại.
- Dòng tóm tắt ("Trang 4 · Thắng 4 · Huy 6 · Sơn 3") giữ ở `confirm`; bỏ ở `locked` vì dòng golfer đã hiện đủ.
- Bỏ **dòng thông báo khóa trong dock** ("Hố 26 đã khóa mềm chống chạm…"). Trạng thái khóa chỉ hiện ở thanh hố (A5).
- Hàng `10+` mở rộng (10–15 và bước ±) chỉ ở `entry` hoặc `editing`, giữ như phần 1.

### 3.5. A3 — Gom nút "Giữ xóa" vào dòng golfer, bỏ hàng riêng

- Xóa hàng riêng "Giữ xóa ô này" khỏi dock.
- Thêm nút `⌫` (44×44) **ngay trong dòng golfer đang được chọn**, nằm bên trái ô điểm. Giữ nguyên `data-action="hold-clear"`, `Rs = 500`ms, thanh tiến độ `data-clear-progress`.
- Chỉ hiện khi dòng đó đã có điểm **và** hố đang ở `entry`, `confirm` (khi chọn lại một dòng) hoặc `editing`. Ở `locked` không hiện.

### 3.6. A4 — Dòng golfer gọn và chứa tổng điểm

Thay 4 chip tổng 2×2 ở header. Mỗi dòng golfer (cao tối thiểu 56px):

```
┌────────────────────────────────────────────┐
│ ①  Đặng Thu Trang          Σ 18 (+2)       │  [⌫]  [ 4 ]
│    HDC 18 · •+1                            │
└────────────────────────────────────────────┘
```

- Dòng 1: số thứ tự + tên (cỡ 16px, cho phép xuống 2 dòng, **không cắt tên**) + `Σ tổng (so với par)` canh phải, chữ 13px `tabular-nums`.
- Dòng 2: chip `HDC` + chip gậy chấp (`•+1`).
- Ô điểm bên phải dùng ký hiệu vòng/ô vuông ở phần 1. **Bỏ nhãn chữ "Bogey" dưới ô điểm** (ký hiệu đã đủ), tiết kiệm chiều cao.
- Dòng đang chọn có viền nổi bật như hiện tại.
- Dữ liệu `Σ` lấy từ cùng nguồn đang dùng cho chip tổng cũ (grossToParText / stablefordTotal theo `formatType`). Không tính lại logic mới.

### 3.7. A5 — Thanh hố gộp 1 hàng (≤ 52px), bỏ SI

```
[◀]  Hố 26 · Par 3        ✓4/4 🔒  ▾  [▶]
     Lượt 3/18 · Sân C
```

- Bỏ `SI 17`.
- Gộp trạng thái vào một chip nhỏ cạnh tên hố: `✓ 4/4 🔒` (đã lưu đủ + khóa mềm), `● 2/4` (đang nhập), `⚠ chờ gửi` (nháp chưa gửi).
- **Xóa hàng trạng thái riêng** ("✓ Đã lưu đủ 4/4 • Đang khóa chống chạm nhầm" + nút Mở sửa). Nút Mở sửa chỉ còn ở dock (vùng ngón cái).
- Chạm vào giữa thanh hố mở **panel chọn hố** (lưới 18 hố như phần 1). Trong panel, dòng đầu ghi rõ:
  - `🚩 Hố xuất phát: 24` và nút **Đổi** (chỉ cho đổi khi flight **chưa có điểm nào**; sau đó chỉ hiện chữ, admin mới đổi được, giữ đúng luật ở mục 4.1 phần 1).
- Nhờ vậy không còn ô "Hố 24" dễ nhầm với hố đang nhập.

### 3.8. A6 — Chống bàn phím che nội dung

1. **Bỏ `padding-bottom: 17.5rem` cố định** của `.caddie-v2-entry-wrap`, toast (`16.5rem`) và banner hố sót (`16.2rem`).
2. Dùng `ResizeObserver` quan sát `#caddie-v2-keypad-dock`, gán `--caddie-dock-h` (px) lên `#view-caddie`. CSS:
   ```css
   .caddie-v2-entry-wrap { padding-bottom: calc(var(--caddie-dock-h, 160px) + 12px + env(safe-area-inset-bottom, 0px)); }
   body.caddie-v2-active #toast { bottom: calc(var(--caddie-dock-h, 160px) + 8px + env(safe-area-inset-bottom, 0px)); }
   body.caddie-v2-active .caddie-missing-banner { bottom: calc(var(--caddie-dock-h, 160px) + 8px + env(safe-area-inset-bottom, 0px)); }
   ```
3. Khi con trỏ nhảy sang golfer kế tiếp (`onStrokeCommitted` đổi `caddieActivePlayerId`), gọi `row.scrollIntoView({ block: "nearest" })` và đặt `scroll-margin-bottom: var(--caddie-dock-h)` cho `.caddie-v2-player-row` để dòng không nằm sau bàn phím.
4. `max-height` của dock: `42dvh` làm chốt an toàn.

### 3.9. A7 — Lấy lại chỗ của thanh trình duyệt (PWA)

Ảnh chụp cho thấy thanh địa chỉ (~80px) và thanh điều hướng dưới (~63px) chiếm khoảng 140px. Hướng xử lý:

1. Ảnh đang chạy `http://10.15.60.49:5173` (dev server), nên PWA và Service Worker chưa hoạt động. Bản chạy thật phải có **HTTPS**.
2. Hướng dẫn caddie cài "Thêm vào màn hình chính" để chạy `display: standalone` (manifest đã có `"display": "standalone"`). Lúc đó không còn thanh trình duyệt.
3. **Bắt buộc sửa manifest** (xem mục 5.6): `"orientation": "portrait-primary"` hiện khóa xoay dọc và sẽ **chặn chế độ chốt điểm xoay ngang**.
4. Thêm `viewport-fit=cover` vào `<meta name="viewport">` trong `index.html`. Vì meta `apple-mobile-web-app-status-bar-style` đang là `black-translucent`, header dính cần `padding-top: env(safe-area-inset-top, 0px)` để không bị tràn xuống dưới thanh trạng thái khi chạy standalone.

---

## 4. PHẦN B — Thẻ điểm gọn (chiều ngang, cột tên chỉ có số thứ tự)

Sửa `buildStrokeScorecardGridHTML` (file `scorecard-grid.js`) và các hàm phụ dựng ô hố, ô điểm.

### 4.1. Bố cục dọc (điện thoại để đứng): hai khối xếp chồng OUT rồi IN

```
Khối OUT
 #  │ 1  2  3  4  5  6  7  8  9 │ OUT
Par │ 4  4  3  5  4  3  4  5  4 │ 36
 ①  │ 5  ◯4 3  6  □5 3  4  ◯4 5 │ 39
 ②  │ ...
 ③  │ ...
 ④  │ ...

Khối IN
 #  │ 10 11 12 13 14 15 16 17 18 │ IN │ TOT
Par │ 4  3  5  4  4  3  5  4  4  │ 36 │ 72
 ①  │ ...                        │ 41 │ 80
 ...
```

- Cột 1 là cột số thứ tự (huy hiệu 22px, số 1–4, **không hiện tên, không HDC**).
- Mỗi khối có hàng **Hố** và hàng **Par** (bỏ hoàn toàn hàng SI).
- Khối OUT: 9 hố + cột OUT. Khối IN: 9 hố + cột IN + cột **TOT**.
- Hai khối dùng **cùng một lưới cột** để ô hố thẳng hàng với nhau. Ở khối OUT, ô OUT có thể `colspan` chiếm luôn phần cột IN/TOT còn trống.

**Tính độ rộng (viewport 360px, lề 8px mỗi bên, vùng 344px):**

| Cột | Rộng |
|---|---:|
| Số thứ tự | 26px |
| OUT | 34px |
| IN | 34px |
| TOT | 38px |
| 9 hố (còn lại) | (344 − 26 − 34 − 38 − 34) / 9 ≈ 23px nếu cả OUT và IN cùng nằm 1 dòng; với 2 khối chồng thì khối IN: (344 − 26 − 72) / 9 ≈ **27px/hố** |

Vì vậy chọn lưới chung cho cả hai khối:

```css
.caddie-grid-block { display: grid; width: 100%;
  grid-template-columns: 26px repeat(9, minmax(0, 1fr)) 34px 38px; }
```

Viewport 393px được khoảng 31px/hố, 412px được khoảng 33px/hố. Co giãn bằng `1fr`, **không** dùng `min-w-[44px]`/`min-w-[46px]`/`min-w-[128px]` như hiện tại. Không còn cột tên dính trái (`caddie-grid-sticky-col`), bỏ luôn bóng đổ của nó. Giữ `overflow-x: auto` làm lưới an toàn cho máy dưới 340px.

**Chiều cao dọc:** mỗi khối = 28 (Hố) + 24 (Par) + 4 × 48 = 244px, hai khối ≈ 500px, vừa trong ~540px còn lại sau header. Dư thì tăng chiều cao hàng golfer lên 52px.

### 4.2. Vùng chạm nhỏ nhưng chấp nhận được

Ô hố rộng khoảng 27px thấp hơn mức 44px. Chấp nhận vì **chạm vào ô thẻ điểm chỉ điều hướng** (đưa về màn nhập đúng hố, đúng golfer, đi qua khóa mềm), **không ghi đổi dữ liệu**. Chạm nhầm không gây hại. Chiều cao ô giữ ≥ 48px để chạm dọc thoải mái.

### 4.3. Hai chỗ cần chỉnh khi ô còn ~27px (hướng chỉnh cụ thể)

**(1) Ô ký hiệu điểm nhỏ lại, vòng đôi không tràn sang ô bên cạnh.**

Hiện `.caddie-grid-score-box` là 34×34px, còn `.caddie-sym-eagle`/`.caddie-sym-double` dùng `box-shadow: 0 0 0 2px #fff, 0 0 0 4.5px …` nên lan thêm 4,5px mỗi bên và tràn sang ô kế bên. Chỉnh:

- Kích thước hộp trong thẻ điểm: **22px** (dọc, viewport < 390px), **26px** (viewport ≥ 390px), **28px** (xoay ngang). Chữ số 12px / 13px / 15px, đậm, `tabular-nums`. Số hai chữ số (10+) vẫn phải nằm gọn.
- Vòng đôi (Eagle) và ô vuông đôi (Double+) **không dùng `box-shadow` lan ra ngoài**. Dùng `outline` và `outline-offset` sao cho tổng chiều rộng hình **≤ bề rộng cột**:
  ```css
  .caddie-grid-score-box { width: 22px; height: 22px; font-size: 12px; border-width: 1.5px; }
  .caddie-grid-score-box.caddie-sym-eagle  { outline: 1.5px solid #ea580c; outline-offset: 1px; box-shadow: none; }
  .caddie-grid-score-box.caddie-sym-double { outline: 1.5px solid #0f172a; outline-offset: 1px; box-shadow: none; }
  @media (min-width: 390px) { .caddie-grid-score-box { width: 26px; height: 26px; font-size: 13px; } }
  @media (orientation: landscape) and (max-height: 520px) { .caddie-grid-score-box { width: 28px; height: 28px; font-size: 15px; } }
  ```
  Ràng buộc: kích thước hộp + 2 × (outline + offset) ≤ bề rộng cột. Nếu hết chỗ thì giảm hộp, **không** giảm chữ dưới 12px.
- Giữ ký hiệu hình học (vòng tròn / ô vuông) là kênh phân biệt chính, màu chỉ hỗ trợ. Không đổi class `caddie-sym-*` của màn nhập.

**(2) Cột OUT / IN / TOT.**

- Chỉ hiện **số**, không ký hiệu: OUT nền xanh lá nhạt, IN nền xanh da trời nhạt, TOT nền tối (`bg-slate-900`, chữ trắng) như hiện tại.
- Rộng 34 / 34 / 38px, chữ 14px đậm. Số 3 chữ số (≥ 100) phải đủ chỗ: nếu 38px không đủ ở viewport 360px thì cho TOT 42px và bớt 4px từ OUT/IN.
- Dòng "so với par" (`+8`, `E`…) của TOT: nếu không đủ chỗ ở dọc thì **chỉ hiện ở chế độ ngang**; ở dọc để trong `title`.
- Hàng **Par** ở cột OUT/IN/TOT hiện tổng par (36 / 36 / 72) để so nhanh với thẻ giấy.
- Ô chưa có điểm: tổng hiện `—`. Nếu chưa đủ 9 hố thì hiện tổng tạm tính **kèm dấu `*`** nhỏ để caddie biết là chưa đủ.

### 4.3b. Ô tiêu đề hố

Cột hố chỉ rộng ~27px nên huy hiệu chữ "🚩 XP" và dấu "✓" hiện tại sẽ bị tràn:

- Hố xuất phát: chỉ tô **nền xanh lá đậm** (đã có) và thêm biểu tượng 🚩 cỡ 9px **phía trên** số hố. Bỏ chữ "XP".
- Hố đang nhập: viền dưới 3px màu cam.
- Bỏ dấu "✓" khóa mềm trong thẻ điểm (thông tin này thuộc tab Nhập điểm).
- Giữ nền nhạt cho cột của hố đang nhập (như `bg-orange-50/70`), nền vàng cho ô trống (`caddie-grid-empty-box`).

### 4.4. Nhận diện golfer chỉ bằng số

- Số thứ tự là **chỉ số trong mảng `e.players`** (`T + 1`), giống hệt số ở dòng golfer tab Nhập điểm. Không sắp xếp lại ở bất kỳ tab nào.
- *(Nên làm, rẻ)* Chạm vào huy hiệu số thì hiện toast "① Đặng Thu Trang · HDC 18" (không đổi dữ liệu). Thêm `title` cho huy hiệu.
- *(Tùy chọn)* Mỗi số có một màu cố định, dùng chung ở tab Nhập điểm và Thẻ điểm, giúp nhìn nhanh hơn.

### 4.5. Giữ nguyên

- `data-action="scorecard-cell-click"`, `data-hole`, `data-player-id`.
- Hàm `Fi` (ký hiệu theo par) và nguồn điểm `Bi(...)` (điểm đã lưu và điểm nháp, chấm cam báo nháp chờ gửi).
- Hộp "Đối chiếu thẻ điểm giấy" khi `isFinished` (OUT · IN · G từng golfer).
- Đếm "Còn N ô trống".

---

## 5. PHẦN C — Chế độ chốt điểm khi xoay ngang

Dùng ở bước cuối: điểm đã nhập xong, caddie đối chiếu với thẻ giấy.

### 5.1. Hành vi

- **Khi điện thoại xoay ngang** (`(orientation: landscape) and (max-height: 520px)`) trong màn caddie của Stroke Play: tự mở **lớp phủ toàn màn hình "Chốt điểm"** hiển thị **cả 18 hố trên một hàng** cho mọi golfer.
- **Xoay lại dọc:** đóng lớp phủ, quay về đúng tab và hố trước đó.
- Có nút **✕** để đóng thủ công (phòng khi máy bị kẹt xoay).
- **Chế độ chỉ đọc:** các ô **không** mở sửa. Khi chạm một ô, chỉ hiện toast "Đã chọn Hố 7 · ② — xoay dọc để sửa" và đặt sẵn `caddieActiveHole` + `caddieActivePlayerId` để quay về dọc là đúng chỗ cần sửa. Chọn chỉ đọc vì điện thoại hay nằm trong túi nên không để nhập nhầm ở chế độ này.
- **Không** dùng `screen.orientation.lock` (iOS không hỗ trợ). Chỉ dựa vào việc người dùng xoay máy. Nhắc caddie tắt "Khóa xoay màn hình" của điện thoại.

### 5.2. Gợi ý khi đã đủ điểm

Khi `stats.isFinished` (đủ 18 hố) hiện dải nhắc ở tab Thẻ điểm và ở thanh hố:

> ✅ Đủ 18 hố — **xoay ngang điện thoại để chốt điểm với thẻ giấy** ↻

### 5.3. Bố cục

```
┌──────────────────────────────────────────────────────────────────────────┐
│ 📋 Chốt điểm · Flight 01 · Sân C                  Thru 18/18        [✕]    │  36px
├────┬──────────────────────────────────┬─────┬──────────────────────────────┬────┬─────┤
│ Hố │ 1  2  3  4  5  6  7  8  9        │ OUT │ 10 11 12 13 14 15 16 17 18   │ IN │ TOT │
│ Par│ 4  4  3  5  4  3  4  5  4        │ 36  │ 4  3  5  4  4  3  5  4  4   │ 36 │ 72  │
│ ①  │ 5  ◯4 3  6  □5 3  4  ◯4 5       │ 39  │ ...                          │ 41 │ 80  │
│ ②  │ ...                              │     │                              │    │     │
│ ③  │ ...                              │     │                              │    │     │
│ ④  │ ...                              │     │                              │    │     │
└────┴──────────────────────────────────┴─────┴──────────────────────────────┴────┴─────┘
```

- Lớp phủ riêng: `position: fixed; inset: 0;` nằm **ngoài** `max-w-2xl` của `#view-caddie`. z-index **thấp hơn** lớp Khóa túi và bottom sheet, **cao hơn** dock (45) và header (40).
- Lưới 22 cột:
  ```css
  grid-template-columns: 28px repeat(9, minmax(0, 1fr)) 40px repeat(9, minmax(0, 1fr)) 40px 44px;
  ```
- Chừa lề `padding-left: env(safe-area-inset-left)`, `padding-right: env(safe-area-inset-right)`.
- Độ rộng ô: máy 780px khoảng 36px/hố; máy có tai thỏ (~690px khả dụng) khoảng 32px/hố.
- Ô ký hiệu 28px, chữ 15px (xem 4.3). Tên golfer vẫn chỉ là số.
- **Chiều cao:** trừ thanh trên 36px và hai hàng tiêu đề (Hố, Par ~ 52px), phần còn chia cho số golfer:
  ```css
  --row-h: clamp(40px, calc((100dvh - 100px) / var(--n-players)), 56px);
  ```
  4 golfer × 52px + 88px ≈ 296px, vừa màn 360px khi chạy `standalone`. Nếu thiếu chỗ (trình duyệt có thanh, hoặc 5 golfer) thì cho phép cuộn dọc bên trong lớp phủ, không cuộn ngang.
- Cột TOT hiện thêm dòng "so với par" (`+8`) nhỏ bên dưới số.
- Ô trống tô vàng như hiện tại; cuối bảng có dải "Còn N ô trống" hoặc "✓ Đủ 18 hố".

### 5.4. Tương tác với khóa

- Ở chế độ chốt điểm, **tạm tắt tự khóa khi không chạm** (idle auto-lock của Pocket Guard), vì caddie đang đọc thẻ giấy và không chạm màn hình, mà lớp này chỉ đọc nên không có nguy cơ nhập nhầm. Vẫn khóa khi trang bị ẩn rồi hiện lại (`visibilitychange`), và nút Khóa túi bằng tay vẫn dùng được.
- Khi thoát chế độ này (xoay dọc hoặc bấm ✕) thì bật lại đồng hồ idle bình thường.
- Khóa mềm theo hố **không** bị ảnh hưởng.

### 5.5. Phạm vi

- Chỉ áp dụng cho **Stroke Play** (có lưới 18 hố). Match Play giữ nguyên, không bật lớp phủ này.
- Điện thoại ngang nhưng cao hơn 520px (máy tính bảng) thì không bật lớp phủ, dùng bố cục dọc như thường.

### 5.6. Sửa file cấu hình để xoay ngang chạy được (bắt buộc)

1. **`manifest.webmanifest`** (file nguồn, thường ở `public/`, `dist/` chỉ là bản build): đổi
   ```json
   "orientation": "portrait-primary"
   ```
   thành `"orientation": "any"` (hoặc bỏ dòng này). Nếu không, khi cài PWA điện thoại bị khóa dọc và chế độ chốt điểm không bao giờ bật. Caddie đã cài PWA có thể cần cài lại hoặc chờ cập nhật manifest (Android thường tự cập nhật, iOS thì cần thêm lại vào màn hình chính).
2. **`index.html`**: đổi meta viewport thành
   ```html
   <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
   ```
   để `env(safe-area-inset-*)` có giá trị (nếu thiếu thì lề tai thỏ ở chế độ ngang và `padding-bottom` an toàn của dock không hoạt động).

---

## 6. Các bước thực hiện (tuần tự)

### Giai đoạn 1 — Cứu màn nhập điểm (ưu tiên cao nhất, theo ảnh chụp)
1. A2: `getDockMode()` + sửa `_renderV2KeypadDock` theo 4–5 mode; bỏ dòng thông báo khóa trong dock; **bỏ nút Mở sửa trùng** ở thẻ trạng thái.
2. A3: chuyển "Giữ xóa" vào dòng golfer đang chọn.
3. A6: `ResizeObserver` + `--caddie-dock-h` + `scrollIntoView` cho dòng đang chọn.

**Xong khi:** ở viewport 360×780 có thanh trình duyệt, mode `entry` dock ≤ 150px, mode `locked` dock ≤ 72px, đủ 4 dòng golfer hiện không cần cuộn ở mode `entry`.

### Giai đoạn 2 — Header và thanh hố gọn
1. A1: header 2 hàng, nút biểu tượng, tab một dòng.
2. A4: tổng điểm vào dòng golfer, bỏ chip 2×2 ở header, bỏ nhãn "Bogey".
3. A5: thanh hố 1 hàng, bỏ SI, gộp trạng thái, đưa chọn hố xuất phát vào panel chọn hố với nhãn rõ.

**Xong khi:** header ≤ 96px, thanh hố ≤ 52px, không còn nút hoặc thông báo trùng.

### Giai đoạn 3 — Thẻ điểm gọn (chiều ngang)
1. Sửa `buildStrokeScorecardGridHTML` theo mục 4: hai khối OUT/IN, cột số thứ tự, bỏ hàng SI, thêm cột TOT, lưới `1fr`.
2. Sửa CSS ô ký hiệu và vòng đôi (4.3), cột tổng, tiêu đề hố (4.3b).
3. Toast tên khi chạm huy hiệu số (4.4).

**Xong khi:** ở 360px thấy đủ 9 hố + OUT, rồi 9 hố + IN + TOT **không phải lướt ngang**; hai khối vừa trong một màn hình; vòng đôi không đè ô kế bên.

### Giai đoạn 4 — Chế độ chốt điểm xoay ngang
1. Sửa manifest và meta viewport (5.6).
2. Tạo `landscape-scorecard.js`: lớp phủ, `matchMedia`, đóng/mở, chạm ô chỉ đặt vị trí rồi toast.
3. Dải nhắc "xoay ngang" khi đủ 18 hố; tắt idle auto-lock khi đang ở chế độ này.

**Xong khi:** xoay ngang thì 22 cột nằm trọn một hàng, xoay dọc quay về đúng chỗ cũ.

### Giai đoạn 5 — PWA và kiểm thử
1. A7: HTTPS cho bản chạy thật, `padding-top: env(safe-area-inset-top)` cho header khi `standalone`.
2. Viết test (mục 7), chạy kiểm thử thủ công trên máy thật.

---

## 7. Kiểm thử

### 7.1. Vitest (thêm vào `tests/`)

`tests/caddie-dock-mode.test.js` (hàm thuần `getDockMode`):
- Còn ô trống, chưa khóa mềm → `entry`.
- Đủ điểm, chưa khóa mềm → `confirm`.
- Đủ điểm, đã khóa mềm → `locked`.
- Đã khóa mềm rồi bấm Mở sửa → `editing`.
- `isLocked` (khóa/OFFICIAL/ARCHIVED) → `readonly`.

`tests/caddie-scorecard-grid.test.js` (kiểm tra chuỗi HTML từ `buildStrokeScorecardGridHTML` với flight giả 4 golfer):
- Có đúng 4 hàng golfer, ô đầu mỗi hàng là số `1`…`4`.
- **Không chứa tên golfer** trong lưới.
- **Không chứa hàng SI** (không có giá trị `strokeIndex`).
- Có cột OUT, IN và **TOT**.
- Số ô chạm `scorecard-cell-click` = 4 × 18 = 72.
- Hố xuất phát đúng cờ; ô trống đúng class `caddie-grid-empty-box`.

`tests/caddie-landscape.test.js`:
- Hàm quyết định bật lớp phủ trả `true` khi ngang + `max-height ≤ 520` + Stroke Play + chưa đóng thủ công; `false` với Match Play, với máy tính bảng, và khi xoay dọc.

Giữ nguyên toàn bộ test hiện có, tất cả phải xanh (đặc biệt `caddie-guards.test.js`, `module-facades.test.js`).

### 7.2. Kiểm thử thủ công trên điện thoại thật

- [ ] 360×780 có thanh trình duyệt: mode `entry` thấy đủ 4 dòng golfer không cuộn.
- [ ] Nhập golfer 1→4: con trỏ nhảy, dòng đang chọn luôn nằm phía trên bàn phím.
- [ ] Mở rộng hàng `10+`: không che dòng golfer cuối (cuộn được tới).
- [ ] Hố đã khóa mềm: dock chỉ còn hàng `[Mở sửa][Xác nhận → …]`, không còn bàn phím mờ, không còn nút Mở sửa thứ hai.
- [ ] Header 2 hàng, không có chữ bị xuống dòng, không còn chip 2×2; tổng điểm nằm ở từng dòng golfer.
- [ ] Hố xuất phát nằm trong panel chọn hố, nhãn rõ; chỉ đổi được khi flight chưa có điểm.
- [ ] Thẻ điểm dọc: hai khối OUT/IN không lướt ngang; có cột TOT; không có hàng SI; vòng đôi không đè ô bên.
- [ ] Số thứ tự trong thẻ điểm khớp số ở tab Nhập điểm; chạm huy hiệu số hiện tên.
- [ ] Điểm 10+ hiển thị gọn trong ô; tổng ≥ 100 vừa cột TOT.
- [ ] Xoay ngang: hiện lớp phủ chốt điểm 22 cột trọn một hàng; thấy đủ 4 golfer; không bị tai thỏ che; xoay dọc quay về đúng chỗ.
- [ ] Chế độ ngang: chạm ô chỉ ra toast, không sửa dữ liệu; xoay dọc đúng hố và golfer vừa chọn.
- [ ] Chế độ ngang: để yên > 15 giây **không** tự khóa; ẩn trang rồi mở lại thì khóa.
- [ ] PWA đã cài: xoay ngang được (manifest `orientation: any`); header không bị đè dưới thanh trạng thái iOS.
- [ ] Flight 5 golfer: thẻ điểm dọc và ngang vẫn đọc được (cho phép cuộn dọc).
- [ ] Offline, reload giữa chừng, Admin sửa điểm, bảng điểm bị khóa: vẫn như phần 1.

---

## 8. Điều KHÔNG được làm

- Không xoay thẻ điểm thành "hố là hàng, golfer là cột" (mất khả năng đối chiếu với thẻ ghi tay).
- Không hiện tên golfer trong thẻ điểm (chỉ số thứ tự); không thêm hàng SI.
- Không dùng `navigator.wakeLock` và không dùng `screen.orientation.lock`.
- Không cho sửa điểm trực tiếp ở chế độ chốt điểm xoay ngang.
- Không đổi tầng dữ liệu (`data-service`, `mutations-*`, hàng đợi offline, audit).
- Không dùng `box-shadow` lan ra ngoài hộp cho ký hiệu trong thẻ điểm.
- Không thêm thư viện ngoài.

---

## 9. Tiêu chí nghiệm thu

1. Viewport 360×780: khi đang nhập thấy đủ 4 dòng golfer không cuộn; dock ≤ 150px (`entry`) và ≤ 72px (`locked`); header ≤ 96px; thanh hố ≤ 52px.
2. Không còn nút hoặc thông báo trùng lặp trên màn nhập điểm; chỉ còn một nút Mở sửa ở dock.
3. Thẻ điểm dọc: cột tên chỉ là số; có cột OUT, IN, TOT; không có SI; không lướt ngang; vòng đôi không tràn ô.
4. Xoay ngang: hiện lớp phủ chốt điểm 22 cột vừa một hàng, chỉ đọc, không tự khóa khi đọc thẻ giấy.
5. Manifest cho phép xoay ngang và meta viewport có `viewport-fit=cover`.
6. `npm test` và `npm run build` xanh; không thay đổi hành vi tầng dữ liệu; vẫn quay lại được giao diện v1 bằng cờ.
