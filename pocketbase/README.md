# PocketBase Backend (`v0.40.6`) — Dragon Golf Links Live Score

Thư mục này chứa toàn bộ schema migration và server hooks (JSVM) tương thích chuẩn với **PocketBase Server v0.40.6** và **PocketBase JS SDK `^0.29.0`**.

## Cấu trúc

- `pb_migrations/1765440000_dgl_init_schema.js` — Tự động tạo 11 collections (`admins`, `tournaments`, `flights`, `matches`, `pin_claims`, `private_pins`, `caddies`, `audit_logs`, `tournament_backups`, `presence`, `applied_ops`) đúng chuẩn `sharded_v2`.
- `pb_hooks/dgl_lib.js` — Thư viện helper dùng chung (chuẩn hóa slug/PIN, SHA-256 `dgl_pin_v2`, kiểm tra quyền & tự khóa theo giờ server, chống trùng `opId`).
- `pb_hooks/dgl_pin.pb.js` — `POST /api/dgl/pin-login` cấp PocketBase auth token cho Caddie/Admin PIN.
- `pb_hooks/dgl_scores.pb.js` — Ghi điểm/hố xuất phát/khóa nguyên tử trong transaction (`POST /api/dgl/flight-hole`, `/api/dgl/match-hole`, `/api/dgl/start-hole`, `/api/dgl/lock`).
- `pb_hooks/dgl_public.pb.js` — `GET /api/dgl/public/{slug}` (cho Cloudflare `_worker.js`), `GET /api/dgl/portal-index`, `GET /api/dgl/stats`, `POST /api/dgl/admin/sync-tournament`.
- `pb_hooks/dgl_mirror.pb.js` — Cron `*/5 * * * *` chép phần thay đổi sang Firebase RTDB (dự phòng ấm, 0 RTDB reads) + cron dọn `applied_ops` / `presence` cũ.
- `scripts/k6-load-test.js` — Script k6 giả lập tải 300 khán giả (Edge Cache) + 40 Caddie ghi điểm liên tục.

## Chạy đo tải với k6 (trên giải test)

```powershell
# Cài k6 (1 lần)
winget install k6 --source winget

# Test chỉ khán giả (300 người xem qua Edge Cache trong 2 phút)
k6 run -e SLUG=giai-test -e SPECTATORS=300 -e DURATION=2m pocketbase/scripts/k6-load-test.js

# Test đủ 300 khán giả + 40 caddie ghi điểm trong 15 phút
k6 run -e SLUG=giai-test -e CADDIE_PINS="FL01:fl_01:p1,FL02:fl_02:p2" -e SPECTATORS=300 -e CADDIES=40 -e DURATION=15m pocketbase/scripts/k6-load-test.js
```

## Upload lên VPS (PowerShell từ thư mục gốc repo)

```powershell
scp -r .\pocketbase\pb_migrations\* root@<VPS_IP>:/opt/pocketbase/pb_migrations/
scp -r .\pocketbase\pb_hooks\* root@<VPS_IP>:/opt/pocketbase/pb_hooks/
ssh root@<VPS_IP> "chown -R pocketbase:pocketbase /opt/pocketbase && systemctl restart pocketbase && journalctl -u pocketbase -n 30 --no-pager"
```

## Lưu ý bảo mật & vận hành

1. Tạo tài khoản BTC trong collection `admins` (qua `/_/`) hoặc dùng superuser để gọi `/api/dgl/admin/sync-tournament`.
2. Khuyến nghị chặn đường dẫn quản trị `/_/` của PocketBase khỏi Internet công cộng tại Nginx/Caddy (chỉ truy cập qua SSH tunnel `ssh -L 8090:127.0.0.1:8090 root@<VPS_IP>` khi cần).
3. Để bật job chép dự phòng ấm sang RTDB, điền `RTDB_URL`, `RTDB_PATH`, `RTDB_SECRET` vào `/opt/pocketbase/.env` (quyền `600`) rồi `systemctl restart pocketbase`.
4. Không đặt tên file helper dùng chung với đuôi `.pb.js` (`dgl_lib.js` chỉ được nạp qua `require(\`\${__hooks}/dgl_lib.js\`)` bên trong từng handler).
