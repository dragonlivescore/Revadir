/**
 * ============================================================================
 * ADMIN ACTIONS — QUÉT & ĐỐI CHIẾU THẺ ĐIỂM GIẤY BẰNG AI (MOBILE)
 * ============================================================================
 * - Nằm trong chunk lazy `admin-actions` (0 KB thêm vào `core-shell`).
 * - Nén ảnh màu trên Canvas về cạnh dài tối đa `2048px`, JPEG `0.82`.
 * - Xóa ngay `imageBase64` sau khi gửi Worker; `URL.revokeObjectURL` ngay khi
 *   xác nhận hoặc xóa thẻ để chống tràn RAM trên iOS Safari.
 * - Hàng đợi tuần tự `concurrency = 1`, nghỉ 7 giây giữa các thẻ để chạy êm gói Free
 *   và tự chờ 15 giây thử lại 1 lần nếu gặp HTTP 429.
 * - Luôn tắt `MediaStream` camera ở mọi điểm thoát; KHÔNG dùng Wake Lock.
 * - Tự mở khóa Flight tạm thời nếu dính `autoLock` trước khi gọi
 *   `DataService.setFlightBulkScores()` (chỉ khi giải chưa OFFICIAL/ARCHIVED).
 */

import { normalizeActiveCourseCombos } from "../../config/courses.js";
import { StrokePlayEngine, isStrokePlayFormat } from "../../engines/stroke-play-engine.js";
import { DataService } from "../../services/data-service.js";
import { getAdminUI, loadAdminUI } from "../helpers.js";
import { createLogger } from "../../utils/logger.js";
import {
  buildCompactRosterHints,
  matchScannedGolferToRoster,
  reconcileScannedScorecard,
  recomputeReconciliationWithEditedCardGross
} from "../../ui/admin/scorecard-scan-model.js";

const log = createLogger("admin-scorecard-scan");

const SCAN_MAX_EDGE_PX = 2048;
const SCAN_JPEG_QUALITY = 0.82;
const SCAN_CONCURRENCY = 1;
const SCAN_INTER_CARD_DELAY_MS = 7000;
const SCAN_RATE_LIMIT_RETRY_DELAY_MS = 15000;
const SCAN_RATE_LIMIT_MAX_RETRIES = 1;
const SCAN_FETCH_TIMEOUT_MS = 50000;

let _scanCameraStream = null;
let _scanVisibilityHandler = null;
let _scanActiveWorkers = 0;
let _scanSeq = 0;
let _scanSessionToken = 0;
let _scanNextAllowedAt = 0;
let _scanPumpTimer = null;
const _scanAbortControllers = new Set();

function clearScanPumpTimer() {
  if (_scanPumpTimer) {
    clearTimeout(_scanPumpTimer);
    _scanPumpTimer = null;
  }
}

function ensureScanState(app) {
  if (!app.state.scorecardScan) {
    app.state.scorecardScan = {
      open: false,
      activeTab: "capture",
      cameraActive: false,
      cameraError: "",
      queue: [],
      selectedItemId: "",
      missingQuery: ""
    };
  }
  return app.state.scorecardScan;
}

function revokeItemMedia(item) {
  if (!item) return;
  if (item.previewUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    try {
      URL.revokeObjectURL(item.previewUrl);
    } catch (_) {}
  }
  item.previewUrl = "";
  item.compressedBlob = null;
}

function stopCameraStream(app) {
  if (_scanCameraStream) {
    try {
      _scanCameraStream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch (_) {}
      });
    } catch (_) {}
    _scanCameraStream = null;
  }
  if (typeof document !== "undefined") {
    const videoEl = document.getElementById("score-scan-video");
    if (videoEl) {
      try {
        videoEl.srcObject = null;
      } catch (_) {}
    }
  }
  if (app?.state?.scorecardScan) {
    app.state.scorecardScan.cameraActive = false;
  }
}

function attachVisibilityGuard(app) {
  if (_scanVisibilityHandler || typeof document === "undefined") return;
  _scanVisibilityHandler = () => {
    if (document.hidden) {
      const hadCam = Boolean(_scanCameraStream);
      stopCameraStream(app);
      if (hadCam && app.state.scorecardScan?.open) {
        getAdminUI()?.renderScorecardScanModal?.(app);
      }
    }
  };
  document.addEventListener("visibilitychange", _scanVisibilityHandler);
}

function detachVisibilityGuard() {
  if (_scanVisibilityHandler && typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", _scanVisibilityHandler);
  }
  _scanVisibilityHandler = null;
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Không đọc được dữ liệu ảnh nén."));
    reader.onload = () => {
      const dataUrl = String(reader.result || "");
      const commaIdx = dataUrl.indexOf(",");
      resolve(commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl);
    };
    reader.readAsDataURL(blob);
  });
}

function canvasToJpegBlob(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Không nén được ảnh thẻ điểm."));
      },
      "image/jpeg",
      quality
    );
  });
}

async function loadImageSource(fileOrBlob) {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(fileOrBlob);
      return {
        drawable: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        dispose: () => {
          try {
            bitmap.close();
          } catch (_) {}
        }
      };
    } catch (_) {
      // Fallback sang <img>
    }
  }
  return new Promise((resolve, reject) => {
    const tempUrl = URL.createObjectURL(fileOrBlob);
    const img = new Image();
    img.onload = () => {
      resolve({
        drawable: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        dispose: () => {
          img.src = "";
          try {
            URL.revokeObjectURL(tempUrl);
          } catch (_) {}
        }
      });
    };
    img.onerror = () => {
      try {
        URL.revokeObjectURL(tempUrl);
      } catch (_) {}
      const isHeic =
        /\.(heic|heif)$/i.test(String(fileOrBlob?.name || "")) ||
        /image\/hei[cf]/i.test(String(fileOrBlob?.type || ""));
      reject(
        new Error(
          isHeic
            ? "Trình duyệt máy tính này không giải mã được ảnh iPhone (.HEIC/.HEIF). Vui lòng mở quét trên iPhone/Safari hoặc đổi ảnh sang JPG/PNG!"
            : "Không mở được tệp ảnh đã chọn."
        )
      );
    };
    img.src = tempUrl;
  });
}

async function compressScorecardImage(source) {
  const isVideo = typeof HTMLVideoElement !== "undefined" && source instanceof HTMLVideoElement;
  let loaded = null;
  try {
    let srcW = 0;
    let srcH = 0;
    let drawable = null;

    if (isVideo) {
      srcW = source.videoWidth || 0;
      srcH = source.videoHeight || 0;
      drawable = source;
    } else {
      loaded = await loadImageSource(source);
      srcW = loaded.width;
      srcH = loaded.height;
      drawable = loaded.drawable;
    }

    if (!srcW || !srcH) {
      throw new Error("Kích thước ảnh không hợp lệ.");
    }

    const scale = Math.min(1, SCAN_MAX_EDGE_PX / Math.max(srcW, srcH));
    const dstW = Math.max(1, Math.round(srcW * scale));
    const dstH = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement("canvas");
    canvas.width = dstW;
    canvas.height = dstH;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Trình duyệt không hỗ trợ nén ảnh Canvas.");
    ctx.drawImage(drawable, 0, 0, dstW, dstH);

    const compressedBlob = await canvasToJpegBlob(canvas, SCAN_JPEG_QUALITY);
    canvas.width = 0;
    canvas.height = 0;

    const previewUrl = URL.createObjectURL(compressedBlob);
    return { compressedBlob, previewUrl };
  } finally {
    if (loaded) loaded.dispose();
  }
}

async function resolveScanRequestTarget() {
  const headers = { "Content-Type": "application/json" };
  let pbBase = "";
  try {
    const pbAdapter = await import("../../services/pocketbase-adapter.js");
    const pbState = pbAdapter?.getAuthState?.();
    const pbCfg = pbAdapter?.getPocketBaseConfig?.();
    pbBase = String(pbCfg?.pocketbaseUrl || "")
      .trim()
      .replace(/\/+$/, "");
    if (pbState?.isAuthenticated && pbState?.token) {
      headers.Authorization = `Bearer ${pbState.token}`;
    }
  } catch (_) {}

  // Khi có phiên PocketBase + URL VPS: gọi thẳng VPS Việt Nam (không gắn X-Firebase-Id-Token để tránh lỗi CORS preflight)
  if (pbBase && headers.Authorization) {
    return {
      endpoint: `${pbBase}/api/dgl/admin/scan-scorecard`,
      headers
    };
  }

  try {
    const fbUser = DataService?.auth?.currentUser;
    if (fbUser && typeof fbUser.getIdToken === "function") {
      const idToken = await fbUser.getIdToken(false);
      if (idToken) {
        headers["X-Firebase-Id-Token"] = idToken;
      }
    }
  } catch (_) {}

  return {
    endpoint: "/api/admin/scan-scorecard",
    headers
  };
}

function getLatestFlightAndPlayer(app, flightId, playerId) {
  const flights = Array.isArray(app.state.tournament?.flights) ? app.state.tournament.flights : [];
  const flight = flights.find((f) => f.id === flightId) || null;
  const player = flight ? (flight.players || []).find((p) => p.id === playerId) || null : null;
  return { flight, player };
}

function refreshScoreEntryIfOpen(app, flightId = "") {
  const se = app.state.scoreEntry;
  if (!se || !se.open) return;
  const ui = getAdminUI();
  if (!ui) return;
  if (flightId && se.flightId === flightId) {
    const { flight } = getLatestFlightAndPlayer(app, flightId, "");
    if (flight && typeof ui.renderScoreEntryGrid === "function") {
      // Đồng bộ paperVerifiedAt mới vào playerDrafts & playerBaseline mà không mất thay đổi nháp
      const liveById = new Map((flight.players || []).map((p) => [p.id, p]));
      if (Array.isArray(se.playerDrafts)) {
        se.playerDrafts = se.playerDrafts.map((p) => {
          const live = liveById.get(p.id);
          return live ? { ...p, paperVerifiedAt: Number(live.paperVerifiedAt) || 0 } : p;
        });
      }
      if (Array.isArray(se.playerBaseline)) {
        se.playerBaseline = se.playerBaseline.map((p) => {
          const live = liveById.get(p.id);
          return live ? { ...p, paperVerifiedAt: Number(live.paperVerifiedAt) || 0 } : p;
        });
      }
      ui.renderScoreEntryGrid(app);
    }
  }
}

function renderModalIfOpen(app) {
  if (app.state.scorecardScan?.open) {
    getAdminUI()?.renderScorecardScanModal?.(app);
  }
}

function pumpScanQueue(app) {
  const st = ensureScanState(app);
  if (_scanActiveWorkers >= SCAN_CONCURRENCY) return;
  const nextItem = st.queue.find((item) => item.phase === "queued");
  if (!nextItem) {
    clearScanPumpTimer();
    return;
  }
  const waitMs = _scanNextAllowedAt - Date.now();
  if (waitMs > 0) {
    clearScanPumpTimer();
    const capturedSession = _scanSessionToken;
    _scanPumpTimer = setTimeout(() => {
      _scanPumpTimer = null;
      if (capturedSession === _scanSessionToken) {
        pumpScanQueue(app);
      }
    }, waitMs);
    return;
  }
  clearScanPumpTimer();
  runScanWorker(app, nextItem, _scanSessionToken);
}

async function runScanWorker(app, item, sessionToken) {
  const st = ensureScanState(app);
  _scanActiveWorkers++;
  item.phase = "scanning";
  item.errorMessage = "";
  renderModalIfOpen(app);

  let imageBase64 = "";
  let sentApiRequest = false;
  let fetchController = null;
  let fetchTimeoutId = null;
  let timedOut = false;
  try {
    if (!item.compressedBlob) {
      throw new Error("Không còn dữ liệu ảnh để gửi quét.");
    }
    const slug = String(app.state.currentSlug || DataService.tournamentSlug || "").trim();
    const settings = app.state.tournament?.settings || {};
    const flights = Array.isArray(app.state.tournament?.flights) ? app.state.tournament.flights : [];
    const activeCombos = normalizeActiveCourseCombos(settings.activeCourseCombos, settings.courseCombo);
    const rosterHints = buildCompactRosterHints(flights, settings);

    imageBase64 = await blobToBase64(item.compressedBlob);
    if (sessionToken !== _scanSessionToken || !st.queue.includes(item)) {
      return;
    }
    const { endpoint, headers } = await resolveScanRequestTarget();
    if (sessionToken !== _scanSessionToken || !st.queue.includes(item)) {
      return;
    }

    fetchController = typeof AbortController === "function" ? new AbortController() : null;
    if (fetchController) {
      _scanAbortControllers.add(fetchController);
      fetchTimeoutId = setTimeout(() => {
        timedOut = true;
        try {
          fetchController.abort();
        } catch (_) {}
      }, SCAN_FETCH_TIMEOUT_MS);
    }

    sentApiRequest = true;
    const resp = await fetch(endpoint, {
      method: "POST",
      headers,
      signal: fetchController ? fetchController.signal : undefined,
      body: JSON.stringify({
        slug,
        mimeType: "image/jpeg",
        imageBase64,
        activeCombos,
        rosterHints
      })
    });

    // Xóa ngay chuỗi imageBase64 sau fetch để giải phóng RAM trên iOS Safari
    imageBase64 = "";

    const data = await resp.json().catch(() => null);

    // Nếu người dùng đã rời giải hoặc xóa thẻ trong lúc chờ phản hồi -> bỏ qua an toàn
    if (sessionToken !== _scanSessionToken || !st.queue.includes(item)) {
      return;
    }

    const isRateLimited =
      resp.status === 429 || data?.errorCode === "SCAN_QUOTA_EXCEEDED" || data?.errorCode === "RATE_LIMITED";
    if (isRateLimited && (Number(item.rateLimitRetries) || 0) < SCAN_RATE_LIMIT_MAX_RETRIES) {
      const retryAfterSec = Number(resp.headers?.get("Retry-After") || 0);
      const retryWaitMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(60_000, Math.max(SCAN_RATE_LIMIT_RETRY_DELAY_MS, Math.ceil(retryAfterSec * 1000)))
          : SCAN_RATE_LIMIT_RETRY_DELAY_MS;
      item.rateLimitRetries = (Number(item.rateLimitRetries) || 0) + 1;
      item.phase = "queued";
      item.errorMessage = "";
      _scanNextAllowedAt = Math.max(_scanNextAllowedAt, Date.now() + retryWaitMs);
      return;
    }

    if (!resp.ok || !data?.ok || !data?.extracted) {
      throw new Error(data?.message || `Quét thẻ thất bại (HTTP ${resp.status}).`);
    }

    const latestFlights = Array.isArray(app.state.tournament?.flights) ? app.state.tournament.flights : [];
    const latestSettings = app.state.tournament?.settings || {};
    const match = matchScannedGolferToRoster(data.extracted, latestFlights, latestSettings);
    const reconciliation = reconcileScannedScorecard({
      extracted: data.extracted,
      flight: match.matchedFlight,
      player: match.matchedPlayer,
      settings: latestSettings,
      matchConfidence: match.confidence
    });

    item.phase = "ready";
    item.extracted = data.extracted;
    item.matchedFlight = match.matchedFlight;
    item.matchedPlayer = match.matchedPlayer;
    item.matchConfidence = match.confidence;
    item.reconciliation = reconciliation;
    item.rotationDeg = Number(data.extracted.orientationDegrees) || 0;
    item.zoomLevel = 1;

    if (!st.selectedItemId) {
      st.selectedItemId = item.id;
    }
  } catch (err) {
    imageBase64 = "";
    if (sessionToken === _scanSessionToken && st.queue.includes(item)) {
      item.phase = "error";
      item.errorMessage = timedOut
        ? "Quá thời gian chờ phản hồi AI (50 giây) — vui lòng bấm quét lại."
        : err?.message || "Không kết nối được dịch vụ AI quét thẻ.";
      log.logError(err, { details: { action: "scoreScanWorker", timedOut } });
    }
  } finally {
    imageBase64 = "";
    if (fetchTimeoutId) {
      clearTimeout(fetchTimeoutId);
      fetchTimeoutId = null;
    }
    if (fetchController) {
      _scanAbortControllers.delete(fetchController);
      fetchController = null;
    }
    if (sessionToken === _scanSessionToken) {
      if (sentApiRequest) {
        _scanNextAllowedAt = Math.max(_scanNextAllowedAt, Date.now() + SCAN_INTER_CARD_DELAY_MS);
      }
      _scanActiveWorkers = Math.max(0, _scanActiveWorkers - 1);
      renderModalIfOpen(app);
      pumpScanQueue(app);
    }
  }
}

export const adminScorecardScanActionsMixin = {
  async openScorecardScanModal() {
    if (!this.state.adminUnlocked && !this.state.systemAdminLoggedIn) {
      this.showToast("Vui lòng mở khóa quyền Quản trị trước khi quét thẻ điểm.");
      return;
    }
    const settings = this.state.tournament?.settings || {};
    if (!isStrokePlayFormat(settings.formatType)) {
      this.showToast("Tính năng quét thẻ giấy chỉ hỗ trợ các thể thức Đấu Gậy.");
      return;
    }
    let ui = null;
    try {
      ui = await loadAdminUI();
    } catch (err) {
      log.logError(err, { details: { action: "openScorecardScanModal" } });
      this.showToast("Không tải được giao diện Quét thẻ điểm. Vui lòng thử lại.");
      return;
    }
    const st = ensureScanState(this);
    st.open = true;
    st.cameraError = "";
    attachVisibilityGuard(this);
    ui.renderScorecardScanModal(this);
  },

  closeScorecardScanModal() {
    stopCameraStream(this);
    const st = this.state?.scorecardScan;
    if (st) {
      st.open = false;
      st.cameraError = "";
    }
    const modal =
      typeof document !== "undefined" ? document.getElementById("modal-scorecard-scan") : null;
    if (modal) modal.classList.add("hidden");
  },

  scoreScanCleanup() {
    _scanSessionToken++;
    clearScanPumpTimer();
    _scanNextAllowedAt = 0;
    _scanAbortControllers.forEach((ctrl) => {
      try {
        ctrl.abort();
      } catch (_) {}
    });
    _scanAbortControllers.clear();
    _scanActiveWorkers = 0;
    stopCameraStream(this);
    detachVisibilityGuard();
    const st = this.state?.scorecardScan;
    if (st) {
      if (Array.isArray(st.queue)) {
        st.queue.forEach((item) => revokeItemMedia(item));
      }
      st.open = false;
      st.queue = [];
      st.selectedItemId = "";
      st.missingQuery = "";
      st.cameraError = "";
    }
    const modal =
      typeof document !== "undefined" ? document.getElementById("modal-scorecard-scan") : null;
    if (modal) modal.classList.add("hidden");
  },

  scoreScanSetTab(tab) {
    const st = ensureScanState(this);
    const nextTab = tab === "queue" || tab === "missing" ? tab : "capture";
    if (nextTab !== "capture") {
      stopCameraStream(this);
    }
    st.activeTab = nextTab;
    renderModalIfOpen(this);
  },

  async scoreScanToggleCamera() {
    const st = ensureScanState(this);
    if (st.cameraActive || _scanCameraStream) {
      stopCameraStream(this);
      st.cameraError = "";
      renderModalIfOpen(this);
      return;
    }
    if (!navigator?.mediaDevices?.getUserMedia) {
      st.cameraError =
        "Trình duyệt chưa hỗ trợ camera trực tiếp. Hãy dùng nút 'Chụp bằng Camera máy' ở trên.";
      renderModalIfOpen(this);
      return;
    }

    st.cameraError = "";
    const token = _scanSessionToken;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1920 },
          height: { ideal: 1080 }
        },
        audio: false
      });

      if (token !== _scanSessionToken || !st.open || st.activeTab !== "capture") {
        stream.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch (_) {}
        });
        return;
      }

      _scanCameraStream = stream;
      st.cameraActive = true;
      renderModalIfOpen(this);

      const videoEl = document.getElementById("score-scan-video");
      if (videoEl) {
        videoEl.srcObject = stream;
        if (typeof videoEl.play === "function") {
          await videoEl.play().catch(() => {});
        }
      }
    } catch (err) {
      stopCameraStream(this);
      st.cameraError =
        err?.name === "NotAllowedError"
          ? "Chưa cấp quyền Camera cho trình duyệt. Bạn vẫn có thể dùng nút 'Chụp bằng Camera máy'."
          : "Không mở được camera trực tiếp. Hãy dùng nút 'Chụp bằng Camera máy' hoặc 'Chọn nhiều ảnh'.";
      renderModalIfOpen(this);
    }
  },

  async scoreScanCaptureFromVideo() {
    const videoEl =
      typeof document !== "undefined" ? document.getElementById("score-scan-video") : null;
    if (!videoEl || !videoEl.videoWidth || !videoEl.videoHeight) {
      this.showToast("Camera chưa sẵn sàng, vui lòng chờ giây lát.");
      return;
    }
    try {
      const { compressedBlob, previewUrl } = await compressScorecardImage(videoEl);
      const st = ensureScanState(this);
      const item = {
        id: `scan_${Date.now()}_${++_scanSeq}`,
        fileName: `Ảnh chụp #${_scanSeq}`,
        createdAt: Date.now(),
        phase: "queued",
        compressedBlob,
        previewUrl,
        rotationDeg: 0,
        zoomLevel: 1,
        extracted: null,
        matchedFlight: null,
        matchedPlayer: null,
        matchConfidence: "low",
        reconciliation: null,
        errorMessage: "",
        busy: false
      };
      st.queue.push(item);
      if (!st.selectedItemId) st.selectedItemId = item.id;
      this.showToast("📸 Đã thêm thẻ vào hàng đợi xử lý ngầm.");
      renderModalIfOpen(this);
      pumpScanQueue(this);
    } catch (err) {
      this.showToast(`⚠️ ${err?.message || "Chụp ảnh thất bại."}`);
    }
  },

  async scoreScanHandleFiles(inputEl) {
    const files = Array.from(inputEl?.files || []);
    if (inputEl) inputEl.value = "";
    if (files.length === 0) return;

    const st = ensureScanState(this);
    let addedCount = 0;
    let failedCount = 0;
    let firstErrorMsg = "";

    for (const file of files) {
      try {
        const { compressedBlob, previewUrl } = await compressScorecardImage(file);
        const item = {
          id: `scan_${Date.now()}_${++_scanSeq}`,
          fileName: file.name || `Ảnh thẻ #${_scanSeq}`,
          createdAt: Date.now(),
          phase: "queued",
          compressedBlob,
          previewUrl,
          rotationDeg: 0,
          zoomLevel: 1,
          extracted: null,
          matchedFlight: null,
          matchedPlayer: null,
          matchConfidence: "low",
          reconciliation: null,
          errorMessage: "",
          rateLimitRetries: 0,
          busy: false
        };
        st.queue.push(item);
        if (!st.selectedItemId) st.selectedItemId = item.id;
        addedCount++;
      } catch (err) {
        failedCount++;
        const msg = String(err?.message || "").trim();
        if (msg && (!firstErrorMsg || (/HEIC/i.test(msg) && !/HEIC/i.test(firstErrorMsg)))) {
          firstErrorMsg = msg;
        }
        log.logError(err, { details: { action: "scoreScanCompressFile" } });
      }
    }

    if (addedCount > 0) {
      renderModalIfOpen(this);
      pumpScanQueue(this);
    }
    if (addedCount > 0 && failedCount > 0) {
      const detail = firstErrorMsg ? ` (${firstErrorMsg})` : "";
      this.showToast(`📷 Đã thêm ${addedCount} ảnh; ${failedCount} ảnh lỗi${detail}`, { durationMs: 5200 });
    } else if (addedCount > 0) {
      this.showToast(`📷 Đã thêm ${addedCount} ảnh vào hàng đợi quét AI.`);
    } else if (failedCount > 0) {
      const errText = firstErrorMsg
        ? failedCount === 1
          ? `⚠️ ${firstErrorMsg}`
          : `⚠️ Có ${failedCount} ảnh không đọc được (${firstErrorMsg})`
        : `⚠️ Có ${failedCount} ảnh không đọc được, vui lòng thử chọn lại.`;
      this.showToast(errText, { durationMs: 5200 });
    }
  },

  scoreScanSelectItem(itemId) {
    const st = ensureScanState(this);
    st.selectedItemId = itemId;
    if (st.activeTab !== "queue") {
      stopCameraStream(this);
      st.activeTab = "queue";
    }
    renderModalIfOpen(this);
  },

  scoreScanRotateImage(itemId, deltaDeg = 90) {
    const st = ensureScanState(this);
    const item = st.queue.find((i) => i.id === itemId);
    if (!item) return;
    const next = ((Number(item.rotationDeg) || 0) + Number(deltaDeg || 0)) % 360;
    item.rotationDeg = next < 0 ? next + 360 : next;
    renderModalIfOpen(this);
  },

  scoreScanZoomImage(itemId, action = "in") {
    const st = ensureScanState(this);
    const item = st.queue.find((i) => i.id === itemId);
    if (!item) return;
    const cur = Number(item.zoomLevel) || 1;
    if (action === "reset") item.zoomLevel = 1;
    else if (action === "in") item.zoomLevel = Math.min(3, Math.round((cur + 0.35) * 100) / 100);
    else if (action === "out") item.zoomLevel = Math.max(1, Math.round((cur - 0.35) * 100) / 100);
    renderModalIfOpen(this);
  },

  scoreScanAssignPlayer(itemId, compositeValue) {
    const st = ensureScanState(this);
    const item = st.queue.find((i) => i.id === itemId);
    if (!item || !item.extracted) return;

    const raw = String(compositeValue || "");
    const sepIdx = raw.indexOf("::");
    if (sepIdx <= 0) {
      item.matchedFlight = null;
      item.matchedPlayer = null;
      item.matchConfidence = "low";
    } else {
      const flightId = raw.slice(0, sepIdx);
      const playerId = raw.slice(sepIdx + 2);
      const { flight, player } = getLatestFlightAndPlayer(this, flightId, playerId);
      item.matchedFlight = flight;
      item.matchedPlayer = player;
      item.matchConfidence = flight && player ? "high" : "low";
    }

    item.reconciliation = reconcileScannedScorecard({
      extracted: item.extracted,
      flight: item.matchedFlight,
      player: item.matchedPlayer,
      settings: this.state.tournament?.settings || {},
      matchConfidence: item.matchConfidence
    });
    renderModalIfOpen(this);
  },

  scoreScanEditCardHole(itemId, holeNumber, rawValue) {
    const st = ensureScanState(this);
    const item = st.queue.find((i) => i.id === itemId);
    if (!item || !item.reconciliation) return;

    item.reconciliation = recomputeReconciliationWithEditedCardGross(
      item.reconciliation,
      holeNumber,
      rawValue
    );
    if (item.reconciliation?._context?.extracted) {
      item.extracted = item.reconciliation._context.extracted;
    }
    renderModalIfOpen(this);
  },

  async scoreScanConfirmCleanItem(itemId) {
    const st = ensureScanState(this);
    const item = st.queue.find((i) => i.id === itemId);
    if (!item || item.busy) return;
    const flightId = item.matchedFlight?.id;
    const playerId = item.matchedPlayer?.id;
    if (!flightId || !playerId) {
      this.showToast("Vui lòng chọn golfer trước khi xác nhận.");
      return;
    }

    item.busy = true;
    renderModalIfOpen(this);
    try {
      await DataService.setFlightPlayersPaperVerified(flightId, [playerId], true);
      const playerName = item.matchedPlayer?.name || "golfer";
      revokeItemMedia(item);
      st.queue = st.queue.filter((i) => i.id !== itemId);
      if (st.selectedItemId === itemId) st.selectedItemId = "";
      refreshScoreEntryIfOpen(this, flightId);
      this.showToast(`✅ Đã đánh dấu đối chiếu thẻ giấy cho ${playerName}.`);
    } catch (err) {
      item.busy = false;
      this.showToast(`⚠️ ${err?.userMessage || err?.message || "Lưu trạng thái thất bại."}`);
    }
    renderModalIfOpen(this);
  },

  async scoreScanApplyCardScores(itemId) {
    const st = ensureScanState(this);
    const item = st.queue.find((i) => i.id === itemId);
    if (!item || item.busy) return;
    const flightId = item.matchedFlight?.id;
    const playerId = item.matchedPlayer?.id;
    const rec = item.reconciliation;
    if (!flightId || !playerId || !rec || rec.applyHoleCount === 0) {
      this.showToast("Không có hố lệch cần cập nhật.");
      return;
    }

    const settings = this.state.tournament?.settings || {};
    const resultStatus = String(settings.resultStatus || "").toUpperCase();
    if (resultStatus === "OFFICIAL" || resultStatus === "ARCHIVED") {
      this.showToast(
        "Giải đấu đã chốt OFFICIAL / ARCHIVED — hãy mở lại quyền chỉnh sửa ở mục Audit trước khi cập nhật điểm."
      );
      return;
    }

    const { flight, player } = getLatestFlightAndPlayer(this, flightId, playerId);
    if (!flight || !player) {
      this.showToast("Không tìm thấy nhóm hoặc golfer trong dữ liệu hiện tại.");
      return;
    }

    item.busy = true;
    renderModalIfOpen(this);
    let scoresApplied = false;
    try {
      // Bẫy #5: tự mở khóa Flight tạm thời nếu dính autoLock (khi giải chưa OFFICIAL/ARCHIVED)
      const flEval = StrokePlayEngine.evaluateSingleFlight(flight, settings);
      const now = typeof DataService.nowServer === "function" ? DataService.nowServer() : Date.now();
      const lockState = StrokePlayEngine.getFlightLockState(flight, flEval.stats, settings, now);
      if (lockState.isLocked && lockState.reason !== "draft") {
        await DataService.setFlightLock(flight.id, {
          locked: false,
          adminUnlockedOverride: true
        });
      }

      await DataService.setFlightBulkScores(flight.id, rec.holePatchesForApply, {
        auditSource: "admin_correction",
        auditReason: "Đối chiếu thẻ điểm giấy"
      });
      scoresApplied = true;
      await DataService.setFlightPlayersPaperVerified(flight.id, [player.id], true);

      const playerName = player.name || "golfer";
      const holeCount = rec.applyHoleCount;
      revokeItemMedia(item);
      st.queue = st.queue.filter((i) => i.id !== itemId);
      if (st.selectedItemId === itemId) st.selectedItemId = "";
      refreshScoreEntryIfOpen(this, flight.id);
      this.showToast(`📥 Đã cập nhật ${holeCount} hố theo thẻ giấy và đánh dấu đã đối chiếu cho ${playerName}.`);
    } catch (err) {
      item.busy = false;
      if (scoresApplied && item.extracted) {
        const fresh = getLatestFlightAndPlayer(this, flightId, playerId);
        if (fresh.flight && fresh.player) {
          item.matchedFlight = fresh.flight;
          item.matchedPlayer = fresh.player;
          item.reconciliation = reconcileScannedScorecard({
            extracted: item.extracted,
            flight: fresh.flight,
            player: fresh.player,
            settings: this.state.tournament?.settings || {},
            matchConfidence: item.matchConfidence
          });
        }
        refreshScoreEntryIfOpen(this, flightId);
      }
      log.logError(err, { details: { action: "scoreScanApplyCardScores", flightId, scoresApplied } });
      this.showToast(
        scoresApplied
          ? `⚠️ Đã lưu điểm nhưng chưa đánh dấu đối chiếu thẻ giấy: ${err?.userMessage || err?.message || "Lỗi mạng"}`
          : `⚠️ ${err?.userMessage || err?.message || "Cập nhật điểm thất bại."}`
      );
    }
    renderModalIfOpen(this);
  },

  async scoreScanBatchConfirmGreen() {
    const st = ensureScanState(this);
    const greenItems = st.queue.filter(
      (item) =>
        item.phase === "ready" &&
        !item.busy &&
        item.reconciliation?.status === "MATCH_CLEAN" &&
        item.matchedFlight?.id &&
        item.matchedPlayer?.id
    );
    if (greenItems.length === 0) return;

    const byFlight = new Map();
    for (const item of greenItems) {
      item.busy = true;
      const fid = item.matchedFlight.id;
      if (!byFlight.has(fid)) byFlight.set(fid, []);
      byFlight.get(fid).push(item);
    }
    renderModalIfOpen(this);

    let confirmedCount = 0;
    let errorCount = 0;

    for (const [flightId, items] of byFlight.entries()) {
      const playerIds = [...new Set(items.map((i) => i.matchedPlayer.id))];
      try {
        await DataService.setFlightPlayersPaperVerified(flightId, playerIds, true);
        const doneIds = new Set(items.map((i) => i.id));
        items.forEach((i) => revokeItemMedia(i));
        st.queue = st.queue.filter((i) => !doneIds.has(i.id));
        if (doneIds.has(st.selectedItemId)) st.selectedItemId = "";
        confirmedCount += items.length;
        refreshScoreEntryIfOpen(this, flightId);
      } catch (err) {
        items.forEach((i) => {
          i.busy = false;
        });
        errorCount += items.length;
        log.logError(err, { details: { action: "scoreScanBatchConfirmGreen", flightId } });
      }
    }

    if (confirmedCount > 0) {
      this.showToast(`✅ Đã xác nhận hàng loạt ${confirmedCount} thẻ khớp 100%.`);
    }
    if (errorCount > 0) {
      this.showToast(`⚠️ Có ${errorCount} thẻ chưa xác nhận được, vui lòng thử lại.`);
    }
    renderModalIfOpen(this);
  },

  scoreScanDiscardItem(itemId) {
    const st = ensureScanState(this);
    const target = st.queue.find((i) => i.id === itemId);
    if (!target) return;
    revokeItemMedia(target);
    st.queue = st.queue.filter((i) => i.id !== itemId);
    if (st.selectedItemId === itemId) st.selectedItemId = "";
    renderModalIfOpen(this);
  },

  scoreScanRetryItem(itemId) {
    const st = ensureScanState(this);
    const item = st.queue.find((i) => i.id === itemId);
    if (!item || !item.compressedBlob) {
      this.showToast("Không còn dữ liệu ảnh gốc để thử lại — vui lòng chụp lại thẻ này.");
      return;
    }
    item.phase = "queued";
    item.errorMessage = "";
    item.rateLimitRetries = 0;
    renderModalIfOpen(this);
    pumpScanQueue(this);
  },

  async scoreScanTogglePlayerPaperVerified(flightId, playerId) {
    if (!flightId || !playerId) return;
    const { flight, player } = getLatestFlightAndPlayer(this, flightId, playerId);
    if (!flight || !player) return;
    const nextVerified = !(Number(player.paperVerifiedAt) > 0);
    try {
      await DataService.setFlightPlayersPaperVerified(flightId, [playerId], nextVerified);
      refreshScoreEntryIfOpen(this, flightId);
      renderModalIfOpen(this);
      this.showToast(
        nextVerified
          ? `✅ Đã đánh dấu đối chiếu thẻ giấy cho ${player.name}.`
          : `Đã bỏ dấu đối chiếu thẻ giấy của ${player.name}.`
      );
    } catch (err) {
      this.showToast(`⚠️ ${err?.userMessage || err?.message || "Cập nhật thất bại."}`);
    }
  },

  scoreScanFilterMissing(query) {
    const st = ensureScanState(this);
    st.missingQuery = String(query || "");
    renderModalIfOpen(this);
  }
};
