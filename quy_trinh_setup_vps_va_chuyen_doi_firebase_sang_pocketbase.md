# Quy trình Setup VPS & Chuyển đổi Firebase → PocketBase (v2 – đã khớp với code hiện tại)

> **Phiên bản:** v2 (11/12/2026) — đã đối chiếu với cấu trúc `sharded_v2`, `database.rules.json`, `public/_worker.js` (Edge Cache), `offline-queue.js` và bảng `Alt+D` của dự án.
>
> **Ký hiệu phân công:**
> - 🧑 **TỰ TAY LÀM** — cần quyền truy cập/tài khoản của bạn (VPS, Cloudflare, Firebase Console, điện thoại thật…).
> - 🤖 **ANTIGRAVITY LÀM** — viết/sửa code trong repo, viết file cấu hình, chạy test & build.
> - 🤝 **PHỐI HỢP** — Antigravity soạn sẵn, bạn chỉ copy/dán hoặc bấm nút.

---

## 0. Tóm tắt phân công (đọc trước)

| Hạng mục | Ai làm | Ghi chú |
|---|---|---|
| DNS Cloudflare, đổi mật khẩu root | 🧑 | ✅ Đã xong |
| SSH key, tắt login mật khẩu, fail2ban | 🧑 | Antigravity soạn lệnh sẵn ở mục 2.2 |
| Cài PocketBase + Caddy + systemd trên VPS | 🤝 | Lệnh có sẵn ở mục 2.3, bạn dán vào SSH |
| Tạo superuser, cấu hình Trusted proxy, Backups/R2 | 🧑 | Thao tác trong trang `/_/` |
| Tạo collections (schema) | 🤖 → 🧑 | Antigravity viết file migration `pb_migrations/*.js`, bạn upload lên VPS (tự tạo bảng khi restart) |
| Viết `pb_hooks` (ghi điểm, PIN login, khóa điểm, chép sang RTDB) | 🤖 | Bạn upload thư mục lên VPS |
| Adapter/Sync/Mutations PocketBase trong `js/services/` | 🤖 | |
| Sửa `_worker.js`, `_headers`, `sw.js`, `firebase-config.js`, bảng `Alt+D` | 🤖 | |
| Unit test + `npm run build` | 🤖 | |
| Tạo bucket R2, lấy Access Key | 🧑 | |
| Lấy Database Secret RTDB cho job chép dự phòng | 🧑 | Firebase Console |
| Deploy `dist/` lên Cloudflare Pages | 🧑 | (hoặc 🤖 nếu bạn cài `wrangler` + đăng nhập) |
| Test thật trên điện thoại caddie, test mất mạng, test restore | 🧑 | Antigravity viết checklist + script k6 |

> [!NOTE]
> Antigravity **có thể** chạy lệnh trên VPS qua `ssh` nếu bạn cài SSH key trên máy Windows này và cho phép. Tuy nhiên khuyên bạn **tự dán lệnh** ở các bước hệ thống (mục 2) để chủ động kiểm soát server.

---

## 1. Kiến trúc tổng quan (đã điều chỉnh)

```mermaid
flowchart LR
  V["Khán giả / TV<br/>(hàng trăm người)"] -->|HTTP poll| W["Cloudflare _worker.js<br/>/api/leaderboard (Edge Cache)"]
  W -->|1 request mỗi chu kỳ cache| PB["PocketBase trên VPS<br/>api.dragonlivescore.com"]
  C["Caddie + Admin<br/>(~30–40 máy)"] -->|SSE realtime + ghi điểm| PB
  PB -->|cron 5–10 phút, chỉ GHI| R["Firebase RTDB<br/>(dự phòng ấm)"]
  PB -->|auto backup SQLite| S3["Cloudflare R2<br/>(dự phòng nguội)"]
```

* **Frontend:** giữ nguyên trên **Cloudflare Pages** (`dist/`).
* **Primary:** **PocketBase** trên VPS Ubuntu 24.04 (`1 vCPU – 2GB RAM – 20GB NVMe`, IP `161.248.147.4`), sau **Caddy** tại `https://api.dragonlivescore.com`.
* **Khán giả KHÔNG kết nối thẳng VPS:** tiếp tục dùng Edge Cache `/api/leaderboard` như hiện tại (thêm nhánh `engine=pocketbase`). VPS chỉ phục vụ ~30–40 kết nối realtime của caddie/admin → rất nhẹ cho 1 vCPU.
* **Dự phòng 2 lớp:**
  1. **Ấm (mới):** job trong `pb_hooks` chép điểm sang RTDB theo đúng cấu trúc `sharded_v2` mỗi 5–10 phút (chỉ tốn lượt **ghi**, không tốn lượt đọc). VPS sập → đổi engine về `rtdb` là chạy tiếp ngay.
  2. **Nguội:** PocketBase auto-backup SQLite lên R2 (để dựng lại VPS khi cần).
* **Firestore:** vẫn giữ làm phương án thứ 3 như hiện tại (`?db=firestore`).
* **Triển khai theo bậc:** PocketBase vào như **engine thứ 3, tùy chọn** (`?db=pocketbase`), chạy thử 1–2 giải nội bộ, rồi mới đặt làm mặc định. Trong thời gian thử, `DEFAULT_PRIMARY_ENGINE` vẫn là `"rtdb"`.
* **Bảo mật PIN (Giai đoạn 5):** vẫn hoãn như quyết định trước; chỉ giữ cơ chế băm PIN hiện có.

---

## 2. Phần 1 — DNS & Hạ tầng VPS

### 2.1. DNS trên Cloudflare — 🧑 (✅ đã làm, cần kiểm lại 1 điểm)

1. Bản ghi `A` · Name `api` · IPv4 `161.248.147.4`.
2. **Lần đầu để DNS only (đám mây xám)** cho tới khi Caddy cấp chứng chỉ xong (mục 2.4). Nếu đang bật cam → tạm chuyển xám.
3. Sau khi `https://api.dragonlivescore.com/api/health` trả về 200:
   * Bật **Proxied (cam)** nếu muốn ẩn IP VPS.
   * **SSL/TLS → Overview → Full (strict)**.
   * Bắt buộc làm thêm mục 2.5 (Trusted proxy).

### 2.2. Bảo mật SSH — 🧑 (Antigravity đã soạn lệnh)

Trên **máy Windows** (PowerShell):
```powershell
ssh-keygen -t ed25519 -C "dragon-vps"
type $env:USERPROFILE\.ssh\id_ed25519.pub | ssh root@161.248.147.4 "mkdir -p ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"
```
Thử `ssh root@161.248.147.4` — **không còn hỏi mật khẩu** thì mới làm tiếp trên VPS:
```bash
sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin prohibit-password/' /etc/ssh/sshd_config
systemctl restart ssh
apt install -y fail2ban && systemctl enable --now fail2ban
```

> [!CAUTION]
> Giữ nguyên cửa sổ SSH cũ đang mở, mở thêm cửa sổ mới để thử đăng nhập bằng key. Chỉ đóng cửa sổ cũ khi chắc chắn vào được — tránh tự khóa mình ngoài server.

### 2.3. Cài môi trường VPS — 🤝 (dán nguyên khối vào SSH)

```bash
# 1. Cập nhật & công cụ
apt update && apt upgrade -y
apt install -y unzip curl wget ufw sqlite3 debian-keyring debian-archive-keyring apt-transport-https gnupg

# 2. Swap 2GB chống tràn RAM
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab

# 3. Tường lửa
ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw --force enable

# 4. User riêng cho PocketBase (không chạy bằng root)
id pocketbase >/dev/null 2>&1 || useradd --system --home /opt/pocketbase --shell /usr/sbin/nologin pocketbase
mkdir -p /opt/pocketbase && cd /opt/pocketbase

# 5. Cài PocketBase — CỐ ĐỊNH PHIÊN BẢN v0.40.6 (khớp JS SDK ^0.29.0)
PB_VERSION="0.40.6"
wget "https://github.com/pocketbase/pocketbase/releases/download/v${PB_VERSION}/pocketbase_${PB_VERSION}_linux_amd64.zip"
unzip -o "pocketbase_${PB_VERSION}_linux_amd64.zip" pocketbase && rm "pocketbase_${PB_VERSION}_linux_amd64.zip"
chmod +x pocketbase
mkdir -p pb_data pb_hooks pb_migrations
chown -R pocketbase:pocketbase /opt/pocketbase

# 6. systemd
cat > /etc/systemd/system/pocketbase.service << 'EOF'
[Unit]
Description=PocketBase - Dragon Livescore
After=network.target

[Service]
Type=simple
User=pocketbase
Group=pocketbase
WorkingDirectory=/opt/pocketbase
LimitNOFILE=65535
Restart=always
RestartSec=5s
EnvironmentFile=-/opt/pocketbase/.env
StandardOutput=append:/opt/pocketbase/pb.log
StandardError=append:/opt/pocketbase/pb.log
ExecStart=/opt/pocketbase/pocketbase serve --http=127.0.0.1:8090 --origins=https://dragonlivescore.pages.dev,https://dragonlivescore.com,https://www.dragonlivescore.com

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload && systemctl enable pocketbase

# 7. Tạo superuser bằng CLI TRƯỚC khi mở domain (thay email/mật khẩu mạnh)
sudo -u pocketbase /opt/pocketbase/pocketbase superuser create admin@dragonlivescore.com 'MAT_KHAU_THAT_MANH' --dir=/opt/pocketbase/pb_data
systemctl start pocketbase

# 8. Caddy
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list
apt update && apt install -y caddy

cat > /etc/caddy/Caddyfile << 'EOF'
api.dragonlivescore.com {
    encode gzip zstd
    request_body {
        max_size 10MB
    }
    reverse_proxy 127.0.0.1:8090
}
EOF
systemctl restart caddy
```

> [!IMPORTANT]
> **Phiên bản đã chốt:** **PocketBase Server `v0.40.6`** + **PocketBase JS SDK `^0.29.0`** (đã cài sẵn trong `package.json`). Toàn bộ `pocketbase/pb_migrations/`, `pocketbase/pb_hooks/` và `js/services/pocketbase-adapter.js` đã được viết và kiểm thử trực tiếp với đúng bản `v0.40.6`. Không tự nâng cấp giữa mùa giải.

> [!NOTE]
> Danh sách `--origins` phải chứa mọi domain chạy frontend (pages.dev + domain riêng nếu có). Thiếu domain nào thì trình duyệt ở domain đó sẽ bị lỗi CORS.

### 2.4. Kiểm tra — 🧑

```bash
systemctl status pocketbase --no-pager
systemctl status caddy --no-pager
curl -I https://api.dragonlivescore.com/api/health   # kỳ vọng HTTP/2 200
tail -n 50 /opt/pocketbase/pb.log
```
Sau đó đăng nhập `https://api.dragonlivescore.com/_/` bằng superuser đã tạo ở bước 7. Lúc này mới quay lại mục 2.1 bước 3 (bật cam nếu muốn).

### 2.5. Cấu hình trong trang Admin PocketBase — 🧑

* **Settings → Application:**
  * *Application URL:* `https://api.dragonlivescore.com`
  * *User IP proxy headers / Trusted proxy:* thêm `CF-Connecting-IP` (bắt buộc nếu bật cam; nếu không, mọi người đều mang IP Cloudflare → rate-limit chặn nhầm cả sân).
* **Settings → Rate limits:** bật; nới rộng cho route ghi điểm `/api/dgl/*` (nhiều caddie có thể chung 1 IP wifi của sân).
* **Settings → Backups:** xem mục 5.1.

---

## 3. Phần 2 — Thiết kế Collections (khớp `sharded_v2`) — 🤖 viết migration, 🧑 upload

> **Nguyên tắc:** giữ **đúng hình dạng dữ liệu** như RTDB `dragon_livescore_tournament/tournaments/{slug}/...` để `migration.js`, sao lưu/khôi phục và chép dự phòng sang RTDB gần như **1:1**. **Không** tách điểm theo từng golfer (sẽ phá logic `playerStrokeMap` và việc gộp `flight_hole` của hàng đợi offline).

| Collection | Loại | Trường chính | Index | Quyền (API Rules) |
|---|---|---|---|---|
| `tournaments` | base | `slug` (text), `settings` (json), `meta` (json: tên giải, branding, logo, clubs, roster…), `schema` (text, `sharded_v2`) | UNIQUE(`slug`) | List: **chỉ superuser** · View: public · Create/Update/Delete: admin |
| `flights` | base | `tournament` (relation), `flight_id` (text), `scores` (json), `startHole` (number), `startHoleExplicit` (bool), `finishedAt` (number), `locked` (bool), `adminUnlockedOverride` (bool), `updatedAt` (number), `rev` (number) | UNIQUE(`tournament`,`flight_id`) | List/View: public · **Create/Update: null (chỉ qua hook)** |
| `matches` | base | như `flights` nhưng `match_id` và `holes` (json) | UNIQUE(`tournament`,`match_id`) | như `flights` |
| `pin_claims` | base | `tournament`, `pin_hash` (text 64), `role` (caddie/admin), `entityType`, `entityId` | UNIQUE(`tournament`,`pin_hash`) | **Tất cả null** — chỉ đọc qua hook PIN login |
| `private_pins` | base | `tournament`, `data` (json) | UNIQUE(`tournament`) | Chỉ admin |
| `caddies` | **auth** | `tournament`, `pin_hash`, `role`, `entityType`, `entityId` | INDEX(`tournament`,`pin_hash`) | Chỉ hook tạo/đọc |
| `admins` | **auth** | email/password (thay Firebase Auth Admin) | — | Chỉ superuser quản lý |
| `audit_logs` | base | `tournament`, `eventId`, `actorUid`, `role`, `entityId`, `clientTimestamp`, `payload` (json) | UNIQUE(`eventId`), INDEX(`tournament`,`clientTimestamp`) | Create: caddie/admin đã đăng nhập · List: admin |
| `tournament_backups` | base | `tournament`, `createdAt`, `snapshot` (json) | INDEX(`tournament`,`createdAt`) | Chỉ admin |
| `presence` | base | `tournament`, `sessionId`, `role`, `uid`, `lastSeen` | UNIQUE(`sessionId`) | Admin đọc; client tự ghi bản ghi của mình |

> [!WARNING]
> **Vì sao `flights`/`matches` cấm ghi trực tiếp?** PocketBase cập nhật **cả trường JSON một lần** → admin và caddie cùng sửa 1 flight sẽ ghi đè mất điểm của nhau (RTDB thì ghi riêng từng ô `scores/{hố}/{golfer}` nên không bị). Ngoài ra API Rules **không làm được** phép tính tự khóa `now ≤ finishedAt + autoLockDelaySeconds` như `database.rules.json`. Vì vậy mọi lệnh ghi điểm đi qua **hook có transaction** ở mục 4.

**Việc của 🧑:** sau khi Antigravity tạo thư mục `pocketbase/pb_migrations/` trong repo, copy lên VPS:
```powershell
scp -r .\pocketbase\pb_migrations\* root@161.248.147.4:/opt/pocketbase/pb_migrations/
scp -r .\pocketbase\pb_hooks\* root@161.248.147.4:/opt/pocketbase/pb_hooks/
ssh root@161.248.147.4 "chown -R pocketbase:pocketbase /opt/pocketbase && systemctl restart pocketbase"
```

---

## 4. Phần 3 — `pb_hooks` (logic phía server) — 🤖

Antigravity sẽ viết trong `pocketbase/pb_hooks/` (cú pháp JSVM theo đúng phiên bản đã chốt):

| File | Route / Job | Chức năng |
|---|---|---|
| `dgl_pin.pb.js` | `POST /api/dgl/pin-login` `{slug, pin}` | Tính `pinHash` **y hệt `pin.js`** (`sha256(PIN_HASH_NAMESPACE:slug:pin)`), tra `pin_claims`, tạo/lấy bản ghi `caddies`, trả **token** + `{role, entityType, entityId}`. Thay cho Firebase Anonymous Auth + `caddie_sessions`. |
| `dgl_scores.pb.js` | `POST /api/dgl/flight-hole` · `POST /api/dgl/match-hole` · `POST /api/dgl/start-hole` · `POST /api/dgl/lock` | Trong **1 transaction**: đọc bản ghi → kiểm tra quyền (caddie chỉ đúng `entityId` của mình; admin mọi entity) → kiểm tra `resultStatus` ≠ DRAFT/OFFICIAL/ARCHIVED, `scoringLocked`, `locked`, auto-lock theo **giờ server**, `adminUnlockedOverride` → **gộp** `playerStrokeMap` vào `scores` → tăng `rev`, ghi lại. Nhận `opId` để **chống ghi trùng** khi hàng đợi offline gửi lại. |
| `dgl_public.pb.js` | `GET /api/dgl/public/:slug` | Trả payload công khai đúng format `sharded_v2` (đã lọc PIN) cho `_worker.js`. |
| `dgl_mirror.pb.js` | `cronAdd` mỗi 5–10 phút | Chép các flight/match **đã thay đổi** (`rev` mới) sang RTDB qua REST `PATCH` tại `dragon_livescore_tournament/tournaments/{slug}`. Chỉ tốn lượt ghi RTDB. Đọc secret từ biến môi trường `RTDB_SECRET`. |

**Việc của 🧑 cho job chép dự phòng:**
1. Firebase Console → Project Settings → **Service accounts → Database secrets** → copy secret.
2. Trên VPS:
   ```bash
   cat > /opt/pocketbase/.env << 'EOF'
   RTDB_URL=https://dragon-livescore-default-rtdb.asia-southeast1.firebasedatabase.app
   RTDB_PATH=dragon_livescore_tournament
   RTDB_SECRET=DAN_SECRET_VAO_DAY
   EOF
   chmod 600 /opt/pocketbase/.env && chown pocketbase:pocketbase /opt/pocketbase/.env
   systemctl restart pocketbase
   ```

> [!CAUTION]
> Database secret có quyền ghi toàn bộ RTDB. Chỉ để trong `/opt/pocketbase/.env` trên VPS, **không** đưa vào repo hay `firebase-config.js`.

---

## 5. Phần 4 — Sửa mã nguồn frontend — 🤖

> **Nguyên tắc (đã nới):** không đụng logic tính điểm `js/engines/`. Phần lớn thay đổi ở `js/services/`; **được phép sửa nhẹ `js/ui/`** ở bảng `Alt+D` và bộ đếm kết nối. Giữ toàn bộ public methods trên `window.App`, giữ lazy-load `admin-ui`/`excel-service`, giữ Firestore & RTDB chuyển được bằng 1 click.

| # | File | Thay đổi |
|---|---|---|
| 1 | `package.json` | ✅ Đã cài `pocketbase@^0.29.0` |
| 2 | `public/firebase-config.js` | ✅ Đã thêm `window.APP_CONFIG = { defaultEngine: "rtdb", pocketbaseUrl: "https://api.dragonlivescore.com" }`. **Công tắc engine nằm ở đây** (file đã `no-cache`), **không** nằm trong `settings` trên PocketBase — VPS sập vẫn đổi được. |
| 3 | `js/services/pocketbase-adapter.js` (mới) | ✅ Đã viết & kiểm thử trực tiếp với PocketBase v0.40.6: singleton client (`autoCancellation(false)`, `authStore.record`), chuẩn hóa lỗi `ValidationError` → `ERROR_CODES`, `loginAdminWithPassword`, `loginWithPin`, `writeFlightHole`, `writeMatchHole`, `writeStartHole`, `writeEntityLock`, `syncTournamentAdmin`, `fetchPublicTournament`, `fetchPortalIndex`, `fetchServerStats`, narrow SSE (`subscribeSingleFlight`/`subscribeSingleMatch`). |
| 4 | `js/services/data/sync-pocketbase.js` (mới) | Caddie chỉ subscribe **đúng 1 bản ghi** flight/match + tournament settings (giống tối ưu RTDB hiện tại). Admin subscribe toàn giải. Khán giả **không** dùng SSE. Đẩy trạng thái kết nối vào `sync/connection.js`; SDK tự reconnect. |
| 5 | `js/services/data/sync/engine-switch.js`, `failover.js`, `constants.js` | Thêm nhánh `"pocketbase"`; đọc `APP_CONFIG.defaultEngine`; `?db=pocketbase` để thử riêng máy. |
| 6 | `mutations-common.js`, `mutations-stroke.js`, `mutations-match.js` | Nhánh `pocketbase` gọi các route `/api/dgl/*` (thay vì ghi trực tiếp collection). Giữ `_writeEntityPatchRemote` làm điểm rẽ nhánh duy nhất. |
| 7 | `offline-queue.js` | Gửi kèm `opId`; coi lỗi 4xx từ hook (`LOCKED`, `PERMISSION`) là bị từ chối → đưa vào danh sách rejected như hiện tại; lỗi mạng/5xx → giữ lại thử tiếp. |
| 8 | `auth.js`, `pin.js` | Admin đăng nhập collection `admins`; caddie gọi `/api/dgl/pin-login`. Giữ nguyên công thức băm PIN. |
| 9 | `portal-index.js`, `branding.js`, `audit.js`, `backup.js`, `migration.js` | Đọc/ghi qua PocketBase; thêm **"Chép giải RTDB → PocketBase"** và ngược lại trong `Alt+D`. |
| 10 | `public/_worker.js` | Nhánh `engine=pocketbase`: lấy `GET {PB}/api/dgl/public/{slug}`, giữ nguyên `sanitizePublicTournamentPayload` + cache key; nếu PB lỗi → tự rơi về RTDB. |
| 11 | `public/_headers` | Thêm `https://api.dragonlivescore.com` vào `connect-src`. |
| 12 | `public/sw.js` | Thêm host `api.dragonlivescore.com` vào danh sách **không cache**. |
| 13 | `js/ui/admin/tools-view.js`, `admin-templates.js` | Thêm lựa chọn PocketBase trong `Alt+D`; bộ đếm kết nối hiển thị theo engine (`X SSE` cho PocketBase, `X/100 RTDB` cho RTDB). |
| 14 | `tests/` | Thêm `pocketbase-engine.test.js` (mock SDK): ghi hố, gộp điểm, từ chối khi khóa, `opId` trùng, failover về RTDB. Chạy lại toàn bộ bộ test hiện có. |
| 15 | `pocketbase/` (mới, ngoài `dist/`) | `pb_migrations/`, `pb_hooks/`, `scripts/k6-leaderboard.js`, `README.md` hướng dẫn upload. |

**Thứ tự giao việc cho Antigravity (mỗi bước build + test xanh mới qua bước sau):**
1. Bước A: migrations + hooks (mục 3, 4) → bạn upload & restart VPS.
2. Bước B: adapter + sync + mutations + auth/pin (mục 5, #1–#9), engine chỉ bật qua `?db=pocketbase`.
3. Bước C: worker + headers + sw + UI `Alt+D` (#10–#13).
4. Bước D: test + script k6 + công cụ chép dữ liệu 2 chiều (#14–#15).
5. Bước E (sau khi chạy thử ổn): đổi `APP_CONFIG.defaultEngine = "pocketbase"`.

---

## 6. Phần 5 — Dự phòng & Ứng cứu sự cố

### 6.1. Auto-backup SQLite lên R2 — 🧑
1. Cloudflare → **R2** → tạo bucket `dragon-pb-backups` → **Manage API tokens** → tạo token *Object Read & Write* cho bucket này → lưu Access Key ID, Secret, Endpoint (`https://<accountid>.r2.cloudflarestorage.com`).
2. PocketBase `/_/` → **Settings → Backups**:
   * Enable auto backups, cron ngày giải `*/30 * * * *` (ngày thường `0 2 * * *`), giữ `20` bản.
   * Bật **S3 storage**: điền endpoint R2, bucket, region `auto`, key; bật *Force path-style*.
   * Bấm **Test connection** và chạy thử 1 bản backup.

### 6.2. Backup cục bộ bổ sung (tùy chọn) — 🤝
```bash
mkdir -p /opt/backups
cat > /opt/backups/backup-pb.sh << 'EOF'
#!/bin/bash
TS=$(date +"%Y%m%d_%H%M%S")
sqlite3 /opt/pocketbase/pb_data/data.db ".backup '/opt/backups/data_${TS}.db'"
find /opt/backups -name "data_*.db" -mtime +7 -delete
EOF
chmod +x /opt/backups/backup-pb.sh
(crontab -l 2>/dev/null; echo "*/30 * * * * /opt/backups/backup-pb.sh") | crontab -
```

### 6.3. Kịch bản ứng cứu giữa giải

| Tình huống | Hành động | Ai |
|---|---|---|
| VPS chập chờn < 5 phút | Không làm gì: `offline-queue.js` giữ điểm trên máy caddie, tự gửi lại; khán giả vẫn thấy bảng cache. | — |
| VPS sập lâu | 1) Mở `public/firebase-config.js` → `defaultEngine: "rtdb"` → deploy (~1–2 phút). 2) Dữ liệu RTDB đã có sẵn từ job chép dự phòng (trễ tối đa 5–10 phút). 3) Caddie bấm "Lưu" lại các hố gần nhất nếu thiếu; hàng đợi offline cũng tự đẩy sang RTDB. | 🧑 (Antigravity có thể sửa file + build nếu đang mở) |
| Mất dữ liệu VPS | Dựng VPS mới theo mục 2 → restore backup từ R2 trong `/_/ → Backups`. | 🧑 |
| Người xem tăng đột biến | Không ảnh hưởng VPS (đi qua Edge Cache). | — |

---

## 7. Phần 6 — Kiểm thử trước khi chạy giải thật

| Kiểm thử | Ai | Tiêu chí đạt |
|---|---|---|
| Unit test toàn bộ `tests/` + `npm run build` 0 warning | 🤖 | Tất cả xanh |
| Realtime: 1 caddie + 1 leaderboard admin + 1 TV Mode | 🧑 | Admin thấy điểm < 1s; TV/khán giả trễ ≤ chu kỳ Edge Cache |
| Ghi đồng thời: admin và caddie sửa cùng flight khác hố | 🧑 | Không mất điểm của ai |
| Khóa điểm: xong flight chờ quá `autoLockDelaySeconds` rồi sửa | 🧑 | Bị từ chối, có thông báo |
| Mất mạng: tắt 4G, nhập 3 hố, bật lại | 🧑 | Đủ 3 hố trên PocketBase, không trùng |
| Tải: script k6 do 🤖 viết — 300 người xem qua `/api/leaderboard` + 40 caddie ghi liên tục 15 phút | 🤝 | CPU VPS không chạm 100% kéo dài, RAM không dùng swap nhiều |
| Failover: tắt `pocketbase` (`systemctl stop pocketbase`) giữa chừng → đổi về RTDB | 🧑 | Bảng điểm RTDB đầy đủ tới lần chép gần nhất |
| Restore: tải 1 backup từ R2 → khôi phục trên môi trường test | 🧑 | Mở được, dữ liệu đúng |

---

## 8. Checklist ngắn cho bạn (🧑)

- [x] Bản ghi DNS `api` trên Cloudflare
- [x] Đổi mật khẩu root
- [x] Chuyển `api` về **DNS only** tới khi có chứng chỉ
- [x] Chốt phiên bản PocketBase (`v0.40.6` + JS SDK `^0.29.0`)
- [ ] SSH key + tắt login mật khẩu + fail2ban (mục 2.2)
- [ ] Dán khối lệnh mục 2.3, tạo superuser, kiểm tra mục 2.4
- [ ] Trusted proxy `CF-Connecting-IP`, Rate limits (mục 2.5)
- [ ] Upload `pocketbase/pb_migrations/` & `pocketbase/pb_hooks/` lên VPS (Bước A ✅ đã code xong & pass E2E)
- [x] Lấy RTDB Database secret → tạo `/opt/pocketbase/.env` (mục 4) — đã kích hoạt cron `dgl_mirror_rtdb` mỗi 5 phút
- [ ] Tạo bucket R2 + bật Backups (mục 6.1)
- [x] Giao Antigravity làm Bước B → C → D (đã nối toàn bộ frontend, `_worker.js`, `_headers`, `sw.js`, bảng `Alt+D`, và viết sẵn `pocketbase/scripts/k6-load-test.js`)
- [ ] Deploy `dist/`, chạy kiểm thử mục 7
- [ ] Chạy thử 1–2 giải nội bộ với `?db=pocketbase` → Bước E đổi mặc định
