/**
 * ============================================================================
 * GIAO DIỆN QUÉT & ĐỐI CHIẾU THẺ ĐIỂM GIẤY BẰNG AI (MOBILE ADMIN — TÁCH BIỆT)
 * ============================================================================
 * - Nằm trong chunk lazy `admin-ui` (0 KB thêm vào `core-shell`).
 * - Chỉ là công cụ hỗ trợ kiểm tra & cảnh báo nhẹ, TUYỆT ĐỐI KHÔNG chặn thao
 *   tác nhập điểm hay chốt trạng thái `OFFICIAL`.
 * - 100% tiếng Việt có dấu chuẩn, full static Tailwind classes.
 */

import { escapeHtml, escapeJsStr } from "../../utils/dom.js";
import { getCourseData, normalizeCourseComboId } from "../../config/courses.js";

const STATUS_SORT_ORDER = {
  DIFF_ACTION: 0,
  WARN_REVIEW: 1,
  MATCH_CLEAN: 2,
  scanning: 3,
  queued: 4,
  error: 5
};

function getScanCounts(items = []) {
  let processing = 0;
  let red = 0;
  let yellow = 0;
  let green = 0;
  let failed = 0;

  for (const item of items) {
    if (item.phase === "queued" || item.phase === "scanning") {
      processing++;
    } else if (item.phase === "error") {
      failed++;
    } else if (item.phase === "ready") {
      const status = item.reconciliation?.status;
      if (status === "DIFF_ACTION") red++;
      else if (status === "WARN_REVIEW") yellow++;
      else if (status === "MATCH_CLEAN") green++;
    }
  }

  return {
    total: items.length,
    processing,
    ready: red + yellow + green,
    red,
    yellow,
    green,
    failed
  };
}

function getPaperProgress(flights = []) {
  let total = 0;
  let verified = 0;
  const missingByFlight = [];

  const sortedFlights = [...(Array.isArray(flights) ? flights : [])].sort(
    (a, b) => (Number(a.flightNumber) || 0) - (Number(b.flightNumber) || 0)
  );

  for (const fl of sortedFlights) {
    const players = Array.isArray(fl.players) ? fl.players : [];
    const missingPlayers = [];
    for (const p of players) {
      if (!p || p.excluded === true) continue;
      total++;
      if (Number(p.paperVerifiedAt) > 0) {
        verified++;
      } else {
        missingPlayers.push(p);
      }
    }
    if (missingPlayers.length > 0) {
      missingByFlight.push({ flight: fl, players: missingPlayers });
    }
  }

  return {
    total,
    verified,
    missing: Math.max(0, total - verified),
    pct: total > 0 ? Math.round((verified / total) * 100) : 0,
    missingByFlight
  };
}

function getItemSortRank(item) {
  if (item.phase === "ready") {
    return STATUS_SORT_ORDER[item.reconciliation?.status] ?? 2;
  }
  return STATUS_SORT_ORDER[item.phase] ?? 4;
}

function renderStatusPill(item) {
  if (item.phase === "queued" || item.phase === "scanning") {
    return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-sky-100 text-sky-800 border border-sky-200 whitespace-nowrap">⏳ ${item.phase === "scanning" ? "Đang đọc AI" : "Đang chờ"}</span>`;
  }
  if (item.phase === "error") {
    return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-slate-200 text-slate-700 border border-slate-300 whitespace-nowrap">❌ Lỗi quét</span>`;
  }
  const status = item.reconciliation?.status;
  if (status === "DIFF_ACTION") {
    return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-rose-100 text-rose-800 border border-rose-300 whitespace-nowrap">🔴 Cần xử lý</span>`;
  }
  if (status === "WARN_REVIEW") {
    return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-100 text-amber-900 border border-amber-300 whitespace-nowrap">🟡 Lưu ý nhẹ</span>`;
  }
  return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-800 border border-emerald-300 whitespace-nowrap">🟢 Khớp 100%</span>`;
}

function renderConfidenceBadge(confidence) {
  if (confidence === "high") {
    return `<span class="px-1.5 py-0.5 rounded text-[10px] font-black bg-emerald-100 text-emerald-800 border border-emerald-200">Khớp cao</span>`;
  }
  if (confidence === "medium") {
    return `<span class="px-1.5 py-0.5 rounded text-[10px] font-black bg-amber-100 text-amber-900 border border-amber-200">Cần xác nhận tên</span>`;
  }
  return `<span class="px-1.5 py-0.5 rounded text-[10px] font-black bg-rose-100 text-rose-800 border border-rose-200">Chưa rõ tên</span>`;
}

function renderNineHoleComparisonTable(halfTitle, holes, itemId) {
  if (!Array.isArray(holes) || holes.length === 0) return "";

  const cardSum = holes.reduce((acc, h) => (h.cardGross !== null ? acc + h.cardGross : acc), 0);
  const cardFilled = holes.filter((h) => h.cardGross !== null).length;
  const liveSum = holes.reduce((acc, h) => (h.liveGross !== null ? acc + h.liveGross : acc), 0);
  const liveFilled = holes.filter((h) => h.liveGross !== null).length;

  const headerCells = holes
    .map((h) => {
      const thCls =
        h.diffKind === "diff_value" || h.diffKind === "fill_blank_live" || h.diffKind === "missing_on_card" || h.holeFlag === "gross_conflict"
          ? "bg-rose-100 text-rose-900"
          : h.holeFlag === "over_pen_slip" || h.holeFlag === "uncertain"
            ? "bg-amber-100 text-amber-900"
            : "bg-slate-100 text-slate-700";
      return `<th class="px-1 py-1 text-center text-[10px] font-black border border-slate-200 ${thCls}">${h.holeNumber}</th>`;
    })
    .join("");

  const parCells = holes
    .map(
      (h) =>
        `<td class="px-1 py-1 text-center text-[10px] font-bold text-slate-500 border border-slate-200 bg-slate-50">${h.par}</td>`
    )
    .join("");

  const liveCells = holes
    .map((h) => {
      const isDiff = h.diffKind === "diff_value" || h.diffKind === "fill_blank_live";
      const cls = isDiff
        ? "bg-rose-50 text-rose-800 font-black"
        : "bg-white text-slate-700 font-bold";
      return `<td class="px-1 py-1 text-center text-[11px] tabular-nums border border-slate-200 ${cls}">${h.liveGross !== null ? h.liveGross : "–"}</td>`;
    })
    .join("");

  const cardCells = holes
    .map((h) => {
      const isRed =
        h.diffKind === "diff_value" ||
        h.diffKind === "fill_blank_live" ||
        h.diffKind === "missing_on_card" ||
        h.holeFlag === "gross_conflict";
      const isYellow = !isRed && (h.holeFlag === "over_pen_slip" || h.holeFlag === "uncertain");
      const inputCls = isRed
        ? "bg-rose-100 border-rose-400 text-rose-950 font-black"
        : isYellow
          ? "bg-amber-100 border-amber-400 text-amber-950 font-black"
          : "bg-white border-slate-300 text-slate-900 font-bold";
      const titleParts = [`Hố ${h.holeNumber} (Par ${h.par})`];
      if (h.cardOver !== null) titleParts.push(`Over thẻ: ${h.cardOver > 0 ? `+${h.cardOver}` : h.cardOver}`);
      if (h.holeFlag === "over_pen_slip") titleParts.push("Caddie ghi nhầm dòng Over");
      if (h.holeFlag === "gross_conflict") titleParts.push("Lệch phép tính Gross/Over/Tổng");
      if (h.uncertain) titleParts.push("Chữ mờ hoặc gạch xóa");

      return `<td class="p-0.5 border border-slate-200 bg-white">
        <input type="number" min="1" max="25" inputmode="numeric"
          value="${h.cardGross !== null ? h.cardGross : ""}"
          placeholder="–"
          title="${escapeHtml(titleParts.join(" • "))}"
          onchange="App.scoreScanEditCardHole('${escapeJsStr(itemId)}', ${h.holeNumber}, this.value)"
          class="w-full min-w-[34px] px-0 h-8 sm:h-7 text-center text-base sm:text-[11px] tabular-nums rounded border outline-none focus:ring-2 focus:ring-emerald-400 ${inputCls}" />
      </td>`;
    })
    .join("");

  const overCells = holes
    .map((h) => {
      const slip = h.holeFlag === "over_pen_slip";
      const cls = slip
        ? "bg-amber-100 text-amber-900 font-black"
        : "bg-slate-50 text-slate-500 font-semibold";
      const valText = h.cardOver === null ? "–" : h.cardOver > 0 ? `+${h.cardOver}` : String(h.cardOver);
      return `<td class="px-1 py-0.5 text-center text-[10px] tabular-nums border border-slate-200 ${cls}">${valText}</td>`;
    })
    .join("");

  return `
    <div class="rounded-xl border border-slate-200 overflow-hidden bg-white">
      <div class="px-2.5 py-1 bg-slate-100 border-b border-slate-200 flex items-center justify-between text-[11px] font-black text-slate-700">
        <span>${escapeHtml(halfTitle)}</span>
        <span class="tabular-nums text-[10px] text-slate-500">Thẻ: ${cardFilled === 9 ? cardSum : `${cardSum} (${cardFilled}/9)`} • Live: ${liveFilled === 9 ? liveSum : `${liveSum} (${liveFilled}/9)`}</span>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full border-collapse min-w-[330px]">
          <thead>
            <tr>
              <th class="px-1.5 py-1 text-left text-[10px] font-black bg-slate-100 text-slate-600 border border-slate-200 w-12">Hố</th>
              ${headerCells}
              <th class="px-1.5 py-1 text-center text-[10px] font-black bg-slate-200 text-slate-800 border border-slate-200 w-10">Tổng</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td class="px-1.5 py-1 text-[10px] font-bold text-slate-500 border border-slate-200 bg-slate-50">Par</td>
              ${parCells}
              <td class="px-1.5 py-1 text-center text-[10px] font-bold text-slate-600 border border-slate-200 bg-slate-50 tabular-nums">${holes.reduce((s, h) => s + h.par, 0)}</td>
            </tr>
            <tr>
              <td class="px-1.5 py-1 text-[10px] font-extrabold text-slate-700 border border-slate-200 bg-white">Live</td>
              ${liveCells}
              <td class="px-1.5 py-1 text-center text-[11px] font-extrabold text-slate-800 border border-slate-200 bg-white tabular-nums">${liveFilled > 0 ? liveSum : "–"}</td>
            </tr>
            <tr>
              <td class="px-1.5 py-1 text-[10px] font-black text-emerald-800 border border-slate-200 bg-emerald-50">Thẻ</td>
              ${cardCells}
              <td class="px-1.5 py-1 text-center text-[11px] font-black text-emerald-900 border border-slate-200 bg-emerald-50 tabular-nums">${cardFilled > 0 ? cardSum : "–"}</td>
            </tr>
            <tr>
              <td class="px-1.5 py-0.5 text-[10px] font-bold text-slate-500 border border-slate-200 bg-slate-50">Over</td>
              ${overCells}
              <td class="px-1.5 py-0.5 text-center text-[10px] font-bold text-slate-500 border border-slate-200 bg-slate-50"></td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderCaptureTab(st, counts) {
  const recentItems = [...st.queue]
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .slice(0, 5);

  const cameraBox = st.cameraActive
    ? `
      <div class="rounded-2xl overflow-hidden bg-slate-950 border border-slate-700 relative">
        <video id="score-scan-video" autoplay playsinline muted class="w-full max-h-[50vh] object-cover"></video>
        <div class="pointer-events-none absolute inset-4 sm:inset-6 border-2 border-dashed border-emerald-400/90 rounded-xl flex items-end justify-center pb-2">
          <span class="px-2.5 py-0.5 rounded-full bg-slate-950/75 text-emerald-200 text-[10px] font-bold">
            Đặt toàn bộ thẻ mở ngang nằm gọn trong khung
          </span>
        </div>
        <div class="p-3 bg-slate-900/95 flex items-center justify-between gap-2">
          <div class="text-[11px] font-bold text-slate-200 leading-tight">
            Đang xử lý ngầm: <span class="text-sky-300 font-black tabular-nums">${counts.processing}</span>
            • Chờ duyệt: <span class="text-white font-black tabular-nums">${counts.ready}</span>
            (<span class="text-emerald-300">${counts.green} xanh</span> •
            <span class="text-amber-300">${counts.yellow} vàng</span> •
            <span class="text-rose-300">${counts.red} đỏ</span>)
          </div>
          <button type="button" onclick="App.scoreScanCaptureFromVideo()"
            class="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white text-sm font-black shadow-lg whitespace-nowrap shrink-0 transition">
            📸 Chụp
          </button>
        </div>
      </div>
    `
    : "";

  const recentHtml =
    recentItems.length > 0
      ? `
        <div class="rounded-2xl border border-slate-200 bg-white p-3 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <h4 class="text-xs font-black text-slate-800">Vừa đưa vào hàng đợi (${counts.total})</h4>
            <button type="button" onclick="App.scoreScanSetTab('queue')"
              class="text-xs font-black text-emerald-700 hover:text-emerald-800">
              Mở hàng đợi →
            </button>
          </div>
          <div class="space-y-1.5">
            ${recentItems
              .map(
                (item) => `
                <button type="button" onclick="App.scoreScanSelectItem('${escapeJsStr(item.id)}')"
                  class="w-full text-left px-2.5 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-emerald-50 flex items-center justify-between gap-2 transition">
                  <div class="min-w-0">
                    <div class="text-xs font-extrabold text-slate-900 truncate">
                      ${escapeHtml(item.matchedPlayer?.name || item.extracted?.stickerPlayerNameLatin || item.extracted?.stickerPlayerNameRaw || item.fileName || "Thẻ điểm")}
                    </div>
                    <div class="text-[10px] font-bold text-slate-500 truncate">
                      ${escapeHtml(item.errorMessage || item.reconciliation?.summaryBadgeText || "Đang phân tích ảnh thẻ…")}
                    </div>
                  </div>
                  ${renderStatusPill(item)}
                </button>
              `
              )
              .join("")}
          </div>
        </div>
      `
      : `
        <div class="rounded-2xl border border-dashed border-slate-300 bg-white p-4 text-center space-y-1">
          <div class="text-2xl">📄</div>
          <p class="text-xs font-extrabold text-slate-700">Mẹo chụp rõ nét để AI đọc chính xác ngay lần đầu</p>
          <p class="text-[11px] text-slate-500 leading-relaxed">
            Trải phẳng 1 thẻ ở giữa khung hình, đủ ánh sáng, hạn chế lấp ló thẻ khác ở rìa. Ảnh gốc chỉ giữ tạm trên máy và tự xóa ngay sau khi xác nhận.
          </p>
        </div>
      `;

  return `
    <div class="space-y-3">
      <!-- Hàng nút thao tác chính ngang hàng: Camera gốc & Chọn nhiều ảnh -->
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <label for="score-scan-native-camera"
          class="cursor-pointer rounded-2xl bg-emerald-700 hover:bg-emerald-800 active:scale-[0.98] text-white px-4 py-4 shadow-sm flex flex-col items-center justify-center text-center gap-1 transition">
          <span class="text-2xl leading-none">📷</span>
          <span class="text-sm font-black">Chụp bằng Camera máy</span>
          <span class="text-[11px] font-semibold text-emerald-100">Lấy nét cận cảnh &amp; HDR tốt nhất</span>
          <input id="score-scan-native-camera" type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/*" capture="environment" class="sr-only" onchange="App.scoreScanHandleFiles(this)" />
        </label>

        <label for="score-scan-gallery-input"
          class="cursor-pointer rounded-2xl bg-sky-700 hover:bg-sky-800 active:scale-[0.98] text-white px-4 py-4 shadow-sm flex flex-col items-center justify-center text-center gap-1 transition">
          <span class="text-2xl leading-none">🖼️</span>
          <span class="text-sm font-black">Chọn nhiều ảnh từ Thư viện</span>
          <span class="text-[11px] font-semibold text-sky-100">Tải 1 loạt thẻ đã chụp sẵn</span>
          <input id="score-scan-gallery-input" type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/*" multiple class="sr-only" onchange="App.scoreScanHandleFiles(this)" />
        </label>
      </div>

      <!-- Khung Web Camera liên tiếp tùy chọn -->
      <div class="rounded-2xl border border-slate-200 bg-white p-3 space-y-2.5">
        <div class="flex items-center justify-between gap-2">
          <div>
            <div class="text-xs font-black text-slate-900">Camera liên tiếp trong ứng dụng (tùy chọn)</div>
            <div class="text-[11px] text-slate-500">Bật khi muốn chụp liên tục nhiều thẻ không rời màn hình</div>
          </div>
          <button type="button" onclick="App.scoreScanToggleCamera()"
            class="px-3 py-1.5 rounded-xl text-xs font-black whitespace-nowrap shrink-0 transition ${
              st.cameraActive
                ? "bg-rose-600 hover:bg-rose-700 text-white"
                : "bg-slate-900 hover:bg-slate-800 text-white"
            }">
            ${st.cameraActive ? "⏹ Tắt camera" : "▶ Bật camera"}
          </button>
        </div>
        ${st.cameraError ? `<div class="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs font-bold text-rose-800">${escapeHtml(st.cameraError)}</div>` : ""}
        ${cameraBox}
      </div>

      ${recentHtml}
    </div>
  `;
}

function renderPlayerSelectOptions(flights, selectedFlightId, selectedPlayerId) {
  const sorted = [...(Array.isArray(flights) ? flights : [])].sort(
    (a, b) => (Number(a.flightNumber) || 0) - (Number(b.flightNumber) || 0)
  );
  const currentVal = selectedFlightId && selectedPlayerId ? `${selectedFlightId}::${selectedPlayerId}` : "";

  const groups = sorted.map((fl) => {
    const flLabel = escapeHtml(fl.flightName || `Flight ${fl.flightNumber || ""}`);
    const comboLabel = escapeHtml(normalizeCourseComboId(fl.courseCombo || "AB"));
    const opts = (Array.isArray(fl.players) ? fl.players : [])
      .map((p) => {
        const val = `${fl.id}::${p.id}`;
        const selected = val === currentVal ? "selected" : "";
        const mark = Number(p.paperVerifiedAt) > 0 ? " ✓" : "";
        const ob = p.excluded ? " [OB]" : "";
        return `<option value="${escapeHtml(val)}" ${selected}>${escapeHtml(p.name || p.id)}${ob}${mark}</option>`;
      })
      .join("");
    return `<optgroup label="${flLabel} • Sân ${comboLabel}">${opts}</optgroup>`;
  });

  return `<option value="">-- Chọn golfer trong giải --</option>${groups.join("")}`;
}

function renderSelectedItemDetail(item, flights) {
  if (!item) return "";

  const rotation = Number(item.rotationDeg) || 0;
  const zoom = Number(item.zoomLevel) || 1;
  const previewBlock = item.previewUrl
    ? `
      <div class="sticky top-0 z-10 rounded-2xl border border-slate-300 bg-slate-950 overflow-hidden shadow-md">
        <div class="px-2.5 py-1.5 bg-slate-900 border-b border-slate-700 flex items-center justify-between gap-1.5 flex-wrap">
          <span class="text-[11px] font-black text-slate-200 truncate">Ảnh thẻ gốc (kéo để soi)</span>
          <div class="flex items-center gap-1 shrink-0">
            <button type="button" onclick="App.scoreScanRotateImage('${escapeJsStr(item.id)}', -90)"
              class="px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-[10px] font-black">↺ 90°</button>
            <button type="button" onclick="App.scoreScanRotateImage('${escapeJsStr(item.id)}', 90)"
              class="px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-[10px] font-black">↻ 90°</button>
            <button type="button" onclick="App.scoreScanZoomImage('${escapeJsStr(item.id)}', 'out')"
              class="px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-[10px] font-black">−</button>
            <span class="text-[10px] font-black text-amber-300 tabular-nums w-9 text-center">${Math.round(zoom * 100)}%</span>
            <button type="button" onclick="App.scoreScanZoomImage('${escapeJsStr(item.id)}', 'in')"
              class="px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-[10px] font-black">+</button>
            <button type="button" onclick="App.scoreScanZoomImage('${escapeJsStr(item.id)}', 'reset')"
              class="px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-slate-200 text-[10px] font-bold">1:1</button>
          </div>
        </div>
        <div class="overflow-auto touch-pan-x touch-pan-y max-h-[34vh] sm:max-h-[38vh] flex items-center justify-center bg-slate-950 p-2">
          <img src="${escapeHtml(item.previewUrl)}" alt="Ảnh thẻ điểm giấy"
            style="transform: rotate(${rotation}deg) scale(${zoom}); transform-origin: center center;"
            class="max-w-full max-h-[30vh] sm:max-h-[34vh] object-contain transition-transform duration-150 select-none" />
        </div>
      </div>
    `
    : `<div class="rounded-xl bg-slate-100 border border-slate-200 px-3 py-2 text-xs font-bold text-slate-500">Không còn ảnh xem trước trong bộ nhớ.</div>`;

  if (item.phase === "queued" || item.phase === "scanning") {
    return `
      <div class="space-y-3">
        ${previewBlock}
        <div class="rounded-2xl border border-sky-200 bg-sky-50 p-4 text-center space-y-2">
          <div class="text-sm font-black text-sky-900">${item.phase === "scanning" ? "AI đang đọc các ô số trên thẻ…" : "Đang chờ lượt xử lý…"}</div>
          <p class="text-xs text-sky-700">Bạn có thể tiếp tục chụp thẻ khác trong lúc chờ.</p>
          <button type="button" onclick="App.scoreScanDiscardItem('${escapeJsStr(item.id)}')"
            class="px-3 py-1.5 rounded-xl bg-white border border-slate-300 text-slate-700 text-xs font-bold">
            🗑️ Hủy thẻ này
          </button>
        </div>
      </div>
    `;
  }

  if (item.phase === "error") {
    return `
      <div class="space-y-3">
        ${previewBlock}
        <div class="rounded-2xl border border-rose-200 bg-rose-50 p-4 space-y-2.5">
          <div class="text-sm font-black text-rose-900">Không đọc được thẻ này</div>
          <p class="text-xs font-semibold text-rose-800">${escapeHtml(item.errorMessage || "Lỗi kết nối tới dịch vụ AI.")}</p>
          <div class="flex items-center gap-2 flex-wrap">
            <button type="button" onclick="App.scoreScanRetryItem('${escapeJsStr(item.id)}')"
              class="px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-black">
              🔄 Thử quét lại
            </button>
            <button type="button" onclick="App.scoreScanDiscardItem('${escapeJsStr(item.id)}')"
              class="px-3.5 py-2 rounded-xl bg-white border border-slate-300 text-slate-700 text-xs font-bold">
              🗑️ Bỏ qua / Chụp lại
            </button>
          </div>
        </div>
      </div>
    `;
  }

  const rec = item.reconciliation;
  const ext = item.extracted || {};
  const comboId = rec?.comboId || normalizeCourseComboId(item.matchedFlight?.courseCombo || "AB");
  const course = getCourseData(comboId);
  const frontHoles = (rec?.holeComparisons || []).slice(0, 9);
  const backHoles = (rec?.holeComparisons || []).slice(9, 18);

  const summaryToneCls =
    rec?.status === "DIFF_ACTION"
      ? "bg-rose-50 border-rose-300 text-rose-900"
      : rec?.status === "WARN_REVIEW"
        ? "bg-amber-50 border-amber-300 text-amber-950"
        : "bg-emerald-50 border-emerald-300 text-emerald-950";

  const detailListHtml = (rec?.summaryDetails || [])
    .map((line) => `<li class="text-xs font-semibold leading-snug">${escapeHtml(line)}</li>`)
    .join("");

  const hasAssignedPlayer = Boolean(item.matchedFlight?.id && item.matchedPlayer?.id);
  const canApplyScores = hasAssignedPlayer && (rec?.applyHoleCount || 0) > 0 && !rec?.flags?.courseComboMismatch;

  const grandTotals = rec?.totals || {};
  const cardGrandText =
    grandTotals.computedGrandGross !== null && grandTotals.computedGrandGross !== undefined
      ? `${grandTotals.computedGrandGross} (${grandTotals.computedGrandOver > 0 ? `+${grandTotals.computedGrandOver}` : grandTotals.computedGrandOver})`
      : "Thiếu hố";
  const writtenGrandText =
    grandTotals.writtenGrandGrossTotal !== null && grandTotals.writtenGrandGrossTotal !== undefined
      ? String(grandTotals.writtenGrandGrossTotal)
      : "–";

  return `
    <div class="space-y-3">
      ${previewBlock}

      <!-- Chọn / đổi golfer -->
      <div class="rounded-2xl border border-slate-200 bg-white p-3 space-y-2">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div class="text-xs font-black text-slate-800 flex items-center gap-1.5 flex-wrap">
            <span>Golfer trên tem:</span>
            <span class="text-emerald-800">${escapeHtml(ext.stickerPlayerNameRaw || ext.stickerPlayerNameLatin || "Không rõ")}</span>
            ${ext.stickerFlightNumber ? `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-black">FL ${ext.stickerFlightNumber}</span>` : ""}
            ${ext.handwrittenCaddieCode ? `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-bold">${escapeHtml(ext.handwrittenCaddieCode)}</span>` : ""}
          </div>
          ${renderConfidenceBadge(item.matchConfidence)}
        </div>
        <select onchange="App.scoreScanAssignPlayer('${escapeJsStr(item.id)}', this.value)"
          class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 focus:bg-white focus:border-emerald-600 text-base sm:text-sm font-black text-slate-900 outline-none">
          ${renderPlayerSelectOptions(flights, item.matchedFlight?.id, item.matchedPlayer?.id)}
        </select>
      </div>

      <!-- Hộp tóm tắt đối chiếu 3 tầng -->
      <div class="rounded-2xl border p-3 space-y-1.5 ${summaryToneCls}">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <span class="text-xs font-black">${escapeHtml(rec?.summaryBadgeText || "")}</span>
          <span class="text-[11px] font-bold tabular-nums">
            Tổng thẻ: ${escapeHtml(cardGrandText)} • Ghi tay: ${escapeHtml(writtenGrandText)}
          </span>
        </div>
        <ul class="list-disc pl-4 space-y-0.5">${detailListHtml}</ul>
      </div>

      <!-- Lưới đối chiếu 18 hố chia 2 nửa 9 hố (chạm sửa trực tiếp) -->
      <div class="space-y-2">
        ${renderNineHoleComparisonTable(course.frontNine.label, frontHoles, item.id)}
        ${renderNineHoleComparisonTable(course.backNine.label, backHoles, item.id)}
      </div>

      <!-- Bộ nút chốt 1 chạm -->
      <div class="rounded-2xl border border-slate-200 bg-white p-3 space-y-2">
        ${
          rec?.status === "DIFF_ACTION"
            ? `
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button type="button" onclick="App.scoreScanApplyCardScores('${escapeJsStr(item.id)}')"
                  ${canApplyScores && !item.busy ? "" : "disabled"}
                  class="px-3.5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs font-black shadow-xs transition">
                  📥 Cập nhật Live theo Thẻ giấy (${rec?.applyHoleCount || 0} hố)
                </button>
                <button type="button" onclick="App.scoreScanConfirmCleanItem('${escapeJsStr(item.id)}')"
                  ${hasAssignedPlayer && !item.busy ? "" : "disabled"}
                  class="px-3.5 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs font-black shadow-xs transition">
                  🛡️ Giữ nguyên Live &amp; Đánh dấu đã đối chiếu
                </button>
              </div>
            `
            : `
              <button type="button" onclick="App.scoreScanConfirmCleanItem('${escapeJsStr(item.id)}')"
                ${hasAssignedPlayer && !item.busy ? "" : "disabled"}
                class="w-full px-4 py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-45 disabled:cursor-not-allowed text-white text-sm font-black shadow-xs transition">
                ✅ Xác nhận đã đối chiếu
              </button>
            `
        }
        <div class="flex items-center justify-between gap-2 pt-0.5">
          <span class="text-[10px] font-bold text-slate-500">
            Chạm vào ô hàng "Thẻ" nếu mắt thường thấy số trên ảnh khác AI đọc.
          </span>
          <button type="button" onclick="App.scoreScanDiscardItem('${escapeJsStr(item.id)}')"
            ${item.busy ? "disabled" : ""}
            class="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold whitespace-nowrap shrink-0 transition">
            🗑️ Bỏ qua / Chụp lại
          </button>
        </div>
      </div>
    </div>
  `;
}

function renderQueueTab(st, flights, counts) {
  if (st.queue.length === 0) {
    return `
      <div class="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center space-y-2.5">
        <div class="text-3xl">📋</div>
        <div class="text-sm font-black text-slate-800">Hàng đợi đối chiếu đang trống</div>
        <p class="text-xs text-slate-500">Chụp thẻ hoặc chọn nhiều ảnh từ thư viện để bắt đầu đối chiếu tự động.</p>
        <button type="button" onclick="App.scoreScanSetTab('capture')"
          class="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-black transition">
          📷 Sang tab Chụp &amp; Tải ảnh
        </button>
      </div>
    `;
  }

  const sortedItems = [...st.queue].sort((a, b) => {
    const rankDiff = getItemSortRank(a) - getItemSortRank(b);
    if (rankDiff !== 0) return rankDiff;
    return (a.createdAt || 0) - (b.createdAt || 0);
  });

  const selectedItem =
    sortedItems.find((i) => i.id === st.selectedItemId) || sortedItems[0] || null;

  const batchBtn =
    counts.green > 0
      ? `
        <button type="button" onclick="App.scoreScanBatchConfirmGreen()"
          class="w-full px-4 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-sm font-black shadow-xs transition">
          ✅ Xác nhận tất cả ${counts.green} thẻ khớp 100%
        </button>
      `
      : "";

  const listHtml = sortedItems
    .map((item) => {
      const active = selectedItem && item.id === selectedItem.id;
      const borderCls = active
        ? "border-emerald-600 ring-2 ring-emerald-200 bg-emerald-50/60"
        : item.phase === "ready" && item.reconciliation?.status === "DIFF_ACTION"
          ? "border-rose-300 bg-rose-50/50 hover:bg-rose-50"
          : item.phase === "ready" && item.reconciliation?.status === "WARN_REVIEW"
            ? "border-amber-300 bg-amber-50/50 hover:bg-amber-50"
            : "border-slate-200 bg-white hover:bg-slate-50";

      const title =
        item.matchedPlayer?.name ||
        item.extracted?.stickerPlayerNameLatin ||
        item.extracted?.stickerPlayerNameRaw ||
        item.fileName ||
        "Thẻ điểm";
      const sub =
        item.phase === "error"
          ? item.errorMessage || "Lỗi quét"
          : item.reconciliation?.summaryBadgeText || (item.phase === "scanning" ? "Đang đọc AI…" : "Đang chờ xử lý…");

      return `
        <button type="button" onclick="App.scoreScanSelectItem('${escapeJsStr(item.id)}')"
          class="w-full text-left px-3 py-2 rounded-xl border transition flex items-center justify-between gap-2 ${borderCls}">
          <div class="min-w-0">
            <div class="text-xs font-black text-slate-900 truncate">${escapeHtml(title)}</div>
            <div class="text-[10px] font-bold text-slate-500 truncate">${escapeHtml(sub)}</div>
          </div>
          ${renderStatusPill(item)}
        </button>
      `;
    })
    .join("");

  return `
    <div class="space-y-3">
      ${batchBtn}
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
        <div class="lg:col-span-4 space-y-1.5 max-h-[28vh] lg:max-h-[68vh] overflow-y-auto pr-0.5">
          ${listHtml}
        </div>
        <div class="lg:col-span-8">
          ${renderSelectedItemDetail(selectedItem, flights)}
        </div>
      </div>
    </div>
  `;
}

function renderMissingTab(st, progress) {
  const query = String(st.missingQuery || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  const filteredGroups = progress.missingByFlight
    .map(({ flight, players }) => {
      if (!query) return { flight, players };
      const flMatch = String(flight.flightName || flight.flightNumber || "").toLowerCase().includes(query);
      if (flMatch) return { flight, players };
      const matchedPlayers = players.filter((p) => {
        const normName = String(p.name || "")
          .toLowerCase()
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "");
        return normName.includes(query);
      });
      return { flight, players: matchedPlayers };
    })
    .filter((g) => g.players.length > 0);

  const listHtml =
    filteredGroups.length > 0
      ? filteredGroups
          .map(({ flight, players }) => {
            const flLabel = escapeHtml(flight.flightName || `Flight ${flight.flightNumber || ""}`);
            const combo = escapeHtml(normalizeCourseComboId(flight.courseCombo || "AB"));
            return `
              <div class="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                <div class="px-3 py-2 bg-slate-100 border-b border-slate-200 flex items-center justify-between text-xs font-black text-slate-800">
                  <span>${flLabel} • Sân ${combo}</span>
                  <span class="text-[10px] font-bold text-amber-800">Còn ${players.length} thẻ</span>
                </div>
                <div class="divide-y divide-slate-100">
                  ${players
                    .map(
                      (p) => `
                      <div class="px-3 py-2 flex items-center justify-between gap-2">
                        <div class="min-w-0">
                          <div class="text-xs font-extrabold text-slate-900 truncate">${escapeHtml(p.name || p.id)}</div>
                          ${p.vga ? `<div class="text-[10px] font-mono text-slate-500">${escapeHtml(p.vga)}</div>` : ""}
                        </div>
                        <button type="button"
                          data-flight-id="${escapeHtml(flight.id)}"
                          data-player-id="${escapeHtml(p.id)}"
                          onclick="App.scoreScanTogglePlayerPaperVerified(this.dataset.flightId, this.dataset.playerId)"
                          class="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-emerald-800 text-[11px] font-black whitespace-nowrap shrink-0 transition">
                          ✓ Đánh dấu đã đối chiếu
                        </button>
                      </div>
                    `
                    )
                    .join("")}
                </div>
              </div>
            `;
          })
          .join("")
      : `<div class="rounded-2xl border border-slate-200 bg-white p-6 text-center text-xs font-bold text-emerald-700">${
          progress.missing === 0
            ? "🎉 Toàn bộ golfer tính điểm đều đã được đánh dấu đối chiếu thẻ giấy."
            : "Không tìm thấy golfer phù hợp từ khóa."
        }</div>`;

  return `
    <div class="space-y-3">
      <div class="rounded-2xl border border-slate-200 bg-white p-3 space-y-2">
        <div class="text-xs font-black text-slate-800">Danh sách golfer chưa nộp / chưa đối chiếu thẻ giấy (chỉ để nhắc việc)</div>
        <input id="score-scan-missing-search" type="text"
          value="${escapeHtml(st.missingQuery || "")}"
          placeholder="Tìm theo tên golfer hoặc số nhóm..."
          oninput="App.scoreScanFilterMissing(this.value)"
          class="w-full px-3 py-2 rounded-xl border border-slate-300 focus:border-emerald-600 text-base sm:text-xs font-bold text-slate-900 outline-none" />
      </div>
      <div class="space-y-2.5">${listHtml}</div>
    </div>
  `;
}

export const adminScorecardScanMixin = {
  renderScorecardScanModal(app) {
    this.ensureMounted();
    const modal = document.getElementById("modal-scorecard-scan");
    const body = document.getElementById("scorecard-scan-modal-body");
    if (!modal || !body) return;

    const st = app.state.scorecardScan;
    if (!st || !st.open) {
      modal.classList.add("hidden");
      return;
    }
    modal.classList.remove("hidden");

    const flights = Array.isArray(app.state.tournament?.flights) ? app.state.tournament.flights : [];
    const progress = getPaperProgress(flights);
    const counts = getScanCounts(st.queue);

    // Giữ lại caret nếu đang gõ trong ô tìm kiếm danh sách chưa nộp thẻ
    const activeEl = typeof document !== "undefined" ? document.activeElement : null;
    const preserveMissingFocus = activeEl && activeEl.id === "score-scan-missing-search";
    const selStart = preserveMissingFocus ? activeEl.selectionStart : null;
    const selEnd = preserveMissingFocus ? activeEl.selectionEnd : null;

    const tabCaptureCls =
      st.activeTab === "capture"
        ? "bg-emerald-700 text-white shadow-xs"
        : "bg-white text-slate-700 hover:bg-slate-100 border border-slate-200";
    const tabQueueCls =
      st.activeTab === "queue"
        ? "bg-emerald-700 text-white shadow-xs"
        : "bg-white text-slate-700 hover:bg-slate-100 border border-slate-200";
    const tabMissingCls =
      st.activeTab === "missing"
        ? "bg-emerald-700 text-white shadow-xs"
        : "bg-white text-slate-700 hover:bg-slate-100 border border-slate-200";

    const tabContentHtml =
      st.activeTab === "queue"
        ? renderQueueTab(st, flights, counts)
        : st.activeTab === "missing"
          ? renderMissingTab(st, progress)
          : renderCaptureTab(st, counts);

    body.innerHTML = `
      <div class="space-y-3">
        <!-- Thanh tiến độ thu thẻ (tham khảo, không chặn chốt OFFICIAL) -->
        <div class="rounded-2xl border border-emerald-200 bg-emerald-50/80 p-3 space-y-2">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <div class="text-xs sm:text-sm font-black text-emerald-950 tabular-nums">
                Đã đối chiếu thẻ giấy: ${progress.verified} / ${progress.total} golfer (${progress.pct}%)
              </div>
              <div class="text-[11px] font-semibold text-emerald-800">
                Công cụ hỗ trợ đối chiếu — không chặn thao tác nhập điểm hay chốt OFFICIAL.
              </div>
            </div>
            ${
              progress.missing > 0
                ? `<button type="button" onclick="App.scoreScanSetTab('missing')"
                    class="px-2.5 py-1.5 rounded-xl bg-white hover:bg-amber-50 border border-amber-300 text-amber-900 text-[11px] font-black whitespace-nowrap shrink-0 transition">
                    Xem ${progress.missing} người chưa nộp thẻ
                  </button>`
                : `<span class="px-2.5 py-1 rounded-full bg-emerald-700 text-white text-[11px] font-black">Đã đối chiếu đủ 100%</span>`
            }
          </div>
          <div class="w-full h-2 rounded-full bg-emerald-200/80 overflow-hidden">
            <div class="h-full bg-emerald-600 transition-all duration-200" style="width: ${progress.pct}%"></div>
          </div>
        </div>

        <!-- Thanh chuyển 3 tab -->
        <div class="grid grid-cols-3 gap-1.5">
          <button type="button" onclick="App.scoreScanSetTab('capture')"
            class="px-2 py-2 rounded-xl text-[11px] sm:text-xs font-black transition ${tabCaptureCls}">
            📷 Chụp &amp; Tải
          </button>
          <button type="button" onclick="App.scoreScanSetTab('queue')"
            class="px-2 py-2 rounded-xl text-[11px] sm:text-xs font-black transition ${tabQueueCls}">
            📋 Hàng đợi (${counts.total})
          </button>
          <button type="button" onclick="App.scoreScanSetTab('missing')"
            class="px-2 py-2 rounded-xl text-[11px] sm:text-xs font-black transition ${tabMissingCls}">
            📝 Thiếu (${progress.missing})
          </button>
        </div>

        ${
          counts.total > 0
            ? `<div class="px-3 py-1.5 rounded-xl bg-slate-900 text-white text-[11px] font-bold flex items-center justify-between gap-2 flex-wrap">
                <span>Đang xử lý ngầm: <span class="text-sky-300 font-black tabular-nums">${counts.processing}</span></span>
                <span>Chờ duyệt: <span class="font-black tabular-nums">${counts.ready}</span> (<span class="text-rose-300">${counts.red} đỏ</span> • <span class="text-amber-300">${counts.yellow} vàng</span> • <span class="text-emerald-300">${counts.green} xanh</span>${counts.failed > 0 ? ` • <span class="text-slate-300">${counts.failed} lỗi</span>` : ""})</span>
              </div>`
            : ""
        }

        ${tabContentHtml}
      </div>
    `;

    if (preserveMissingFocus) {
      const nextInput = document.getElementById("score-scan-missing-search");
      if (nextInput) {
        nextInput.focus();
        if (selStart !== null && selEnd !== null && typeof nextInput.setSelectionRange === "function") {
          nextInput.setSelectionRange(selStart, selEnd);
        }
      }
    }
  }
};
