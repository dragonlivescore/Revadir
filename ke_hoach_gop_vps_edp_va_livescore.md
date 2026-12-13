# KẾ HOẠCH TRIỂN KHAI & HẠ TẦNG ĐÃ CHỐT (VN VPS + CLOUDFLARE TUNNEL)

**Ngày chốt phương án:** 13/12/2026 (đã rà soát & bổ sung lưu ý vận hành thực tế khi gộp 2 dự án)  
**Repositories:**
- **EDP Caddie:** `https://github.com/dragonlivescore/EDP-Caddie`
- **Revadir (Golf Livescore):** `https://github.com/dragonlivescore/Revadir` (`golf-livescore-framework`)

**Trạng thái:** 🟡 EDP Caddie đang test & hoàn thiện trên `http://localhost:3000` (Sandbox Mode); Golf Livescore đã chạy thử PocketBase v0.40.6 trên VPS tạm (`161.248.147.4`) — Chuẩn bị gộp chung lên VPS FPT HCM khi lên Production.

---

## 1. Chiến lược Giai đoạn Hiện tại (Test & Hoàn thiện)
- **Môi trường phát triển / kiểm thử EDP Caddie:** Tiếp tục chạy trực tiếp trên máy cá nhân tại `http://localhost:3000` bằng **Sandbox Mode** (`start-edp.bat`, dữ liệu lưu ở `.edp-sandbox-data/store.json` có auto-backup xoay vòng).
- **Test từ xa trên điện thoại (nếu cần trước khi thuê VPS):** Dùng tạm `cloudflared tunnel --url http://localhost:3000` để cấp link HTTPS cho Tổ trưởng / CD Master bấm thử PWA ngoài sân mà chưa cần thuê server.
- **Giai đoạn test:** Không dùng chung VPS Livescore cũ (`1 Core / 2 GB RAM / 20 GB SSD`). Khi lên Production sẽ **nâng cấp lên VPS mới (3 vCPU / 4 GB RAM / 30 GB NVMe tại FPT HCM)** để gộp chung cả 2 dự án an toàn (xem Mục 5).

---

## 2. Kiến trúc Triển khai Chính thức Đã Chốt (Hướng 1)

> **Mục tiêu:** Đảm bảo dữ liệu cá nhân (PII) của ~200 nhân viên Caddie được lưu trữ **100% tại Việt Nam**, tối ưu chi phí (nhẹ đến mức chạy được cả trên VPS 1 GB RAM riêng và cực kỳ dư tải trên VPS 4 GB RAM gộp chung), bảo mật và hỗ trợ PWA trên điện thoại.

### Sơ đồ tổng thể (EDP Caddie)
```text
Người dùng (Mobile PWA / Desktop)
        │
        ▼ (HTTPS — Không cache API/HTML động, chỉ cache /_next/static/*)
Cloudflare Edge & Zero Trust / Tunnel
        │
        ▼ (cloudflared — Ẩn IP thật, đóng hoàn toàn port 80/443)
VPS Việt Nam (Bare-metal, không Docker)
  ├── Next.js 15 (output: "standalone" -> node server.js, ~250–380 MB RAM)
  └── PostgreSQL thuần (bind 127.0.0.1:5432, ~100–200 MB RAM)
```

### Lý do chọn PostgreSQL thuần thay cho Supabase Docker
- **Supabase Docker** kéo theo nhiều dịch vụ phụ (Kong, GoTrue, PostgREST, Studio, Realtime...) tiêu tốn ~1.5–2.5 GB RAM, quá nặng và thừa cho quy mô nội bộ.
- **PostgreSQL thuần (`pg`) + Session Auth trong Next.js:**
  - Tổng RAM vận hành riêng EDP Caddie (Next.js + Postgres) chỉ khoảng **350–600 MB RAM** lúc bình thường.
  - Tái sử dụng được gần như nguyên vẹn **9 file SQL schema** hiện có trong `supabase/migrations/` (`0001` → `0009`).
  - Hệ thống đã tách sẵn tầng `interface` + `provider` cho 5 module (`data`, `assessments`, `idp`, `talent`, `notifications`), nên chỉ cần bổ sung nhánh `PostgresRepository` mà không ảnh hưởng giao diện hay luồng nghiệp vụ.

---

## 3. Quy chuẩn Tối ưu trên VPS Việt Nam (Bare-metal)

1. **Không chạy `next build` hoặc `vite build` trực tiếp trên VPS:**
   - Bật `output: "standalone"` trong `next.config.ts`.
   - Build sẵn trên máy cá nhân hoặc GitHub Actions CI, sau đó chỉ copy gói `standalone` (EDP Caddie) lên VPS để chạy `node server.js`.
2. **Tạo Swap 2 GB trên NVMe của VPS:**
   - Phòng trường hợp RAM tăng đột biến khi xuất Excel/PDF hoặc nhiều người truy cập đồng thời.
3. **Cài trực tiếp trên Linux (Bare-metal, không dùng Docker daemon):**
   - Cài thẳng `postgresql`, `nodejs`, `pocketbase`, `cloudflared`, `sqlite3`, `ufw`, `fail2ban` — quản lý bằng `systemd` để tiết kiệm RAM và dễ cô lập tài nguyên.
4. **Tune PostgreSQL phù hợp dung lượng RAM VPS:**
   - *Nếu chạy VPS riêng 1 GB RAM:* `shared_buffers = 128MB`, `work_mem = 2MB`, `max_connections = 20`.
   - *Trên VPS gộp 4 GB RAM (đã chốt):*
     ```ini
     shared_buffers = 256MB
     effective_cache_size = 1GB
     work_mem = 4MB
     maintenance_work_mem = 64MB
     max_connections = 30
     ```
5. **Cấu hình Cloudflare an toàn cho dữ liệu nội bộ:**
   - **Tắt cache (Bypass Cache)** đối với toàn bộ HTML động và `/api/*` trên subdomain EDP Caddie (tránh lẫn session/dữ liệu giữa các vai trò) và trên `api.dragonlivescore.com`.
   - Chỉ cache tài nguyên tĩnh (`/_next/static/*`, ảnh, icon).
   - Có thể bật thêm **Cloudflare Access** nếu muốn giới hạn lớp đăng nhập ngoài trước khi vào `/login` của EDP Caddie.

---

## 4. Checklist Việc Cần Làm Khi Chuyển Sang Giai đoạn Go-Live

### Phần EDP Caddie
- [ ] Hoàn thiện & nghiệm thu toàn bộ nghiệp vụ nội bộ trên `http://localhost:3000` (Sandbox Mode).
- [ ] Viết nhánh `PostgresRepository` (dùng `pg`) cho 5 module repository và chuyển Auth sang đối chiếu trực tiếp bảng `users` trên PostgreSQL.
- [ ] Chuyển đổi 9 file `supabase/migrations/*.sql` thành bộ schema PostgreSQL thuần (lược bỏ phụ thuộc `auth.users` / Supabase-specific RLS, giữ nguyên bảng, index, ràng buộc và kiểm tra quyền qua RBAC tầng API/Session).
- [ ] Bật `output: "standalone"` trong `next.config.ts`.

### Phần Hạ tầng VPS gộp (FPT HCM — 3 vCPU · 4 GB RAM · 30 GB NVMe)
- [ ] Thuê/khởi tạo VPS Ubuntu 24.04 → đổi mật khẩu `root`, cài SSH key + tắt login mật khẩu + bật `fail2ban`.
- [ ] Tạo **Swap 2 GB** (`/swapfile`), bật **UFW chỉ mở cổng `22/tcp`** (đóng hẳn cổng `80/tcp` và `443/tcp` vì mọi traffic web đi qua Cloudflare Tunnel).
- [ ] Cài bare-metal: `postgresql`, `nodejs` (LTS), `sqlite3`, `cloudflared`, PocketBase **v0.40.6** (cố định đúng phiên bản khớp JS SDK `^0.29.0`). **Không cần cài Caddy.**
- [ ] Cấu hình giới hạn tài nguyên `systemd` (`MemoryMax`, `Nice`, `CPUQuota`, `LimitNOFILE=65535`) cho từng service (xem Mục 5.5) và giới hạn dung lượng log `journald` (`SystemMaxUse=200M`).
- [ ] Di chuyển dữ liệu PocketBase từ VPS cũ (`161.248.147.4`) sang VPS mới (xem Mục 5.8).
- [ ] Thiết lập **2 cơ chế backup tách biệt** (xem Mục 5.6):
  - **EDP Caddie:** `pg_dump` nén `.sql.gz` chạy lúc **2–3h sáng** hằng ngày (xoay vòng 14 bản + khuyến nghị đẩy ra R2/ngoài VPS).
  - **Livescore:** giữ script `sqlite3 .backup` chạy **mỗi 30 phút** (xoay vòng 7 ngày) + giữ **dự phòng ấm sang Firebase RTDB mỗi 5 phút** (`dgl_mirror.pb.js` + `/opt/pocketbase/.env`).
- [ ] Cấu hình Cloudflare Tunnel trỏ 2 subdomain riêng:
  - `api.dragonlivescore.com` → `http://127.0.0.1:8090` (**giữ nguyên frontend `dist/` Livescore trên Cloudflare Pages**).
  - `edp.dragonlivescore.com` (hoặc subdomain chọn) → `http://127.0.0.1:3000`.
- [ ] Kiểm thử sau Go-Live:
  - Cài đặt PWA EDP Caddie & kiểm tra đăng nhập/xuất báo cáo trên điện thoại ngoài sân.
  - Kiểm tra SSE realtime Livescore đi qua Cloudflare Tunnel (đặc biệt khi điện thoại nghỉ màn hình > 2 phút rồi chấm điểm lại xem SDK tự reconnect mượt không).
  - Kiểm tra **Trusted proxy** (`CF-Connecting-IP`) trong PocketBase `/_/` để rate-limit không chặn nhầm cả sân golf dùng chung 1 IP Wifi.

---

## 5. Cấu hình Dự án EDP Caddie & Kế hoạch Gộp chung 1 VPS với Revadir (Golf Livescore)

> Mục này tổng hợp đầy đủ thông số của **EDP Caddie** và phương án vận hành chung với **Revadir** (`github.com/dragonlivescore/Revadir`) trên cùng một VPS.

### 5.1. Cấu hình VPS gộp chung đã chốt
- **CPU:** Intel® Xeon® Gold-6148 @ 2.40GHz (**3 vCPU**)
- **RAM:** **4 GB** (gói 3 GB + nâng thêm 1 GB) + **Swap 2 GB** trên NVMe
- **Ổ cứng:** **30 GB SSD NVMe U.2**
- **Mạng & Bảo mật:** 100 Mbps, băng thông không giới hạn, 1 IPv4 riêng, Firewall Antiddos - Traffic
- **Datacenter:** **FPT - Hồ Chí Minh** (đảm bảo 100% dữ liệu lưu trữ tại Việt Nam, độ trễ thấp ~10–25ms)

### 5.2. Thông số kỹ thuật dự án EDP Caddie trên VPS
- **Runtime & Build:** Next.js 15 bật `output: "standalone"` → chạy trực tiếp `node server.js` (build sẵn từ máy cá nhân / GitHub Actions CI, **không chạy `next build` trên VPS**).
- **Database:** PostgreSQL thuần (`pg`, chỉ bind `127.0.0.1:5432`), tái sử dụng 9 file SQL schema trong `supabase/migrations/` (`0001` → `0009`).
- **Port nội bộ:** `:3000` (Next.js server).
- **Tài nguyên tiêu thụ ước tính:** ~**400–650 MB RAM** ở trạng thái bình thường (spike tối đa ~900 MB–1.2 GB khi xuất Excel/PDF), phục vụ ~200 nhân viên Caddie (Mobile PWA + Desktop).

### 5.3. Dự toán tài nguyên khi gộp chung 2 dự án
| Thành phần | Công nghệ & Nơi chạy | RAM ước tính | Port nội bộ | Ghi chú |
| :--- | :--- | :--- | :--- | :--- |
| **OS + Tunnel** | Ubuntu 24.04 + `cloudflared` | ~200–300 MB | — | Cài bare-metal, không Docker, không Caddy |
| **Revadir Frontend** | Vite `dist/` + `_worker.js` | **0 MB trên VPS** | — | **Giữ nguyên trên Cloudflare Pages** để tận dụng Edge Cache `/api/leaderboard` cho hàng trăm khán giả |
| **Revadir Backend** | PocketBase v0.40.6 (Go + SQLite) | ~50–150 MB | `127.0.0.1:8090` | Chỉ gánh ~30–40 Caddie/Admin SSE + 1 request Edge Cache/15s |
| **EDP Caddie** | Next.js 15 `standalone` + PostgreSQL | ~450–700 MB | `:3000` / `:5432` | Spike khi xuất Excel/PDF (giới hạn `MemoryMax` bằng `systemd`) |
| **Tổng vận hành** | **Cả 2 dự án chạy song song** | **~0.8 – 1.2 GB** | — | **Còn dư ~2.8 GB RAM** cho OS cache & spike (an toàn tuyệt đối) |

### 5.4. Sơ đồ vận hành chung trên 1 VPS (đã chuẩn hóa)
```text
Khán giả Livescore (hàng trăm người)
        │
        ▼ (0 kết nối vào VPS nhờ Edge Cache 15s)
Cloudflare Pages (dist/ + _worker.js /api/leaderboard)
        │ (chỉ 1 request / 15s khi hết cache)
        ▼
Internet ──▶ Cloudflare Edge (HTTPS + Anti-DDoS + Tunnel) ◀── Caddie/Admin Livescore & Nhân viên EDP
                │
                ▼ (cloudflared — Ẩn IP thật, UFW đóng hẳn port 80/443)
          VPS FPT HCM (3 vCPU · 4 GB RAM · 30 GB NVMe · Swap 2 GB)
            ├── systemd: revadir-pocketbase  (127.0.0.1:8090) ──▶ pb_data/ (SQLite) + pb_hooks/
            │            └── cron 5 phút: dự phòng ấm ──▶ Firebase RTDB (0 reads)
            ├── systemd: edp-caddie          (127.0.0.1:3000) ──▶ Next.js standalone (node server.js)
            └── systemd: postgresql          (127.0.0.1:5432) ──▶ DB EDP Caddie
```

### 5.5. Cô lập tài nguyên bằng `systemd` (Chống "chết chùm" khi đang có giải)
Vì 2 hệ thống dùng chung 1 VPS, bắt buộc cấu hình giới hạn tài nguyên ở tầng `systemd` để tác vụ xuất Excel/PDF nặng hoặc rò rỉ bộ nhớ bên EDP Caddie **không bao giờ kéo chết PocketBase Livescore** đang chạy giải ngoài sân:

1. **`revadir-pocketbase.service` (Ưu tiên cao nhất cho Livescore):**
   ```ini
   [Service]
   User=pocketbase
   Group=pocketbase
   WorkingDirectory=/opt/pocketbase
   Nice=-5
   LimitNOFILE=65535
   MemoryMax=1024M
   OOMScoreAdjust=-500
   Restart=always
   RestartSec=3s
   EnvironmentFile=-/opt/pocketbase/.env
   ExecStart=/opt/pocketbase/pocketbase serve --http=127.0.0.1:8090 --origins=https://dragonlivescore.pages.dev,https://dragonlivescore.com,https://www.dragonlivescore.com
   ```

2. **`edp-caddie.service` (Ưu tiên thấp hơn Livescore + chặn trần RAM):**
   ```ini
   [Service]
   User=edp
   Group=edp
   WorkingDirectory=/opt/edp-caddie
   Nice=10
   CPUQuota=150%
   MemoryMax=1500M
   MemoryHigh=1200M
   Environment=NODE_ENV=production
   Environment=PORT=3000
   Environment=HOSTNAME=127.0.0.1
   Environment=NODE_OPTIONS=--max-old-space-size=1024
   Restart=always
   RestartSec=5s
   ExecStart=/usr/bin/node /opt/edp-caddie/server.js
   ```

3. **PostgreSQL override (`systemctl edit postgresql`):**
   ```ini
   [Service]
   MemoryMax=900M
   Nice=5
   ```

> **Ý nghĩa:** Tổng trần RAM của `edp-caddie` (1.5 GB) + `postgresql` (0.9 GB) = 2.4 GB < 4 GB RAM thật → dù EDP Caddie có lỗi hoặc spike nặng nhất vẫn luôn còn ≥ 1.6 GB RAM trống cho hệ điều hành và PocketBase Livescore (`OOMScoreAdjust=-500`).

### 5.6. Chiến lược Backup & Dự phòng tách riêng 2 dự án (Quan trọng!)
Không dùng chung 1 lịch backup 2–3h sáng cho cả hai, và **tuyệt đối không dùng `cp pb_data/`** khi PocketBase đang chạy (dễ hỏng database do SQLite đang ở chế độ WAL):

| Dự án | Tần suất | Công cụ an toàn | Xoay vòng & Lưu ngoài VPS |
| :--- | :--- | :--- | :--- |
| **Golf Livescore (PocketBase)** | **Mỗi 5 phút** (dự phòng ấm) + **Mỗi 30 phút** (backup nguội) | `dgl_mirror.pb.js` chép sang Firebase RTDB + `sqlite3 /opt/pocketbase/pb_data/data.db ".backup ..."` nén `.tar.gz` | Giữ **7 ngày** cục bộ (`/opt/backups/pb_snapshot_*.tar.gz`) + bật Auto-backup S3 (Cloudflare R2) trong PocketBase `/_/` |
| **EDP Caddie (PostgreSQL)** | **Hằng ngày lúc 02:30 sáng** (tránh giờ giải golf) | `pg_dump -Fc` hoặc `pg_dump \| gzip` ra `/opt/backups/edp_YYYYMMDD.sql.gz` | Giữ **14 bản** cục bộ + đẩy bản mã hóa/nén ra **Cloudflare R2** (dùng `rclone` hoặc AWS CLI S3) để không mất hồ sơ nhân sự nếu hỏng ổ VPS |

### 5.7. Lưu ý vận hành Cloudflare Tunnel, SSE & Ổ cứng 30 GB NVMe
1. **Cloudflare Tunnel (`cloudflared`) thay cho Caddy:**
   - Không cần cài Caddy trên VPS mới; UFW chỉ mở `22/tcp` (đóng `80/tcp`, `443/tcp`).
   - Trên Cloudflare Dashboard → **Zero Trust → Networks → Tunnels**, khai báo 2 Public Hostname:
     - `api.dragonlivescore.com` → `http://127.0.0.1:8090` (tắt `No Happy Eyeballs` mặc định; giữ `HTTP2` / mặc định của cloudflared).
     - `edp.dragonlivescore.com` → `http://127.0.0.1:3000`.
2. **Lưu ý SSE Realtime của PocketBase qua Cloudflare Tunnel:**
   - Cloudflare Proxy có giới hạn kết nối HTTP/SSE idle khoảng ~100 giây. PocketBase JS SDK (`^0.29.0`) có cơ chế tự reconnect khi luồng SSE ngắt, nhưng sau khi chuyển sang Tunnel cần **test thực tế trên điện thoại**: mở màn hình Caddie → để yên > 2 phút → chấm điểm từ máy khác xem có cập nhật lại ngay không.
   - Bắt buộc bật **Trusted proxy = `CF-Connecting-IP`** trong PocketBase `/_/ → Settings → Application` vì toàn bộ request qua Tunnel đều đi từ `127.0.0.1` — nếu không bật, rate-limit sẽ tính chung 1 IP cho toàn bộ Caddie và chặn nhầm cả sân!
3. **Giữ ổ cứng 30 GB NVMe luôn thoáng (tránh đầy log làm đứng DB):**
   - Giới hạn log `systemd` trong `/etc/systemd/journald.conf`:
     ```ini
     SystemMaxUse=200M
     MaxRetentionSec=14day
     ```
     Rồi chạy `systemctl restart systemd-journald`.
   - Thêm cấu hình `logrotate` cho `/opt/pocketbase/pb.log` (xoay vòng hằng tuần, giữ 4 bản, nén `.gz`, `copytruncate`).
   - Đặt quy tắc: **không bao giờ reboot hoặc bảo trì VPS trong ngày đang diễn ra giải golf**; mọi cập nhật OS / deploy EDP Caddie thực hiện vào buổi tối sau khi giải kết thúc.

### 5.8. Quy trình chuyển PocketBase từ VPS cũ (`161.248.147.4`) sang VPS FPT HCM mới (Downtime < 2 phút)
Thực hiện vào buổi tối khi không có giải đấu:
1. Cài đặt xong PocketBase **v0.40.6** và `cloudflared` trên VPS FPT HCM mới (chưa start `pocketbase`).
2. Trên VPS cũ (`161.248.147.4`): dừng `pocketbase` để SQLite flush sạch file WAL:
   ```bash
   systemctl stop pocketbase
   tar -czf /tmp/pb_migrate.tar.gz -C /opt/pocketbase pb_data pb_hooks pb_migrations .env
   ```
3. Chuyển `/tmp/pb_migrate.tar.gz` sang VPS mới, giải nén vào `/opt/pocketbase/`, phân quyền `chown -R pocketbase:pocketbase /opt/pocketbase`, `chmod 600 /opt/pocketbase/.env`, rồi `systemctl start pocketbase`.
4. Kiểm tra `curl -s http://127.0.0.1:8090/api/health` và `curl -s http://127.0.0.1:8090/api/dgl/portal-index` trả về đúng dữ liệu cũ.
5. Trên Cloudflare DNS: xóa bản ghi `A` của `api.dragonlivescore.com` (đang trỏ `161.248.147.4`) và kích hoạt Public Hostname `api.dragonlivescore.com` trên **Cloudflare Tunnel** của VPS mới.
6. Kiểm tra lại `https://api.dragonlivescore.com/api/health` và trang `/_/` → giữ VPS cũ thêm 3–5 ngày dự phòng trước khi hủy.
