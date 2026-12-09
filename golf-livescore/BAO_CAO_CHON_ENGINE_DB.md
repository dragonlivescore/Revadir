# BÁO CÁO ĐÁNH GIÁ: CHỌN MỘT ENGINE DỮ LIỆU DUY NHẤT (TASK 4.5)

> **Trạng thái:** Chỉ báo cáo đánh giá để chủ dự án cân nhắc — **CHƯA thực thi bất kỳ thay đổi code nào**.
> **Bối cảnh đánh giá:** Gói **Firebase Spark (Miễn phí)** + **Cloudflare Pages (`_worker.js` Edge Cache)**, kịch bản 1 giải chuẩn **~36 Caddie (36 Flight / ~144 Golfer) + 200–500 khán giả + 3–5 máy BTC**, thi đấu liên tục **5 tiếng** (18 hố/nhóm).

---

## 1. Hiện trạng & cái giá của việc chạy song song 2 DB

Hiện dự án duy trì đồng thời **Cloud Firestore** và **Firebase Realtime Database (RTDB)** cùng nút chuyển đổi nóng (`Alt+D`):

| Hạng mục | Tác động thực tế trong codebase hiện tại |
|---|---|
| **Bảo mật (Security Rules)** | Phải viết và giữ khớp 2 bộ rules độc lập: `firestore.rules` (181 dòng) và `database.rules.json` (104 dòng). Hiện `database.rules.json` chưa có kiểm tra tự động khóa theo thời gian máy chủ (`now <= finishedAt + delay`) như `firestore.rules`. |
| **Dung lượng tải trang** | Phải bundle cả 2 SDK: `firebase-firestore` (247 kB / **55.8 kB gzip**) + `firebase-database` (177 kB / **40.8 kB gzip**). Bỏ 1 engine sẽ giảm ngay **41–56 kB gzip** cho mọi người dùng. |
| **Độ phức tạp mã nguồn** | Hầu hết các hàm trong `data/sync.js`, `data/pin.js`, `data/mutations.js`, `data/portal-index.js`, `data/backup.js` và `public/_worker.js` đều có nhánh `if (engine === "rtdb") ... else ...` + cơ chế mirror nền, tăng nguy cơ lệch dữ liệu khi nâng cấp tính năng (đặc biệt ở Giai đoạn 5). |

---

## 2. Phân tích định lượng trên gói Firebase Spark (Miễn phí)

### Hạn mức gói Spark (Free)
- **Cloud Firestore:** **50.000 reads/ngày** • 20.000 writes/ngày • 20.000 deletes/ngày • 1 GiB lưu trữ. *(Lưu ý quan trọng: mỗi lệnh `get()` / `exists()` khác đường dẫn trong `firestore.rules` được tính là **1 read thật** vào hạn mức 50.000/ngày!)*
- **Firebase Realtime Database (RTDB):** **100 kết nối đồng thời (concurrent)** • **10 GB tải xuống/tháng** (~330 MB/ngày) • 1 GB lưu trữ • **KHÔNG giới hạn lượt đọc/ghi/ngày**.

---

### 2.1. Phương án A: Chỉ dùng Cloud Firestore (+ Cloudflare Edge Cache)

Ước tính cho **1 giải 36 Flight (Sharded v2) kéo dài 5 tiếng** với `EDGE_TTL_SECONDS = 15` trong `public/_worker.js`:

| Nguồn phát sinh | Công thức ước tính (36 Flight, 5 giờ) | Reads | Writes |
|---|---|---:|---:|
| **Cloudflare Edge Cache MISS** (mỗi 15s đọc 1 doc giải + 36 doc `flights`) | `(5 × 3600 / 15) = 1.200 lần × 37 docs` | **44.400** | 0 |
| **36 Caddie mở trang + xác thực PIN** | `36 × (37 reads tải giải + 1 read pin_claims + 1 write session + 2 rule-reads)` | **~1.440** | ~36 |
| **36 Caddie ghi điểm 18 hố** (648 lần update) | Mỗi write chạy `firestore.rules` gọi `caddie_sessions` + `pin_claims` + `tournaments/{slug}` ≈ **3 rule-reads/write** × 648 | **~1.944** | ~648 |
| **Admin / BTC (5 máy) + Portal + Backup** | Mở trang, làm mới, sao lưu mỗi 15 phút | **~1.500** | ~50 |
| **TỔNG 1 GIẢI (5 GIỜ)** | | **~49.284 reads** | **~734 writes** |

**Nhận xét Phương án A (Firestore trên gói Free):**
- ⚠️ **Rất nguy hiểm ở ngưỡng 50.000 reads/ngày!** Chỉ cần giải kéo dài 5.5–6 tiếng, hoặc chạy 2 giải cùng ngày, hoặc tăng lên 40 Flight là **chạm trần 50.000 reads → Firestore từ chối toàn bộ yêu cầu đọc/ghi cho đến hôm sau**.
- ✅ **Không bị giới hạn 100 kết nối đồng thời** kể cả khi Worker gặp sự cố.
- 💡 *Cách giảm reads nếu vẫn muốn giữ Firestore Free:* Tăng `EDGE_TTL_SECONDS` từ `15s` → `30–45s` (giảm Edge reads còn ~15.000–22.000/giải), hoặc thêm 1 document `public_summary` gộp sẵn điểm (1 read thay vì 37 reads, nhưng lại đụng giới hạn 1 write/giây khi 36 Caddie ghi cùng lúc).

---

### 2.2. Phương án B: Chỉ dùng Firebase RTDB (+ Cloudflare Edge Cache)

Ước tính cho **cùng 1 giải 36 Flight + 200–500 khán giả, 5 tiếng**:

| Chỉ số | Công thức ước tính | Mức tiêu thụ | Trần gói Spark Free | Mức an toàn |
|---|---|---:|---:|---|
| **Kết nối đồng thời (Concurrent)** | 36 Caddie + 5 BTC = 41 WebSocket. **200–1.000 khán giả đi qua Cloudflare Edge Cache `/api/leaderboard` (HTTP)** → **0 kết nối RTDB**. | **~41 kết nối** | **100 kết nối** | ✅ An toàn (dư ~59%) |
| **Băng thông từ Edge Worker** | `1.200 lần × ~45 KB JSON toàn giải` | **~54 MB** | 10.000 MB / tháng | ✅ Rất dư |
| **Băng thông cho 36 Caddie** | Tải đầu (~1.6 MB) + đồng bộ 648 lượt ghi (hiện nghe cả giải ~45 MB; nếu tối ưu Caddie chỉ nghe nhánh `flights/{id}` thì còn **< 5 MB**) | **~5 – 48 MB** | 10.000 MB / tháng | ✅ Rất dư (~100 giải/tháng) |
| **Lượt đọc / ghi (Reads / Writes)** | Không tính theo lượt | Không giới hạn | Không giới hạn | ✅ Không bao giờ bị khóa reads |
| **Độ trễ xác thực PIN & ghi điểm** | Kênh WebSocket thường trực, ghi trực tiếp 1 node | **~100–300 ms** | — | ✅ Nhanh hơn Firestore |

**Rủi ro cần kiểm soát nếu chọn RTDB duy nhất:**
1. **Nguy cơ khán giả fallback trực tiếp vào WebSocket RTDB** (nếu truy cập ngoài Cloudflare Pages hoặc Worker lỗi) → có thể vượt trần 100 kết nối đồng thời.
   - *Giải pháp rất đơn giản:* Khi màn hình **Khán giả** không dùng được `/api/leaderboard`, cho fallback gọi **RTDB REST API** (`fetch("${databaseURL}/.../.json")`) mỗi 15–20 giây thay vì mở WebSocket `.on("value")` → **0 chiếm kết nối đồng thời**.
2. **`database.rules.json` cần bổ sung 1 dòng kiểm tra auto-lock theo `now`** (RTDB Rules hỗ trợ sẵn biến giờ máy chủ `now` tính bằng ms) để độ chặt ngang `firestore.rules`.
3. **Tối ưu nhỏ khi Caddie vào màn hình nhập điểm:** chỉ đăng ký lắng nghe đúng nhánh `tournaments/{slug}/flights/{flightId}` (hoặc `matches/{matchId}`) thay vì nghe cả giải, giảm 90% băng thông RTDB.

---

### 2.3. Phương án C: Bật gói trả phí Firebase Blaze (Pay-as-you-go) + Chọn Firestore

Nếu bạn sẵn sàng gắn thẻ thanh toán bật **Blaze** (vẫn giữ nguyên miễn phí 50.000 reads + 20.000 writes/ngày đầu tiên, chỉ tính tiền phần vượt):
- Vượt thêm 50.000 reads (tổng 100.000 reads/ngày): **\$0.03 ≈ 750 VNĐ / giải**.
- Vượt thêm 200.000 reads (chạy cả 3 giải song song trong ngày): **\$0.12 ≈ 3.000 VNĐ / ngày**.
- Có thể đặt **Budget Alert \$1/tháng** trong Google Cloud Console. Khi không còn nỗi lo 50.000 reads, **Firestore** lại thắng về query linh hoạt, Rules mạnh, không có trần 100 kết nối và cấu trúc Sharded v2 hiện tại đã viết cực kỳ chuẩn cho Firestore.

---

## 3. Bảng tổng hợp so sánh

| Tiêu chí | Chỉ Firestore (Spark Free) | Chỉ RTDB (Spark Free) | Chỉ Firestore (Blaze ~\$0.05/giải) | Giữ song song 2 DB (Hiện tại) |
|---|---|---|---|---|
| **Nguy cơ sập giữa giải 36 Caddie + 300 khách** | 🔴 Cao (sát trần 50k reads) | 🟢 Thấp (~41/100 conn khi có Edge Cache) | 🟢 Rất thấp | 🟡 Trung bình (tùy chọn đúng DB) |
| **Chi phí hàng tháng** | 0đ | 0đ | ~0đ – 5.000đ/tháng | 0đ |
| **Tốc độ nhập PIN & lưu điểm** | Khá (~300–600ms) | Nhanh nhất (~100–300ms) | Khá (~300–600ms) | Khá |
| **Dung lượng bundle JS** | Giảm ~41 kB gzip | Giảm ~56 kB gzip | Giảm ~41 kB gzip | Nặng nhất (mang cả 2 SDK) |
| **Độ phức tạp code & Rules** | Thấp (1 bộ) | Thấp (1 bộ) | Thấp (1 bộ) | Cao (gấp đôi) |
| **Mở rộng > 80 Caddie cùng lúc** | Tốt (nếu tăng TTL/Blaze) | ⚠️ Gần trần 100 conn | Tốt nhất | Tốt |

---

## 4. Đề xuất & Lộ trình chuyển đổi (khi bạn chốt lựa chọn)

### Khuyến nghị theo tình huống của bạn:
- **Nếu ưu tiên tuyệt đối 100% miễn phí (Spark Free, không gắn thẻ) và quy mô giải ≤ 60 Caddie:**
  → **Khuyên chọn RTDB làm engine duy nhất** + giữ Cloudflare Pages Edge Cache (`/api/leaderboard`).
- **Nếu giải tương lai có thể lên 70–100+ Caddie cùng lúc (ví dụ giải 2 sân shotgun 2 ca) và bạn chấp nhận bật Blaze (~vài nghìn đồng/giải):**
  → **Khuyên chọn Firestore làm engine duy nhất**.
- **Trong giai đoạn test nội bộ hiện tại:** Có thể giữ nguyên song song 2 DB đến hết giải test thực tế đầu tiên để đo trực tiếp số reads Firestore và số concurrent connections RTDB trong Firebase Console rồi mới chốt gỡ 1 bên.

### Kế hoạch chuyển đổi an toàn 4 bước (tham khảo khi đã quyết định):
1. **Bước 1 — Đo đạc thực tế 1 giải test:** Chạy thử trên engine dự kiến chọn, chụp lại biểu đồ `Reads/Writes` (Firestore) và `Peak Connections / Downloads` (RTDB) trong Firebase Console.
2. **Bước 2 — Hoàn thiện điểm khuyết của engine được chọn:**
   - *Nếu chọn RTDB:* Thêm fallback REST polling `.json` cho khán giả (0 WebSocket), bổ sung check `now <= finishedAt + delay` vào `database.rules.json`, cho Caddie chỉ nghe nhánh `flights/{id}`.
   - *Nếu chọn Firestore:* Bật Blaze (hoặc tăng `EDGE_TTL_SECONDS` lên 30–45s nếu giữ Spark Free).
3. **Bước 3 — Đồng bộ & đóng băng dữ liệu giải cũ:** Export backup JSON toàn bộ giải còn dùng sang engine đích, kiểm tra mở được 100%.
4. **Bước 4 — Gỡ bỏ engine còn lại:** Xóa nhánh code tương ứng trong `js/services/data/*`, `firebase-adapter.js`, `public/_worker.js`, `vite.config.js` và bộ rules dư → giảm ~41–56 kB gzip bundle và ~1.200 dòng code bảo trì.
