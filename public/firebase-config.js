/**
 * ============================================================================
 * CẤU HÌNH FIREBASE REALTIME DATABASE
 * ============================================================================
 * Hướng dẫn nhanh (5 phút):
 * 1. Truy cập https://console.firebase.google.com/ -> Tạo Project mới (miễn phí).
 * 2. Vào menu Build -> Realtime Database -> Create Database (chọn Singapore).
 * 3. Ở tab Rules, bật quyền đọc/ghi trong ngày thi đấu (xem chi tiết trong README.md).
 * 4. Vào Project Settings (biểu tượng bánh răng) -> Your apps -> chọn biểu tượng Web (</>).
 * 5. Copy đoạn `firebaseConfig` và dán các giá trị vào bên dưới.
 *
 * LƯU Ý: Nếu để trống các thông số bên dưới, ứng dụng sẽ tự động chạy ở
 * "Chế độ Demo (Local)" lưu trên trình duyệt để bạn dùng thử ngay lập tức!
 */

window.FIREBASE_CONFIG = {
  apiKey: "AIzaSyAK90qoDJeck3ckXk_YMb9aSz6BH7-GMGM",
  authDomain: "dragon-livescore.firebaseapp.com",
  databaseURL: "https://dragon-livescore-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "dragon-livescore",
  storageBucket: "dragon-livescore.firebasestorage.app",
  messagingSenderId: "745691338273",
  appId: "1:745691338273:web:f3c27dde92db3e64b37560"
};

/**
 * Đường dẫn gốc lưu dữ liệu giải đấu trên Firebase Realtime Database (Dự phòng nóng/ấm).
 * Bạn có thể đổi tên này nếu muốn chạy song song nhiều giải trên cùng 1 project Firebase.
 */
window.FIREBASE_TOURNAMENT_PATH = "dragon_livescore_tournament";

/**
 * Cấu hình động chọn Database Engine & máy chủ PocketBase (file này luôn được đặt `no-cache`).
 * - `defaultEngine: "pocketbase"` : PocketBase (VPS) chạy CHÍNH, Firebase RTDB dự phòng.
 * - Khi VPS gặp sự cố, chỉ cần đổi lại `"rtdb"` tại đây và deploy lại (~1 phút), hoặc chuyển nóng bằng Alt+D.
 */
window.APP_CONFIG = {
  defaultEngine: "pocketbase",
  pocketbaseUrl: "https://api.dragonlivescore.com"
};
