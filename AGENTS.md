---
description: Quy tắc kiến trúc, bảo mật, đồng bộ dữ liệu và kiểm thử cho dự án Dragon Golf Links Live Score.
---

# Dragon Golf Links Live Score — Project Guardrails

## 1. Nguyên tắc sản phẩm & Phạm vi bảo vệ
- **Ngôn ngữ**: Toàn bộ chuỗi UI phải bằng tiếng Việt có dấu chuẩn.
- **Caddie tối giản**: Tuyệt đối không thêm ghi chú tại hố, form metadata phụ hay bước xác nhận dư thừa vào luồng nhập điểm Caddie. Mọi ghi nhận sự cố / lý do chỉnh sửa đặt tại Admin/Audit.
- **Tệp nhạy cảm không tự ý sửa**: Không chỉnh sửa `firestore.rules`, `database.rules.json`, `js/engines/*`, logic xác thực PIN/auth hoặc ghi đè `public/firebase-config.js` trên đĩa trừ khi được yêu cầu rõ.
- **Hợp đồng UI & Build**:
  - Giữ nguyên `.dragon-corner-credit` (trong `<footer>` không dùng `fixed`; trong TV Mode đặt in-flow bên trong `#tv-footer`).
  - Không trùng `id="..."` trên `index.html` và `js/ui/admin-templates.js`; giữ nguyên các `requiredAdminIds`; mọi `onclick="App.xxx()"` phải có method tương ứng trên `App` (`tests/roster-export.test.js` Test #8).
  - Giữ **0 circular imports** trên toàn bộ `js/**/*.js` (`tests/module-facades.test.js`).
  - Chỉ dùng full static Tailwind class names (không nội suy chuỗi động). Không thêm `console.log`/`alert`/`confirm`/`prompt`.
  - Screen Wake Lock chỉ dùng trong TV Mode, không dùng cho Caddie Mode.

## 2. Bất biến dữ liệu, Realtime & Quyền riêng tư
- **Quyền riêng tư Match Play Ngày 2/3**: Khi `multiDayMatchPlay && !showDay2Public`, phải bảo vệ nhất quán ở cả 3 tầng: Cloudflare Worker (`public/_worker.js`), PocketBase hooks (`pocketbase/pb_hooks/dgl_lib.js` + `dgl_public.pb.js` gồm `onRecordEnrich`/`onRealtimeMessageSend`), và không gắn public TV SSE cho Match Play đang ẩn ngày sau.
- **PIN & Export**:
  - Khi re-import Excel có PIN tường minh, ưu tiên `explicitPin || vaultPin` và đồng bộ PIN vault trước khi ghi public doc.
  - Không bao giờ đưa mã PIN/secret vào export kết quả thông thường (`exportKind: "result"`, `dgl-manifest.json`, CSV dự phòng) hoặc nội dung báo cáo Preflight.
- **Structural Sharing & Caching**:
  - Không sửa in-place `_currentData` / `_serverConfirmedData` (luôn copy-on-write / shallow clone container + mảng thay đổi).
  - Không đưa local monotonic `revision` vào `_computeCheapSignature`; chỉ bump local revision khi `_deliverData` xác nhận có thay đổi thật. Khi hash kết quả Match Play (`TIGER`/`LION`/`TIED`), hash toàn bộ ký tự (tránh va chạm `charCodeAt(0)`).
  - Reset `evaluation-cache` cùng toàn bộ filter/search/modal state khi chuyển giải hoặc về Portal; luôn truyền `slug` khi gọi `evaluateTournamentCached`.
- **PocketBase SSE**:
  - Kiểm tra generation token sau mỗi `await` khi subscribe/unsubscribe; chỉ gắn `"PB_CONNECT"` khi có topic dữ liệu đang hoạt động và luôn gỡ handler trong nhánh `catch` attach lỗi để tránh đóng băng TV Mode.
  - Không fallback `updatedAt` thiếu bằng `Date.now()` (dùng `0` để bản ghi cũ không đè bản ghi mới).
- **DOM Keyed Patcher & TV CSS**:
  - Luôn gọi `resetElementCache(el)` trước khi gán trực tiếp `el.innerHTML = ...` trên phần tử từng dùng `patchHtmlIfChanged` (tránh `htmlCache` poisoning).
  - Trong `style.css`, mọi rule `display: flex !important` cho section TV Mode phải kèm `:not(.hidden)`.

## 3. Toolchain Windows PowerShell
- Trên Windows PowerShell 5.1, luôn dùng `npm.cmd test`, `npm.cmd run build`, `npx.cmd vitest run` (không gọi `npm` / `npx` trực tiếp khi `npm.ps1` bị chặn).
- Luôn chạy `node --check` cho `public/_worker.js`, `pocketbase/pb_hooks/dgl_lib.js`, `pocketbase/pb_hooks/dgl_public.pb.js` sau khi sửa tầng Edge/PocketBase.

## 4. Bắt buộc chia vai kiểm tra độc lập sau thay đổi code (Non-UI)
- **Phạm vi bắt buộc**: Sau mọi thay đổi hoặc bổ sung code không phải chỉnh sửa giao diện thuần túy (bao gồm logic nghiệp vụ, state/cache/DOM patching, sync/realtime/offline, backend/PocketBase/Worker/SW, bảo mật/rules, import/export/audit, scripts/build/CI), **bắt buộc** chạy kiểm tra độc lập bằng các reviewer read-only dựa trên diff vừa sửa trước khi kết luận hoàn thành.
- **Ngoại lệ duy nhất**: Chỉnh sửa giao diện thuần túy (CSS/Tailwind class tĩnh, màu sắc, spacing, bố cục tĩnh, câu chữ hiển thị) không thay đổi logic, handler, `id`/selector, binding `App.*` hay luồng dữ liệu. Nếu thay đổi có tính chất lai (vừa UI vừa logic/binding), luôn áp dụng chế độ bắt buộc.
- **Quy trình áp dụng**: Kích hoạt skill `multi-role-review-ship` ở chế độ **Post-Change Independent Diff Review** (chia 2 subagent `research` read-only đối kháng kiểm tra `git diff` + các caller liên quan về lỗi mới phát sinh, regression và thiếu test; vá dứt điểm toàn bộ CRITICAL/MODERATE rồi chạy lại cổng kiểm chứng trước khi bàn giao).
