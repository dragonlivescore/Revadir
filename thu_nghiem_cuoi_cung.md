# Hướng dẫn Thử nghiệm Cuối cùng (Bước D) & Chốt Chuyển đổi PocketBase (Bước E)

Tài liệu này viết độc lập để bạn có thể mang sang máy khác thực hiện **kiểm thử tải (Bước D)**, **kiểm thử thực tế**, và **chốt chuyển mặc định sang PocketBase (Bước E)**.

> **Trạng thái hiện tại:**
> - **VPS (`161.248.147.4`):** Đã cài xong Ubuntu 24.04, Swap 2GB, UFW (`22, 80, 443`), PocketBase `v0.40.6` (`127.0.0.1:8090`), Caddy HTTPS (`https://api.dragonlivescore.com`), backup nguội 30 phút/lần (`/opt/backups/`), và **dự phòng ấm sang Firebase RTDB 5 phút/lần** (`/opt/pocketbase/.env`).
> - **Frontend:** Đã nối xong PocketBase (`?db=pocketbase`), **mặc định vẫn là `"rtdb"`** trong `public/firebase-config.js` nên không ảnh hưởng giải đang chạy.

---

## Phần 1 — Bước D: Kiểm thử tải bằng k6

> [!CAUTION]
> **CHỈ chạy lên GIẢI TEST** (ví dụ `SLUG=giai-test`), tuyệt đối **không** chạy lên giải thật đang thi đấu vì script sẽ ghi điểm giả lập vào các hố.

### 1.1. Cài đặt k6 trên máy chạy test
* **Windows (PowerShell):**
  ```powershell
  winget install k6 --source winget
  ```
* **macOS:** `brew install k6`
* **Ubuntu/Debian:** `sudo snap install k6`

### 1.2. Chuẩn bị 1 giải test trên PocketBase
1. Tạo (hoặc nhân bản) 1 giải test trên app, ví dụ slug: `giai-test` (có ít nhất 1–2 flight, ví dụ `fl_01` với golfer `p1`, mã PIN `FL01`).
2. Đăng nhập Admin trên web → bấm `Alt+D` → đăng nhập PocketBase → bấm **⬆️ Chép giải → PocketBase**.

### 1.3. Chạy test
Nếu đang ở thư mục gốc repo, file script đã có sẵn tại `pocketbase/scripts/k6-load-test.js`:

1. **Test nhanh 2 phút chỉ khán giả (300 người xem qua Cloudflare Edge Cache):**
   ```powershell
   k6 run -e SLUG=giai-test -e SPECTATORS=300 -e DURATION=2m pocketbase/scripts/k6-load-test.js
   ```

2. **Test full 15 phút (300 khán giả + 40 Caddie ghi điểm liên tục):**
   ```powershell
   k6 run -e SLUG=giai-test -e CADDIE_PINS="FL01:fl_01:p1,FL02:fl_02:p2" -e SPECTATORS=300 -e CADDIES=40 -e DURATION=15m pocketbase/scripts/k6-load-test.js
   ```
   *(Có thể truyền nhiều cặp `PIN:flightId:playerId` cách nhau bởi dấu phẩy; 40 VU sẽ chia đều dùng các PIN này).*

3. **Theo dõi VPS trong lúc chạy test** (mở 1 cửa sổ SSH khác):
   ```bash
   ssh root@161.248.147.4
   htop          # xem CPU & RAM (nếu chưa có: apt install -y htop)
   free -h       # đảm bảo RAM không tràn vào Swap nhiều
   journalctl -u pocketbase -n 50 --no-pager
   ```

### 1.4. Tiêu chí đạt (Pass)
- `http_req_failed`: **< 1%**
- `dgl_edge_leaderboard_ms` (p95): **< 500ms**
- `dgl_pb_flight_hole_ms` (p95): **< 800ms**
- CPU VPS không chạm 100% kéo dài, PocketBase không bị OOM/restart.

<details>
<summary>Mã nguồn <code>k6-load-test.js</code> (copy lưu thành file nếu máy khác không có sẵn repo)</summary>

```javascript
import http from "k6/http";
import { check, sleep } from "k6";
import { Rate, Trend } from "k6/metrics";

const SITE_URL = (__ENV.SITE_URL || "https://dragonlivescore.pages.dev").replace(/\/+$/, "");
const PB_URL = (__ENV.PB_URL || "https://api.dragonlivescore.com").replace(/\/+$/, "");
const SLUG = __ENV.SLUG || "giai-test";
const DURATION = __ENV.DURATION || "5m";
const SPECTATORS = parseInt(__ENV.SPECTATORS || "300", 10);
const CADDIES = parseInt(__ENV.CADDIES || "40", 10);
const RAW_PINS = (__ENV.CADDIE_PINS || "").trim();

const edgeLatency = new Trend("dgl_edge_leaderboard_ms", true);
const writeLatency = new Trend("dgl_pb_flight_hole_ms", true);
const writeFailRate = new Rate("dgl_write_failed");

function parseCaddieSpecs(raw) {
  if (!raw) return [];
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const [pin, flightId, playerId] = item.split(":").map((s) => (s || "").trim());
      return { pin, flightId: flightId || "fl_01", playerId: playerId || "p1" };
    })
    .filter((x) => x.pin);
}

const HAS_CADDIE_PINS = parseCaddieSpecs(RAW_PINS).length > 0;

export const options = {
  scenarios: Object.assign(
    {
      spectators_edge: {
        executor: "constant-vus",
        exec: "spectatorFlow",
        vus: SPECTATORS,
        duration: DURATION
      }
    },
    HAS_CADDIE_PINS
      ? {
          caddies_write: {
            executor: "constant-vus",
            exec: "caddieWriteFlow",
            vus: CADDIES,
            duration: DURATION
          }
        }
      : {}
  ),
  thresholds: {
    http_req_failed: ["rate<0.01"],
    dgl_edge_leaderboard_ms: ["p(95)<500"],
    ...(HAS_CADDIE_PINS
      ? {
          dgl_pb_flight_hole_ms: ["p(95)<800"],
          dgl_write_failed: ["rate<0.01"]
        }
      : {})
  }
};

export function setup() {
  const specs = parseCaddieSpecs(RAW_PINS);
  const sessions = [];
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const res = http.post(
      `${PB_URL}/api/dgl/pin-login`,
      JSON.stringify({ slug: SLUG, pin: spec.pin, targetRole: "caddie" }),
      { headers: { "Content-Type": "application/json" } }
    );
    if (res.status === 200) {
      const body = res.json();
      if (body && body.token) {
        sessions.push({ token: body.token, flightId: spec.flightId, playerId: spec.playerId });
      }
    }
  }
  return { sessions };
}

export function spectatorFlow() {
  const url = `${SITE_URL}/api/leaderboard?slug=${encodeURIComponent(SLUG)}&engine=pocketbase`;
  const res = http.get(url, { headers: { Accept: "application/json" } });
  edgeLatency.add(res.timings.duration);
  check(res, {
    "edge status 200": (r) => r.status === 200,
    "edge json ok": (r) => {
      try { return r.json("ok") === true; } catch (_) { return false; }
    }
  });
  sleep(13 + Math.random() * 4);
}

export function caddieWriteFlow(data) {
  const sessions = (data && data.sessions) || [];
  if (sessions.length === 0) { sleep(5); return; }
  const sess = sessions[(__VU - 1) % sessions.length];
  const hole = String((__ITER % 18) + 1);
  const strokes = 3 + ((__VU + __ITER) % 4);
  const opId = `k6_${__VU}_${__ITER}_${Date.now()}`;

  const res = http.post(
    `${PB_URL}/api/dgl/flight-hole`,
    JSON.stringify({
      slug: SLUG,
      flightId: sess.flightId,
      holeKey: hole,
      playerStrokeMap: { [sess.playerId]: strokes },
      opId
    }),
    { headers: { "Content-Type": "application/json", Authorization: sess.token } }
  );
  writeLatency.add(res.timings.duration);
  const ok = check(res, {
    "pb write status 200": (r) => r.status === 200,
    "pb write ok": (r) => {
      try { return r.json("ok") === true; } catch (_) { return false; }
    }
  });
  writeFailRate.add(!ok);
  sleep(10 + Math.random() * 4);
}
```

</details>

---

## Phần 2 — Kiểm thử thực tế trước khi chốt

- [ ] **Realtime PC ↔ Điện thoại:** Mở `<domain>/<slug-test>?db=pocketbase` trên điện thoại (nhập PIN Caddie) và trên PC (Admin/TV Mode). Chấm điểm trên điện thoại → PC nhảy ngay (< 1s).
- [ ] **Mất mạng (Offline):** Tắt 4G/Wi-Fi trên điện thoại, nhập 3 hố liên tiếp, bật mạng lại → điểm lên đủ trên PocketBase, không trùng lặp.
- [ ] **Khóa điểm:** Bấm Khóa trên Caddie (hoặc chờ hết `autoLockDelaySeconds`) → sửa lại điểm bị từ chối đúng thông báo.
- [ ] **Dự phòng ấm (PB → RTDB):** Chờ 5 phút sau khi chấm điểm trên giải test → kiểm tra trên Firebase RTDB xem điểm đã tự chép sang chưa.

---

## Phần 3 — Bước cuối (Bước E): Chốt chuyển mặc định & Bảo mật

Chỉ thực hiện khi Phần 1 và Phần 2 đã đạt hết:

1. **Đổi engine mặc định sang PocketBase:**
   Mở `public/firebase-config.js`, sửa dòng `defaultEngine`:
   ```javascript
   window.APP_CONFIG = {
     defaultEngine: "pocketbase",
     pocketbaseUrl: "https://api.dragonlivescore.com"
   };
   ```

2. **Chạy test & build lại `dist/`:**
   ```powershell
   npm test
   npm run build
   ```
   Sau đó deploy thư mục `dist/` lên **Cloudflare Pages** như bình thường.

3. **Bảo mật VPS trước giải thật (nên làm):**
   - SSH vào VPS đổi lại mật khẩu `root`:
     ```bash
     passwd
     ```
   - *(Khuyên dùng)* Cài SSH key + tắt đăng nhập bằng mật khẩu + bật `fail2ban` (xem mục 2.2 trong `quy_trinh_setup_vps_va_chuyen_doi_firebase_sang_pocketbase.md`).
   - *(Tùy chọn)* Trong PocketBase `https://api.dragonlivescore.com/_/` → **Settings → Backups**: bật **Use S3 storage** trỏ về Cloudflare R2 để đẩy bản sao lưu ra ngoài VPS.

4. **Quy trình ứng cứu nhanh nếu VPS gặp sự cố giữa giải:**
   - Mở `public/firebase-config.js` → đổi lại `defaultEngine: "rtdb"` → `npm run build` → deploy `dist/` (~1–2 phút). Dữ liệu RTDB đã được đồng bộ sẵn mỗi 5 phút.
