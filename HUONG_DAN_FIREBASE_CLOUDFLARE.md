# Hướng Dẫn Kích Hoạt Firebase Spark Free & Deploy Cloudflare Pages

Tài liệu này tóm tắt **4 bước theo đúng thứ tự an toàn** trên Firebase Console (Gói Spark Miễn Phí) và Cloudflare Pages để không làm gián đoạn các giải đấu cũ đang có trên hệ thống.

---

## Bước 1: Bật Firebase Authentication (Miễn phí 100% trên gói Spark)

> Lưu ý: Ở bước này **chưa dán Rules khóa mới vội**, hãy giữ Rules hiện tại cho tới Bước 4.

1. Mở [Firebase Console](https://console.firebase.google.com/) → chọn project **`dragon-livescore`**.
2. Vào menu **Build → Authentication** → bấm **Get started** (nếu lần đầu).
3. Chuyển sang tab **Sign-in method**, bật **2 phương thức**:
   - **Email/Password**: Bật **Enable** → **Save** *(sau khi tạo xong tài khoản Admin ở bước dưới, bạn có thể tắt "Enable create (sign-up)" trong phần User actions để người lạ không tự đăng ký được)*.
   - **Anonymous**: Bật **Enable** → **Save** *(dùng ngầm cho máy Caddie gắn phiên mã PIN trên Server mà Caddie không cần đăng nhập tài khoản)*.
4. Chuyển sang tab **Users** → bấm **Add user**:
   - **Email**: `admin@dragon-livescore.local` *(nếu dùng email này thì ở ô đăng nhập trên web chỉ cần gõ ngắn gọn `admin` là hệ thống tự hiểu!)*.
   - **Password**: Đặt mật khẩu mạnh cho Quản trị viên (tối thiểu 6 ký tự).

---

## Bước 2: Build & Deploy Bản Mới Lên Cloudflare Pages

Trong thư mục `dist/` sau khi chạy `build.bat` đã được tích hợp sẵn:
- `_worker.js` + `_routes.json`: **Cloudflare Pages Edge Worker** tự động chỉ bắt các request `/api/leaderboard` và `/api/portal-index` (lưu cache tại Edge 15 giây — chịu tải **500–2.000+ người xem** mà cả giải chỉ tốn ~1.000 lượt đọc Firebase). Toàn bộ file giao diện tĩnh vẫn đi thẳng qua CDN không tốn hạn mức Worker.
- `manifest.webmanifest` + `sw.js`: **PWA Offline** giúp Caddie đi vào vùng mất sóng 4G vẫn mở/tải lại trang và nhập điểm bình thường (tự động đồng bộ bù khi có sóng).

### Cách deploy:
- **Cách A — Kéo thả trực tiếp (Direct Upload)**:
  1. Chạy double-click file `build.bat` (để đóng gói bản mới nhất ra `dist/`).
  2. Vào Cloudflare Pages → tạo/mở project → Upload thư mục **`dist`**.
- **Cách B — Nối Git tự động**:
  - **Build command**: `npm run build`
  - **Build output directory**: `dist`
- *(Tùy chọn)* Nếu sau này bạn đổi sang project Firebase khác, có thể khai báo biến môi trường trong Cloudflare Pages (**Settings → Environment variables**):
  - `FIREBASE_PROJECT_ID` (mặc định: `dragon-livescore`)
  - `FIREBASE_RTDB_URL` (mặc định: `https://dragon-livescore-default-rtdb.asia-southeast1.firebasedatabase.app`)
  - `FIREBASE_TOURNAMENT_PATH` (mặc định: `dragon_livescore_tournament`)

---

## Bước 3: Mở Web Mới → Đăng Nhập & Nâng Cấp Giải Cũ Lên Sharded v2

1. Mở trang web Live Score vừa deploy ở Bước 2 → bấm **Đăng nhập** (góc phải trên) bằng tài khoản vừa tạo ở Bước 1.
   - *(Lần đăng nhập đầu tiên này, hệ thống sẽ tự động ghi nhận UID của bạn làm Chủ sở hữu hợp lệ tại `system_admins/{uid}`).*
2. Nếu trên Firebase đang có sẵn giải cũ từ phiên bản trước muốn giữ lại (VD: `outing-thang-12`, `ict-teamcup`):
   - Mở **Quản lý chi tiết giải** → bấm **⚡ Chuyển đổi DB** → bấm nút màu vàng **🛡️ Nâng Cấp Giải Này Lên Sharded v2 Ngay** (giữ nguyên 100% điểm số và PIN hiện tại).
   - *(Tất cả giải tạo mới từ phiên bản này trở đi đều tự động ở chuẩn Sharded v2).*

---

## Bước 4: Áp Dụng Security Rules Để Khóa Chặt Bảo Mật

Sau khi đã đăng nhập Admin ở Bước 3 và nâng cấp xong các giải cũ, thực hiện bước cuối cùng để khóa bảo mật phía Server:

1. **Firestore Database → tab Rules**: Copy toàn bộ nội dung file `firestore.rules` dán vào → bấm **Publish**.
2. **Realtime Database → tab Rules**: Copy toàn bộ nội dung file `database.rules.json` dán vào → bấm **Publish**.
3. *(Tùy chọn)* Nếu trên DB cũ có document `system_config/admin` chứa mật khẩu chữ rõ cũ, bạn có thể xóa document đó đi — Rules mới cũng đã chặn đọc/ghi `system_config/admin` hoàn toàn.
