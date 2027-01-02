/**
 * Đọc Leaderboard công khai qua Cloudflare Pages Edge Cache (`/api/leaderboard`).
 * - Hỗ trợ song song cả PocketBase (chính) và Firebase RTDB (dự phòng).
 * - Trả về `{ handled: true, ok }` nếu Edge Worker phản hồi JSON hợp lệ;
 *   trả về `{ handled: false }` khi đang chạy `vite dev` / `vite preview` trên máy cục bộ.
 */

import { hasValidTournamentPayload } from "./constants.js";
import { appScheduler } from "../lifecycle-scheduler.js";

function _perfNow() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

export const syncEdgeMixin = {
  async fetchEdgeLeaderboardOnce(isManual = false) {
    if (!this.tournamentSlug || this._edgeApiSupported === false) {
      return { handled: false, ok: false };
    }
    const slugAtFetch = this.tournamentSlug;
    const genAtFetch = this._connectionGen || 0;
    const engineAtFetch = this.engine;
    const t0 = _perfNow();
    const scheduler = this._scheduler || appScheduler;
    const abortCtrl = scheduler.createAbortController("edge:fetch", { group: "sync" });
    try {
      const isRtdb = this.engine === "rtdb";
      const isTvMode = Boolean(this.clientContext?.tvMode === true);
      const forceFresh = Boolean(isManual);
      const q = new URLSearchParams({
        slug: slugAtFetch,
        engine: isRtdb ? "rtdb" : "pocketbase"
      });
      if (isTvMode) {
        q.set("projection", "tv");
      }
      if (forceFresh && !isRtdb) {
        q.set("fresh", "1");
      }

      const etagKey = `edge:${slugAtFetch}:${isRtdb ? "rtdb" : "pocketbase"}:${isTvMode ? "tv" : "default"}`;
      const cachedEtag =
        !forceFresh && this._etagCache instanceof Map ? this._etagCache.get(etagKey) || "" : "";

      const headers = { Accept: "application/json" };
      if (cachedEtag) {
        headers["If-None-Match"] = cachedEtag;
      }

      const fetchOpts = { headers };
      if (abortCtrl?.signal) {
        fetchOpts.signal = abortCtrl.signal;
      }
      if (!isRtdb || forceFresh) {
        fetchOpts.cache = "no-store";
      }

      const resp = await fetch(`/api/leaderboard?${q.toString()}`, fetchOpts);
      scheduler.releaseAbortController("edge:fetch", abortCtrl);
      const latencyMs = Math.max(0, Math.round((_perfNow() - t0) * 10) / 10);

      const getHeader = (name) =>
        typeof resp.headers?.get === "function" ? String(resp.headers.get(name) || "").trim() : "";

      const edgeCacheHeader = getHeader("X-Edge-Cache").toUpperCase();
      const edgeSourceHeader = getHeader("X-Source-Engine");
      const respEtag = getHeader("ETag");

      // HTTP 304 Not Modified: thường không có body / Content-Type JSON -> xử lý trước khi kiểm tra Content-Type
      if (resp.status === 304) {
        this._edgeApiSupported = true;
        this._updateServerOffsetFromHttpDate(resp.headers);
        if (this.tournamentSlug !== slugAtFetch || (this._connectionGen || 0) !== genAtFetch || this.engine !== engineAtFetch) {
          return { handled: true, ok: false };
        }

        if (respEtag && this._etagCache instanceof Map) {
          this._etagCache.set(etagKey, respEtag);
        }
        const now = Date.now();
        this.stats.edgeHits = (Number(this.stats.edgeHits) || 0) + 1;
        if (edgeSourceHeader) {
          this.stats.lastEdgeSourceEngine = edgeSourceHeader;
        }
        this.stats.lastSyncAt = now;
        this._lastPbFetchAt = now;
        this._lastRtdbRestFetchAt = now;
        this.recordFetchTelemetry?.({
          latencyMs,
          engine: edgeSourceHeader || this.engine,
          transport: "edge_rest",
          edgeCache: edgeCacheHeader || "HIT",
          ok: true,
          now
        });
        this._recordEngineSuccess?.(this.engine, { notModified: true });
        this._bumpStats();
        this._emitConnection({ connected: true, error: "" });
        return { handled: true, ok: true, notModified: true, fromCache: true };
      }

      const ct = getHeader("Content-Type");
      if (!ct.includes("application/json")) {
        // Trên localhost Vite không có Cloudflare Worker -> trả về HTML SPA fallback
        this._edgeApiSupported = false;
        return { handled: false, ok: false };
      }

      this._edgeApiSupported = true;
      this._updateServerOffsetFromHttpDate(resp.headers);
      if (this.tournamentSlug !== slugAtFetch || (this._connectionGen || 0) !== genAtFetch || this.engine !== engineAtFetch) {
        return { handled: true, ok: false };
      }

      if (resp.status === 404) {
        this.recordFetchTelemetry?.({
          latencyMs,
          engine: edgeSourceHeader || this.engine,
          transport: "edge_rest",
          edgeCache: edgeCacheHeader,
          ok: true
        });
        if (!this._hasDeliveredOnce) {
          this._emitNotFound(slugAtFetch);
        }
        return { handled: true, ok: true };
      }
      if (!resp.ok) {
        this.stats.edgeFallbackCount = (this.stats.edgeFallbackCount || 0) + 1;
        this.recordFetchTelemetry?.({
          latencyMs,
          engine: edgeSourceHeader || this.engine,
          transport: "edge_rest",
          edgeCache: edgeCacheHeader,
          ok: false,
          fallback: true
        });
        this._bumpStats();
        return { handled: false, ok: false };
      }

      const json = await resp.json();
      if (this.tournamentSlug !== slugAtFetch || (this._connectionGen || 0) !== genAtFetch || this.engine !== engineAtFetch) {
        return { handled: true, ok: false };
      }
      if (!json?.ok || !hasValidTournamentPayload(json.tournament)) {
        this.stats.edgeFallbackCount = (this.stats.edgeFallbackCount || 0) + 1;
        this.recordFetchTelemetry?.({
          latencyMs,
          engine: edgeSourceHeader || this.engine,
          transport: "edge_rest",
          edgeCache: edgeCacheHeader,
          ok: false,
          fallback: true
        });
        this._bumpStats();
        return { handled: false, ok: false };
      }

      const effectiveEtag = respEtag || String(json.etag || "").trim();
      if (effectiveEtag && this._etagCache instanceof Map) {
        this._etagCache.set(etagKey, effectiveEtag);
      }

      const now = Date.now();
      this.stats.edgeHits = (Number(this.stats.edgeHits) || 0) + 1;
      const sourceEngine = edgeSourceHeader || (json.sourceEngine ? String(json.sourceEngine) : "");
      if (sourceEngine) {
        this.stats.lastEdgeSourceEngine = sourceEngine;
      }
      this.stats.lastSyncAt = now;
      this._lastPbFetchAt = now;
      this._lastRtdbRestFetchAt = now;
      this.recordFetchTelemetry?.({
        latencyMs,
        engine: sourceEngine || this.engine,
        transport: "edge_rest",
        edgeCache: edgeCacheHeader,
        ok: true,
        now
      });
      this._bumpStats();

      this.storageLayout = json.tournament.storageLayout || "sharded_v2";
      this._emitConnection({ connected: true, error: "" });
      const normalized = this._guardAgainstStaleSnapshot(this.normalizeTournament(json.tournament), {
        forceAccept: forceFresh
      });
      const incomingRev = Number(json.revision ?? json.tournament?.rev ?? json.tournament?.revision) || 0;
      if (incomingRev > 0) {
        normalized.rev = incomingRev;
        normalized.revision = incomingRev;
      }
      this._serverConfirmedData = normalized;
      this._checkEmbeddedEngineHint(normalized.settings);
      const withQueue = this._applyOfflineQueueOverlay(
        this._cloneForOfflineOverlay ? this._cloneForOfflineOverlay(normalized) : normalized
      );
      const needsInitialPersist = !this._hasDeliveredOnce || !this._lastPersistedSlug;
      const delivered = this._deliverData(withQueue, isManual);
      if (needsInitialPersist) {
        this.writeLocal(withQueue, { alreadyNormalized: true, immediate: true });
      } else if (delivered) {
        this.writeLocalDebounced(withQueue, { alreadyNormalized: true, reason: "edge_fetch" });
      } else if (this._persistenceStats) {
        this._persistenceStats.skippedWrites = (Number(this._persistenceStats.skippedWrites) || 0) + 1;
      }
      this._recordEngineSuccess?.(this.engine);
      return { handled: true, ok: true };
    } catch (err) {
      scheduler.releaseAbortController("edge:fetch", abortCtrl);
      if (err?.name === "AbortError") {
        return { handled: true, ok: false, aborted: true };
      }
      return { handled: false, ok: false };
    }
  }
};
