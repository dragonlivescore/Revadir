---
name: multi-role-review-ship
description: >-
  Use this skill when executing multi-module roadmap/sprint tasks or when the user asks to
  divide roles and thoroughly review code ("chia vai check kỹ lại code") before shipping.
---

# Quy trình Chia Vai Triển Khai & Code Review Độc Lập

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
