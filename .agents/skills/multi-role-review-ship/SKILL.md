---
name: multi-role-review-ship
description: >-
  Use this skill automatically after any non-UI code change or feature addition to run an
  independent multi-role diff review, as well as when executing multi-module roadmap/sprint
  tasks or when the user asks to divide roles and thoroughly review code ("chia vai check kỹ lại code") before shipping.
---

# Quy trình Chia Vai Triển Khai & Code Review Độc Lập

## Chế độ Post-Change Independent Diff Review (Bắt buộc sau mọi sửa/bổ sung code Non-UI)
Áp dụng cho mọi thay đổi/bổ sung không phải chỉnh sửa giao diện thuần túy (CSS/Tailwind tĩnh, layout/copy không đổi logic/handler/`id`/dữ liệu):

1. **Tự kiểm tra sơ bộ**: Chạy test/build/syntax check (`npm.cmd test`, `npm.cmd run build`, `node --check` nếu chạm Worker/PocketBase hooks) trên bản sửa vừa làm.
2. **Chia 2 subagent `research` (read-only) chạy song song kiểm tra độc lập trên `git diff` & các file liên quan**:
   - **Reviewer A (Logic, Data, Sync, Security & Regression)**: Soi kỹ chính các đoạn code mới thêm/sửa về edge case, race condition, null/undefined, mutation in-place, privacy/auth, offline/failover và tương thích runtime (Worker / PocketBase JSVM).
   - **Reviewer B (Contracts, Callers, Side-effects & Test Coverage)**: Kiểm tra các nơi gọi hàm (callers/exports), hợp đồng DOM/ID/`App.*`, `htmlCache`/keyed patcher, ảnh hưởng CI/bundle budget và độ phủ test hồi quy cho nhánh mới sửa.
3. **Phân loại & Vá dứt điểm**: Phân nhóm lỗi theo **CRITICAL / MODERATE / MINOR** kèm `file:line`. Vá toàn bộ **CRITICAL** và **MODERATE** trước khi kết luận hoàn thành; chạy lại cổng kiểm chứng sau khi vá (nếu bản vá lớn hoặc chạm nhiều module, chạy vòng check xác nhận lại).
4. **Báo cáo ngắn gọn**: Nêu rõ kết quả kiểm tra độc lập của 2 vai (hoặc các lỗi đã phát hiện & vá triệt để) trong phản hồi bàn giao.

---

## Chế độ Full Multi-Module Sprint / Audit

## Pha 1 — Khảo sát song song & Baseline
1. Chạy `npm.cmd test` lấy mốc baseline.
2. Chia tối đa 2–3 subagent `research` (read-only) theo miền kiến trúc (ví dụ: Realtime/Sync, Pipeline/UI/Cache, Export/Admin) để lập bản đồ file, hàm, bất biến test cần giữ và rủi ro tiềm ẩn.

## Pha 2 — Triển khai theo đợt với quyền sở hữu file tách biệt (Disjoint Ownership)
1. Phân tách từng worker chịu trách nhiệm **danh sách file hoàn toàn không giao nhau** để tránh xung đột ghi.
2. Giới hạn tối đa **2 write-worker chạy song song** mỗi đợt để tránh vượt ngưỡng rate-limit HTTP 429.
3. Nếu một worker dừng vì 429, đọc cuối file `transcript.jsonl` của worker đó trước khi chạy lại — nhiều trường hợp các bản sửa đã ghi xong và chỉ còn bước nhỏ cuối cùng.
4. Chạy `npm.cmd test` xác nhận xanh sau mỗi đợt trước khi mở đợt tiếp theo.

## Pha 3 — QA độc lập & 2 Code Reviewer đối kháng (Adversarial Review)
1. **QA Engineer**: Chỉ tạo/sửa file trong `tests/` (viết test hồi quy + benchmark quy mô lớn); nếu phát hiện lỗi trong mã nguồn thì báo cáo rõ thay vì tự sửa lấn phạm vi.
2. **Code Reviewer 1 (Backend / Realtime / Pipeline / Cache / Privacy — read-only)**: Soi sâu race condition SSE/timer, rò rỉ dữ liệu riêng tư (như Match Play Day 2/3), lỗi dedupe/hash collision, ghi đè in-place structural sharing, failover hysteresis/cooldown, và tương thích runtime (Cloudflare Worker / PocketBase JSVM).
3. **Code Reviewer 2 (UI / DOM Patching / Export / Admin / Contracts — read-only)**: Soi sâu XSS/escaping, rò rỉ PIN, `htmlCache` poisoning khi trộn `innerHTML` + `patchHtmlIfChanged`, tính đầy đủ của `getItemVersion`, reset state/modal khi đổi route, duplicate DOM ID và binding `App.*`.
4. Phân nhóm báo cáo rõ theo **CRITICAL / MODERATE / MINOR** kèm `file:line` và nguyên nhân gốc.

## Pha 4 — Vá triệt để & Cổng xác minh cuối
1. Vá toàn bộ lỗi **CRITICAL** và **MODERATE** (chia tối đa 2 Fixer tách file không giao nhau).
2. Chạy song song cổng kiểm chứng cuối:
   - `npm.cmd test` (100% pass)
   - `npm.cmd run build` (build sạch)
   - `node --check` trên các file Worker / PocketBase hooks đã sửa
   - Kiểm tra `git status --short`, regex chặn `console.log`/`alert`/`confirm`/`prompt` mới, và xác nhận các tệp nhạy cảm không bị sửa ngoài phạm vi.
