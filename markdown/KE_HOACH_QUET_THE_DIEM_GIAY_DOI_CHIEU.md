# KẾ HOẠCH TRIỂN KHAI TÍNH NĂNG QUÉT THẺ ĐIỂM GIẤY ĐỐI CHIẾU BẰNG AI (MOBILE + CLOUDFLARE WORKER)

> **Tài liệu bàn giao thực thi** cho dự án **Dragon Golf Links Live Score**.  
> Thiết kế này được chuẩn hóa dựa trên kết quả khảo sát thực tế **3 ảnh thẻ điểm giấy thật** trong thư mục `examples/` của sân Dragon Golf Links (27 hố mở ngang 3 cụm A/B/C) và kiến trúc hiện hữu của dự án (PocketBase chính ⇄ Firebase RTDB dự phòng + Cloudflare Pages Edge Worker).

---

## 1. Phạm vi, Mục tiêu & Quyết định Nghiệp vụ Đã Chốt

### 1.1. Bài toán vận hành thực tế
- Sau khi kết thúc vòng đấu và qua bước caddie tự đối chiếu chốt điểm, nhân sự BTC tại bàn thu score phải cầm từng bảng điểm giấy thu về, **mò tên golfer trong danh sách** rồi **dò mắt từng hố (18 hố)** với điểm Live Score trên hệ thống trong điều kiện nhân lực hạn chế, áp lực chốt giải nhanh.
- Mục tiêu: Xây dựng công cụ **“Trợ lý Quét & Đối Chiếu Thẻ Điểm Giấy (Human-in-the-loop)”** dùng ngay trên **điện thoại của Admin**, tự động định danh golfer/Flight, tự kiểm tra chéo 3 tầng và chỉ yêu cầu con người nhìn vào đúng những ô bất thường hoặc lệch điểm.

### 1.2. Đặc thù thẻ điểm thực tế tại sân Dragon Golf Links (đã kiểm chứng qua `examples/`)
1. **Mỗi golfer 1 thẻ điểm giấy riêng**:
   - Thẻ gập 3 mở ngang trên 1 mặt phẳng gồm đủ 3 cụm sân: **Sân A (Hố 1–9)** bên trái | **Sân B (Hố 10–18)** ở giữa | **Sân C (Hố 19–27)** bên phải.
   - Mỗi golfer thi đấu tổ hợp 18 hố (`AB`, `BC` hoặc `CA`) sẽ có **2 cụm sân ghi điểm** và **1 cụm sân để trống**. Chỉ cần **1 lần chụp ngang** là lấy trọn vẹn cả 18 hố + tem tên.
2. **Tem in sẵn dán ở góc trái trên (header Sân A)**:
   - In rõ Tên giải, Ngày thi đấu, **Tên Golfer** (có thể song ngữ Hàn + Anh như `MR. 김홍균 KIM, HONG KYUN` hoặc tiếng Việt), **Số Flight (`FL: 7`)**, `Hdc:`, kèm số hiệu caddie ghi tay (`CD 64`, `CD 93`, `CD 137`).
3. **Quy định ghi 2 dòng điểm cho mỗi golfer**:
   - **Dòng trên**: Điểm **Gross** (số gậy thực tế từng hố, cột cuối cụm là `TOTAL` 9 hố).
   - **Dòng dưới**: Điểm **Over** so với Par từng hố (cột cuối cụm là tổng Over 9 hố).
   - *Biến thể thực tế bắt buộc hỗ trợ*: Có thẻ viết sát Hàng 1 (Gross) & Hàng 2 (Over) kèm nhãn đầu dòng (`Đ. tổng` / `Đ. over`, `Điểm thực` / `Điểm over`), nhưng cũng có thẻ **bỏ trống Hàng 2 và viết Over ở Hàng 3 không ghi nhãn** (như mẫu `...c435.jpg`).
4. **Quy ước ký hiệu đặc thù của caddie tại sân**:
   - **Khoanh tròn `(4)`, `(3)` trên dòng Gross nghĩa là đạt PAR** (không phải Birdie!), và tổng 9 hố / 18 hố cũng thường được khoanh tròn `(51)`, `(87)`.
   - Điểm Over dương viết dưới dạng **số nguyên không có dấu `+`** (`0, 1, 2, 3, 4`); điểm dưới Par có dấu `-` (`-1`, `-2`).
   - Thẻ in không có ô Tổng 18 hố cố định: caddie viết tay Tổng Gross & Tổng Over 18 hố ở **lề trắng bên phải cụm sân kết thúc vòng đấu** (về đích Sân C ghi mép phải C; xuất phát shotgun về đích Sân B ghi ở khe dọc giữa Sân B và Sân C như mẫu `...8a2a.jpg`).
   - Chữ ký golfer/marker ký trực tiếp đè lên các dòng trống bên dưới bảng điểm.

### 1.3. Quyết định kiến trúc, bảo mật & chi phí đã chốt
1. **Tách biệt hoàn toàn & Không chặn quy trình hiện tại (Advisory / Non-blocking)**:
   - Tính năng nằm ở một **Drawer/Modal riêng** trong khu vực Quản trị (mở khi Admin cần dùng).
   - **Tuyệt đối không tạo bất kỳ ràng buộc bắt buộc nào**: không bắt quét thẻ mới được nhập điểm, không chặn thao tác khóa Flight hay chốt giải sang `OFFICIAL`, không thay đổi luồng vận hành hiện tại của BTC. Vai trò duy nhất là **công cụ hỗ trợ kiểm tra & cảnh báo lệch điểm**.
2. **Thiết bị thao tác chính**: **Điện thoại** của Admin (hỗ trợ chụp liên tiếp vào hàng đợi chạy nền để không phải đứng chờ từng thẻ; đặt nút **Camera gốc / Chọn nhiều ảnh** ngang hàng với Web Camera để đảm bảo lấy nét & HDR tốt nhất trên mọi đời iPhone/Android).
3. **Đặt Proxy gọi AI tại Cloudflare Worker (`public/_worker.js`)**:
   - Mở endpoint `POST /api/admin/scan-scorecard` cùng domain (không vướng CORS).
   - Tạo **Gemini API Key riêng** trong cùng Google Cloud / Firebase project đang gắn gói **Blaze**, lưu trong **Cloudflare Encrypted Secret** (`GEMINI_API_KEY`).
   - **Tuyệt đối không dùng và không bật quyền Gemini trên `apiKey` công khai** nằm trong `public/firebase-config.js`.
   - Chi phí ước tính thực tế với dòng `gemini-2.5-flash` (ảnh nén cạnh dài tối đa `2048px` JPEG `0.82`, ~`350–450 KB`): **~$0.08 – $0.25 cho cả giải 144 thẻ (~2.000đ – 6.000đ/giải)**.
4. **Không lưu file ảnh thẻ điểm lên Database / Cloud Storage**:
   - Ảnh chụp chỉ giữ tạm bằng `Blob` / `ObjectURL` trong bộ nhớ trình duyệt điện thoại khi đang duyệt hàng đợi và tự giải phóng ngay sau khi thẻ được xác nhận → **0 chi phí lưu trữ, 0 làm phình dữ liệu PocketBase / Firebase**.
   - Trên Database chỉ lưu trường đánh dấu siêu nhẹ `paperVerifiedAt` (epoch ms) trên từng golfer trong `flight.players[]` để đồng bộ tiến độ thu thẻ (`Đã đối chiếu X/Y golfer`) theo thời gian thực giữa nhiều máy Admin.
5. **Chỉ hỗ trợ các thể thức Đấu Gậy (`isStrokePlayFormat`)**: đặt 100% ở tầng Admin, **tuyệt đối không thêm bất kỳ nút hay trường dữ liệu nào vào luồng Caddie**.

---

## 2. Guardrails Bắt Buộc (Tuân thủ `AGENTS.md`)

- **Ngôn ngữ**: 100% chuỗi giao diện người dùng bằng tiếng Việt có dấu chuẩn.
- **Không chạm tệp nhạy cảm ngoài phạm vi**: Không chỉnh sửa `firestore.rules`, `database.rules.json`, `js/engines/*`, hoặc ghi đè `public/firebase-config.js` trên đĩa.
- **0 circular imports** trên toàn bộ `js/**/*.js` (kiểm định bởi `tests/module-facades.test.js`).
- **Hợp đồng DOM & Lazy Stubs**:
  - Không trùng `id="..."` giữa `index.html` và `js/ui/admin-templates.js`; giữ nguyên toàn bộ `requiredAdminIds`.
  - Mọi `onclick="App.xxx()"` thêm mới phải có method tương ứng trên `App` và đăng ký đầy đủ vào `bindLazyMethodStubs(..., loadAdminActions)` trong `js/main.js` (kiểm định bởi `tests/roster-export.test.js` Test #8).
- **CSS & DOM Patcher**:
  - Chỉ dùng full static Tailwind class names (không ghép chuỗi động kiểu ``bg-${tone}-500``).
  - Không thêm `console.log`, `alert`, `confirm`, `prompt` (dùng `createLogger` và `showConfirmDialog` / `showToast`).
  - Không dùng Screen Wake Lock cho tính năng này (Wake Lock chỉ dành riêng cho TV Mode).
  - Gọi `resetElementCache(el)` trước khi gán trực tiếp `el.innerHTML = ...` trên phần tử từng dùng `patchHtmlIfChanged`.
- **Bảo toàn Bundle Budget (`npm.cmd run budget:check`)**:
  - Theo `manualChunks` trong `vite.config.js`, mọi file mới đặt trực tiếp dưới `js/services/*` sẽ bị gom vào `core-shell` (tải ngay từ trang chủ).
  - Do đó, toàn bộ model/view/controller của tính năng quét thẻ **bắt buộc đặt trong `js/ui/admin/*` (chunk lazy `admin-ui`) và `js/app/admin/*` (chunk lazy `admin-actions`)** để giữ mức tăng của `core-shell` gần như **`0 KB`**.
- **Toolchain Windows PowerShell 5.1**: luôn dùng `npm.cmd`, `npx.cmd` và chạy `node --check` cho mọi file Worker / PocketBase hooks được chỉnh sửa.

---

## 3. Đặc tả Kỹ thuật Chi tiết

### 3.1. Xác thực Admin & Hợp đồng API `POST /api/admin/scan-scorecard`

#### A. Xác thực quyền Admin tại Server (Không tin cờ phía Client)
Hệ thống hiện có 2 cách mở quyền Admin hợp lệ: **System Admin** (tài khoản `admins` / `_superusers` trên PocketBase hoặc `system_admins/{uid}` trên Firebase Auth) và **Admin giải đấu mở bằng mã PIN Admin** (`/api/dgl/pin-login` với `targetRole: "admin"`, sinh token collection `caddies` gắn `pin_claims.role === "admin"` cho đúng `slug`).

Để Worker xác thực chính xác cả 2 trường hợp mà không lộ `adminPin` qua lại:
1. **Bổ sung route kiểm tra phiên Admin siêu nhẹ trên PocketBase** (`pocketbase/pb_hooks/dgl_public.pb.js`):
   - `GET /api/dgl/auth/verify-admin?slug={slug}`
   - Bên trong gọi trực tiếp `lib.resolveActor($app, e.auth, slug)` đã có sẵn trong `pocketbase/pb_hooks/dgl_lib.js`:
     - Nếu `actor.isAdmin === true` (bao gồm cả `_superusers`, `admins`, và phiên PIN `claimRole === "admin"` còn hiệu lực của đúng giải `slug`) → trả `200 { ok: true, role: "admin", actorLabel: actor.label }`.
     - Ngược lại trả `401`/`403`.
2. **Luồng kiểm tra tại Cloudflare Worker (`public/_worker.js`)**:
   - Đọc `slug` từ body request, kiểm tra định dạng slug hợp lệ.
   - **Nhánh chính (PocketBase token)**: Nếu header `Authorization: Bearer <pb_token>` có mặt → gọi `GET ${pbBase}/api/dgl/auth/verify-admin?slug=${slug}` chuyển tiếp header `Authorization` (có thể cache kết quả xác thực của hash token + slug trong bộ nhớ isolate Worker **15 giây** để khi chụp liên tiếp 10 thẻ không tốn 10 vòng kiểm tra lặp lại, mà thu hồi PIN vẫn có hiệu lực sau tối đa 15 giây).
   - **Nhánh dự phòng (khi PocketBase bảo trì, chạy Firebase RTDB)**: Hỗ trợ header `X-Firebase-Id-Token` — Worker xác thực token qua Google Identity Toolkit (`accounts:lookup` với `env.FIREBASE_WEB_API_KEY` hoặc kiểm tra quyền đọc `system_admins/{uid}.json?auth=${idToken}` trên RTDB trả `true`).
   - Nếu cả 2 nhánh không hợp lệ → trả ngay `401 { ok: false, errorCode: "UNAUTHORIZED", message: "Phiên Quản trị không hợp lệ hoặc đã hết hạn." }`, **không gọi Gemini API**.

#### B. Biến môi trường trên Cloudflare Pages / Workers
| Tên biến | Loại | Mặc định | Mô tả |
| :--- | :---: | :--- | :--- |
| `GEMINI_API_KEY` | **Encrypted Secret** | *(Bắt buộc)* | API Key tạo trong Google AI Studio / GCP thuộc project Firebase gói Blaze (cài giới hạn chỉ cho phép Generative Language API + đặt Budget Alert). |
| `GEMINI_MODEL` | Text Env | `"gemini-2.5-flash"` | Tên model Gemini Multimodal hiện hành; cho phép nâng cấp model trên Dashboard Cloudflare mà không cần deploy lại code. |
| `SCAN_MAX_RPM_PER_IP` | Text Env | `"30"` | Giới hạn số lượt quét tối đa mỗi phút trên 1 IP / giải đấu tại isolate Worker để chống vòng lặp lỗi. |

#### C. Request & Response Schema của `POST /api/admin/scan-scorecard`
- **Giới hạn bảo vệ đầu vào**:
  - Từ chối ngay với `413` nếu `Content-Length > 1_500_000` (1.5 MB). Ảnh điện thoại sau khi nén Canvas `2048px` JPEG `0.82` chỉ nặng `350–450 KB` (~`470–600 KB` chuỗi base64), giữ đủ độ nét cho chữ số khoanh tròn trên thẻ tỉ lệ dài 3:1 mà vẫn an toàn dưới trần `1.5 MB`.
  - Chỉ chấp nhận `mimeType` thuộc `["image/jpeg", "image/webp", "image/png"]`.
  - Danh sách gợi ý `rosterHints` tối đa `250` golfer, mỗi phần tử chỉ chứa `{ id, name, fl, combo }` (tuyệt đối không gửi PIN hay lịch sử sửa điểm).

```json
// REQUEST BODY: POST /api/admin/scan-scorecard
{
  "slug": "kgav-year-end-2026",
  "mimeType": "image/jpeg",
  "imageBase64": "<chuỗi base64 không kèm tiền tố data:...>",
  "activeCombos": ["BC"],
  "rosterHints": [
    { "id": "p1", "name": "KIM, HONG KYUN", "fl": 7, "combo": "BC" },
    { "id": "p2", "name": "LEE, YONG BAE", "fl": 9, "combo": "BC" }
  ]
}
```

```json
// RESPONSE BODY (200 OK)
{
  "ok": true,
  "model": "gemini-2.5-flash",
  "extracted": {
    "orientationDegrees": 0,
    "stickerPlayerNameRaw": "MR. 김홍균 KIM, HONG KYUN",
    "stickerPlayerNameLatin": "KIM, HONG KYUN",
    "stickerFlightNumber": 7,
    "handwrittenCaddieCode": "CD 64",
    "handwrittenHdc": null,
    "suggestedPlayerId": "p1",
    "activePanels": ["B", "C"],
    "panels": {
      "A": { "hasScores": false, "holes": [], "writtenGrossTotal": null, "writtenOverTotal": null },
      "B": {
        "hasScores": true,
        "holes": [
          { "hole": 10, "gross": 5, "over": 1, "uncertain": false },
          { "hole": 11, "gross": 4, "over": 0, "uncertain": false }
        ],
        "writtenGrossTotal": 44,
        "writtenOverTotal": 8
      },
      "C": {
        "hasScores": true,
        "holes": [
          { "hole": 19, "gross": 4, "over": 0, "uncertain": false }
        ],
        "writtenGrossTotal": 43,
        "writtenOverTotal": 7
      }
    },
    "writtenGrandGrossTotal": 87,
    "writtenGrandOverTotal": 15,
    "notes": []
  }
}
```

---

### 3.2. Thiết kế System Prompt & `responseSchema` cho Gemini Multimodal

Worker gọi `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent` (truyền `x-goog-api-key: env.GEMINI_API_KEY` qua header, **không gắn key lên query URL** để tránh vô tình lọt vào log URL), bật `generationConfig: { temperature: 0, responseMimeType: "application/json", responseSchema: ... }` và `AbortSignal.timeout(25_000)`.

**9 quy tắc bắt buộc cài cứng trong System Prompt** (đúc kết trực tiếp từ 3 thẻ mẫu `examples/`):
1. **Chỉ đọc thẻ chính ở trung tâm ảnh**: Bỏ qua hoàn toàn mọi thẻ điểm khác xếp chồng hoặc lấp ló ở rìa trên/dưới/trái/phải của ảnh.
2. **Tự động nhận diện hướng xoay ảnh (`0° / 90° / 180° / 270°`)**: Căn theo dòng tiêu đề in sẵn `HOLE 1..9`, `10..18`, `19..27` trước khi đọc các cột số.
3. **Đọc tem dán ở góc trên bên trái (Sân A)**: Trích xuất nguyên văn `stickerPlayerNameRaw` (gồm cả chữ Hàn/Việt/Anh nếu có), tách phần chữ Latinh vào `stickerPlayerNameLatin`, đọc số `FL:` vào `stickerFlightNumber`, mã `CD` viết tay vào `handwrittenCaddieCode`, và khớp thử vào `rosterHints` để gợi ý `suggestedPlayerId` (nếu không chắc chắn trả `""`).
4. **Cấu trúc cố định 3 cụm 9 hố của sân Dragon Golf Links**:
   - Cụm A: Hố `1..9`, Par lần lượt `[4,4,3,5,4,4,5,3,4]` (Tổng Par 36).
   - Cụm B: Hố `10..18`, Par lần lượt `[4,4,3,5,4,4,3,4,5]` (Tổng Par 36).
   - Cụm C: Hố `19..27`, Par lần lượt `[4,4,5,3,4,5,4,3,4]` (Tổng Par 36).
   - Xác định đúng các cụm có chữ số viết tay (`activePanels`, thường là 2 cụm). Cụm để trống trả `hasScores: false, holes: []`.
5. **Vị trí hàng linh hoạt**: Trong mỗi cụm có điểm, tìm **2 hàng số viết tay** nằm dưới dòng `PAR`:
   - Hàng số nằm phía trên là **`gross`** (số gậy thực, thường từ `1` đến `15`).
   - Hàng số nằm phía dưới là **`over`** (điểm so với Par; **lưu ý có thẻ bỏ cách 1 hàng trống ở giữa rồi mới viết hàng `over` ở hàng thứ 3**).
   - Bỏ qua hoàn toàn chữ ký ngoằn ngoèo ở các hàng dưới cùng.
6. **Quy ước vòng tròn khoanh số**: Caddie tại sân **khoanh tròn điểm đạt PAR** (ví dụ `(4)` ở hố Par 4, `(3)` ở hố Par 3) và khoanh tròn các ô tổng `(44)`, `(51)`, `(87)`. Chỉ đọc con số bên trong vòng tròn; không coi vòng tròn là điểm âm/Birdie và chú ý nét vòng tròn chạm vào chữ số (như `(3)` dễ nhìn giống `5`).
7. **Quy ước viết dòng `over`**:
   - Số dương viết không có dấu `+` (`1`, `2`, `3` nghĩa là `+1`, `+2`, `+3`); `0`, `-`, `E` nghĩa là `0`; chỉ điểm dưới Par mới có dấu trừ phía trước (`-1`, `-2`). Nếu ô bỏ trống trả `null`.
8. **Vị trí Tổng 9 hố & Tổng 18 hố**:
   - Tổng 9 hố của mỗi cụm nằm ở cột `TOTAL` cuối cụm đó (`writtenGrossTotal` ở hàng Gross, `writtenOverTotal` ở hàng Over).
   - Tổng 18 hố (`writtenGrandGrossTotal`, `writtenGrandOverTotal`) không có ô in sẵn, thường được viết tay (hay khoanh tròn) ở **lề trắng bên phải cột `TOTAL` của cụm sân kết thúc** (có thể nằm ở mép phải Sân C, hoặc nằm ở khe giữa Sân B và Sân C, hoặc mép phải Sân A).
9. **Nguyên tắc trung thực tuyệt đối — KHÔNG TỰ SỬA SỐ**:
   - Đọc đúng chữ số thực tế nhìn thấy trong từng ô `gross` và `over` một cách độc lập. **Tuyệt đối không tự ý sửa giá trị `gross` hoặc `over` cho khớp phép cộng hay khớp Par**, để bộ kiểm chéo toán học phía ứng dụng tự phát hiện lỗi ghi nhầm của caddie.
   - Đánh dấu `uncertain: true` cho bất kỳ hố nào có vết gạch xóa, viết đè, nhòe mực, bóng tối che khuất hoặc nét chữ ký cắt ngang con số.

---

### 3.3. Thuật toán Khớp Golfer Đa Ngôn Ngữ (`matchScannedGolferToRoster`)

Đặt trong `js/ui/admin/scorecard-scan-model.js` (thuần JS, kiểm định độc lập, không phụ thuộc kết quả gợi ý đơn lẻ của AI):

1. **Chuẩn hóa chuỗi tên (`normalizeGolferIdentity`)**:
   - Bỏ tiền tố danh xưng thông dụng ở đầu tên: `MR`, `MRS`, `MS`, `MISS`, `DR`, `PROF`, `ANH`, `CHI`, `CHỊ`, `ONG`, `ÔNG`, `BA`, `BÀ`, `GOLFER`.
   - Tách riêng:
     - `hangulTokens`: các cụm ký tự Hangul Hàn Quốc (`[\uAC00-\uD7AF]+`), ví dụ `"김홍균"`.
     - `latinTokens`: bỏ dấu tiếng Việt (`NFD` + loại `[\u0300-\u036f]`, `đ -> d`), đổi sang chữ in hoa, tách theo khoảng trắng/dấu phẩy/gạch ngang, ví dụ `["KIM", "HONG", "KYUN"]`.
2. **Chấm điểm khớp (`0..100+`) cho từng golfer trong giải**:
   - Khớp chính xác chuỗi Hangul (`hangulTokens` trùng nhau, độ dài `>= 2`): `+60` điểm.
   - Khớp tập hợp `latinTokens` không phân biệt thứ tự họ-tên hay dấu phẩy (`"KIM, HONG KYUN"` === `"KIM HONG KYUN"` === `"HONG KYUN KIM"`): `+60` điểm; khớp theo tỉ lệ Jaccard / tiền tố viết tắt: `+0..45` điểm.
   - Trùng `flightNumber` (`stickerFlightNumber === flight.flightNumber`): `+25` điểm (nếu lệch `flightNumber` khi thẻ có in rõ `FL:` thì trừ `-15` điểm để phân biệt 2 golfer trùng họ tên ở 2 Flight khác nhau).
   - Trùng `courseCombo` với `activePanels` đọc được trên thẻ (ví dụ thẻ có điểm ở `B` + `C` khớp với Flight đánh sân `BC`): `+10` điểm.
   - Trùng `suggestedPlayerId` do Gemini trả về: `+10` điểm.
   - Ưu tiên nhẹ (`+3` điểm) cho golfer chưa được đánh dấu `paperVerifiedAt > 0` khi có 2 bản ghi trùng tên hoàn toàn.
3. **Phân mức độ tự tin (`matchConfidence`)**:
   - `"high"`: tổng điểm `>= 70` và cách biệt với ứng viên thứ nhì `>= 15` điểm → tự động gắn golfer.
   - `"medium"`: tổng điểm `45..69` hoặc cách biệt `< 15` điểm → chọn sẵn ứng viên cao nhất nhưng hạ trạng thái thẻ xuống tối thiểu 🟡 `WARN_REVIEW` để nhắc Admin liếc xác nhận tên.
   - `"low"`: tổng điểm `< 45` → để trống lựa chọn, buộc Admin chọn golfer từ ô tìm kiếm nhanh trước khi bấm Lưu/Xác nhận.

---

### 3.4. Thuật toán Kiểm Chéo 3 Tầng (`reconcileScannedScorecard`)

Đặt trong `js/ui/admin/scorecard-scan-model.js`, đối chiếu dữ liệu đọc từ thẻ với cấu hình Par chuẩn từ `js/config/courses.js` và điểm Live Score hiện có của golfer:

#### Tầng 1 — Kiểm tra nội bộ từng hố (`Gross − Par == Over`) & Tam giác hóa lỗi
Với mỗi cụm sân `panelCode ∈ ["A", "B", "C"]` có `hasScores === true` (9 hố, tổng Par chuẩn = `36`):
- Tính `computedPanelGross = Σ gross[h]` và `computedPanelOver = Σ over[h]` (chỉ tính khi đủ 9/9 hố).
- Kiểm tra từng hố `h`:
  - Nếu `gross[h]` hợp lệ (`1..25`) và `over[h] !== null`: kiểm tra `expectedOver = gross[h] - par[h]`.
  - Nếu `expectedOver !== over[h]` → phát hiện mâu thuẫn Tầng 1 tại hố `h`.
- **Tam giác hóa lỗi thông minh (Triangulation)** — xử lý chính xác trường hợp thực tế như **Hố 16 Ảnh 1 (`...c435.jpg`)**:
  - **Trường hợp 1A — Chứng minh được Caddie viết nhầm ô Over (`over_pen_slip`)**:
    - Đủ 9 hố `gross`, `writtenGrossTotal !== null`, `computedPanelGross === writtenGrossTotal` **VÀ** (`writtenOverTotal === null` hoặc `writtenGrossTotal - 36 === writtenOverTotal`).
    - Khi đó tổng Gross 9 hố và tổng Over 9 hố đều khẳng định giá trị **`gross[h]` là chính xác**, chỉ riêng ô `over[h]` bị caddie chép nhầm tay → gắn nhãn `holeFlag = "over_pen_slip"` (mức cảnh báo nhẹ 🟡, không coi `gross[h]` là đọc sai).
  - **Trường hợp 1B — Nghi ngờ AI đọc nhầm chữ số Gross hoặc Caddie cộng sai (`gross_or_sum_conflict`)**:
    - Không thỏa điều kiện 1A → gắn nhãn `holeFlag = "gross_conflict"` và đưa hố `h` vào danh sách **ô bắt buộc Admin soi ảnh gốc**.

#### Tầng 2 — Kiểm tra tổng chặng 9 hố & 18 hố
- Với mỗi cụm 9 hố đang chơi:
  - Phải có đủ `9/9` hố `gross` (nếu thiếu hố → báo `missing_card_holes`).
  - Nếu `writtenGrossTotal !== null` và `computedPanelGross !== writtenGrossTotal` → gắn cờ `panel_gross_sum_mismatch` (chỉ rõ cụm sân A/B/C đang lệch bao nhiêu gậy để Admin tìm đúng nửa thẻ đó).
- Với tổng 18 hố:
  - `computedGrandGross = computedPanel1Gross + computedPanel2Gross`.
  - Nếu `writtenGrandGrossTotal !== null` và `computedGrandGross !== writtenGrandGrossTotal`:
    - Nếu cả 2 cụm 9 hố đều đã khớp `writtenGrossTotal` của từng cụm (`44 == 44` và `43 == 43`), thì chỉ là caddie cộng nhầm tổng cuối hoặc chữ số mép bìa bị cấn vòng tròn (như số `(105)` sát vòng tròn `(54)` ở Ảnh 2) → gắn cờ nhẹ `grand_total_note`.
    - Ngược lại → gắn cờ cảnh báo `grand_total_mismatch`.

#### Tầng 3 — Đối chiếu trực tiếp với Live Score hiện tại trên hệ thống
Xác định 18 số hố hợp lệ theo cụm sân `comboId` của Flight golfer đó (`getCourseData(comboId).holeNumbers`):
- Kiểm tra xem 2 cụm `activePanels` đọc trên thẻ có khớp với `comboId` của Flight không (ví dụ Flight khai báo `AB` nhưng thẻ ghi điểm ở `BC` → báo ngay `course_combo_mismatch` 🔴!).
- Với từng hố `hNum` trong 18 hố của `comboId`:
  - `cardVal = cardGrossByHole[String(hNum)] ?? null`
  - `liveVal = liveScoresByHole[String(hNum)] ?? null`
  - Phân loại từng hố:
    - `same`: `cardVal !== null && cardVal === liveVal`
    - `diff_value`: `cardVal !== null && liveVal !== null && cardVal !== liveVal` (Lệch điểm giữa thẻ giấy và Live Score!)
    - `fill_blank_live`: `cardVal !== null && liveVal === null` (Caddie chưa nhập hố này trên app, thẻ giấy có điểm)
    - `missing_on_card`: `cardVal === null` (Thẻ giấy bỏ trống hoặc không đọc được)

#### Phân nhóm Trạng thái Duyệt của Thẻ trong Hàng Đợi
| Nhóm | Mã trạng thái | Điều kiện | Hành vi trên giao diện Điện thoại |
| :---: | :--- | :--- | :--- |
| 🟢 | `MATCH_CLEAN` | Khớp tên `high`, đúng `comboId`, đủ 18/18 hố, `cardVal === liveVal` cả 18 hố, `0` lỗi Tầng 1/2, `0` ô `uncertain`. | Cho phép bấm **1 chạm “Xác nhận”** hoặc nút **“Xác nhận tất cả thẻ khớp xanh”** ở đầu hàng đợi. |
| 🟡 | `WARN_REVIEW` | Gross thẻ giấy **trùng 18/18 hố Live Score**, nhưng có cảnh báo phụ (`over_pen_slip` như Hố 16 Ảnh 1, `grand_total_note`, có ô `uncertain`, hoặc khớp tên `medium`). | Hiện sẵn ảnh thẻ có phóng to + dòng tóm tắt ngắn (VD: *"Điểm Gross khớp 18/18 Live Score • Lưu ý: Hố 16 dòng Over ghi 4"*), bấm **1 chạm “Đã kiểm & Xác nhận”**. |
| 🔴 | `DIFF_ACTION` | Có `>= 1` hố lệch/thiếu giữa thẻ giấy và Live Score, hoặc lỗi tổng 9 hố `gross_conflict` / `panel_gross_sum_mismatch`, lệch cụm sân, hoặc chưa định danh được golfer (`low`). | Đưa lên đầu danh sách cần xử lý; chỉ tô nổi các hố lệch kèm khung zoom ảnh thẻ gốc; cho phép chạm sửa số trực tiếp trên ô nếu AI đọc nhầm, rồi chọn **“Cập nhật theo thẻ giấy”** hoặc **“Giữ điểm Live Score”**. |

---

### 3.5. Schema lưu trạng thái Đã đối chiếu (`player.paperVerifiedAt`)

Mở rộng nhẹ đối tượng golfer bên trong mảng `flight.players[]` (tương thích 100% với cột JSON `players` sẵn có của collection `flights` trên PocketBase và nhánh `flights/{flightId}/players` trên Firebase RTDB — **không cần chạy migration DB**):

```js
{
  id: "p1",
  name: "KIM, HONG KYUN",
  vga: "",
  club: "",
  hdc: 12,
  divisionId: "A",
  teamDivision: "",
  excluded: false,
  paperVerifiedAt: 1766214000000 // 0 (mặc định: chưa đối chiếu) | epoch ms > 0 (đã đối chiếu thẻ giấy)
}
```

- Khi golfer đã có `paperVerifiedAt > 0`:
  - Hiển thị huy hiệu nhỏ `✓ Giấy` bên cạnh tên golfer trên màn hình `#score-entry` và trong bộ lọc tiến độ thu thẻ (`Đã đối chiếu: 87/144 golfer • Còn thiếu: 57`).
  - Cho phép Admin lọc nhanh danh sách **“Chưa nộp / Chưa đối chiếu thẻ”** để đôn đốc caddie nộp nốt thẻ còn thiếu (hoàn toàn mang tính tham khảo/nhắc việc, **không bao giờ chặn** nút chốt giải `OFFICIAL`).
  - Nếu Admin muốn bỏ dấu đối chiếu thủ công, có thể bấm đặt lại `paperVerifiedAt: 0`.

---

## 4. Tám (8) Bẫy Kỹ Thuật Phải Xử Lý Triệt Để

| # | Bẫy kỹ thuật | Nguyên nhân trong mã nguồn hiện tại | Cách xử lý bắt buộc |
| :-: | :--- | :--- | :--- |
| **1** | **Mất trắng `paperVerifiedAt` sau khi đồng bộ hoặc khi sửa tên/HDC/OB ở Nhập Điểm Tay** | `normalizeFlightPlayers` (`js/services/data/mutations-common.js:135`) và `clonePlayerMeta` (`js/ui/admin/score-entry-model.js:240`) chỉ copy đúng 8 trường cố định; ngoài ra `_computeCheapSignature` (`js/services/data-service.js:927`) chưa hash trường này. | 1) Bổ sung `paperVerifiedAt: Number(p.paperVerifiedAt) > 0 ? Math.round(Number(p.paperVerifiedAt)) : 0` vào cả `normalizeFlightPlayers` và `clonePlayerMeta` + `mergeLivePlayerMetaIntoDraft`.<br>2) Thêm `metaHash = _mixHashInt(metaHash, pl.paperVerifiedAt ? 1 : 0)` trong `_computeCheapSignature` để giao diện cập nhật tức thì. |
| **2** | **Tràn ngân sách Bundle Initial JS (`budget:check` < 200 KB gzip)** | `manualChunks` trong `vite.config.js:165` gom mọi file mới trong `js/services/` vào `core-shell` (tải ngay ở Trang chủ). | Đặt toàn bộ logic thuần + giao diện quét thẻ vào `js/ui/admin/scorecard-scan-model.js` và `js/ui/admin/scorecard-scan-view.js` (tự động vào chunk lazy `admin-ui`), điều phối vào `js/app/admin/scorecard-scan-actions.js` (tự động vào chunk lazy `admin-actions`). |
| **3** | **Tràn RAM (OOM reload trang trên iOS Safari) khi chụp liên tục 120–144 thẻ** | Ảnh gốc điện thoại 12 MP giải nén tốn ~35–48 MB RAM/ảnh; giữ chuỗi base64 của 100 thẻ trong `state` sẽ khiến Safari tự kill & reload tab, mất sạch hàng đợi đang quét. | 1) Nén ngay trên Canvas xuống cạnh dài tối đa `2048px`, JPEG `0.82` (~`350–450 KB`), giải phóng ảnh gốc ngay lập tức (`bitmap.close()` / xóa `img.src`).<br>2) Sau khi `fetch` gửi Worker xong, **xóa ngay chuỗi `imageBase64`**, chỉ giữ `previewUrl = URL.createObjectURL(compressedBlob)` cho thẻ đang chờ duyệt.<br>3) Ngay khi thẻ được bấm **Xác nhận**, gọi `URL.revokeObjectURL(item.previewUrl)` và xóa `compressedBlob` khỏi bộ nhớ (chỉ giữ kết quả text nhẹ ~1 KB). Giới hạn hàng đợi song song `concurrency = 2`. |
| **4** | **Rò rỉ Camera (`MediaStream`) & vi phạm quy tắc Wake Lock** | Quên tắt track camera khi đóng modal hoặc chuyển giải làm điện thoại nóng ran, hao pin và treo biểu tượng camera trên thanh trạng thái iOS/Android. | Luôn gọi `_stopScorecardCameraStream()` (`stream.getTracks().forEach(t => t.stop())`) tại mọi điểm thoát: đóng modal quét, chuyển sang tab Xem duyệt, `visibilitychange` khi ẩn app, `closeScoreEntry`, và `resetTournamentFilterState`. Tuyệt đối không gọi `navigator.wakeLock` (chỉ dành cho TV Mode). |
| **5** | **Lỗi `FLIGHT_LOCKED` khi Admin bấm “Cập nhật theo thẻ giấy”** | Nhiều giải bật tự động khóa Flight sau khi caddie nhập đủ 18 hố (`autoLock`). `DataService.setFlightBulkScores()` (`mutations-stroke.js:971`) sẽ ném lỗi `FLIGHT_LOCKED` nếu `flight.locked` hoặc `autoLock` kích hoạt mà chưa bật `adminUnlockedOverride`. | Trong hành động Admin áp dụng điểm từ thẻ giấy: kiểm tra trước `StrokePlayEngine.getFlightLockState(...)`. Nếu giải chưa bị khóa cứng ở cấp `resultStatus` (`OFFICIAL`/`ARCHIVED`) mà chỉ khóa cấp Flight, tự động gọi `await DataService.setFlightLock(flightId, { locked: false, adminUnlockedOverride: true })` trước khi gọi `DataService.setFlightBulkScores(flightId, patches, { auditSource: "admin_correction", auditReason: "Đối chiếu thẻ điểm giấy" })`. |
| **6** | **Nhầm thứ tự hố trên cụm sân `CA` (Hố 19–27 & Hố 1–9)** | Trên thẻ giấy mở ngang, **Sân A (1–9)** luôn in ở bên trái và **Sân C (19–27)** in ở bên phải; nhưng với tổ hợp `CA`, 9 hố đầu (Front 9) là `19..27` và 9 hố sau (Back 9) là `1..9`. | Không bao giờ ánh xạ điểm theo chỉ số mảng `0..17` từ trái sang phải! Luôn lưu và đối chiếu theo **khóa số hố thực in trên thẻ (`"1"`..`"27"`)**, sau đó duyệt qua `getCourseData(comboId).holes` để hiển thị đúng thứ tự đường đi của Flight. |
| **7** | **Lộ API Key hoặc cạn quota do spam / treo request upstream** | Gắn key lên query string dễ lọt vào log; hoặc client gửi ảnh gốc 10 MB làm treo Worker. | Truyền `x-goog-api-key` qua HTTP Header, chặn `Content-Length > 1.5 MB` ngay đầu Worker, kiểm tra token Admin trước khi đọc/parse sâu, đặt `AbortSignal.timeout(25000)` và cài Budget Alert trên Google Cloud Billing. |
| **8** | **Vỡ kiểm thử `roster-export.test.js` Test #8 hoặc lỗi `htmlCache` poisoning** | Mọi `onclick="App.xxx()"` trong template HTML được quét tự động bởi unit test để đảm bảo `App.xxx` tồn tại ngay từ lúc khởi tạo `main.js`. | Khai báo toàn bộ method `scoreScan*` vào danh sách `bindLazyMethodStubs(App, [...], loadAdminActions)` trong `js/main.js`. Nếu cập nhật DOM trên phần tử dùng `patchHtmlIfChanged`, tuân thủ gọi `resetElementCache(el)` trước khi gán `innerHTML`. |

---

## 5. Kế hoạch Triển khai Chi tiết theo Từng Phase

### Phase 1: Xác thực Admin Nội Bộ & Cloudflare Worker Gemini Proxy

1. **Cập nhật `pocketbase/pb_hooks/dgl_public.pb.js`**:
   - Thêm route `GET /api/dgl/auth/verify-admin`:
     - Đọc query `slug`, gọi `const actor = lib.resolveActor($app, e.auth, slug)` trong khối `try/catch`.
     - Kiểm tra `if (!actor || !actor.isAdmin)` → trả `403` JSON `{ ok: false, errorCode: "FORBIDDEN" }`.
     - Nếu hợp lệ → trả `200` JSON `{ ok: true, role: "admin", isSystemAdmin: Boolean(actor.isSystemAdmin), label: String(actor.label || "admin") }` kèm header `Cache-Control: no-store`.
2. **Cập nhật `public/_worker.js`**:
   - Bổ sung nhánh xử lý `if (url.pathname === "/api/admin/scan-scorecard")` trong `fetch(request, env, ctx)`:
     - Chỉ cho phép `request.method === "POST"` (trả `405` cho method khác).
     - Kiểm tra `env.GEMINI_API_KEY`: nếu chưa cấu hình Secret trên Cloudflare → trả `503` kèm thông báo tiếng Việt rõ ràng cho Admin (`"Chưa cấu hình khóa GEMINI_API_KEY trên Cloudflare Worker."`).
     - Kiểm tra kích thước body (`<= 1.5 MB`) và áp dụng bộ giới hạn tốc độ theo IP (`Map` nhẹ trong bộ nhớ isolate, tự dọn key hết hạn `60s`, mặc định `30 req/phút`).
     - Xác thực phiên Admin qua `verifyScanAdminRequest(request, env, slug)` (ưu tiên `Authorization: Bearer <pb_token>` gọi sang `/api/dgl/auth/verify-admin` với cache ngắn 15 giây theo SHA-256 của token+slug; fallback kiểm tra `X-Firebase-Id-Token` trên `system_admins/{uid}` khi ở chế độ RTDB dự phòng).
     - Xây dựng payload `generateContent` gửi tới `gemini-2.5-flash` (hoặc `env.GEMINI_MODEL`) với System Prompt 9 quy tắc ở Mục 3.2 và `responseSchema` chặt chẽ.
     - Parse, kiểm tra tính hợp lệ của JSON trả về từ Gemini, lọc sạch giá trị ngoài biên và trả về client với `Cache-Control: no-store`.
   - Chạy `node --check public/_worker.js` và `node --check pocketbase/pb_hooks/dgl_public.pb.js`.

---

### Phase 2: Bảo toàn `paperVerifiedAt` & Mutation Đánh Dấu Đã Đối Chiếu

1. **`js/services/data/mutations-common.js`**:
   - Trong `normalizeFlightPlayers(rawPlayers)`: giữ nguyên trường `paperVerifiedAt: Number(p.paperVerifiedAt) > 0 ? Math.round(Number(p.paperVerifiedAt)) : 0`.
2. **`js/services/data-service.js`**:
   - Trong `_computeCheapSignature(normalized)`: bổ sung `metaHash = _mixHashInt(metaHash, Number(pl.paperVerifiedAt) > 0 ? 1 : 0)` (hoặc mix timestamp chia giây `Math.floor((Number(pl.paperVerifiedAt) || 0) / 1000)`) để mọi thay đổi trạng thái đối chiếu kích hoạt render lại UI ngay lập tức.
3. **`js/ui/admin/score-entry-model.js`**:
   - Trong `clonePlayerMeta(flight)` và `mergeLivePlayerMetaIntoDraft(...)`: bảo toàn trường `paperVerifiedAt` để khi Admin lưu thay đổi Tên / HDC / Bảng / OB trên trang Nhập Điểm Tay không vô tình xóa mất dấu `paperVerifiedAt` đã quét trước đó.
4. **`js/services/data/mutations-stroke.js`**:
   - Thêm hàm gọn `async setFlightPlayersPaperVerified(flightId, playerIds = [], verified = true)`:
     - Tính `stamp = verified ? this.nowServer() : 0`.
     - Clone danh sách `flight.players`, cập nhật `paperVerifiedAt: stamp` cho các `id ∈ playerIds`, rồi ủy quyền lưu qua `this.updateFlightMeta(flightId, { players: nextPlayers })` để đồng bộ nguyên tử lên cả PocketBase lẫn Firebase RTDB.

---

### Phase 3: Engine Thuần Đối Chiếu 3 Tầng & Khớp Golfer (`js/ui/admin/scorecard-scan-model.js`)

Tạo mới module thuần `js/ui/admin/scorecard-scan-model.js` (**0 đụng DOM, 0 đụng mạng, 0 circular import** — chỉ import từ `../../config/courses.js`):
1. `normalizeOverCellValue(raw)` — chuẩn hóa mọi kiểu dữ liệu dòng Over (`0`, `"0"`, `"-"`, `"E"`, `"Par"` → `0`; `"+2"`, `"2"`, `2` → `2`; `"-1"`, `-1` → `-1`; rỗng/không hợp lệ → `null`).
2. `normalizeScannedExtraction(raw)` — làm sạch dữ liệu JSON từ Worker, loại bỏ số hố không khớp cụm `A (1..9)`, `B (10..18)`, `C (19..27)`, giới hạn `gross` trong `1..25`.
3. `buildCompactRosterHints(flights)` — tạo danh sách gợi ý tối giản `{ id, name, fl, combo }` gửi kèm lên Worker (ưu tiên sắp các golfer chưa đối chiếu lên trước, cắt an toàn `<= 250` người).
4. `matchScannedGolferToRoster(extracted, flights)` — thuật toán khớp đa ngôn ngữ (Hangul Hàn + Tiếng Việt bỏ dấu + Tiếng Anh đảo thứ tự Họ/Tên + khớp `FL:` + khớp `activePanels`), trả về `{ matchedFlight, matchedPlayer, confidence: "high" | "medium" | "low", candidates }`.
5. `reconcileScannedScorecard({ extracted, flight, player, settings })`:
   - Chạy đầy đủ **Tầng 1** (kiểm `Gross − Par == Over` + tam giác hóa lỗi `over_pen_slip` vs `gross_conflict`), **Tầng 2** (kiểm tổng 9 hố `TOTAL` & tổng 18 hố), và **Tầng 3** (so khớp từng hố với `flight.scores[player.id]`, kiểm tra khớp `courseCombo`).
   - Trả về cấu trúc chuẩn hóa gồm:
     - `status`: `"MATCH_CLEAN"` | `"WARN_REVIEW"` | `"DIFF_ACTION"`
     - `summaryBadgeText`, `summaryDetails` (danh sách câu giải thích tiếng Việt ngắn gọn cho Admin)
     - `holeComparisons`: mảng 18 phần tử theo thứ tự `course.holes` (`holeNumber`, `par`, `liveGross`, `cardGross`, `cardOver`, `expectedOver`, `uncertain`, `holeFlag`, `diffKind`)
     - `holePatchesForApply`: object `{ [holeNumber]: { [playerId]: effectiveCardGross } }` sẵn sàng truyền thẳng vào `DataService.setFlightBulkScores()`!
6. `recomputeReconciliationWithEditedCardGross(reconciliation, holeNumber, newGrossValue)` — cho phép Admin chạm sửa nhanh 1 ô số ngay trên màn hình đối chiếu nếu mắt thường thấy AI đọc nhầm nét chữ tay, tự động tính lại toàn bộ trạng thái 3 tầng tức thì mà không cần gọi lại AI.

---

### Phase 4: Giao diện Điện thoại — Camera Liên Tiếp, Hàng Đợi & Duyệt Đối Chiếu (Tách biệt, Không chặn quy trình)

Tích hợp gọn dưới dạng **Drawer/Modal riêng** mở từ nút **“📷 Quét thẻ đối chiếu”** trên thanh công cụ Admin (`js/ui/admin-templates.js`) và đầu trang `#view-admin-score-entry` (`js/ui/admin/score-entry-view.js`), hoàn toàn độc lập với luồng chốt điểm hiện tại:

1. **Tạo mới `js/ui/admin/scorecard-scan-view.js`** (nằm trong chunk `admin-ui`):
   - **Thanh tiến độ thu thẻ ở đầu Drawer/Modal**:
     - Hiển thị `Đã đối chiếu thẻ giấy: X / Y golfer` (bỏ qua golfer tích `OB/excluded`), kèm nút lọc nhanh **“Xem Y−X người chưa nộp thẻ”** (chỉ mang tính tham khảo hỗ trợ thu thẻ, không chặn chốt giải).
   - **Tab 1 — 📷 Chụp & Tải Ảnh (Song song Camera Gốc + Web Camera tối giản)**:
     - **Hàng nút thao tác chính ngang hàng**:
       - Nút **“📷 Chụp bằng Camera máy”** (`<input type="file" accept="image/*" capture="environment">`) — tận dụng tối đa khả năng lấy nét cận cảnh & HDR của camera gốc iPhone/Android.
       - Nút **“🖼️ Chọn nhiều ảnh từ Thư viện”** (`<input type="file" accept="image/*" multiple>`) — cho phép chụp sẵn 1 loạt bằng app Camera máy rồi chọn tải lên cùng lúc.
     - **Khung Web Camera liên tiếp (tối giản, bật/tắt tùy chọn)**: `<video autoplay playsinline muted>` có viền chữ nhật dẫn hướng tỉ lệ thẻ mở ngang 3 cụm + nút chụp lớn + bộ đếm nổi: `Đang xử lý ngầm: 2 • Chờ duyệt: 5 (3 xanh • 1 vàng • 1 đỏ)`.
   - **Tab 2 — 📋 Hàng Đợi Đối Chiếu & Xử Lý Lệch**:
     - Nút hành động nhanh trên đầu: **“✅ Xác nhận tất cả N thẻ khớp 100%”** (chỉ áp dụng cho nhóm 🟢 `MATCH_CLEAN`).
     - Danh sách thẻ gom ưu tiên 🔴 `DIFF_ACTION` lên đầu → 🟡 `WARN_REVIEW` → 🟢 `MATCH_CLEAN`:
       - Mỗi thẻ mở ra có:
         1. **Khung xem ảnh thẻ gốc hỗ trợ pinch-zoom / kéo xem & nút xoay ảnh 90°** ngay phía trên (cố định để vừa nhìn ảnh vừa nhìn bảng số bên dưới trên màn hình điện thoại).
         2. **Ô Golfer & Flight** (hiển thị tên đã tự khớp + huy hiệu độ tin cậy; bấm đổi được sang golfer khác nếu thẻ không dán tem hoặc mờ tên).
         3. **Lưới đối chiếu 18 hố chia 2 nửa 9 hố**: chỉ tô màu nổi bật những ô lệch Live Score (đỏ), ô caddie ghi nhầm Over / chữ mờ (vàng), các ô khớp hiện tối giản; cho phép Admin chạm vào bất kỳ ô `Thẻ giấy` nào để chỉnh lại con số nếu chữ trên ảnh khác số AI đọc.
         4. **Bộ nút chốt 1 chạm rõ ràng**:
            - Với thẻ 🟢 / 🟡 (không lệch Gross so với Live): nút **“✅ Xác nhận đã đối chiếu”** (chỉ ghi `paperVerifiedAt`, không sửa điểm).
            - Với thẻ 🔴 (có lệch điểm với Live):
              - **“📥 Cập nhật Live theo Thẻ giấy (N hố)”** → lưu điểm mới qua `DataService.setFlightBulkScores` kèm Audit Log `"Đối chiếu thẻ điểm giấy"` + đánh dấu `paperVerifiedAt` + giải phóng ảnh tạm.
              - **“🛡️ Giữ nguyên Live Score & Đánh dấu đã đối chiếu”** → khi kiểm ảnh thấy thẻ giấy cộng sai/caddie đã báo sửa đúng trên app trước đó.
              - **“🗑️ Bỏ qua / Chụp lại”** → xóa thẻ khỏi hàng đợi và giải phóng RAM.
2. **Tạo mới `js/app/admin/scorecard-scan-actions.js`** (nằm trong chunk `admin-actions`, gộp vào `js/app/admin-actions.js`):
   - Quản lý vòng đời camera `MediaStream` an toàn (tự tắt khi đóng modal / ẩn tab / đổi giải).
   - Bộ nén ảnh trên trình duyệt `compressScorecardImage(fileOrVideo)` bằng `<canvas>`:
     - Giữ nguyên **ảnh màu** (giúp Gemini phân biệt mực bút bi xanh/đỏ với khung in đen của thẻ), thu cạnh dài về tối đa **`2048px`**, xuất `Blob` JPEG chất lượng **`0.82`** (~`350–450 KB`).
   - Bộ điều phối hàng đợi bất đồng bộ `concurrency = 2`: tự lấy token Admin hiện hành (từ `PocketBaseAdapter` hoặc Firebase Auth), gửi `POST /api/admin/scan-scorecard`, chạy `matchScannedGolferToRoster` + `reconcileScannedScorecard`, xóa ngay `imageBase64` sau khi gửi xong và cập nhật giao diện theo thời gian thực.
   - Xử lý tự mở khóa Flight tạm thời (nếu Flight đang khóa `autoLock` mà giải chưa `OFFICIAL`/`ARCHIVED`) khi Admin chủ động bấm *“Cập nhật Live theo Thẻ giấy”*.
3. **Nối vào `js/ui/admin-templates.js`, `js/ui/admin/score-entry-view.js`, `js/app/navigation.js` & `js/main.js`**:
   - Thêm nút **“📷 Quét Thẻ Đối Chiếu”** cạnh nút **“⌨️ Nhập Điểm Tay”** trong khu vực Admin Đấu Gậy và ngay trên thanh header của `#view-admin-score-entry`.
   - Hiển thị dấu tích xanh nhỏ `✓ Giấy` cạnh tên golfer đã có `paperVerifiedAt > 0` trên lưới `#view-admin-score-entry` (kèm thao tác bấm bật/tắt thủ công cho trường hợp đối chiếu mắt thường không qua quét ảnh).
   - Trong `resetTournamentFilterState` (`js/app/navigation.js` / `js/main.js`): đảm bảo tắt camera và revoke toàn bộ `ObjectURL` trong hàng đợi quét khi chuyển giải hoặc quay về Portal.
   - Đăng ký đầy đủ toàn bộ method `scoreScan*` vào `bindLazyMethodStubs(..., loadAdminActions)` trong `js/main.js`.

---

### Phase 5: Kiểm Thử Tự Động, Nghiệm Thu Kỹ Thuật & Cấu Hình Triển Khai

1. **Tạo bộ unit test mới `tests/scorecard-scan.test.js`** (dùng dữ liệu trích xuất thực tế từ chính 3 thẻ trong `examples/` làm fixture chuẩn):
   - **Fixture Thẻ 1 (`KIM, HONG KYUN`, FL 7, Sân BC, Hố 16 `Gross=4, Over=4` trên Par 3, tổng B `44 / 8`)**:
     - Kiểm định thuật toán tam giác hóa nhận diện đúng `over_pen_slip` ở Hố 16 (không báo sai Gross hố 16), tổng 18 hố `87 (+15)`.
     - Khi Live Score trùng cả 18 hố → xếp vào `WARN_REVIEW` với `0` hố cần ghi đè điểm; khi Live Score hố 15 đang là `5` (lệch với thẻ `6`) → xếp vào `DIFF_ACTION` và sinh đúng `holePatchesForApply = { "15": { [pid]: 6 } }`.
   - **Fixture Thẻ 2 (`MR. 이용배 LEE, YONG BAE`, FL 9, Sân BC, `51 + 54 = 105`)**:
     - Kiểm định khớp tên song ngữ Hàn–Anh vào roster chỉ lưu `"LEE YONG BAE"` hoặc `"Yong Bae Lee"`, khớp `confidence === "high"`, trạng thái `MATCH_CLEAN`.
   - **Fixture Thẻ 3 (`MR. 나기홍 NA KI HONG`, FL 2, Sân BC, ảnh xoay `90°`, tổng viết ở khe B|C `89 / 17`)**:
     - Kiểm định chuẩn hóa & đối chiếu `MATCH_CLEAN` 100%.
   - **Kiểm định cụm sân `CA` (Hố 19–27 rồi 1–9)**:
     - Đảm bảo ánh xạ theo khóa số hố `"19".."27"` và `"1".."9"`, tuyệt đối không bị tráo Front 9 / Back 9.
   - **Kiểm định bảo toàn `paperVerifiedAt`**:
     - Qua `normalizeFlightPlayers`, qua `clonePlayerMeta` + `diffPlayerMeta` (sửa HDC/tên trên Nhập Điểm Tay không làm mất `paperVerifiedAt`), và `_computeCheapSignature` đổi chữ ký khi `paperVerifiedAt` thay đổi.
   - **Kiểm định bảo mật Worker (`/api/admin/scan-scorecard`)**:
     - Request thiếu token hoặc token Caddie thường (`role: "caddie"`) bị chặn `401`/`403` trước khi chạm tới `fetch` Gemini; payload `> 1.5 MB` bị chặn `413`; thiếu `GEMINI_API_KEY` trả `503` an toàn.
2. **Chạy trọn bộ lệnh kiểm định bắt buộc trên Windows PowerShell 5.1**:
   ```powershell
   node --check public/_worker.js
   node --check pocketbase/pb_hooks/dgl_lib.js
   node --check pocketbase/pb_hooks/dgl_public.pb.js
   npm.cmd run format:check
   npm.cmd test
   npm.cmd run build
   npm.cmd run budget:check
   npm.cmd run artifacts:check
   ```

---

## 6. Hướng Dẫn Cài Đặt Secret, Thứ Tự Deploy & Mẹo Vận Hành Thực Địa

### 6.1. Cài đặt API Key, Hạn mức & Thứ tự Deploy (chỉ làm 1 lần ~5 phút)
1. Vào **Google Cloud Console** của project Firebase đã gắn gói Blaze:
   - Vào **Billing → Budgets & alerts**: tạo cảnh báo ngân sách ở mức **$5 / tháng** (dư sức quét cho ~20–40 giải đấu).
   - Vào **APIs & Services → Credentials**: tạo 1 API Key mới chuyên dụng (tách biệt hẳn với Web API Key của Firebase), trong mục **API restrictions** khóa cứng chỉ cho phép **Generative Language API**.
2. Vào **Cloudflare Dashboard → Workers & Pages → [Dự án Live Score] → Settings → Variables and Secrets**:
   - Thêm biến `GEMINI_API_KEY` (chọn kiểu **Encrypt / Secret**) và dán key vừa tạo.
   - *(Tùy chọn)* Thêm biến `GEMINI_MODEL` = `gemini-2.5-flash`.
3. **Thứ tự Deploy bắt buộc**: Đẩy file hook `pocketbase/pb_hooks/dgl_public.pb.js` lên VPS PocketBase **trước hoặc cùng lúc** với đợt deploy Cloudflare Pages (vì Worker gọi endpoint `/api/dgl/auth/verify-admin` trên PocketBase để xác thực Admin).

### 6.2. Ba mẹo nhỏ giúp tốc độ thu & đối chiếu 144 thẻ tại sân đạt mức nhanh nhất
1. **Lót 1 tấm bìa / tấm lót bàn màu tối (đen hoặc xanh đậm)** ngay tại vị trí đặt thẻ chụp: giúp tách biệt hoàn toàn thẻ đang chụp khỏi xấp thẻ chờ bên dưới (triệt tiêu 100% hiện tượng lộ tên/điểm của thẻ khác ở rìa ảnh như trong 3 ảnh mẫu).
2. **Dùng 1 giá đỡ điện thoại để bàn (cao ~25–30 cm, chúc camera xuống mặt bàn theo chiều ngang)**: nhân sự không phải cầm máy lấy nét từng lần — chỉ cần **đặt thẻ vào tấm lót → chạm nút chụp → rút thẻ ra đặt thẻ mới** (tốc độ chụp đạt ~3–4 giây/thẻ).
3. **Quy trình 2 bước gọn nhất cho 1 nhân sự**:
   - **Đợt chụp**: Chụp liên tiếp xấp 10–20 thẻ vừa thu về (AI tự chạy ngầm trong lúc tay vẫn đang chụp thẻ kế tiếp).
   - **Đợt duyệt**: Chuyển sang tab Hàng đợi → bấm **1 nút xác nhận toàn bộ các thẻ 🟢 Khớp 100%**, sau đó chỉ dành vài giây xử lý 1–2 thẻ báo 🟡 / 🔴 (nếu có).

---

## 7. Checklist Tự Kiểm Tra Trước Khi Bàn Giao Code

- [ ] Tính năng tách biệt hoàn toàn trong Drawer/Modal riêng của Admin, chỉ hỗ trợ kiểm tra & cảnh báo nhẹ, **tuyệt đối không chặn** bất kỳ thao tác chốt điểm hay chuyển `OFFICIAL` nào.
- [ ] Worker `POST /api/admin/scan-scorecard` xác thực chặt quyền Admin ở server (chặn hoàn toàn khách ẩn danh và PIN Caddie), giấu kín `GEMINI_API_KEY` trong Secret, chặn body `> 1.5 MB`.
- [ ] Prompt & bộ chuẩn hóa xử lý đúng toàn bộ đặc thù thẻ Dragon Golf Links: tem in song ngữ + `FL:`, thẻ 3 cụm A/B/C, hàng Over nhảy cách dòng, khoanh tròn điểm Par, Over không dấu `+`, tổng 18 hố viết trôi ở lề cụm về đích, ảnh xoay dọc 90°.
- [ ] Engine kiểm chéo 3 tầng nhận diện đúng ca caddie ghi nhầm ô Over (như Hố 16 Ảnh 1 `examples/`) mà không báo lỗi giả điểm Gross, và map số hố chuẩn xác cho cả 3 tổ hợp `AB`, `BC`, `CA`.
- [ ] Bảo toàn `paperVerifiedAt` qua `normalizeFlightPlayers`, `clonePlayerMeta`, `mergeLivePlayerMetaIntoDraft` và cập nhật `_computeCheapSignature`.
- [ ] Quản lý RAM & Camera trên điện thoại an toàn: nén Canvas `<= 2048px` JPEG `0.82`, nút Camera gốc / Chọn nhiều ảnh đặt ngang hàng Web Camera tối giản, xóa base64 ngay sau upload, `URL.revokeObjectURL` ngay khi duyệt thẻ, tắt `MediaStream` ở mọi nhánh thoát, không dùng Wake Lock.
- [ ] Toàn bộ file mới đặt đúng phân vùng chunk lazy (`js/ui/admin/*` & `js/app/admin/*`), `0` circular imports, `0` duplicate DOM IDs, đủ method stubs trong `js/main.js`, toàn bộ lệnh kiểm thử & `budget:check` PASS 100%.