# PocketBase Backend (`v0.40.6`) — Dragon Golf Links Live Score

Thư mục này chứa toàn bộ schema migration và server hooks (JSVM) tương thích chuẩn với **PocketBase Server v0.40.6** và **PocketBase JS SDK `^0.29.0`**.

## Cấu trúc

- `pb_migrations/1765440000_dgl_init_schema.js` — Tự động tạo 11 collections (`admins`, `tournaments`, `flights`, `matches`, `pin_claims`, `private_pins`, `caddies`, `audit_logs`, `tournament_backups`, `presence`, `applied_ops`) đúng chuẩn `sharded_v2`.
- `pb_hooks/dgl_lib.js` — Thư viện helper dùng chung (chuẩn hóa slug/PIN, SHA-256 `dgl_pin_v2`, kiểm tra quyền & tự khóa theo giờ server, chống trùng `opId`).
- `pb_hooks/dgl_pin.pb.js` — `POST /api/dgl/pin-login` cấp PocketBase auth token cho Caddie/Admin PIN.
- `pb_hooks/dgl_scores.pb.js` — Ghi điểm/hố xuất phát/khóa nguyên tử trong transaction (`POST /api/dgl/flight-hole`, `/api/dgl/match-hole`, `/api/dgl/start-hole`, `/api/dgl/lock`).
- `pb_hooks/dgl_public.pb.js` — `GET /api/dgl/public/{slug}` (cho Cloudflare `_worker.js`), `GET /api/dgl/portal-index`, `GET /api/dgl/stats`, `POST /api/dgl/admin/sync-tournament`.
- `pb_hooks/dgl_mirror.pb.js` — Cron `*/5 * * * *` chép phần thay đổi sang Firebase RTDB (dự phòng ấm, 0 RTDB reads) + cron dọn `applied_ops` / `presence` cũ.

## Upload lên VPS (PowerShell từ thư mục gốc repo)

```powershell
scp -r .\pocketbase\pb_migrations\* root@161.248.147.4:/opt/pocketbase/pb_migrations/
scp -r .\pocketbase\pb_hooks\* root@161.248.147.4:/opt/pocketbase/pb_hooks/
ssh root@161.248.147.4 "chown -R pocketbase:pocketbase /opt/pocketbase && systemctl restart pocketbase && journalctl -u pocketbase -n 30 --no-pager"
```

## Lưu ý bảo mật & vận hành

1. Tạo tài khoản BTC trong collection `admins` (qua `/_/`) hoặc dùng superuser để gọi `/api/dgl/admin/sync-tournament`.
2. Để bật job chép dự phòng ấm sang RTDB, điền `RTDB_URL`, `RTDB_PATH`, `RTDB_SECRET` vào `/opt/pocketbase/.env` (quyền `600`) rồi `systemctl restart pocketbase`.
3. Không đặt tên file helper dùng chung với đuôi `.pb.js` (`dgl_lib.js` chỉ được nạp qua `require(\`\${__hooks}/dgl_lib.js\`)` bên trong từng handler).
