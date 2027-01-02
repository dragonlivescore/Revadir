/**
 * ============================================================================
 * KÊNH ĐỒNG BỘ POCKETBASE (VPS v0.40.6 + JS SDK ^0.29.0)
 * ============================================================================
 * - Lazy-load `pocketbase-adapter.js` để không tăng kích thước bundle cho giải chạy RTDB.
 * - Khán giả công khai: 0 kết nối SSE vào VPS — đọc qua Cloudflare Edge Cache (`/api/leaderboard?engine=pocketbase`, TTL 4s)
 *   với fallback trực tiếp `/api/dgl/public/{slug}` theo nhịp polling nhanh (8s hoạt động / 20s nghỉ / 30s nền).
 * - TV Mode công khai: ưu tiên SSE Realtime (<1s) cho Stroke Play & Match Play công khai; tự động lùi về Edge Cache 5s
 *   nếu giải Match Play đang ẩn cặp đấu Ngày 2/3 hoặc kết nối SSE bị chặn.
 * - Caddie: SSE hẹp đúng 1 bản ghi flight/match + settings của giải + presence heartbeat.
 * - Admin: SSE toàn bộ flights/matches của giải + polling `/api/dgl/stats` (hiển thị `X SSE`).
 */

import { isStrokePlayFormat, isPeoriaFormat, isPeoriaPublicRevealed } from "../../engines/stroke-play-engine.js";
import { hasValidTournamentPayload } from "./constants.js";
import { estimatePayloadBytes } from "../engine-telemetry.js";
import { appScheduler } from "../lifecycle-scheduler.js";
import { createLogger } from "../../utils/logger.js";

const log = createLogger("sync-pb");

const PB_PRESENCE_HEARTBEAT_MS = 45 * 1000;
const PB_STATS_POLL_MS = 15 * 1000;

let _pbAdapterPromise = null;

function _perfNow() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function _mapPbFlightRecordToSharded(rec) {
  if (!rec || typeof rec !== "object") return null;
  const id = String(rec.flight_id || rec.id || "").trim();
  if (!id) return null;
  return {
    id,
    pbId: rec.id,
    order: Number(rec.order) || Number(rec.flightNumber) || 1,
    day: Number(rec.day) || 1,
    flightNumber: Number(rec.flightNumber) || 1,
    flightName: String(rec.flightName || id),
    teeTime: String(rec.teeTime || ""),
    courseCombo: String(rec.courseCombo || "AB"),
    startHole: Number(rec.startHole) || 1,
    startHoleExplicit: Boolean(rec.startHoleExplicit),
    locked: Boolean(rec.locked),
    adminUnlockedOverride: Boolean(rec.adminUnlockedOverride),
    finishedAt: Number(rec.finishedAt) > 0 ? Number(rec.finishedAt) : null,
    players: Array.isArray(rec.players) ? rec.players : [],
    scores: rec.scores && typeof rec.scores === "object" ? rec.scores : {},
    rev: Number(rec.rev) || 0,
    updatedAt: Number(rec.updatedAt) || 0
  };
}

function _mapPbMatchRecordToSharded(rec) {
  if (!rec || typeof rec !== "object") return null;
  const id = String(rec.match_id || rec.id || "").trim();
  if (!id) return null;
  return {
    id,
    pbId: rec.id,
    order: Number(rec.order) || Number(rec.matchNumber) || 1,
    day: Number(rec.day) || 1,
    matchNumber: Number(rec.matchNumber) || 1,
    format: String(rec.format || "Fourball"),
    teeTime: String(rec.teeTime || ""),
    courseCombo: String(rec.courseCombo || "AB"),
    startHole: Number(rec.startHole) || 1,
    startHoleExplicit: Boolean(rec.startHoleExplicit),
    teamAPlayers: Array.isArray(rec.teamAPlayers) ? rec.teamAPlayers : [],
    teamBPlayers: Array.isArray(rec.teamBPlayers) ? rec.teamBPlayers : [],
    startingUp: Number(rec.startingUp) || 0,
    locked: Boolean(rec.locked),
    adminUnlockedOverride: Boolean(rec.adminUnlockedOverride),
    finishedAt: Number(rec.finishedAt) > 0 ? Number(rec.finishedAt) : null,
    holes: rec.holes && typeof rec.holes === "object" ? rec.holes : {},
    rev: Number(rec.rev) || 0,
    updatedAt: Number(rec.updatedAt) || 0
  };
}

export const syncPocketbaseMixin = {
  async _loadPocketBaseAdapter() {
    if (!_pbAdapterPromise) {
      _pbAdapterPromise = import("../pocketbase-adapter.js").catch((err) => {
        _pbAdapterPromise = null;
        throw err;
      });
    }
    return _pbAdapterPromise;
  },

  getPocketBaseAuthSummary() {
    try {
      const raw = typeof localStorage !== "undefined" ? localStorage.getItem("dgl_pb_auth_v1") : "";
      if (!raw) return { isAdmin: false, isSystemAdmin: false, email: "", collectionName: "" };
      const parsed = JSON.parse(raw);
      const token = String(parsed?.token || "");
      const rec = parsed?.record || parsed?.model || null;
      if (!token || !rec) return { isAdmin: false, isSystemAdmin: false, email: "", collectionName: "" };
      const colName = String(rec.collectionName || "");
      const isSystemAdmin = colName === "_superusers" || colName === "admins";
      const isAdmin =
        isSystemAdmin ||
        (colName === "caddies" && rec.role === "admin");
      return {
        isAdmin,
        isSystemAdmin,
        email: String(rec.email || ""),
        collectionName: colName
      };
    } catch (_) {
      return { isAdmin: false, isSystemAdmin: false, email: "", collectionName: "" };
    }
  },

  async loginPocketBaseAdmin(email, password) {
    const cleanEmail = String(email || "").trim();
    const cleanPass = String(password || "");
    if (!cleanEmail || !cleanPass) {
      return { ok: false, error: "Vui lòng nhập đầy đủ Email và Mật khẩu PocketBase!" };
    }
    try {
      const pbAdapter = await this._loadPocketBaseAdapter();
      const res = await pbAdapter.loginAdminWithPassword(cleanEmail, cleanPass, {
        allowSuperuser: true
      });
      return {
        ok: true,
        email: res?.authState?.email || cleanEmail,
        collectionName: res?.authState?.collectionName || ""
      };
    } catch (err) {
      return {
        ok: false,
        error: err?.userMessage || err?.message || "Sai Email hoặc Mật khẩu PocketBase!"
      };
    }
  },

  _isPublicPocketBaseViewer() {
    return Boolean(
      this.engine === "pocketbase" &&
        this.clientContext.view !== "caddie" &&
        !this.clientContext.adminUnlocked &&
        !this.authStatus.isSystemAdmin
    );
  },

  _canAttachPocketBaseTvSse(data = this._currentData) {
    if (
      this.engine !== "pocketbase" ||
      this.clientContext.view !== "leaderboard" ||
      !this.clientContext.tvMode ||
      this.clientContext.adminUnlocked ||
      this.authStatus.isSystemAdmin
    ) {
      return false;
    }
    const settings = data?.settings;
    if (!settings || typeof settings !== "object") return false;
    const isStroke = isStrokePlayFormat(settings.formatType);
    const hidesLaterMatchDays = Boolean(
      !isStroke && settings.multiDayMatchPlay && !settings.showDay2Public
    );
    const hidesPeoriaHiddenHoles = Boolean(
      isPeoriaFormat(settings.formatType) && !isPeoriaPublicRevealed(settings)
    );
    return !hidesLaterMatchDays && !hidesPeoriaHiddenHoles;
  },

  _recordPbEntityIdMap(rawPayload) {
    if (!rawPayload || typeof rawPayload !== "object") return;
    if (rawPayload.pbId) {
      this._pbTournamentId = String(rawPayload.pbId);
    }
    if (!this._pbEntityIdMap) {
      this._pbEntityIdMap = { flights: {}, matches: {} };
    }
    if (rawPayload.flights && typeof rawPayload.flights === "object") {
      const list = Array.isArray(rawPayload.flights)
        ? rawPayload.flights
        : Object.values(rawPayload.flights);
      list.forEach((fl) => {
        if (fl?.id && fl?.pbId) {
          this._pbEntityIdMap.flights[fl.id] = String(fl.pbId);
        }
      });
    }
    if (rawPayload.matches && typeof rawPayload.matches === "object") {
      const list = Array.isArray(rawPayload.matches)
        ? rawPayload.matches
        : Object.values(rawPayload.matches);
      list.forEach((m) => {
        if (m?.id && m?.pbId) {
          this._pbEntityIdMap.matches[m.id] = String(m.pbId);
        }
      });
    }
  },

  _seedPbServerEntityRevs(rawPayload, { forceAccept = false } = {}) {
    if (!rawPayload || typeof rawPayload !== "object") return;
    if (!(this._lastServerEntityRev instanceof Map)) {
      this._lastServerEntityRev = new Map();
    }
    const upsert = (key, revVal, tsVal, pbIdVal = "") => {
      const rev = Number(revVal) || 0;
      const updatedAt = Number(tsVal) || 0;
      const pbId = pbIdVal ? String(pbIdVal) : "";
      if (rev === 0 && updatedAt === 0) return;
      const prev = this._lastServerEntityRev.get(key);
      const isRecreated = Boolean(prev && pbId && prev.pbId && prev.pbId !== pbId);
      if (!prev || forceAccept || isRecreated) {
        this._lastServerEntityRev.set(key, { rev, updatedAt, pbId });
      } else {
        this._lastServerEntityRev.set(key, {
          rev: Math.max(prev.rev, rev),
          updatedAt: Math.max(prev.updatedAt, updatedAt),
          pbId: pbId || prev.pbId || ""
        });
      }
    };

    upsert(
      "tournament",
      rawPayload.rev ?? rawPayload.revision,
      rawPayload.tournamentUpdatedAt || rawPayload.updatedAt,
      rawPayload.pbId || ""
    );

    if (rawPayload.flights && typeof rawPayload.flights === "object") {
      const list = Array.isArray(rawPayload.flights)
        ? rawPayload.flights
        : Object.entries(rawPayload.flights).map(([k, v]) => (v && typeof v === "object" ? { id: k, ...v } : null));
      for (let i = 0; i < list.length; i++) {
        const fl = list[i];
        if (!fl || !fl.id) continue;
        upsert(`flight:${fl.id}`, fl.rev, fl.updatedAt, fl.pbId || "");
      }
    }

    if (rawPayload.matches && typeof rawPayload.matches === "object") {
      const list = Array.isArray(rawPayload.matches)
        ? rawPayload.matches
        : Object.entries(rawPayload.matches).map(([k, v]) => (v && typeof v === "object" ? { id: k, ...v } : null));
      for (let i = 0; i < list.length; i++) {
        const m = list[i];
        if (!m || !m.id) continue;
        upsert(`match:${m.id}`, m.rev, m.updatedAt, m.pbId || "");
      }
    }
  },

  _detachPocketBaseListenersOnly() {
    this._pbSubGeneration = (Number(this._pbSubGeneration) || 0) + 1;
    const scheduler = this._scheduler || appScheduler;
    scheduler.cancel("pb:presence-heartbeat");
    scheduler.cancel("pb:stats-poll");
    scheduler.cancel("pb:tv-sse-recheck");
    this._pbPresenceTimer = null;
    this._pbStatsTimer = null;
    const prevMode = this._pbTransportMode;
    if (prevMode === "tv_sse" || prevMode === "caddie_sse" || prevMode === "admin_sse") {
      this.recordSseTelemetry?.({ event: "disconnected", transport: prevMode });
    }
    this._pbTransportMode = "";
    this._pbNarrowTargetKey = "";

    const adapterSource = this._pbAdapterInstance
      ? Promise.resolve(this._pbAdapterInstance)
      : _pbAdapterPromise;
    if (!adapterSource) {
      return Promise.resolve();
    }

    const presenceRecId = this._pbPresenceRecordId;
    this._pbPresenceRecordId = "";
    const prevDetach = this._pbDetachPromise || Promise.resolve();
    const detachPromise = prevDetach
      .catch(() => {})
      .then(async () => {
        const pbAdapter = await adapterSource;
        if (!pbAdapter) return;
        try {
          pbAdapter.setRealtimeLifecycleHandlers?.({});
        } catch (_) {}
        if (typeof pbAdapter.unsubscribeAll === "function") {
          await pbAdapter.unsubscribeAll();
        }
        if (presenceRecId && typeof pbAdapter.deletePresence === "function") {
          await pbAdapter.deletePresence(presenceRecId);
        }
      })
      .catch(() => {});

    this._pbDetachPromise = detachPromise;
    return detachPromise;
  },

  async fetchPocketBaseOnce(isManual = false, options = {}) {
    if (!this.tournamentSlug || !this.isPocketBaseConfigured()) return false;
    if (this._fetchingPbPromise) return this._fetchingPbPromise;

    const slugAtFetch = this.tournamentSlug;
    const genAtFetch = this._connectionGen || 0;
    const skipEdge = Boolean(options?.skipEdge);
    const activePromise = (async () => {
      const t0 = _perfNow();
      try {
        // 1. Khán giả công khai: ưu tiên Cloudflare Edge Cache (/api/leaderboard?engine=pocketbase)
        if (
          !skipEdge &&
          this._isPublicPocketBaseViewer() &&
          this._pbTransportMode !== "tv_sse" &&
          this._edgeApiSupported !== false
        ) {
          const edgeRes = await this.fetchEdgeLeaderboardOnce(isManual);
          if (this.tournamentSlug !== slugAtFetch || (this._connectionGen || 0) !== genAtFetch || this.engine !== "pocketbase") {
            return false;
          }
          if (edgeRes.handled) {
            this._lastPbFetchAt = Date.now();
            return edgeRes.ok;
          }
        }

        // 2. Fallback / Caddie / Admin: gọi thẳng GET /api/dgl/public/{slug}
        const pbAdapter = await this._loadPocketBaseAdapter();
        if (this.tournamentSlug !== slugAtFetch || (this._connectionGen || 0) !== genAtFetch || this.engine !== "pocketbase") {
          return false;
        }
        const etagKey = `pb:${slugAtFetch}`;
        const cachedEtag = !isManual && this._etagCache instanceof Map ? this._etagCache.get(etagKey) || "" : "";
        let res = null;
        try {
          res = cachedEtag
            ? await pbAdapter.fetchPublicTournament(slugAtFetch, { etag: cachedEtag })
            : await pbAdapter.fetchPublicTournament(slugAtFetch);
        } catch (err) {
          if (err?.cause?.status === 404 || String(err?.legacyCode || "").includes("404")) {
            if (this.tournamentSlug === slugAtFetch && !this._hasDeliveredOnce) {
              await this._handleMissingRemoteTournament("pocketbase");
            }
            return true;
          }
          throw err;
        }

        const latencyMs = Math.max(0, Math.round((_perfNow() - t0) * 10) / 10);
        if (this.tournamentSlug !== slugAtFetch || (this._connectionGen || 0) !== genAtFetch || this.engine !== "pocketbase") {
          return false;
        }

        if (res?.notModified === true) {
          const now = Date.now();
          if (res.etag && this._etagCache instanceof Map) {
            this._etagCache.set(etagKey, String(res.etag));
          }
          this.lastPocketBaseError = "";
          this.stats.lastSyncAt = now;
          this._lastPbFetchAt = now;
          if (this._pbTransportMode === "tv_sse" || this._pbTransportMode === "caddie_sse" || this._pbTransportMode === "admin_sse") {
            this._lastSseHeartbeatAt = Math.max(Number(this._lastSseHeartbeatAt) || 0, now);
          }
          this.recordFetchTelemetry?.({
            latencyMs,
            engine: "pocketbase",
            transport: this._pbTransportMode || "pb_rest",
            ok: true,
            now
          });
          this._recordEngineSuccess?.("pocketbase", { notModified: true });
          this._bumpStats();
          this._emitConnection({ connected: true, error: "" });
          return true;
        }

        if (Number.isFinite(Number(res?.serverTime)) && Number(res.serverTime) > 0) {
          const diff = Number(res.serverTime) - Date.now();
          if (Math.abs(diff) < 365 * 24 * 3600 * 1000) {
            this._serverTimeOffsetMs = diff;
          }
        }

        const rawPayload = res?.data;
        if (!res?.ok || !hasValidTournamentPayload(rawPayload)) {
          if (!this._hasDeliveredOnce) {
            await this._handleMissingRemoteTournament("pocketbase");
          }
          return true;
        }

        if (res.etag && this._etagCache instanceof Map) {
          this._etagCache.set(etagKey, String(res.etag));
        }

        const now = Date.now();
        this._recordPbEntityIdMap(rawPayload);
        this._seedPbServerEntityRevs(rawPayload, { forceAccept: Boolean(isManual) });
        this.storageLayout = rawPayload.storageLayout || "sharded_v2";
        this.lastPocketBaseError = "";
        this.stats.pbHits = (this.stats.pbHits || 0) + 1;
        this.stats.lastSyncAt = now;
        this._lastPbFetchAt = now;
        this.stats.pbBytesRead =
          (this.stats.pbBytesRead || 0) + estimatePayloadBytes(rawPayload);
        this.recordFetchTelemetry?.({
          latencyMs,
          engine: "pocketbase",
          transport: this._pbTransportMode || "pb_rest",
          ok: true,
          now
        });
        this._bumpStats();

        const normalized = this._guardAgainstStaleSnapshot(this.normalizeTournament(rawPayload), {
          forceAccept: Boolean(isManual)
        });
        const serverRev = Number(res?.revision ?? rawPayload?.rev ?? rawPayload?.revision) || 0;
        if (serverRev > 0) {
          normalized.rev = serverRev;
          normalized.revision = serverRev;
        }
        this._serverConfirmedData = normalized;
        this._checkEmbeddedEngineHint?.(normalized.settings);
        const withQueue = this._applyOfflineQueueOverlay(
          this._cloneForOfflineOverlay ? this._cloneForOfflineOverlay(normalized) : normalized
        );
        const needsInitialPersist = !this._hasDeliveredOnce || !this._lastPersistedSlug;
        const delivered = this._deliverData(withQueue, Boolean(isManual));
        if (needsInitialPersist) {
          this.writeLocal(withQueue, { alreadyNormalized: true, immediate: true });
        } else if (delivered) {
          this.writeLocalDebounced(withQueue, { alreadyNormalized: true, reason: "pb_fetch" });
        } else if (this._persistenceStats) {
          this._persistenceStats.skippedWrites = (Number(this._persistenceStats.skippedWrites) || 0) + 1;
        }
        this._recordEngineSuccess?.("pocketbase");
        this._emitConnection({ connected: true, error: "" });
        return true;
      } catch (err) {
        if (this.tournamentSlug !== slugAtFetch || (this._connectionGen || 0) !== genAtFetch || this.engine !== "pocketbase") {
          return false;
        }
        const latencyMs = Math.max(0, Math.round((_perfNow() - t0) * 10) / 10);
        const code = err?.standardCode || err?.legacyCode || err?.code || err?.message || "PB_ERROR";
        this.lastPocketBaseError = String(code);
        this.recordFetchTelemetry?.({
          latencyMs,
          engine: "pocketbase",
          transport: this._pbTransportMode || "pb_rest",
          ok: false
        });
        log.warn("PocketBase fetch error", { details: { slug: slugAtFetch, code } });
        if (this._isPocketBaseFailoverError?.(err || code)) {
          const failRes = await this._reportEngineFailure?.("pocketbase", err, String(code));
          if (
            this.tournamentSlug !== slugAtFetch ||
            (this._connectionGen || 0) !== genAtFetch ||
            this.engine !== "pocketbase" ||
            failRes?.failedOver
          ) {
            return false;
          }
        }
        this._emitConnection({ connected: false, error: this.lastPocketBaseError });
        return false;
      } finally {
        if (this._fetchingPbPromise === activePromise) {
          this._fetchingPbPromise = null;
        }
      }
    })();

    this._fetchingPbPromise = activePromise;
    return activePromise;
  },

  _applyPocketBaseRealtimeEvent(kind, ev) {
    if (!ev || !ev.record || this.engine !== "pocketbase") return;
    const rec = ev.record;

    // Chặn tuyệt đối event rò rỉ từ giải khác hoặc bản ghi tournament khác
    if (rec.slug && this.tournamentSlug && String(rec.slug) !== String(this.tournamentSlug)) {
      return;
    }
    if (kind === "tournament" && this._pbTournamentId && rec.id && String(rec.id) !== String(this._pbTournamentId)) {
      return;
    }

    const base = this._serverConfirmedData || this._currentData;
    if (!base) return;

    if (!(this._lastServerEntityRev instanceof Map)) {
      this._lastServerEntityRev = new Map();
    }

    const incomingRev = Number(rec.rev ?? rec.revision) || 0;
    const incomingUpdatedAt = Number(rec.updatedAt) || 0;
    let entityKey = "";
    let mapped = null;

    if (kind === "tournament") {
      if (!rec.settings || typeof rec.settings !== "object") return;
      entityKey = "tournament";
    } else if (kind === "flight") {
      mapped = _mapPbFlightRecordToSharded(rec);
      if (!mapped) return;
      entityKey = `flight:${mapped.id}`;
    } else if (kind === "match") {
      if (this._pbTransportMode === "tv_sse" && !this._canAttachPocketBaseTvSse(base)) {
        return;
      }
      mapped = _mapPbMatchRecordToSharded(rec);
      if (!mapped) return;
      entityKey = `match:${mapped.id}`;
    } else {
      return;
    }

    // Chặn event cũ đến muộn (out-of-order / stale SSE event)
    const incomingPbId = rec.id ? String(rec.id) : "";
    const prevOrder = this._lastServerEntityRev.get(entityKey);
    const isRecreatedRecord = Boolean(
      prevOrder && incomingPbId && prevOrder.pbId && prevOrder.pbId !== incomingPbId
    );
    if (prevOrder && !isRecreatedRecord) {
      const hasBothRev = incomingRev > 0 && prevOrder.rev > 0;
      const isOlderByRev = hasBothRev && incomingRev < prevOrder.rev;
      const isSameRevOlderTs =
        hasBothRev &&
        incomingRev === prevOrder.rev &&
        incomingUpdatedAt > 0 &&
        prevOrder.updatedAt > 0 &&
        incomingUpdatedAt < prevOrder.updatedAt;
      const isOlderByTs =
        !hasBothRev &&
        incomingUpdatedAt > 0 &&
        prevOrder.updatedAt > 0 &&
        incomingUpdatedAt < prevOrder.updatedAt;
      const isMissingVersionAfterVersioned =
        incomingRev === 0 && incomingUpdatedAt === 0 && (prevOrder.rev > 0 || prevOrder.updatedAt > 0);
      if (isOlderByRev || isSameRevOlderTs || isOlderByTs || isMissingVersionAfterVersioned) {
        return;
      }
    }

    let patched = base;
    const prevIsStroke = isStrokePlayFormat(base.settings?.formatType);
    if (kind === "tournament") {
      patched = this.patchTournamentSettings(base, rec.settings, { serverRev: incomingRev });
    } else if (kind === "flight") {
      if (!this._pbEntityIdMap) this._pbEntityIdMap = { flights: {}, matches: {} };
      if (ev.action === "delete") {
        delete this._pbEntityIdMap.flights[mapped.id];
      } else if (rec.id) {
        this._pbEntityIdMap.flights[mapped.id] = String(rec.id);
      }
      patched = this.patchTournamentEntity(base, "flight", mapped.id, mapped, {
        deleted: ev.action === "delete",
        serverRev: incomingRev
      });
    } else if (kind === "match") {
      if (!this._pbEntityIdMap) this._pbEntityIdMap = { flights: {}, matches: {} };
      if (ev.action === "delete") {
        delete this._pbEntityIdMap.matches[mapped.id];
      } else if (rec.id) {
        this._pbEntityIdMap.matches[mapped.id] = String(rec.id);
      }
      patched = this.patchTournamentEntity(base, "match", mapped.id, mapped, {
        deleted: ev.action === "delete",
        serverRev: incomingRev
      });
    }

    if (patched === base) return;

    if (ev.action === "delete") {
      this._lastServerEntityRev.delete(entityKey);
    } else {
      this._lastServerEntityRev.set(entityKey, {
        rev: isRecreatedRecord ? incomingRev : Math.max(prevOrder?.rev || 0, incomingRev),
        updatedAt: isRecreatedRecord ? incomingUpdatedAt : Math.max(prevOrder?.updatedAt || 0, incomingUpdatedAt),
        pbId: incomingPbId || prevOrder?.pbId || ""
      });
    }

    const now = Date.now();
    this.stats.pbSseEvents = (this.stats.pbSseEvents || 0) + 1;
    this.stats.lastSyncAt = now;
    this._lastPbFetchAt = now;
    this.recordSseTelemetry?.({
      event: "event",
      transport: this._pbTransportMode || "tv_sse",
      now
    });
    this._bumpStats();

    const normalized = this._guardAgainstStaleSnapshot(patched, {
      forceAccept: false
    });
    this._serverConfirmedData = normalized;
    const withQueue = this._applyOfflineQueueOverlay(
      this._cloneForOfflineOverlay ? this._cloneForOfflineOverlay(normalized) : normalized
    );
    this.writeLocalDebounced(withQueue, {
      alreadyNormalized: true,
      reason: "pb_sse_entity"
    });
    this._deliverData(withQueue, false);
    this._recordEngineSuccess?.("pocketbase");
    this._emitConnection({ connected: true, error: "" });

    if (kind === "tournament") {
      const formatFamilyChanged = isStrokePlayFormat(normalized.settings?.formatType) !== prevIsStroke;
      const shouldRecheckTv =
        this._pbTransportMode === "tv_sse" && !this._canAttachPocketBaseTvSse(normalized);
      const shouldRecheckFormat =
        formatFamilyChanged &&
        (this._pbTransportMode === "tv_sse" ||
          this._pbTransportMode === "caddie_sse" ||
          this._pbTransportMode === "admin_sse");
      if (shouldRecheckTv || shouldRecheckFormat) {
        (this._scheduler || appScheduler).scheduleTimeout(
          "pb:tv-sse-recheck",
          () => {
            if (
              this.engine === "pocketbase" &&
              (this._pbTransportMode === "tv_sse" ||
                this._pbTransportMode === "caddie_sse" ||
                this._pbTransportMode === "admin_sse")
            ) {
              this._refreshPocketBaseTransport?.();
            }
          },
          0,
          { group: "sync" }
        );
      }
    }
  },

  async _startPocketBasePresenceHeartbeat(pbAdapter, isStaleFn = null) {
    const scheduler = this._scheduler || appScheduler;
    scheduler.cancel("pb:presence-heartbeat");
    if (this._pbPresenceTimer) {
      this._pbPresenceTimer = null;
    }
    const authState = pbAdapter.getAuthState();
    if (!authState.isAuthenticated || !this._pbTournamentId || !this.tournamentSlug) return;

    const genAtStart = Number(this._pbSubGeneration) || 0;
    const slugAtStart = this.tournamentSlug;
    const isGuardStale = () =>
      this.engine !== "pocketbase" ||
      this.tournamentSlug !== slugAtStart ||
      (Number(this._pbSubGeneration) || 0) !== genAtStart ||
      (typeof isStaleFn === "function" && isStaleFn());

    const sendHeartbeat = async () => {
      if (isGuardStale()) {
        scheduler.cancel("pb:presence-heartbeat");
        this._pbPresenceTimer = null;
        return;
      }
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const sid = this._getPresenceSessionId?.() || `pb_${Date.now()}`;
        const role = this.clientContext.adminUnlocked || this.authStatus.isSystemAdmin ? "admin" : "caddie";
        const rec = await pbAdapter.upsertPresence({
          recordId: this._pbPresenceRecordId || "",
          tournamentPbId: this._pbTournamentId,
          slug: this.tournamentSlug,
          sessionId: sid,
          role,
          uid: authState.uid,
          entityType: this.clientContext.caddieEntityType || "",
          entityId: this.clientContext.caddieEntityId || ""
        });
        if (rec?.id && !isGuardStale()) this._pbPresenceRecordId = rec.id;
      } catch (_) {}
    };

    await sendHeartbeat();
    if (isGuardStale()) return;
    this._pbPresenceTimer = scheduler.scheduleInterval(
      "pb:presence-heartbeat",
      sendHeartbeat,
      PB_PRESENCE_HEARTBEAT_MS,
      { group: "presence", pauseWhenHidden: true }
    );
  },

  async _startPocketBaseAdminStatsPoll(pbAdapter, isStaleFn = null) {
    const scheduler = this._scheduler || appScheduler;
    scheduler.cancel("pb:stats-poll");
    if (this._pbStatsTimer) {
      this._pbStatsTimer = null;
    }
    const authState = pbAdapter.getAuthState();
    if (!authState.isTournamentAdmin || !this.tournamentSlug) return;

    const genAtStart = Number(this._pbSubGeneration) || 0;
    const slugAtStart = this.tournamentSlug;
    const isGuardStale = () =>
      this.engine !== "pocketbase" ||
      this.tournamentSlug !== slugAtStart ||
      (Number(this._pbSubGeneration) || 0) !== genAtStart ||
      (typeof isStaleFn === "function" && isStaleFn());

    const pollStats = async () => {
      if (isGuardStale()) {
        scheduler.cancel("pb:stats-poll");
        this._pbStatsTimer = null;
        return;
      }
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const res = await pbAdapter.fetchServerStats(this.tournamentSlug);
        if (res?.ok && !isGuardStale()) {
          const total = Number(res.presence?.total) || 0;
          const caddie = Number(res.presence?.caddie) || 0;
          const admin = Number(res.presence?.admin) || 0;
          const sseClients = Number(res.sseClients) || 0;
          const now = Date.now();
          this.presenceStats = {
            ...this.presenceStats,
            supported: true,
            total,
            caddie,
            admin,
            wsTotal: sseClients,
            sseClients,
            peakTotal: Math.max(Number(this.presenceStats?.peakTotal) || 0, total),
            peakCaddie: Math.max(Number(this.presenceStats?.peakCaddie) || 0, caddie),
            peakAdmin: Math.max(Number(this.presenceStats?.peakAdmin) || 0, admin),
            peakWsTotal: Math.max(Number(this.presenceStats?.peakWsTotal) || 0, sseClients),
            updatedAt: now
          };
          if (typeof this.onPresenceChange === "function") {
            this.onPresenceChange({ ...this.presenceStats });
          }
        }
      } catch (_) {}
    };

    await pollStats();
    if (isGuardStale()) return;
    this._pbStatsTimer = scheduler.scheduleInterval(
      "pb:stats-poll",
      pollStats,
      PB_STATS_POLL_MS,
      { group: "stats", pauseWhenHidden: true }
    );
  },

  async _refreshPocketBaseTransport() {
    if (this.engine !== "pocketbase" || !this.tournamentSlug || !this.isPocketBaseConfigured()) return;

    const myToken = (Number(this._pbTransportToken) || 0) + 1;
    this._pbTransportToken = myToken;
    const slugAtStart = this.tournamentSlug;
    const isStale = () =>
      myToken !== this._pbTransportToken ||
      this.engine !== "pocketbase" ||
      this.tournamentSlug !== slugAtStart;

    const cleanupLocalUnsubs = async (unsubs) => {
      for (let i = 0; i < unsubs.length; i++) {
        try {
          await unsubs[i]?.();
        } catch (_) {}
      }
    };

    this._stopEcoPolling?.();
    (this._scheduler || appScheduler).cancel("pb:sse-retry");
    await this._detachPocketBaseListenersOnly();
    if (isStale()) return;

    // 1. Khán giả công khai:
    //    - Không bật TV Mode: 0 SSE, chỉ Edge Cache (TTL 4s) + Polling nhanh (8s/20s/30s).
    //    - Đang bật TV Mode trên Leaderboard: ưu tiên SSE Realtime (<1s), tự động lùi về Edge Cache 5s
    //      nếu là Match Play đang ẩn cặp đấu Ngày 2/3 hoặc SSE gặp lỗi.
    if (this._isPublicPocketBaseViewer()) {
      if (!this.clientContext.tvMode || this.clientContext.view !== "leaderboard") {
        this._pbTransportMode = "edge_rest";
        this._emitConnection({ connected: navigator.onLine !== false, error: "" });
        if (typeof document === "undefined" || !document.hidden) {
          await this.fetchPocketBaseOnce(false);
          if (isStale()) return;
          this._startEcoPolling?.();
        }
        return;
      }

      // TV Mode công khai: nếu chưa có settings (mở thẳng ?tv=1), đọc qua Edge Cache trước để kiểm tra privacy
      const hadInitialData = Boolean(this._currentData?.settings);
      if (!hadInitialData) {
        await this.fetchPocketBaseOnce(false);
        if (isStale() || !this.clientContext.tvMode) return;
      }

      if (!this._canAttachPocketBaseTvSse(this._currentData)) {
        this._pbTransportMode = "edge_rest";
        this._emitConnection({ connected: navigator.onLine !== false, error: "" });
        if (typeof document === "undefined" || !document.hidden) {
          if (hadInitialData) {
            await this.fetchPocketBaseOnce(false);
            if (isStale()) return;
          }
          this._startEcoPolling?.();
        }
        return;
      }

      await this.fetchPocketBaseOnce(false, { skipEdge: true });
      if (isStale() || !this.clientContext.tvMode) return;

      if (!this._canAttachPocketBaseTvSse(this._currentData)) {
        this._pbTransportMode = "edge_rest";
        this._emitConnection({ connected: navigator.onLine !== false, error: "" });
        if (typeof document === "undefined" || !document.hidden) {
          this._startEcoPolling?.();
        }
        return;
      }

      const localUnsubs = [];
      try {
        const pbAdapter = await this._loadPocketBaseAdapter();
        if (isStale() || !this.clientContext.tvMode) return;
        this._pbAdapterInstance = pbAdapter;

        const genAtAttach = (Number(this._pbSubGeneration) || 0) + 1;
        this._pbSubGeneration = genAtAttach;
        const isCallbackActive = () =>
          genAtAttach === this._pbSubGeneration && slugAtStart === this.tournamentSlug;

        pbAdapter.setRealtimeLifecycleHandlers?.({
          onDisconnect: () => {
            if (!isCallbackActive() || this.engine !== "pocketbase" || this._pbTransportMode !== "tv_sse") {
              return;
            }
            this.recordSseTelemetry?.({ event: "fallback", transport: "tv_sse" });
            this._pbTransportMode = "edge_rest";
            this._emitConnection({ connected: navigator.onLine !== false, error: "" });
            if (typeof document === "undefined" || !document.hidden) {
              this._startEcoPolling?.();
            }
          },
          onReconnect: () => {
            if (!isCallbackActive() || this.engine !== "pocketbase") return;
            const now = Date.now();
            this._lastSseHeartbeatAt = now;
            this.recordSseTelemetry?.({ event: "reconnect", transport: "tv_sse", now });
            if (this._pbTransportMode !== "tv_sse" && this._canAttachPocketBaseTvSse(this._currentData)) {
              this._pbTransportMode = "tv_sse";
              this._stopEcoPolling?.();
              this._emitConnection({ connected: true, error: "" });
            }
            this.fetchPocketBaseOnce?.(false, { skipEdge: true }).catch(() => {});
          }
        });

        if (this._pbTournamentId) {
          const uSettings = await pbAdapter.subscribeTournamentSettings(this._pbTournamentId, (ev) => {
            if (!isCallbackActive()) return;
            this._applyPocketBaseRealtimeEvent("tournament", ev);
          });
          if (typeof uSettings === "function") localUnsubs.push(uSettings);
          if (isStale() || !this.clientContext.tvMode) {
            await cleanupLocalUnsubs(localUnsubs);
            return;
          }
        }

        const isStroke = isStrokePlayFormat(this._currentData?.settings?.formatType);
        if (isStroke) {
          const uFlights = await pbAdapter.subscribeTournamentFlights(slugAtStart, (ev) => {
            if (!isCallbackActive()) return;
            this._applyPocketBaseRealtimeEvent("flight", ev);
          });
          if (typeof uFlights === "function") localUnsubs.push(uFlights);
        } else {
          const uMatches = await pbAdapter.subscribeTournamentMatches(slugAtStart, (ev) => {
            if (!isCallbackActive()) return;
            this._applyPocketBaseRealtimeEvent("match", ev);
          });
          if (typeof uMatches === "function") localUnsubs.push(uMatches);
        }

        if (isStale() || !this.clientContext.tvMode) {
          await cleanupLocalUnsubs(localUnsubs);
          return;
        }

        this._pbTransportMode = "tv_sse";
        this._stopEcoPolling?.();
        const now = Date.now();
        this._lastSseHeartbeatAt = now;
        this.recordSseTelemetry?.({ event: "connected", transport: "tv_sse", now });
        this._emitConnection({ connected: true, error: "" });
      } catch (err) {
        await cleanupLocalUnsubs(localUnsubs);
        if (isStale()) return;
        this._pbSubGeneration = (Number(this._pbSubGeneration) || 0) + 1;
        try {
          this._pbAdapterInstance?.setRealtimeLifecycleHandlers?.({});
        } catch (_) {}
        log.warn("PocketBase TV Mode SSE attach failed, falling back to fast polling", {
          details: { error: err?.message || String(err) }
        });
        this.recordSseTelemetry?.({ event: "fallback", transport: "tv_sse" });
        this._pbTransportMode = "edge_rest";
        this._emitConnection({ connected: navigator.onLine !== false, error: "" });
        if (typeof document === "undefined" || !document.hidden) {
          this._startEcoPolling?.();
        }
      }
      return;
    }

    // 2. Caddie hoặc Admin: tải snapshot ban đầu để có pbId trước khi mở SSE
    const fetchedOk = await this.fetchPocketBaseOnce(false);
    if (isStale()) return;

    const scheduleSseRetry = () => {
      if (isStale() || this.engine !== "pocketbase" || this._isPublicPocketBaseViewer()) return;
      (this._scheduler || appScheduler).scheduleTimeout(
        "pb:sse-retry",
        () => {
          if (this.engine === "pocketbase" && this.tournamentSlug && !this._isPublicPocketBaseViewer()) {
            this._refreshPocketBaseTransport();
          }
        },
        8000,
        { group: "sync", pauseWhenHidden: true }
      );
    };

    const localUnsubs = [];
    try {
      if (!fetchedOk && !this._pbTournamentId) {
        throw new Error(this.lastPocketBaseError || "PB_INITIAL_FETCH_FAILED");
      }
      const pbAdapter = await this._loadPocketBaseAdapter();
      if (isStale()) return;
      this._pbAdapterInstance = pbAdapter;

      const isAdmin = Boolean(this.clientContext.adminUnlocked || this.authStatus.isSystemAdmin);
      const targetMode = this.clientContext.view === "caddie" && !isAdmin ? "caddie_sse" : "admin_sse";
      const genAtAttach = (Number(this._pbSubGeneration) || 0) + 1;
      this._pbSubGeneration = genAtAttach;
      const isCallbackActive = () =>
        genAtAttach === this._pbSubGeneration && slugAtStart === this.tournamentSlug;

      pbAdapter.setRealtimeLifecycleHandlers?.({
        onDisconnect: () => {
          if (!isCallbackActive() || this.engine !== "pocketbase") return;
          this.recordSseTelemetry?.({ event: "disconnected", transport: targetMode });
        },
        onReconnect: () => {
          if (!isCallbackActive() || this.engine !== "pocketbase") return;
          const now = Date.now();
          this._lastSseHeartbeatAt = now;
          this.recordSseTelemetry?.({ event: "reconnect", transport: targetMode, now });
          this.fetchPocketBaseOnce?.(false, { skipEdge: true }).catch(() => {});
        }
      });

      if (this._pbTournamentId) {
        const uSettings = await pbAdapter.subscribeTournamentSettings(this._pbTournamentId, (ev) => {
          if (!isCallbackActive()) return;
          this._applyPocketBaseRealtimeEvent("tournament", ev);
        });
        if (typeof uSettings === "function") localUnsubs.push(uSettings);
        if (isStale()) {
          await cleanupLocalUnsubs(localUnsubs);
          return;
        }
      }

      if (targetMode === "caddie_sse") {
        const entityType = this.clientContext.caddieEntityType === "match" ? "match" : "flight";
        const entityId = String(this.clientContext.caddieEntityId || "").trim();
        const pbId =
          entityType === "match"
            ? this._pbEntityIdMap?.matches?.[entityId]
            : this._pbEntityIdMap?.flights?.[entityId];

        if (pbId) {
          if (entityType === "match") {
            const uMatch = await pbAdapter.subscribeSingleMatch(pbId, (ev) => {
              if (!isCallbackActive()) return;
              this._applyPocketBaseRealtimeEvent("match", ev);
            });
            if (typeof uMatch === "function") localUnsubs.push(uMatch);
          } else {
            const uFlight = await pbAdapter.subscribeSingleFlight(pbId, (ev) => {
              if (!isCallbackActive()) return;
              this._applyPocketBaseRealtimeEvent("flight", ev);
            });
            if (typeof uFlight === "function") localUnsubs.push(uFlight);
          }
          if (isStale()) {
            await cleanupLocalUnsubs(localUnsubs);
            return;
          }
        }
        this._pbTransportMode = "caddie_sse";
        this._pbNarrowTargetKey = `${entityType}:${entityId}`;
        await this._startPocketBasePresenceHeartbeat(pbAdapter, isStale);
      } else {
        // Admin: nghe toàn giải theo formatType (flights hoặc matches)
        const isStroke = isStrokePlayFormat(this._currentData?.settings?.formatType);
        if (isStroke) {
          const uFlights = await pbAdapter.subscribeTournamentFlights(slugAtStart, (ev) => {
            if (!isCallbackActive()) return;
            this._applyPocketBaseRealtimeEvent("flight", ev);
          });
          if (typeof uFlights === "function") localUnsubs.push(uFlights);
        } else {
          const uMatches = await pbAdapter.subscribeTournamentMatches(slugAtStart, (ev) => {
            if (!isCallbackActive()) return;
            this._applyPocketBaseRealtimeEvent("match", ev);
          });
          if (typeof uMatches === "function") localUnsubs.push(uMatches);
        }
        if (isStale()) {
          await cleanupLocalUnsubs(localUnsubs);
          return;
        }
        this._pbTransportMode = "admin_sse";
        await this._startPocketBasePresenceHeartbeat(pbAdapter, isStale);
        await this._startPocketBaseAdminStatsPoll(pbAdapter, isStale);
      }

      if (isStale()) {
        await cleanupLocalUnsubs(localUnsubs);
        return;
      }

      if (localUnsubs.length === 0) {
        throw new Error("PB_NO_SSE_TOPICS_ATTACHED");
      }

      const now = Date.now();
      this._lastSseHeartbeatAt = now;
      this.recordSseTelemetry?.({ event: "connected", transport: this._pbTransportMode, now });
      this._emitConnection({ connected: true, error: "" });
    } catch (err) {
      await cleanupLocalUnsubs(localUnsubs);
      if (isStale()) return;
      const failedTransport = this._pbTransportMode || "caddie_sse";
      this._pbTransportMode = "";
      this._pbNarrowTargetKey = "";
      this._pbSubGeneration = (Number(this._pbSubGeneration) || 0) + 1;
      try {
        this._pbAdapterInstance?.setRealtimeLifecycleHandlers?.({});
      } catch (_) {}
      this.recordSseTelemetry?.({ event: "fallback", transport: failedTransport });
      this._emitConnection({ connected: false, error: err?.message || "PB_SSE_ERROR" });
      scheduleSseRetry();
      log.warn("PocketBase SSE attach failed, scheduling retry", {
        details: { error: err?.message || String(err) }
      });
    }
  }
};
