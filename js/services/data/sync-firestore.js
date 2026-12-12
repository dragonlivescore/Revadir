/**
 * Kênh truyền tải Cloud Firestore (Dự phòng chuyển nóng) & Cloudflare Edge Cache Leaderboard:
 * - Eco Read-Saver (Delta Sync theo `updatedAt`) + Realtime `onSnapshot`
 * - Đọc Leaderboard công khai qua Cloudflare Edge Cache (`/api/leaderboard`)
 */

import { isStrokePlayFormat } from "../../engines/stroke-play-engine.js";
import { hasValidTournamentPayload } from "./constants.js";
import { estimatePayloadBytes } from "../engine-telemetry.js";

export const syncFirestoreMixin = {
  _detachFirestoreListenersOnly() {
    if (this.unsubscribeFirestore) {
      this.unsubscribeFirestore();
      this.unsubscribeFirestore = null;
    }
    if (this.unsubscribeFirestoreSub) {
      this.unsubscribeFirestoreSub();
      this.unsubscribeFirestoreSub = null;
    }
  },


  _refreshFirestoreTransport() {
    if (this.engine !== "firestore" || !this.docRef) return;

    this._detachFirestoreListenersOnly();
    if (this._ecoPollTimer) {
      clearTimeout(this._ecoPollTimer);
      this._ecoPollTimer = null;
    }

    // Màn hình Caddie: Tắt hoàn toàn listener nền (0 lượt đọc nền!)
    if (this.clientContext.view === "caddie") {
      this._emitConnection({ connected: navigator.onLine !== false, error: "" });
      if (!this._hasDeliveredOnce || Date.now() - this._lastFirestoreFetchAt > 45 * 1000) {
        this.fetchFirestoreOnce(false);
      }
      return;
    }

    if (this.firestoreSyncMode === "realtime") {
      if (!document.hidden) {
        this._attachFirestoreRealtime();
      }
    } else if (!document.hidden) {
      if (Date.now() - this._lastFirestoreFetchAt > 5000) {
        this.fetchFirestoreOnce(false);
      }
      this._scheduleNextEcoPoll();
    }
  },

  _attachFirestoreRealtime() {
    if (!this.docRef || this.unsubscribeFirestore) return;
    this.unsubscribeFirestore = this.docRef.onSnapshot(
      (docSnap) => {
        if (!docSnap.metadata?.hasPendingWrites) {
          this.stats.firestoreReads++;
          this.stats.lastSyncAt = Date.now();
          this._lastFirestoreFetchAt = Date.now();
          this._bumpStats();
        }
        this.lastFirestoreError = "";

        if (!docSnap.exists) {
          this._emitConnection({ connected: navigator.onLine !== false, error: "" });
          if (!this._hasDeliveredOnce) {
            this._handleMissingRemoteTournament("firestore");
          }
          return;
        }

        const rootData = docSnap.data() || {};
        this.storageLayout = rootData.storageLayout || "legacy_v1";
        this._emitConnection({ connected: navigator.onLine !== false, error: "" });

        if (this.storageLayout === "sharded_v2") {
          const isStroke = isStrokePlayFormat(rootData.settings?.formatType);
          const subName = isStroke ? "flights" : "matches";
          if (!this.unsubscribeFirestoreSub) {
            this.unsubscribeFirestoreSub = this.docRef.collection(subName).onSnapshot((colSnap) => {
              const docChanges = colSnap.docChanges ? colSnap.docChanges() : [];
              this.stats.firestoreReads += Math.max(1, docChanges.length);
              this.stats.lastSyncAt = Date.now();
              this._bumpStats();

              const map = {};
              colSnap.forEach((d) => {
                map[d.id] = { id: d.id, ...d.data() };
              });
              this.stats.firestoreBytesRead =
                (this.stats.firestoreBytesRead || 0) + estimatePayloadBytes(map);
              this._bumpStats();
              this._shardedEntitiesCache[subName] = map;
              const combined = {
                ...rootData,
                flights: isStroke ? map : {},
                matches: isStroke ? {} : map
              };
              const normalized = this._guardAgainstStaleSnapshot(this.normalizeTournament(combined), {
                forceAccept: false
              });
              this._serverConfirmedData = JSON.parse(JSON.stringify(normalized));
              this._checkEmbeddedEngineHint(normalized.settings);
              const withQueue = this._applyOfflineQueueOverlay(normalized);
              this.writeLocal(withQueue);
              this._deliverData(withQueue);
            });
          } else {
            const combined = {
              ...rootData,
              flights: isStroke ? this._shardedEntitiesCache.flights : {},
              matches: isStroke ? {} : this._shardedEntitiesCache.matches
            };
            const normalized = this.normalizeTournament(combined);
            this._checkEmbeddedEngineHint(normalized.settings);
            const withQueue = this._applyOfflineQueueOverlay(normalized);
            this.writeLocal(withQueue);
            this._deliverData(withQueue);
          }
          return;
        }

        this.stats.firestoreBytesRead =
          (this.stats.firestoreBytesRead || 0) + estimatePayloadBytes(rootData);
        this._bumpStats();
        const normalized = this._guardAgainstStaleSnapshot(this.normalizeTournament(rootData), {
          forceAccept: false
        });
        this._serverConfirmedData = JSON.parse(JSON.stringify(normalized));
        this._checkEmbeddedEngineHint(normalized.settings);
        const withQueue = this._applyOfflineQueueOverlay(normalized);
        this.writeLocal(withQueue);
        this._deliverData(withQueue);
      },
      (err) => {
        const code = err?.code || err?.message || "FIRESTORE_ERROR";
        this.lastFirestoreError = code;
        if (this._isQuotaExhaustedError(err)) {
          this._tryAutoFailoverToRtdb();
          return;
        }
        this._emitConnection({ connected: false, error: code });
      }
    );
  },


  async fetchEdgeLeaderboardOnce(isManual = false) {
    if (!this.tournamentSlug || this._edgeApiSupported === false) {
      return { handled: false, ok: false };
    }
    const slugAtFetch = this.tournamentSlug;
    try {
      const q = new URLSearchParams({
        slug: slugAtFetch,
        engine:
          this.engine === "pocketbase"
            ? "pocketbase"
            : this.engine === "rtdb"
              ? "rtdb"
              : "firestore"
      });
      const resp = await fetch(`/api/leaderboard?${q.toString()}`, {
        headers: { Accept: "application/json" }
      });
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
      } else if (edgeCacheHeader === "MISS") {
        this.stats.edgeCacheMisses = (this.stats.edgeCacheMisses || 0) + 1;
      }
      this.stats.edgeHits++;
      if (edgeSourceHeader) {
        this.stats.lastEdgeSourceEngine = edgeSourceHeader;
      } else if (json.sourceEngine) {
        this.stats.lastEdgeSourceEngine = String(json.sourceEngine);
      }
      this.stats.lastSyncAt = Date.now();
      this._lastFirestoreFetchAt = Date.now();
      this._lastRtdbRestFetchAt = Date.now();
      this._bumpStats();

      this.storageLayout = json.tournament.storageLayout || "legacy_v1";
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
  },

  async fetchFirestoreOnce(isManual = false) {
    if (!this.docRef && this.engine !== "rtdb") return false;
    if (this._fetchingFirestorePromise) return this._fetchingFirestorePromise;

    this._fetchingFirestorePromise = (async () => {
      try {
        // 1. Khán giả công khai: ưu tiên tuyệt đối Cloudflare Edge Cache (0 tốn lượt đọc Firestore!)
        if (
          this.clientContext.view === "leaderboard" &&
          !this.clientContext.adminUnlocked &&
          !isManual &&
          this._edgeApiSupported !== false
        ) {
          const edgeRes = await this.fetchEdgeLeaderboardOnce(isManual);
          if (edgeRes.handled) return edgeRes.ok;
        }

        if (!this.docRef) return false;

        // 2. Đọc root document `tournaments/{slug}`
        const docSnap = await this.docRef.get();
        this.stats.firestoreReads++;
        this.stats.lastSyncAt = Date.now();
        this._lastFirestoreFetchAt = Date.now();
        this.lastFirestoreError = "";
        this._bumpStats();

        if (!docSnap.exists) {
          this._emitConnection({ connected: navigator.onLine !== false, error: "" });
          if (!this._hasDeliveredOnce) {
            await this._handleMissingRemoteTournament("firestore");
          }
          return true;
        }

        const rootData = docSnap.data() || {};
        this.storageLayout = rootData.storageLayout || "legacy_v1";
        let fullRaw = rootData;

        // 3. Nếu là chuẩn `sharded_v2`: thực hiện Delta Sync chỉ tải đúng các Flight/Match mới cập nhật!
        if (this.storageLayout === "sharded_v2") {
          const isStroke = isStrokePlayFormat(rootData.settings?.formatType);
          const subName = isStroke ? "flights" : "matches";
          const cachedMap = this._shardedEntitiesCache[subName] || {};
          const hasInitialCache = Object.keys(cachedMap).length > 0 && this._deltaCursorAt > 0 && !isManual;

          let colSnap;
          if (hasInitialCache) {
            // Trừ lùi 3 giây an toàn để không sót gói tin đồng thời
            colSnap = await this.docRef
              .collection(subName)
              .where("updatedAt", ">", this._deltaCursorAt - 3000)
              .get();
          } else {
            colSnap = await this.docRef.collection(subName).get();
          }

          this.stats.firestoreReads += Math.max(1, colSnap.size);
          this._bumpStats();

          const nextMap = hasInitialCache ? { ...cachedMap } : {};
          let maxSeenAt = this._deltaCursorAt || 0;
          colSnap.forEach((d) => {
            const data = d.data() || {};
            nextMap[d.id] = { id: d.id, ...data };
            const u = Number(data.updatedAt) || 0;
            if (u > maxSeenAt) maxSeenAt = u;
          });

          this._shardedEntitiesCache[subName] = nextMap;
          this._deltaCursorAt = Math.max(maxSeenAt, Number(rootData.updatedAt) || Date.now());

          fullRaw = {
            ...rootData,
            flights: isStroke ? nextMap : {},
            matches: isStroke ? {} : nextMap
          };
        }

        this._emitConnection({ connected: navigator.onLine !== false, error: "" });
        this.stats.firestoreBytesRead =
          (this.stats.firestoreBytesRead || 0) + estimatePayloadBytes(fullRaw);
        this._bumpStats();
        const normalized = this._guardAgainstStaleSnapshot(this.normalizeTournament(fullRaw), {
          forceAccept: Boolean(isManual)
        });
        this._serverConfirmedData = JSON.parse(JSON.stringify(normalized));
        this._checkEmbeddedEngineHint(normalized.settings);
        const withQueue = this._applyOfflineQueueOverlay(normalized);
        this.writeLocal(withQueue);
        this._deliverData(withQueue, isManual);
        return true;
      } catch (err) {
        const code = err?.code || err?.message || "FIRESTORE_ERROR";
        this.lastFirestoreError = code;
        if (this._isQuotaExhaustedError(err)) {
          await this._tryAutoFailoverToRtdb();
          return false;
        }
        this._emitConnection({ connected: false, error: code });
        return false;
      } finally {
        this._fetchingFirestorePromise = null;
      }
    })();

    return this._fetchingFirestorePromise;
  },

};
