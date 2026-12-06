# Lưu Trữ Hạng Mục Gói 3 (Triển Khai Ở Giai Đoạn Tiếp Theo)

Các hạng mục dưới đây đã được thống nhất để dành cho **Gói 3** sau khi hoàn tất vận hành ổn định Gói 1 + Gói 2:

1. **Tinh chỉnh giao diện nút bấm Caddie ngoài trời nắng**:
   - Tăng chiều cao nút chọn gậy nhanh (`.caddie-stroke-quick`), nút cộng/trừ `−`/`+`, nút `✕ Xóa` và dải nhảy 18 hố đạt chuẩn cảm ứng ngoài sân (`≥ 44px`).
   - Tăng độ tương phản màu sắc dưới ánh nắng trực tiếp và thêm xác nhận nhanh khi xóa điểm hố đã lưu.
2. **Hiện đại hóa kiến trúc Frontend & Tối ưu DOM**:
   - Chia nhỏ các module lớn (`js/main.js`, `js/services/data-service.js`, `js/ui/admin-ui.js`) thành các controller/component độc lập theo miền nghiệp vụ.
   - Chuyển dần các thuộc tính inline `onclick="..."` sang **Event Delegation** (`data-action`) để bật được Content Security Policy (CSP) nghiêm ngặt.
   - Cập nhật DOM từng phần (keyed row patching) cho bảng Leaderboard 144+ golfer thay vì ghi lại toàn bộ `tbody`.
3. **Nâng cấp tính năng giải đấu cao cấp cho Dragon Golf Links**:
   - **TV Mode Auto-Rotation / Auto-Scroll**: Tự động cuộn mượt danh sách golfer và tự xoay vòng qua các tab *Best Gross → Best Net → Bảng A → Bảng B → Bảng C → Giải kỹ thuật* cho màn hình TV tại Clubhouse.
   - **Bảng Giải Kỹ Thuật Live (Nearest to the Pin & Longest Drive)**: Cho phép nhập và hiển thị trực tiếp người dẫn đầu + khoảng cách tại các hố Par 3 / Par 5 chỉ định.
4. **Bộ Kiểm Thử Tự Động (Vitest)**:
   - Unit test tự động toàn bộ công thức `StrokePlayEngine` (Net HDC, cắt âm, System 36, Stableford, Max Score Cap, Countback `9-6-3-1` lệch Par giữa các cụm sân `AB`/`BC`/`CA`) và `MatchPlayEngine` (chấp `0.5 UP`, Dormie, thắng sớm `X&Y`).
