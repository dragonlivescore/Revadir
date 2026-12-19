# KẾ HOẠCH TRIỂN KHAI THỂ THỨC PEORIA, DOUBLE PEORIA & MODIFIED PEORIA (KHÔNG CẦN LIVE SCORE)

> **Tài liệu bàn giao thực thi** cho dự án **Dragon Golf Links Live Score**.  
> Mọi quyết định nghiệp vụ trong tài liệu này đã được chủ sản phẩm chốt; người/model thực thi chỉ cần làm theo đúng từng Phase, tuân thủ đủ các bẫy kỹ thuật & checklist kiểm thử bên dưới.

---

## 1. Phạm vi & Quyết định nghiệp vụ đã chốt

1. **Bổ sung 3 thể thức Đấu Gậy (Stroke Play) mới**:
   - `stroke_peoria` — **Peoria (6 hố ẩn)**
   - `stroke_double_peoria` — **Double Peoria / New Peoria (12 hố ẩn)**
   - `stroke_modified_peoria` — **Modified Peoria (Tùy biến linh hoạt)**
2. **Tùy biến Modified Peoria (và tinh chỉnh cho cả 3 thể thức)**:
   - Tùy chỉnh số lượng hố ẩn (`6`, `9`, `12` hoặc bất kỳ `1..18`), chọn/rút ngẫu nhiên hố ẩn theo từng cụm sân (`AB`, `BC`, `CA`).
   - **Trần điểm mỗi hố (Hole Cap)**: tái sử dụng **đúng bộ dropdown trần hố có sẵn của Đấu Gậy** (`MAX_SCORE_CAP_OPTIONS`: `none`, `double_par`, `quadruple_bogey`, `net_double_bogey`), kèm tùy chọn phạm vi áp trần (chỉ chặn khi tính Peoria HDC trên hố ẩn hay áp trần cho cả điểm Gross quy đổi).
   - Tùy chỉnh hệ số nhân tổng Over hố ẩn (`multiplier`), tỉ lệ % áp dụng (`allowancePct`, VD `80%`), giới hạn `Min HDC` / `Max HDC` (VD `0–36`), và chế độ chia bảng (theo bảng đã gán sẵn hoặc tự động chia bảng sau khi ra Peoria HDC).
3. **Làm tròn Peoria HDC — có cả 2 lựa chọn trong Setting**:
   - `decimal_1`: làm tròn **1 chữ số thập phân** (`0.1`, VD `14.4` → Net `71.6`).
   - `integer`: làm tròn **số nguyên** (`Math.round`, VD `14` → Net `72`).
4. **Không cần Live Score — Chỉ dùng luồng Nhập Điểm Tay sau trận**:
   - **KHÔNG** cần phát triển tính năng Import bảng điểm 18 hố từ Excel.
   - Tái sử dụng hoàn toàn màn hình **⌨️ Nhập Điểm Tay** (`score-entry`) hiện có để BTC nhập nhanh thẻ điểm 18 hố sau trận.
   - Ẩn luồng **Caddie Nhập Điểm** & **Mã PIN Caddie**; không mở điểm/hố ẩn công khai khi giải chưa công bố.

---

## 2. Guardrails bắt buộc (Trích từ `AGENTS.md`)

- **Ngôn ngữ**: 100% chuỗi UI bằng tiếng Việt có dấu chuẩn (trừ báo cáo HTML song ngữ VI/EN ở mục xuất file).
- **Không sửa file nhạy cảm ngoài phạm vi**: Không sửa `firestore.rules`, `database.rules.json`, `public/firebase-config.js`, logic xác thực PIN/auth.
- **0 circular imports** trên toàn bộ `js/**/*.js` (`tests/module-facades.test.js`).
- **Không trùng `id="..."`** trên `index.html` + `js/ui/admin-templates.js`; giữ nguyên toàn bộ `requiredAdminIds`; mọi `onclick="App.xxx()"` phải có method tương ứng trên `App` (khai báo stub trong `js/main.js` nếu nằm ở chunk lazy `admin-actions`) — kiểm định bởi `tests/roster-export.test.js` Test #8.
- **Chỉ dùng full static Tailwind class names** (không nội suy chuỗi động như ``bg-${c}-500``).
- **Không thêm** `console.log`, `alert`, `confirm`, `prompt`.
- **Không làm tràn bundle budget**: không import module nặng/UI vào `js/main.js` hoặc `js/app/dashboard-actions.js`; kiểm định bằng `npm.cmd run budget:check`.
- **Windows PowerShell 5.1**: luôn chạy `npm.cmd test`, `npm.cmd run build`, `npm.cmd run format:check`, `npm.cmd run budget:check`, `npm.cmd run artifacts:check`, và `node --check` cho `public/_worker.js`, `pocketbase/pb_hooks/dgl_lib.js`, `pocketbase/pb_hooks/dgl_public.pb.js`.

---

## 3. Đặc tả Toán học, Schema Dữ liệu & 7 Bẫy Kỹ Thuật Phải Tránh

### 3.1. Schema `settings.peoriaConfig`

Lưu lồng trong `tournament.settings.peoriaConfig` (chuẩn hóa bởi `normalizePeoriaConfig(raw, formatType)`):

```js
export const DEFAULT_PEORIA_CONFIG = Object.freeze({
  hiddenHoleCount: 12,          // 6 (stroke_peoria) | 12 (stroke_double_peoria) | 1..18 (stroke_modified_peoria, mặc định 12)
  multiplier: 1.5,              // Hệ số quy đổi về 18 hố: 6 hố -> 3.0 | 12 hố -> 1.5 | 9 hố -> 2.0 | Modified: tự nhập (hoặc auto = 18 / hiddenHoleCount)
  autoMultiplier: true,         // true -> luôn tính multiplier = 18 / hiddenHoleCount (Modified có thể tắt để tự gõ tay)
  allowancePct: 80,             // % áp dụng sau nhân (mặc định 80% = × 0.8; cho phép 50..120)
  roundingMode: "decimal_1",    // "decimal_1" (1 chữ số thập phân 0.1) | "integer" (làm tròn số nguyên)
  holeCapScope: "hidden_only",  // "hidden_only" (chỉ chặn trần khi tính Over hố ẩn; Net = rawGross - HDC) | "all_holes" (áp trần cả vòng giống Stroke Play)
  minHdc: 0,                    // Giới hạn dưới Peoria HDC (mặc định 0 — tránh HDC âm, cho phép chỉnh về -10 nếu cần)
  maxHdc: 36,                   // Giới hạn trên Peoria HDC (mặc định 36, cho phép 0..54)
  autoAssignDivision: true,     // true: tự phân bảng theo Peoria HDC sau khi đủ 18 hố (nếu golfer chưa gắn cứng divisionId)
  revealPublic: false,          // false: ẩn hố ẩn & bảng điểm trên kênh công khai cho đến khi BTC bật công bố hoặc chốt OFFICIAL/ARCHIVED
  hiddenHolesByCombo: {
    AB: [],                     // Mảng số hố thực tế thuộc cụm sân (VD AB: 1..18, BC: 10..27, CA: 19..27 & 1..9), đã sort theo thứ tự thẻ sân
    BC: [],
    CA: []
  }
});
```

#### Preset mặc định theo từng `formatType`

| `formatType` | `hiddenHoleCount` | `multiplier` | `allowancePct` | `maxScoreCap` mặc định | `roundingMode` mặc định |
| :--- | :---: | :---: | :---: | :--- | :--- |
| `stroke_peoria` | `6` | `3.0` (`18/6`) | `80` (tổng hệ số `2.4`) | `double_par` | `decimal_1` |
| `stroke_double_peoria` | `12` | `1.5` (`18/12`) | `80` (tổng hệ số `1.2`) | `double_par` | `decimal_1` |
| `stroke_modified_peoria` | `12` *(tùy chỉnh 1..18)* | `1.5` *(tùy chỉnh)* | `80` *(tùy chỉnh)* | `double_par` *(dropdown)* | `decimal_1` *(chọn 2 kiểu)* |

> **Lưu ý về `maxScoreCap`**: Dùng trực tiếp `settings.maxScoreCap` + dropdown `MAX_SCORE_CAP_OPTIONS` hiện có (`none`, `double_par`, `quadruple_bogey`, `net_double_bogey`). Trong Peoria, golfer không có Course HDC cố định trước trận nên `strokesReceived = 0`; khi BTC chọn `net_double_bogey`, `applyMaxScoreCap(rawGross, par, 0, "net_double_bogey")` sẽ tự động chặn tại `Par + 2` (Double Bogey) — ghi chú rõ điều này bên dưới dropdown khi ở chế độ Peoria để BTC hiểu chính xác!

### 3.2. Công thức tính chính xác cho từng Golfer

Giả sử Golfer chơi trên cụm sân `comboId` (`AB` / `BC` / `CA`, tổng Par = `72`), có tập hố ẩn `hiddenHoles = cfg.hiddenHolesByCombo[comboId]`:

1. **Điều kiện hợp lệ để tính Peoria HDC**:
   - `played === 18` (đã nhập đủ 18 hố) **VÀ** `hiddenHoles.length > 0` (đã cấu hình hố ẩn cho cụm sân đó).
   - Nếu `played < 18` hoặc `hiddenHoles.length === 0`:
     - `peoriaHdc = null`, `rawNet = null`, `officialNet = null`, `rawNetToPar = null`, `officialNetToPar = null`.
     - Hiển thị rõ trạng thái `"Chờ đủ 18 hố"` (hoặc `"Chưa chọn hố ẩn"` nếu `hiddenHoles.length === 0`).
2. **Tính tổng Over trên các hố ẩn**:
   - Với mỗi `hNum ∈ hiddenHoles`:
     - Lấy `rawStroke = scores[String(hNum)]`, `par = course.holeMap.get(hNum).par`.
     - Áp trần hố: `capped = applyMaxScoreCap(rawStroke, par, 0, settings.maxScoreCap).adjustedGross`.
     - Cộng dồn `hiddenOver += (capped - par)`.
3. **Tính `peoriaHdc`**:
   - `effMultiplier = cfg.autoMultiplier ? (18 / hiddenHoles.length) : cfg.multiplier`.
   - `rawHdc = hiddenOver * effMultiplier * (cfg.allowancePct / 100)`.
   - Làm tròn:
     - `decimal_1`: `rounded = Math.round(rawHdc * 10) / 10` (chuyển `-0` thành `0`).
     - `integer`: `rounded = Math.round(rawHdc)` (chuyển `-0` thành `0`).
   - Kẹp biên: `peoriaHdc = Math.min(cfg.maxHdc, Math.max(cfg.minHdc, rounded))`.
4. **Tính `rawNet` & `officialNet`**:
   - Chọn Gross gốc để trừ HDC:
     - `holeCapScope === "hidden_only"` (mặc định chuẩn Peoria): `baseGross = rawGrossTotal`.
     - `holeCapScope === "all_holes"`: `baseGross = adjustedGrossTotal`.
   - `rawNet = roundScore1dp(baseGross - peoriaHdc)`.
   - `rawNetToPar = roundScore1dp(rawNet - course.totalPar)`.
   - Áp cắt âm theo bảng (`division.negCutLimit`) cho `officialNet` (y hệt `stroke_net`):
     - Nếu `division.negCutLimit !== null`: `minAllowed = course.totalPar + division.negCutLimit`; nếu `rawNet < minAllowed` thì `officialNet = minAllowed`, `isNetCut = true`; ngược lại `officialNet = rawNet`.
     - `officialNetToPar = roundScore1dp(officialNet - course.totalPar)`.

### 3.3. Thuật toán Rút Ngẫu Nhiên Hố Ẩn Cân Bằng Theo Par (`drawBalancedHiddenHoles`)

Cả 3 vòng 9 hố tại Dragon Golf Links (`A`, `B`, `C`) đều có cấu trúc Par giống hệt nhau: **2 Par 3 + 5 Par 4 + 2 Par 5 = Par 36**.
- Hàm `drawBalancedHiddenHoles(comboId, targetCount)` trong `js/engines/stroke-play/peoria.js`:
  - **Nếu `targetCount === 6`** (Peoria chuẩn): chọn đúng **3 hố Front Nine + 3 hố Back Nine**, mỗi đường **1 Par 3 + 1 Par 4 + 1 Par 5** (Tổng Par 6 hố = 24 — chuẩn 100% giáo trình Peoria!).
  - **Nếu `targetCount === 12`** (Double Peoria chuẩn): chọn đúng **6 hố Front Nine + 6 hố Back Nine**, mỗi đường **1 Par 3 + 4 Par 4 + 1 Par 5** (Tổng Par 12 hố = 48 — chuẩn 100% Double Peoria/New Peoria!).
  - **Nếu `targetCount === 9`**: chọn cân bằng Front/Back (4 + 5 hoặc 5 + 4), phân bổ đều nhóm Par 3/4/5.
  - **Nếu `targetCount` khác (`1..18`)**: chia `frontTarget = Math.floor(N / 2)`, `backTarget = N - frontTarget`, xáo trộn Fisher-Yates từng nửa rồi sort kết quả theo đúng thứ tự hố của cụm sân (`course.holeNumbers`).

### 3.4. Bảy (7) Bẫy Kỹ Thuật Phải Xử Lý Triệt Để (Tránh Lỗi Khó Dò)

| # | Bẫy kỹ thuật | Nguyên nhân | Cách xử lý bắt buộc |
| :-: | :--- | :--- | :--- |
| **1** | **Sai số dấu phẩy động IEEE-754 khi xếp hạng & Countback (`decimal_1`)** | `84 - 14.4 - 72 = -2.4000000000000057`, so sánh `!==` sẽ báo không hòa điểm dù cùng Net `69.6` → bỏ qua Countback! | Mọi phép trừ/làm tròn dùng `round1dp(x) = Math.round(x * 10) / 10`. Trong `countback.js` (`rankGolfers`) và `official-model.js` (`buildTieBreakExplanation`), dùng ngưỡng `Math.abs(a - b) > 1e-6` thay cho `!==`. |
| **2** | **Khe hở thập phân khi tự động chia bảng (`resolveDivisionForPlayer`)** | Bảng A `0–15`, Bảng B `16–24`. Nếu `peoriaHdc = 15.6`, biểu thức `numHdc >= min && numHdc <= max` trong `handicap.js:163` sẽ trượt cả Bảng A lẫn Bảng B → rơi xuống **Bảng C (`25–36`)**! | Trong `resolveDivisionForPlayer`, nếu không khớp trực tiếp, kiểm tra `const floored = Math.floor(numHdc)` (đưa `15.0..15.9` vào Bảng `0–15`, `16.0..24.9` vào Bảng `16–24`), sau đó mới fallback biên dưới/trên. |
| **3** | **Golfer nhập dở `< 18` hố bị tính `officialNet = null` hoặc đoạt giải sai** | Trong `prize.js`, điều kiện đoạt giải chỉ kiểm `g.played > 0`; trong `countback.js`, `null - 72` có thể thành số nhỏ nhất hoặc `NaN` khi sort! | Với `isPeoriaFormat`: trong `rankGolfers`, golfer có `officialNet === null` (chưa đủ 18 hố hoặc chưa chọn hố ẩn) luôn xếp **sau** golfer đã có Net; trong `prize.js` (`best_net` & `division`), bắt buộc `g.isFinished && g.officialNet !== null` (còn `best_gross` có thể giữ `g.isFinished` khi ở Peoria để không trao giải khi chưa nhập xong 18 hố!). |
| **4** | **Rò rỉ Hố Ẩn trước khi công bố qua API / DevTools** | `public/_worker.js` và `pocketbase/pb_hooks/dgl_lib.js` đang trả nguyên `settings` và `flights[].scores` cho projection công khai. | Bổ sung hàm `shouldHidePeoriaResults(settings)` tại cả 3 tầng (`public/_worker.js`, `pocketbase/pb_hooks/dgl_lib.js` + `dgl_public.pb.js`): khi `isPeoriaFormat` và `!revealPublic && resultStatus !== "OFFICIAL" && resultStatus !== "ARCHIVED"`, trên API công khai xóa sạch `settings.peoriaConfig.hiddenHolesByCombo = {}` và ẩn `flights[].scores = {}`, gắn cờ `settings.peoriaHiddenByPrivacy = true`. Admin vẫn nhận bản đầy đủ để nhập điểm & xem trước. |
| **5** | **Preflight báo cảnh báo sai cho giải Peoria** | `js/services/preflight-service.js:172` đang cảnh báo mọi golfer trống HDC là lỗi Sys36, và kiểm tra thiếu PIN Caddie. | Khi `isPeoriaFormat`: (a) KHÔNG cảnh báo golfer trống HDC; (b) KHÔNG báo lỗi thiếu PIN Caddie (hoặc hạ xuống mức info `Không dùng Caddie`); (c) THÊM kiểm tra mới: xác nhận mọi cụm sân đang bật (`activeCourseCombos`) đã chọn đủ số hố ẩn hợp lệ! |
| **6** | **Nhập Điểm Tay (`score-entry`) không hiển thị Peoria HDC / Net** | `score-entry-model.js` chỉ có `FORMAT_DISPLAY_META` cho `stroke_net`, `stroke_sys36`, `stroke_stableford`. | Bổ sung 3 key Peoria vào `FORMAT_DISPLAY_META` và cập nhật `computeDisplayMetrics()` để hiển thị `peoriaHdc` (kể cả số thập phân `.1`) và `officialNet` ngay khi đủ 18 hố, đồng thời đánh dấu tinh tế các cột hố ẩn trên header bảng điểm trong `score-entry-view.js`. |
| **7** | **`evaluation-cache.js` & `resultStatus`** | `scoringConfigKey()` đã tự động đưa `peoriaConfig` vào khóa cache, nhưng `COSMETIC_SETTINGS_KEYS` chứa `resultStatus`. | Không cho `StrokePlayEngine.evaluateTournament()` đọc `resultStatus` (tầng Engine luôn tính thuần theo `peoriaConfig` & `scores`); việc ẩn/hiện khi chưa công bố xử lý thuần ở tầng Edge/PocketBase & UI view. |

---

## 4. Kế hoạch Triển khai Chi tiết theo Từng Phase

### Phase 1: Engine Tính Điểm Peoria (`js/engines/stroke-play/`)

1. **Tạo mới `js/engines/stroke-play/peoria.js`** *(module thuần, 0 circular import — chỉ import `getCourseData` từ `../../config/courses.js` và `strokeHandicapMixin` hoặc hàm `applyMaxScoreCap` helper)*:
   - Export hằng số:
     - `PEORIA_FORMAT_IDS = ["stroke_peoria", "stroke_double_peoria", "stroke_modified_peoria"]`
     - `PEORIA_ROUNDING_OPTIONS`:
       - `{ id: "decimal_1", label: "Số thập phân 1 chữ số (0.1 — VD: 14.4)" }`
       - `{ id: "integer", label: "Làm tròn số nguyên (VD: 14)" }`
     - `PEORIA_CAP_SCOPE_OPTIONS`:
       - `{ id: "hidden_only", label: "Chỉ chặn trần trên các hố ẩn khi tính Peoria HDC (Net = Gross thực - HDC)" }`
       - `{ id: "all_holes", label: "Áp trần điểm cho toàn bộ 18 hố (Net = Gross sau trần - HDC)" }`
     - `DEFAULT_PEORIA_CONFIG`
   - Export các hàm thuần:
     - `isPeoriaFormat(formatType)`
     - `isNoLiveScoreFormat(formatType)` *(trả về `isPeoriaFormat(formatType)`)*
     - `isPeoriaPublicRevealed(settings)` *(trả về `Boolean(settings?.peoriaConfig?.revealPublic || ["OFFICIAL", "ARCHIVED"].includes(String(settings?.resultStatus || "").toUpperCase()))`)*
     - `getDefaultPeoriaConfigForFormat(formatType)` *(Peoria: 6 hố / ×3 / 80%; Double Peoria: 12 hố / ×1.5 / 80%; Modified Peoria: 12 hố / ×1.5 / 80%)*
     - `normalizePeoriaConfig(raw, formatType)` *(kẹp an toàn `hiddenHoleCount` 1..18, `multiplier` 0.1..6, `allowancePct` 10..150, `minHdc` -18..36, `maxHdc` 0..54, lọc trùng & kiểm tra hợp lệ từng số hố thuộc `course.holeMap` của `AB`/`BC`/`CA`)*
     - `roundPeoriaValue(val, roundingMode)` & `formatPeoriaNumber(val, roundingMode)`
     - `drawBalancedHiddenHoles(comboId, targetCount, rng = Math.random)`
     - `calculatePeoriaHandicap(scores, comboId, settings, applyCapFn)`:
       - Trả về `{ ready, reason, hiddenHoles, hiddenParTotal, hiddenGrossRawTotal, hiddenGrossCappedTotal, hiddenOverTotal, effectiveMultiplier, allowancePct, rawPeoriaHdc, peoriaHdc }`.
2. **Cập nhật `js/engines/stroke-play/config.js`**:
   - Thêm 3 mục vào `TOURNAMENT_FORMATS`:
     - `stroke_peoria`: `"Đấu Gậy (Stroke Play) — Peoria (6 hố ẩn • Không Live)"` (`shortLabel: "Stroke Play • Peoria"`)
     - `stroke_double_peoria`: `"Đấu Gậy (Stroke Play) — Double Peoria (12 hố ẩn • Không Live)"` (`shortLabel: "Stroke Play • Double Peoria"`)
     - `stroke_modified_peoria`: `"Đấu Gậy (Stroke Play) — Modified Peoria (Tùy biến • Không Live)"` (`shortLabel: "Stroke Play • Modified Peoria"`)
   - Lưu ý: cả 3 đều bắt đầu bằng `"stroke_"` nên `isStrokePlayFormat()` tự trả về `true`.
3. **Cập nhật `js/engines/stroke-play/handicap.js`**:
   - Sửa `resolveDivisionForPlayer(rawDivisionInput, hdcValue, divisions)` để xử lý khe thập phân (Bẫy #2): nếu `numHdc` nằm giữa `d.maxHdc` và bảng tiếp theo, map bằng `Math.floor(numHdc)`.
4. **Cập nhật `js/engines/stroke-play/scoring.js`**:
   - Khi `isPeoriaFormat(formatType)`:
     - Không bật `useSystem36ForPlayer` (`useSystem36ForPlayer = false`); `strokesReceived = 0`.
     - Tính `peoriaInfo = calculatePeoriaHandicap(scores, comboId, settings, this.applyMaxScoreCap)`.
     - Đánh dấu `isHiddenHole: Boolean(hiddenHoleSet.has(hNum))` trên từng phần tử của `holeDetails[hNum]` (cực kỳ hữu ích cho Scorecard & Nhập Điểm Tay!).
     - Khi `isFinished && peoriaInfo.ready`:
       - `numericHdc = peoriaInfo.peoriaHdc`.
       - Phân bảng: nếu `peoriaCfg.autoAssignDivision !== false` và `!player.divisionId`, tự động phân bảng bằng `numericHdc` (nếu `player.divisionId` đã gán tay thì tôn trọng bảng gán tay).
       - Tính `rawNet`, `officialNet`, `isNetCut`, `rawNetToPar`, `officialNetToPar` bằng `round1dp`.
     - Khi `!isFinished` hoặc `!peoriaInfo.ready`:
       - `rawNet = null`, `officialNet = null`, `rawNetToPar = null`, `officialNetToPar = null`.
       - `displayInputHdc = "Peoria"`, `displayEffectiveHdc = "-"`.
     - Trả thêm trên object golfer: `peoriaHdc`, `peoriaReady`, `peoriaHiddenHoles`, `peoriaHiddenOver`, `peoriaRoundingMode`.
5. **Cập nhật `js/engines/stroke-play/countback.js` & `prize.js`**:
   - `countback.js`: dùng epsilon `1e-6` khi so `netParA` vs `netParB` và `numericHdc` (Bẫy #1); trong `rankGolfers` khi `rankingMode !== "gross"`, golfer có `officialNet === null` luôn đứng sau golfer có `officialNet !== null` (Bẫy #3).
   - `prize.js`: với `isPeoriaFormat`, chỉ xét giải (`best_gross`, `best_net`, `division`) cho golfer đã hoàn thành đủ 18 hố (`g.isFinished && (type === "best_gross" || g.officialNet !== null)`).
6. **Re-export từ `js/engines/stroke-play-engine.js`**:
   - Export đầy đủ các helper & hằng số từ `./stroke-play/peoria.js` (giữ mô hình facade 0 vòng lặp).

---

### Phase 2: Tầng Dữ liệu, Chuẩn hóa & Bảo mật Hố Ẩn 3 Tầng

1. **`js/services/data/constants.js`**:
   - Thêm `peoriaConfig: getDefaultPeoriaConfigForFormat("stroke_double_peoria")` vào `DEFAULT_TOURNAMENT_SETTINGS`.
   - Trong `createBlankTournament(customSettings)`: chuẩn hóa `peoriaConfig: normalizePeoriaConfig(customSettings.peoriaConfig, formatType)`.
2. **`js/services/data/mutations-common.js`**:
   - Trong `normalizeTournament(raw)`: chuẩn hóa `peoriaConfig: normalizePeoriaConfig(rawSettings.peoriaConfig, formatType)`.
   - Chú ý `normalizeFlightPlayers`: không đổi `p.hdc` của golfer trống thành `0` nếu là Peoria — vẫn giữ nguyên cơ chế `AUTO_SYS36_HDC_SENTINEL` hoặc `""`/`0`, vì ở chế độ Peoria engine bỏ qua `p.hdc` đầu vào và luôn tính `peoriaHdc`.
3. **Bảo mật hố ẩn ở Edge Worker & PocketBase** (chạy `node --check` sau khi sửa):
   - `public/_worker.js`:
     - Thêm helper `shouldHidePeoriaResults(settings)` (trả `true` khi `formatType` thuộc 3 thể thức Peoria và `!settings.peoriaConfig?.revealPublic && resultStatus !== "OFFICIAL" && resultStatus !== "ARCHIVED"`).
     - Khi `shouldHidePeoriaResults(settings)` trên endpoint công khai: clone `settings.peoriaConfig` với `hiddenHolesByCombo: {}`, đặt `settings.peoriaHiddenByPrivacy = true`, và với mỗi flight xóa `copy.scores = {}` (giữ danh sách golfer & Flight để người xem biết nhóm đấu).
     - Cập nhật `formatFormatTypeForOg(formatType)` cho 3 thể thức Peoria (để link chia sẻ Zalo hiển thị đúng tên thể thức).
   - `pocketbase/pb_hooks/dgl_lib.js` & `pocketbase/pb_hooks/dgl_public.pb.js`:
     - Đồng bộ logic `shouldHidePeoriaResults(settings)` giống hệt `_worker.js` tại `projectPublicTournament`, `onRecordEnrich` và `onRealtimeMessageSend`.
     - Trong `computeLeaderboardEtag` / `computeScorecardEtag`: đưa trạng thái `peoriaHidden` vào chuỗi tính ETag để ngay khi BTC bật công bố hoặc chốt OFFICIAL, cache tự xoay mới ngay lập tức!

---

### Phase 3: Giao diện Cấu hình Admin Setup & Tạo / Nhân bản Giải

1. **Tạo hàm render dùng chung `renderPeoriaConfigToolHTML(...)` trong `js/ui/admin/helpers.js`** (giống mẫu `renderMatchHandicapFormulaToolHTML`, 0 lặp code giữa Setup và Create Modal):
   - Chỉ hiển thị khi `isPeoriaFormat(d.formatType)`.
   - Banner thông báo rõ: *"📋 Chế độ tính điểm sau trận (Không cần Live Score / Caddie) — BTC nhập thẻ điểm 18 hố tại màn Nhập Điểm Tay."*
   - **Chọn Hố Ẩn theo từng cụm sân đang bật (`activeCourseCombos`: `AB`, `BC`, `CA`)**:
     - Hiển thị thanh tiến độ số hố đã chọn (VD: `Sân AB: Đã chọn 12/12 hố • Tổng Par ẩn: 48` — hiện màu xanh khi đủ, màu cam cảnh báo nếu thiếu/thừa).
     - Nút **🎲 Rút ngẫu nhiên cân bằng Par** cho từng cụm sân (`App.drawSetupPeoriaHoles('AB')` / `App.drawCreatePeoriaHoles('AB')`) và nút **Xóa chọn**.
     - Lưới 18 nút số hố chia rõ **9 Hố Đầu** & **9 Hố Sau**, mỗi nút hiện `Hố #N` + `Par P`, bấm để bật/tắt hố ẩn.
   - **Khối Công thức & Làm tròn**:
     - Với `stroke_peoria` & `stroke_double_peoria`: hiển thị tóm tắt công thức chuẩn, dropdown **Cách làm tròn HDC** (`0.1` thập phân | `Số nguyên`), dropdown **Phạm vi trần hố** (`Chỉ chặn trên hố ẩn` | `Áp trần cả 18 hố`), ô **Min HDC / Max HDC**, checkbox **Tự động chia bảng theo Peoria HDC**, và công tắc **Công bố kết quả & Hố ẩn công khai** (trong Setup).
     - Với `stroke_modified_peoria`: mở khóa thêm toàn bộ tham số tùy biến:
       - **Số hố ẩn mục tiêu** (`1..18`, kèm nút nhanh `6 hố`, `9 hố`, `12 hố`).
       - **Hệ số nhân quy đổi** (`auto = 18 / số hố ẩn` hoặc tick tắt auto để tự nhập tay, VD `1.5`, `2.0`, `3.0`).
       - **Tỉ lệ % áp dụng (`allowancePct`)** (VD `80%`, `85%`, `100%`).
       - Giữ nguyên dropdown **Trần điểm từng hố (`maxScoreCap`)** ngay bên trên (tái sử dụng 100% dropdown có sẵn của Đấu Gậy!) + chú thích khi chọn `Net Double Bogey` sẽ tương đương `Par + 2`.
   - **Bảng xem trước công thức ngắn gọn**: hiển thị ví dụ sống (VD: *"Nếu tổng Over các hố ẩn = +10 → Peoria HDC = 12.0 (hoặc 12)"*).
2. **Tích hợp vào `js/ui/admin/setup-view.js` & `js/ui/admin/dashboard-create.js`**:
   - Khi `isPeoriaFormat(d.formatType)`:
     - **Ẩn** khối `Chế Độ Nhập Điểm Caddie` và khối `Tự động khóa sửa điểm sau X giây` (không cần cho nhập tay sau trận).
     - **Giữ nguyên** dropdown `Xử lý điểm trần từng hố (maxScoreCap)`, khối `Phân xử hòa (Tie-breaker)`, `Quản lý Bảng đấu`, `Cơ cấu Giải thưởng`, `Khách mời`, `CLB` và `Giải Đồng Đội`.
     - Hiển thị `renderPeoriaConfigToolHTML(...)`.
3. **Nối Actions & Lazy Stubs**:
   - `js/app/admin/tournament-setup.js`:
     - Khi đổi `formatType` sang 1 trong 3 thể thức Peoria (`onSetupFormatTypeChange`), tự khởi tạo `peoriaConfig` mặc định tương ứng (giữ `hiddenHolesByCombo` cũ nếu đổi giữa các kiểu Peoria hoặc tự rút lại nếu lệch số hố, không mất dữ liệu điểm!).
     - Thêm các method: `updateSetupPeoriaField(field, value, rerender)`, `toggleSetupPeoriaHole(comboId, holeNum)`, `drawSetupPeoriaHoles(comboId)`, `clearSetupPeoriaHoles(comboId)`.
     - Lưu `peoriaConfig: normalizePeoriaConfig(d.peoriaConfig, d.formatType)` trong `saveSetupToCurrentTournament` và `createNewTournamentFromWizard`.
   - `js/app/dashboard-actions.js`:
     - Tương tự cho `createTournamentDraft` (`updateCreatePeoriaField`, `toggleCreatePeoriaHole`, `drawCreatePeoriaHoles`, `clearCreatePeoriaHoles`, copy khi clone trong `openCloneTournamentModal` & lưu trong `submitCreateTournament`).
   - `js/main.js`:
     - Đăng ký đầy đủ các method mới của `tournament-setup.js` vào `bindLazyMethodStubs(..., loadAdminActions)` để vượt qua `tests/roster-export.test.js` Test #8.

---

### Phase 4: Luồng Không Live Score, Nhập Điểm Tay & Hiển thị Leaderboard

1. **Ẩn luồng Caddie khi `isNoLiveScoreFormat(settings.formatType)`**:
   - `index.html`: gắn `id="btn-nav-caddie"` cho nút `"Caddie Nhập Điểm"` ở dòng ~341 (kiểm tra không trùng ID).
   - `js/app/navigation.js`: khi render/mở giải, chạy `document.getElementById("btn-nav-caddie")?.classList.toggle("hidden", isNoLiveScoreFormat(settings.formatType))`.
   - `js/app/caddie-actions.js`: đầu hàm `openPinModal(target)` (nếu `target === "caddie"` và `isNoLiveScoreFormat`), dừng và hiện toast hướng dẫn dùng **Admin → Nhập Điểm Tay**.
   - `js/ui/admin-templates.js` / `js/ui/admin-ui.js`: khi `isNoLiveScoreFormat`, không cần hiển thị nút/cảnh báo PIN Caddie dư thừa (nhưng vẫn giữ nguyên toàn bộ `requiredAdminIds` trong DOM — chỉ dùng `.classList.toggle("hidden", ...)` nếu cần ẩn!).
2. **Nâng cấp Màn hình Nhập Điểm Tay (`score-entry`)** — kênh nhập điểm duy nhất:
   - `js/ui/admin/score-entry-model.js`:
     - Thêm 3 entry Peoria vào `FORMAT_DISPLAY_META` (`netLabel: "Net (Peoria)"` / `"Net (DP)"` / `"Net (MP)"`).
     - Cập nhật `computeDisplayMetrics(ev, formatType)`: với `isPeoriaFormat`, `hcText` hiện giá trị `ev.peoriaHdc` (định dạng theo `roundingMode`: `14.4` hoặc `14`; nếu chưa đủ 18 hố hiện `"…"`), `netText` hiện `ev.officialNet` (định dạng đúng `.1` hoặc nguyên).
   - `js/ui/admin/score-entry-view.js`:
     - Trên header bảng 18 hố, nếu hố nằm trong `peoriaConfig.hiddenHolesByCombo[courseCombo]`, thêm dấu chấm nhỏ `★` màu hổ phách (`text-amber-600`) bên cạnh số hố để BTC biết đâu là hố ẩn trong lúc nhập thẻ điểm giấy.
     - Nếu cụm sân của Flight hiện tại chưa cấu hình hố ẩn, hiển thị 1 banner cảnh báo nhẹ ở đầu lưới kèm nút mở nhanh Cấu hình giải.
3. **Leaderboard & Scorecard (`stroke-view.js`, `scorecard-modal.js`)**:
   - Khi `isPeoriaFormat(settings.formatType)`:
     - Nếu `!isPeoriaPublicRevealed(settings)` và `!app.state.adminUnlocked && !app.state.systemAdminLoggedIn`:
       - Hiển thị card trạng thái công khai gọn đẹp: *"📋 Giải đấu áp dụng thể thức [Peoria / Double Peoria / Modified Peoria] (Tính điểm sau trận) — Bảng xếp hạng và danh sách hố ẩn sẽ được công bố sau khi BTC hoàn tất nhập điểm."* (vẫn cho phép chuyển sang tab `Danh sách Flight` để golfer xem giờ Tee-off / nhóm đấu).
     - Khi đã công bố (hoặc Admin đang xem trước):
       - Header cột HDC hiển thị `"HDC (Peoria)"` / `"HDC (DP)"`.
       - Hiển thị giá trị `peoriaHdc` và `officialNet` theo đúng chế độ làm tròn (`14.4` / `71.6` hoặc `14` / `72`).
       - Hiển thị thanh tóm tắt công khai các hố ẩn của từng cụm sân (VD: `🎯 Hố ẩn Sân AB (12 hố): #1, #3, #4, ...`).
       - Trong `scorecard-modal.js`: đánh dấu nhẹ các ô hố ẩn (nếu đã công bố hoặc Admin) và giải thích 1 dòng công thức ra `Peoria HDC` của golfer đó (VD: `Over 12 hố ẩn: +10 × 1.5 × 80% = 12.0 HDC`).
   - Cập nhật `js/app/helpers.js` (`getFormatShortBadge`) cho 3 thể thức mới.
4. **Cập nhật `js/services/preflight-service.js`**:
   - Miễn cảnh báo `sys36` cho golfer trống HDC và miễn cảnh báo thiếu PIN Caddie khi `isNoLiveScoreFormat`.
   - Thêm hạng mục kiểm tra `peoria_hidden_holes`: báo `fail` / `warn` nếu bất kỳ cụm sân đang dùng nào chưa chọn đủ số hố ẩn theo cấu hình.

---

### Phase 5: Cập nhật Xuất Kết Quả (Word `.docx`, HTML song ngữ VI/EN, Excel `.xlsx`)

1. **`js/services/export/official-model.js`**:
   - Dùng `formatPeoriaNumber` khi chiếu `effectiveHdc`, `netText`, `grandPrizes`, `divisionTables` để không bị lệch định dạng số thập phân `0.1`.
   - Trong `buildTieBreakExplanation`: dùng ngưỡng `1e-6` khi kiểm tra đồng điểm `officialNetToPar` / `rawNetToPar` / `numericHdc`.
   - Thêm trường `header.peoriaSummaryText` (chỉ điền khi `isPeoriaFormat` và có hố ẩn, VD: `Hố ẩn Sân AB (12 hố): #1, #3, ... • Hệ số ×1.5 × 80%`).
2. **`js/services/export/official-docx.js` & `official-preview-html.js`**:
   - Hiển thị `header.peoriaSummaryText` ngay dưới dòng metadata sân/thể thức (nếu có).
3. **`js/services/export/html-report.js`**:
   - Cập nhật `getFormatDisplayName(formatType, lang)` cho 3 thể thức Peoria (VI & EN).
   - Khi `isPeoriaFormat`, định dạng cột `Handicap Index`, `Course Hcap`, `Net Hcap`, `Net` tôn trọng `peoriaRoundingMode` (`decimal_1` → `14.4` / `71.6`, `integer` → `14` / `72`), và ghi chú danh sách hố ẩn ở phần chân trang báo cáo (cả VI và EN).
4. **`js/services/excel/export.js`**:
   - `buildStrokeScoreSummaryRows`: xuất đúng `effectiveHdc` & `officialNet` (số thực 1 chữ số thập phân hoặc số nguyên) cho Peoria; thêm 1 dòng ghi chú hố ẩn ở cuối sheet hoặc sheet tổng hợp nếu cần.
   - *(Không cần làm Excel import 18 hố — chỉ giữ Excel danh sách Golfer/Flight sẵn có).*

---

### Phase 6: Kiểm thử & Nghiệm thu (Verification Plan)

1. **Tạo bộ test mới `tests/peoria-engine.test.js`** bao phủ tối thiểu các tình huống sau:
   - `stroke_peoria` (6 hố ẩn): đúng công thức `Over × 3 × 0.8`, cả 2 chế độ làm tròn `decimal_1` và `integer`.
   - `stroke_double_peoria` (12 hố ẩn): đúng công thức `Over × 1.5 × 0.8 = Over × 1.2`, kiểm tra cả trần hố `none`, `double_par`, `quadruple_bogey`, `net_double_bogey` (`Par + 2`), và cả 2 `holeCapScope` (`hidden_only` vs `all_holes`).
   - `stroke_modified_peoria`: tùy chỉnh 9 hố ẩn, hệ số tùy chỉnh, `allowancePct = 100`, `minHdc`/`maxHdc` (kẹp trần `36`, chặn sàn `0`).
   - `drawBalancedHiddenHoles`: rút 6 hố trên `AB`, `BC`, `CA` luôn ra đúng 3 Front + 3 Back và Tổng Par = 24; rút 12 hố luôn ra đúng 6 Front + 6 Back và Tổng Par = 48; không trùng hố, mọi hố đều thuộc `course.holeMap`.
   - **Regression Bẫy #1 (float tie-break)**: 2 golfer có Net bằng nhau kiểu thập phân (`69.6` vs `69.6` từ `84 - 14.4` và `86 - 16.4`) phải kích hoạt đúng `preferLowerHdc` / Countback `9-6-3-1`.
   - **Regression Bẫy #2 (decimal division gap)**: golfer có `peoriaHdc = 15.6` trong hệ bảng `A (0–15)`, `B (16–24)`, `C (25–36)` phải vào đúng Bảng A (không rơi xuống Bảng C!).
   - **Regression Bẫy #3 (incomplete card `< 18` holes)**: golfer mới nhập 10/18 hố phải có `peoriaHdc = null`, `officialNet = null`, xếp sau golfer đủ 18 hố và **không** được nhận giải Best Net / Giải bảng.
   - **Regression Bẫy #4 (privacy)**: `public/_worker.js` và `pocketbase/pb_hooks/dgl_lib.js` ẩn sạch `hiddenHolesByCombo` và `flights[].scores` khi `!revealPublic && resultStatus !== "OFFICIAL"`, và mở lại đầy đủ khi `revealPublic === true` hoặc `resultStatus === "OFFICIAL"`.
   - **Nhập Điểm Tay & Xuất báo cáo**: `computeDisplayMetrics` hiển thị đúng `peoriaHdc` & `officialNet`; Word / HTML (VI & EN) / Excel xuất sạch, không `NaN`/`undefined`, không lộ PIN.
2. **Chạy trọn bộ lệnh kiểm định trên Windows PowerShell 5.1**:
   ```powershell
   node --check public/_worker.js
   node --check pocketbase/pb_hooks/dgl_lib.js
   node --check pocketbase/pb_hooks/dgl_public.pb.js
   npm.cmd run format:check
   npm.cmd test
   npm.cmd run build
   npm.cmd run budget:check
   npm.cmd run artifacts:check
   ```

---

## 5. Checklist Tự Kiểm Tra Trước Khi Bàn Giao

- [ ] Đủ 3 thể thức `stroke_peoria`, `stroke_double_peoria`, `stroke_modified_peoria` trong `TOURNAMENT_FORMATS`, Setup giải và Modal Tạo/Nhân bản giải.
- [ ] `Modified Peoria` cho tùy biến số hố ẩn, hố ẩn từng cụm sân, hệ số, `%` áp dụng, trần hố dùng đúng dropdown `MAX_SCORE_CAP_OPTIONS`, phạm vi trần, Min/Max HDC.
- [ ] Có đủ 2 tùy chọn làm tròn HDC (`decimal_1` và `integer`) trong Setting và hoạt động đồng nhất từ Engine → Nhập Điểm Tay → Leaderboard → Word/HTML/Excel.
- [ ] Chế độ Không Live Score: ẩn nút Caddie, chặn mở Caddie PIN, nhập điểm thuần qua **Nhập Điểm Tay**, ẩn hố ẩn & điểm công khai cho đến khi BTC bật công bố hoặc chốt `OFFICIAL`.
- [ ] 0 circular imports (`tests/module-facades.test.js`), 0 duplicate IDs & đủ method `App.*` (`tests/roster-export.test.js`), không thêm `console.log`/`alert`/`confirm`/`prompt`, toàn bộ test + build + budget + artifacts PASS.