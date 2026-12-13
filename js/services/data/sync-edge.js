/**
 * Đọc Leaderboard công khai qua Cloudflare Pages Edge Cache (`/api/leaderboard`).
 * - Hỗ trợ song song cả PocketBase (chính) và Firebase RTDB (dự phòng).
 * - Trả về `{ handled: true, ok }` nếu Edge Worker phản hồi JSON hợp lệ;
 *   trả về `{ handled: false }` khi đang chạy `vite dev` / `vite preview` trên máy cục bộ.
 */

import { hasValidTournamentPayload } from "./constants.js";

export const syncEdgeMixin = {
  async fetchEdgeLeaderboardOnce(isManual = false) {
    if (!this.tournamentSlug || this._edgeApiSupported === false) {
      return { handled: false, ok: false };
    }
    const slugAtFetch = this.tournamentSlug;
    try {
      const isRtdb = this.engine === "rtdb";
      const q = new URLSearchParams({
        slug: slugAtFetch,
        engine: isRtdb ? "rtdb" : "pocketbase"
      });
      if (isManual && !isRtdb) {
        q.set("fresh", "1");
      }
      const fetchOpts = {
        headers: { Accept: "application/json" }
      };
      if (!isRtdb || isManual) {
        fetchOpts.cache = "no-store";
      }
      const resp = await fetch(`/api/leaderboard?${q.toString()}`, fetchOpts);
      const ct = String(resp.headers.get("Content-Type") || "");
      if (!ct.includes("application/json")) {
        // Trên localhost Vite không có Cloudflare Worker -> trả về HTML SPA fallback
        this._edgeApiSupported = false;
        return { handled: false, ok: false };
      }

      this._edgeApiSupported = true;
      this._updateServerOffsetFromHttpDate(resp.headers);
      if (this.tournamentSlug !== slugAtFetch) return { handled: true, ok: false };

      const edgeCacheHeader =
        typeof resp.headers?.get === "function"
          ? String(resp.headers.get("X-Edge-Cache") || "").trim().toUpperCase()
          : "";
      const edgeSourceHeader =
        typeof resp.headers?.get === "function"
          ? String(resp.headers.get("X-Source-Engine") || "").trim()
          : "";
      if (resp.status === 404) {
        if (!this._hasDeliveredOnce) {
          this._emitNotFound(slugAtFetch);
        }
        return { handled: true, ok: true };
      }
      if (!resp.ok) {
        this.stats.edgeFallbackCount = (this.stats.edgeFallbackCount || 0) + 1;
        this._bumpStats();
        return { handled: false, ok: false };
      }

      const json = await resp.json();
      if (!json?.ok || !hasValidTournamentPayload(json.tournament)) {
        this.stats.edgeFallbackCount = (this.stats.edgeFallbackCount || 0) + 1;
        this._bumpStats();
        return { handled: false, ok: false };
      }

      if (edgeCacheHeader === "HIT") {
        this.stats.edgeCacheHits = (this.stats.edgeCacheHits || 0) + 1;
      } else if (edgeCacheHeader === "MISS" || edgeCacheHeader === "BYPASS") {
        this.stats.edgeCacheMisses = (this.stats.edgeCacheMisses || 0) + 1;
      }
      this.stats.edgeHits++;
      if (edgeSourceHeader) {
        this.stats.lastEdgeSourceEngine = edgeSourceHeader;
      } else if (json.sourceEngine) {
        this.stats.lastEdgeSourceEngine = String(json.sourceEngine);
      }
      this.stats.lastSyncAt = Date.now();
      this._lastPbFetchAt = Date.now();
      this._lastRtdbRestFetchAt = Date.now();
      this._bumpStats();

      this.storageLayout = json.tournament.storageLayout || "sharded_v2";
      this._emitConnection({ connected: true, error: "" });
      const normalized = this._guardAgainstStaleSnapshot(this.normalizeTournament(json.tournament), {
        forceAccept: Boolean(isManual)
      });
      this._serverConfirmedData = JSON.parse(JSON.stringify(normalized));
      this._checkEmbeddedEngineHint(normalized.settings);
      const withQueue = this._applyOfflineQueueOverlay(normalized);
      this.writeLocal(withQueue);
      this._deliverData(withQueue, isManual);
      return { handled: true, ok: true };
    } catch (err) {
      if (this._edgeApiSupported === null) {
        this._edgeApiSupported = false;
      }
      return { handled: false, ok: false };
    }
  }
};
