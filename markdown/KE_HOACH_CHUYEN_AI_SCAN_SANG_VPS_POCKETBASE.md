# Kế hoạch chuyển bước gọi Gemini AI Quét Thẻ Điểm sang VPS PocketBase (Việt Nam)

> **Ngày lập:** 20/12/2026  
> **Phạm vi:** Di dời lời gọi Gemini REST API từ Cloudflare Pages Worker (`public/_worker.js`) sang PocketBase VPS (`api.dragonlivescore.com`, đặt tại Việt Nam) để hết lỗi chặn vùng địa lý của Google (`HKG` PoP) và chạy ổn định trên gói Free **500 lượt/ngày**.

---

## 1. Bối cảnh & Nguyên nhân gốc

Trong quá trình test thực tế tính năng **Quét thẻ điểm giấy đối chiếu (AI)** trên `dragonlivescore.com`:
1. Đã xác nhận `GET /api/admin/scan-scorecard`, `POST /api/admin/scan-scorecard` (kể cả body 450 KB), xác thực Admin `verify-admin`, và luồng gửi ảnh từ UI hoạt động bình thường.
2. Sau khi bỏ mã `502` (vốn bị Cloudflare Pages tự ghi đè thành trang HTML `502: Bad gateway`), lỗi thật từ Gemini API đã hiển thị rõ:
   - Lần 1 (`dgl-scorecard-ai` gắn billing trả trước 0đ): `HTTP 402 RESOURCE_EXHAUSTED` — đã chuyển sang API Key gói **Free** (dòng Flash Lite có hạn mức **15 RPM / 250K TPM / 500 RPD**).
   - Lần 2 (dùng key gói Free qua Cloudflare Pages Worker):
     ```json
     {
       "upstreamStatus": 400,
       "upstreamCode": "FAILED_PRECONDITION",
       "upstreamDetail": "User location is not supported for the API use."
     }
     ```
3. **Nguyên nhân**: Người dùng truy cập từ miền Bắc Việt Nam (Hải Phòng) bị Cloudflare định tuyến vào **PoP Hong Kong (`CF-RAY: ...-HKG`)**. Google **chặn hoàn toàn IP Hong Kong** gọi Gemini API, trong khi **IP Việt Nam được hỗ trợ 100%** (cả gói Free lẫn trả phí).

### Hiện trạng code đã hoàn thành trước khi push lên GitHub
- Đã hoàn tất trọn vẹn Phases 1–5 theo `markdown/KE_HOACH_QUET_THE_DIEM_GIAY_DOI_CHIEU.md`.
- Đã sửa `public/_worker.js`: nhánh lỗi Gemini trả `HTTP 500` JSON kèm `upstreamStage`, `upstreamStatus`, `upstreamCode`, `upstreamDetail` (không bị Cloudflare che bằng HTML 502).
- Đã sửa `js/app/admin/scorecard-scan-actions.js`:
  - `SCAN_CONCURRENCY = 1` (quét tuần tự từng thẻ một).
  - `SCAN_INTER_CARD_DELAY_MS = 7000` (nghỉ 7 giây giữa 2 thẻ liên tiếp, ~7–8 thẻ/phút, chạy êm dưới trần RPM gói Free).
  - Tự động chờ `15 giây` (hoặc theo `Retry-After`) và thử lại 1 lần nếu dính `HTTP 429`.
  - Dọn timer sạch khi đóng/rời giải (`clearScanPumpTimer`).

---

## 2. Kiến trúc mục tiêu (VPS PocketBase Việt Nam làm AI Gateway)

```
Trình duyệt Admin (dragonlivescore.com)
   │  Nén ảnh Canvas <= 2048px JPEG 0.82 (~350-500 KB)
   │  POST https://api.dragonlivescore.com/api/dgl/admin/scan-scorecard
   │  Header: Authorization: Bearer <pb_token>
   ▼
PocketBase VPS (Việt Nam — pb_hooks/dgl_public.pb.js)
   │  1. $apis.requireAuth() + lib.resolveActor($app, e.auth, slug) -> bắt buộc role === "admin"
   │  2. Kiểm tra kích thước body <= 1.5 MB, mimeType, rosterHints <= 250
   │  3. Rate limit nhẹ qua $app.store() (mặc định 30 req/phút)
   │  4. Đọc GEMINI_API_KEY & GEMINI_MODEL từ /opt/pocketbase/.env ($os.getenv)
   │  5. $http.send() -> https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent
   │     (xuất phát 100% từ IP Việt Nam, truyền key qua header x-goog-api-key)
   │  6. Sanitize JSON extracted -> trả { ok: true, model, extracted }
   ▼
Trình duyệt Admin (scorecard-scan-model.js & scorecard-scan-view.js giữ nguyên 100%)
```

### Lợi ích của kiến trúc này
- **100% xuất phát từ IP Việt Nam** của VPS: hết triệt để lỗi `User location is not supported` do PoP `HKG`.
- **Không cần cài thêm Node/Python/service phụ trên VPS**: dùng trực tiếp PocketBase JSVM (`$http.send`, `$os.getenv`, `$app.store()`) giống hệt cơ chế đang dùng cho `/api/dgl/admin/firebase-purge`.
- **Nhanh hơn 1 hop mạng**: xác thực Admin ngay tại PocketBase, không phải đi vòng `Browser → CF Worker → PocketBase → CF Worker → Gemini`.
- **Quản lý bí mật 1 chỗ duy nhất**: `GEMINI_API_KEY` và `GEMINI_MODEL` chỉ cần đặt trong `/opt/pocketbase/.env` trên VPS (có thể xóa khỏi Cloudflare Pages nếu không dùng fallback Worker).
- **Giữ nguyên 100% hợp đồng JSON** `{ ok: true, model, extracted }`: không cần sửa `scorecard-scan-model.js`, `scorecard-scan-view.js`, hay bất kỳ logic đối chiếu nào.

---

## 3. Kế hoạch chỉnh sửa từng file (khi làm ở máy nhà)

> Tuân thủ `AGENTS.md`:
> - Không sửa `firestore.rules`, `database.rules.json`, `js/engines/*`, logic xác thực PIN/auth cốt lõi, không ghi đè `public/firebase-config.js`.
> - Không thêm `console.log`/`alert`/`confirm`/`prompt`.
> - Chạy `node --check` cho `pocketbase/pb_hooks/dgl_lib.js`, `pocketbase/pb_hooks/dgl_public.pb.js`, `public/_worker.js`.

### Bước 1 — `pocketbase/pb_hooks/dgl_lib.js`
Bổ sung các hằng số và hàm thuần dùng chung cho tính năng quét thẻ điểm (chạy tốt trong cả PocketBase Goja JSVM và Node.js/Vitest):
1. **Đọc biến môi trường từ `/opt/pocketbase/.env`**:
   ```js
   function readGeminiScanEnv(osRef) {
     const osObj = osRef || (typeof $os !== "undefined" ? $os : null);
     const getenv = (k) => (osObj && typeof osObj.getenv === "function" ? osObj.getenv(k) : "");
     const apiKey = String(getenv("GEMINI_API_KEY") || "").trim();
     const model = String(getenv("GEMINI_MODEL") || "gemini-2.5-flash").trim() || "gemini-2.5-flash";
     const rawMaxRpm = Number(getenv("SCAN_MAX_RPM_PER_IP") || 30);
     const maxRpm = Number.isFinite(rawMaxRpm) ? Math.max(1, Math.min(300, Math.round(rawMaxRpm))) : 30;
     return { apiKey: apiKey, model: model, maxRpm: maxRpm };
   }
   ```
2. **Định nghĩa prompt, schema & sanitizer** (copy chuẩn xác từ `public/_worker.js` để giữ nguyên 9 quy tắc Dragon Golf Links + `responseSchema` chặt):
   - `SCORECARD_SCAN_SYSTEM_PROMPT`
   - `SCORECARD_SCAN_RESPONSE_SCHEMA`
   - `SCAN_MAX_BODY_BYTES = 1500000`
   - `SCAN_ALLOWED_MIME_TYPES = { "image/jpeg": true, "image/webp": true, "image/png": true }`
   - `sanitizeScanText(val, maxLen)`
   - `clampNullableInt(val, min, max)`
   - `sanitizeGeminiExtractedPayload(raw)`
3. **Rate limit qua `$app.store()`** (chia sẻ giữa các Goja VM của PocketBase, giống `readLastFirebasePurgeAt`):
   - Key dạng `dgl_scan_rl:<slug>` hoặc `dgl_scan_rl:<ip>:<slug>`, cửa sổ 60 giây, trả `{ allowed, retryAfterSec }`.
4. Export toàn bộ các helper mới trong `module.exports` của `pocketbase/pb_hooks/dgl_lib.js`.

### Bước 2 — `pocketbase/pb_hooks/dgl_public.pb.js`
Thêm route `POST /api/dgl/admin/scan-scorecard` (gắn middleware `$apis.requireAuth()`):
1. Đặt header `lib.setResponseHeader(e, "Cache-Control", "no-store")`.
2. Đọc body từ `e.requestInfo().body || {}`:
   - Validate `slug = lib.sanitizeSlug(body.slug || "")` → thiếu/sai trả `400` (`INVALID_SLUG`).
   - Kiểm tra độ dài `imageBase64` (`imageBase64.length > 1500000` → trả `413 PAYLOAD_TOO_LARGE`).
   - Validate `mimeType` (`image/jpeg`, `image/webp`, `image/png`) và `imageBase64` không rỗng / không có prefix `data:` → sai trả `400`.
3. Xác thực quyền Quản trị giải đấu:
   - Gọi `const actor = lib.resolveActor($app, e.auth, slug);`
   - Nếu `!actor || actor.role !== "admin"` → trả `403 FORBIDDEN` (`Tài khoản không có quyền Quản trị cho giải đấu này.`).
4. Kiểm tra rate limit qua `lib.checkScanRateLimit($app, rateKey, env.maxRpm)` → vượt quá trả `429 RATE_LIMITED` + header `Retry-After`.
5. Đọc `const scanEnv = lib.readGeminiScanEnv(typeof $os !== "undefined" ? $os : null);`
   - Nếu `!scanEnv.apiKey` → trả `503 SCAN_NOT_CONFIGURED` (`Chưa cấu hình GEMINI_API_KEY trong /opt/pocketbase/.env trên VPS.`).
6. Lọc `activeCombos` (tối đa 6) và `rosterHints` (tối đa 250, chỉ giữ `id`, `name`, `fl`, `combo`), dựng `geminiPayload` giống hệt bản Worker hiện tại (`temperature: 0`, `responseMimeType: "application/json"`, `responseSchema: lib.SCORECARD_SCAN_RESPONSE_SCHEMA`).
7. Gọi Gemini bằng `$http.send(...)` (lưu ý quan trọng trong PocketBase Goja: **`timeout` tính bằng GIÂY**, đặt `timeout: 30`):
   ```js
   let geminiRes = null;
   try {
     geminiRes = $http.send({
       url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(scanEnv.model)}:generateContent`,
       method: "POST",
       headers: {
         "Content-Type": "application/json",
         "x-goog-api-key": scanEnv.apiKey
       },
       body: JSON.stringify(geminiPayload),
       timeout: 30
     });
   } catch (err) {
     const errDetail = lib.sanitizeScanText(
       String((err && err.message) || err || "").split(scanEnv.apiKey).join("[redacted]"),
       180
     );
     return e.json(500, {
       ok: false,
       errorCode: "SCAN_UPSTREAM_ERROR",
       upstreamStage: "gemini",
       upstreamStatus: 0,
       upstreamDetail: errDetail,
       message: errDetail
         ? `Không kết nối được tới dịch vụ AI quét thẻ điểm (${errDetail}).`
         : "Không kết nối được tới dịch vụ AI quét thẻ điểm."
     });
   }
   ```
8. Xử lý phản hồi từ `$http.send`:
   - `geminiRes.statusCode === 429` → trả `429` `{ ok: false, errorCode: "SCAN_QUOTA_EXCEEDED", upstreamStage: "gemini", upstreamStatus: 429, message: ... }`.
   - `geminiRes.statusCode < 200 || geminiRes.statusCode >= 300`:
     - Parse JSON lỗi qua `lib.parseHttpJsonBody(geminiRes)`.
     - Trích `upstreamCode` (`errJson.error.status`) và `upstreamDetail` (`errJson.error.message`, xóa sạch `scanEnv.apiKey` nếu vô tình xuất hiện).
     - Trả `500` JSON kèm `upstreamStage: "gemini"`, `upstreamStatus: geminiRes.statusCode`, `upstreamCode`, `upstreamDetail`, `message`.
   - `2xx`:
     - Parse `geminiJson = lib.parseHttpJsonBody(geminiRes)`.
     - Lấy `candidateText = geminiJson.candidates[0].content.parts[0].text`.
     - `JSON.parse(candidateText)` → `extracted = lib.sanitizeGeminiExtractedPayload(parsed)`.
     - Trả `200` `{ ok: true, model: scanEnv.model, extracted }`.

> **Lưu ý Goja JS (ES5/ES6 subset của PocketBase)**:
> - Tránh dùng `String.prototype.replaceAll` (dùng `.split(secret).join("[redacted]")` an toàn tuyệt đối trên mọi phiên bản Goja).
> - Không dùng `AbortSignal` hay `fetch` (dùng `$http.send` với `timeout` tính bằng giây).
> - Luôn dùng `lib.parseHttpJsonBody(geminiRes)` để tránh lệch kiểu Go map/slice.

### Bước 3 — `js/app/admin/scorecard-scan-actions.js`
Cập nhật đoạn chọn URL đích trong `runScanWorker` / `resolveScanAuthHeaders`:
- Khi gọi `await import("../../services/pocketbase-adapter.js")`, lấy thêm `const pbCfg = pbAdapter?.getPocketBaseConfig?.();`.
- Nếu `pbCfg?.pocketbaseUrl` có giá trị và đã có `headers.Authorization` (tức Admin đang đăng nhập PocketBase):
  - Gọi thẳng: `${pbCfg.pocketbaseUrl}/api/dgl/admin/scan-scorecard` (đi thẳng vào VPS Việt Nam, không qua Cloudflare HKG).
- Ngược lại (chỉ có phiên Firebase RTDB dự phòng hoặc chưa cấu hình `pocketbaseUrl`):
  - Fallback về `/api/admin/scan-scorecard` như cũ.
- Giữ nguyên toàn bộ logic nén ảnh, xóa `imageBase64` ngay sau `fetch`, `SCAN_CONCURRENCY = 1`, nghỉ `7s`, tự retry `15s` khi gặp `429`.

### Bước 4 — `public/_worker.js` (tùy chọn — giữ tương thích ngược)
- Trong `handleScanScorecardRequest`, nếu request có `Authorization: Bearer ...` (PB token) và không cấu hình `env.SCAN_FORCE_EDGE_GEMINI === "1"`, có thể proxy thẳng request sang `${pbBase}/api/dgl/admin/scan-scorecard` (chỉ truyền `Authorization`, `Content-Type`, body JSON) rồi bọc phản hồi JSON trả về (không trả HTML thô, đổi `502` thành `500` nếu lỗi kết nối VPS).
- Nhờ đó, kể cả trình duyệt nào còn cache bundle cũ gọi `/api/admin/scan-scorecard` cũng tự động đi qua IP Việt Nam của VPS!

### Bước 5 — `tests/scorecard-scan.test.js`
- Thêm unit test cho `pocketbase/pb_hooks/dgl_lib.js`:
  - `readGeminiScanEnv` (mặc định & đọc biến tùy chỉnh).
  - `sanitizeGeminiExtractedPayload` (lọc sai cụm, clamp biên gross/over, giữ đúng `activePanels`).
  - `checkScanRateLimit` trên mock store.

---

## 4. Hướng dẫn cấu hình trên VPS Việt Nam (SSH vào VPS)

### 4.1. Kiểm tra trước xem VPS Việt Nam gọi Gemini API có thông không
Chạy lệnh thử trực tiếp trên VPS (thay `<API_KEY>` và `<MODEL_ID>` bằng key gói Free + model 500 lượt/ngày của bạn, ví dụ `gemini-2.5-flash-lite` hoặc đúng Model ID hiện trong Google AI Studio):
```bash
curl -sS -X POST \
  "https://generativelanguage.googleapis.com/v1beta/models/<MODEL_ID>:generateContent" \
  -H "Content-Type: application/json" \
  -H "x-goog-api-key: <API_KEY>" \
  -d '{"contents":[{"parts":[{"text":"Reply OK"}]}]}'
```
- Nếu trả về JSON có `"candidates": [...]` chứa `"OK"` → **IP Việt Nam của VPS gọi Gemini 100% thông suốt, không bị chặn vùng!**
- Nếu báo `404 NOT_FOUND` → kiểm tra lại chính xác tên `<MODEL_ID>` bằng lệnh liệt kê danh sách model khả dụng cho key của bạn:
  ```bash
  curl -sS "https://generativelanguage.googleapis.com/v1beta/models" \
    -H "x-goog-api-key: <API_KEY>" | grep '"name":'
  ```

### 4.2. Thêm biến môi trường vào `/opt/pocketbase/.env`
```bash
sudo nano /opt/pocketbase/.env
```
Thêm vào cuối file (không để khoảng trắng thừa quanh dấu `=`):
```env
GEMINI_API_KEY=AIzaSy...key_goi_free_cua_ban...
GEMINI_MODEL=gemini-2.5-flash-lite
SCAN_MAX_RPM_PER_IP=30
```
*(Thay `GEMINI_MODEL` bằng đúng Model ID 500 lượt/ngày mà lệnh `models` ở bước 4.1 in ra.)*

Đảm bảo file systemd của PocketBase đã nạp `EnvironmentFile=/opt/pocketbase/.env` (thường đã có sẵn vì đang dùng cho `RTDB_URL` / `RTDB_SECRET`). Kiểm tra nhanh bằng:
```bash
systemctl cat pocketbase | grep -i EnvironmentFile
```

### 4.3. Kiểm tra giới hạn kích thước upload trên Nginx (nếu VPS dùng Nginx proxy)
Ảnh nén JPEG 2048px base64 chỉ khoảng ~450–650 KB (nhỏ hơn giới hạn mặc định `1m` của Nginx), nhưng nên đảm bảo có `client_max_body_size 5m;` trong block `server` của `api.dragonlivescore.com`:
```bash
sudo grep -rn "client_max_body_size" /etc/nginx/
```
Nếu sửa Nginx, nhớ chạy `sudo nginx -t && sudo systemctl reload nginx`.

### 4.4. Deploy hook mới lên VPS & khởi động lại PocketBase
Copy 2 file vừa cập nhật từ repo lên `/opt/pocketbase/pb_hooks/`:
- `pocketbase/pb_hooks/dgl_lib.js` → `/opt/pocketbase/pb_hooks/dgl_lib.js`
- `pocketbase/pb_hooks/dgl_public.pb.js` → `/opt/pocketbase/pb_hooks/dgl_public.pb.js`

Sau đó restart PocketBase và xem log khởi động:
```bash
sudo systemctl restart pocketbase
sudo journalctl -u pocketbase -n 30 --no-pager
```

---

## 5. Lệnh kiểm tra nghiệm thu (trên Windows PowerShell ở máy nhà)

Sau khi sửa code xong, chạy đủ bộ kiểm tra trước khi deploy Cloudflare Pages (`dist/`) và VPS (`pb_hooks/`):
```powershell
node --check pocketbase/pb_hooks/dgl_lib.js
node --check pocketbase/pb_hooks/dgl_public.pb.js
node --check public/_worker.js
npm.cmd run format:check
npm.cmd test
npm.cmd run build
npm.cmd run budget:check
npm.cmd run artifacts:check
```

---

## 6. Prompt ngắn dùng lại ở máy nhà (copy dán trực tiếp cho Agent)

```text
Đọc `AGENTS.md` và `markdown/KE_HOACH_CHUYEN_AI_SCAN_SANG_VPS_POCKETBASE.md`.

Thực hiện trọn vẹn Bước 1 → Bước 5 trong kế hoạch:
1. Thêm `readGeminiScanEnv`, `SCORECARD_SCAN_SYSTEM_PROMPT`, `SCORECARD_SCAN_RESPONSE_SCHEMA`, `sanitizeGeminiExtractedPayload` và `checkScanRateLimit` vào `pocketbase/pb_hooks/dgl_lib.js` (tương thích hoàn toàn PocketBase Goja JSVM, không dùng `replaceAll` hay `AbortSignal`).
2. Thêm route `POST /api/dgl/admin/scan-scorecard` (có `$apis.requireAuth()`, xác thực `lib.resolveActor` role === "admin", gọi Gemini qua `$http.send` với `timeout: 30` giây và header `x-goog-api-key`) vào `pocketbase/pb_hooks/dgl_public.pb.js`.
3. Cập nhật `js/app/admin/scorecard-scan-actions.js` để ưu tiên gọi thẳng `${pocketbaseUrl}/api/dgl/admin/scan-scorecard` khi có phiên PocketBase (fallback `/api/admin/scan-scorecard`).
4. Cập nhật `public/_worker.js` để forward `/api/admin/scan-scorecard` sang VPS khi có `Authorization: Bearer ...` (giữ tương thích client cũ).
5. Bổ sung test trong `tests/scorecard-scan.test.js` rồi chạy đầy đủ bộ kiểm tra ở Mục 5 trên PowerShell (`node --check`, `format:check`, `test`, `build`, `budget:check`, `artifacts:check`).
```
