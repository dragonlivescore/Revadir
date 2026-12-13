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

import { isStrokePlayFormat } from "../../engines/stroke-play-engine.js";
import { hasValidTournamentPayload } from "./constants.js";
import { estimatePayloadBytes } from "../engine-telemetry.js";
import { createLogger } from "../../utils/logger.js";

const log = createLogger("sync-pb");

const PB_PRESENCE_HEARTBEAT_MS = 45 * 1000;
const PB_STATS_POLL_MS = 15 * 1000;

let _pbAdapterPromise = null;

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
    updatedAt: Number(rec.updatedAt) || Date.now()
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
    updatedAt: Number(rec.updatedAt) || Date.now()
  };
}

export const syncPocketbaseMixin = {
  async _loadPocketBaseAdapter() {
    if (!_pbAdapterPromise) {
      _pbAdapterPromise = import("../pocketbase-adapter.js");
    }
    return _pbAdapterPromise;
  },

  getPocketBaseAuthSummary() {
    try {
      const raw = typeof localStorage !== "undefined" ? localStorage.getItem("dgl_pb_auth_v1") : "";
      if (!raw) return { isAdmin: false, email: "", collectionName: "" };
      const parsed = JSON.parse(raw);
      const token = String(parsed?.token || "");
      const rec = parsed?.record || parsed?.model || null;
      if (!token || !rec) return { isAdmin: false, email: "", collectionName: "" };
      const colName = String(rec.collectionName || "");
      const isAdmin =
        colName === "_superusers" ||
        colName === "admins" ||
        (colName === "caddies" && rec.role === "admin");
      return {
        isAdmin,
        email: String(rec.email || ""),
        collectionName: colName
      };
    } catch (_) {
      return { isAdmin: false, email: "", collectionName: "" };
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
    return !hidesLaterMatchDays;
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

  _detachPocketBaseListenersOnly() {
    if (this._pbPresenceTimer) {
      clearInterval(this._pbPresenceTimer);
      this._pbPresenceTimer = null;
    }
    if (this._pbStatsTimer) {
      clearInterval(this._pbStatsTimer);
      this._pbStatsTimer = null;
    }
    this._pbTransportMode = "";
    this._pbNarrowTargetKey = "";

    const adapterSource = this._pbAdapterInstance
      ? Promise.resolve(this._pbAdapterInstance)
      : _pbAdapterPromise;
    if (adapterSource) {
      const presenceRecId = this._pbPresenceRecordId;
      this._pbPresenceRecordId = "";
      adapterSource
        .then(async (pbAdapter) => {
          await pbAdapter.unsubscribeAll();
          if (presenceRecId) {
            await pbAdapter.deletePresence(presenceRecId);
          }
        })
        .catch(() => {});
    }
  },

  async fetchPocketBaseOnce(isManual = false, options = {}) {
    if (!this.tournamentSlug || !this.isPocketBaseConfigured()) return false;
    if (this._fetchingPbPromise) return this._fetchingPbPromise;

    const slugAtFetch = this.tournamentSlug;
    const skipEdge = Boolean(options?.skipEdge);
    this._fetchingPbPromise = (async () => {
      try {
        // 1. Khán giả công khai: ưu tiên Cloudflare Edge Cache (/api/leaderboard?engine=pocketbase)
        if (
          !skipEdge &&
          this._isPublicPocketBaseViewer() &&
          this._pbTransportMode !== "tv_sse" &&
          this._edgeApiSupported !== false
        ) {
          const edgeRes = await this.fetchEdgeLeaderboardOnce(isManual);
          if (edgeRes.handled) {
            this._lastPbFetchAt = Date.now();
            return edgeRes.ok;
          }
        }

        // 2. Fallback / Caddie / Admin: gọi thẳng GET /api/dgl/public/{slug}
        const pbAdapter = await this._loadPocketBaseAdapter();
        let res = null;
        try {
          res = await pbAdapter.fetchPublicTournament(slugAtFetch);
        } catch (err) {
          if (err?.cause?.status === 404 || String(err?.legacyCode || "").includes("404")) {
            if (this.tournamentSlug === slugAtFetch && !this._hasDeliveredOnce) {
              await this._handleMissingRemoteTournament("pocketbase");
            }
            return true;
          }
          throw err;
        }

        if (this.tournamentSlug !== slugAtFetch) return false;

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

        this._recordPbEntityIdMap(rawPayload);
        this.storageLayout = rawPayload.storageLayout || "sharded_v2";
        this.lastPocketBaseError = "";
        this.stats.pbHits = (this.stats.pbHits || 0) + 1;
        this.stats.lastSyncAt = Date.now();
        this._lastPbFetchAt = Date.now();
        this.stats.pbBytesRead =
          (this.stats.pbBytesRead || 0) + estimatePayloadBytes(rawPayload);
        this._bumpStats();

        const normalized = this._guardAgainstStaleSnapshot(this.normalizeTournament(rawPayload), {
          forceAccept: Boolean(isManual)
        });
        this._serverConfirmedData = JSON.parse(JSON.stringify(normalized));
        this._checkEmbeddedEngineHint?.(normalized.settings);
        const withQueue = this._applyOfflineQueueOverlay(normalized);
        this.writeLocal(withQueue);
        this._deliverData(withQueue, Boolean(isManual));
        this._emitConnection({ connected: true, error: "" });
        return true;
      } catch (err) {
        const code = err?.standardCode || err?.legacyCode || err?.code || err?.message || "PB_ERROR";
        this.lastPocketBaseError = String(code);
        log.warn("PocketBase fetch error", { details: { slug: slugAtFetch, code } });
        if (this._isPocketBaseFailoverError?.(err || code)) {
          await this._tryAutoFailoverToRtdb?.(String(code));
          return false;
        }
        this._emitConnection({ connected: false, error: this.lastPocketBaseError });
        return false;
      } finally {
        this._fetchingPbPromise = null;
      }
    })();

    return this._fetchingPbPromise;
  },

  _applyPocketBaseRealtimeEvent(kind, ev) {
    if (!ev || !ev.record || this.engine !== "pocketbase") return;
    const base = this._serverConfirmedData || this._currentData;
    if (!base) return;

    const next = JSON.parse(JSON.stringify(base));
    const rec = ev.record;
    let changed = false;

    if (kind === "tournament") {
      if (rec.settings && typeof rec.settings === "object") {
        next.settings = { ...next.settings, ...rec.settings };
        changed = true;
      }
    } else if (kind === "flight") {
      const mapped = _mapPbFlightRecordToSharded(rec);
      if (mapped) {
        if (!this._pbEntityIdMap) this._pbEntityIdMap = { flights: {}, matches: {} };
        this._pbEntityIdMap.flights[mapped.id] = String(rec.id);
        const list = Array.isArray(next.flights) ? next.flights : [];
        const idx = list.findIndex((f) => f.id === mapped.id);
        if (ev.action === "delete") {
          if (idx >= 0) {
            list.splice(idx, 1);
            changed = true;
          }
        } else if (idx >= 0) {
          list[idx] = { ...list[idx], ...mapped };
          changed = true;
        } else {
          list.push(mapped);
          changed = true;
        }
        next.flights = list;
      }
    } else if (kind === "match") {
      if (this._pbTransportMode === "tv_sse" && !this._canAttachPocketBaseTvSse(base)) {
        return;
      }
      const mapped = _mapPbMatchRecordToSharded(rec);
      if (mapped) {
        if (!this._pbEntityIdMap) this._pbEntityIdMap = { flights: {}, matches: {} };
        this._pbEntityIdMap.matches[mapped.id] = String(rec.id);
        const list = Array.isArray(next.matches) ? next.matches : [];
        const idx = list.findIndex((m) => m.id === mapped.id);
        if (ev.action === "delete") {
          if (idx >= 0) {
            list.splice(idx, 1);
            changed = true;
          }
        } else if (idx >= 0) {
          list[idx] = { ...list[idx], ...mapped };
          changed = true;
        } else {
          list.push(mapped);
          changed = true;
        }
        next.matches = list;
      }
    }

    if (!changed) return;

    this.stats.pbSseEvents = (this.stats.pbSseEvents || 0) + 1;
    this.stats.lastSyncAt = Date.now();
    this._lastPbFetchAt = Date.now();
    this._bumpStats();

    const normalized = this._guardAgainstStaleSnapshot(this.normalizeTournament(next), {
      forceAccept: false
    });
    this._serverConfirmedData = JSON.parse(JSON.stringify(normalized));
    const withQueue = this._applyOfflineQueueOverlay(normalized);
    this.writeLocal(withQueue);
    this._deliverData(withQueue, false);
    this._emitConnection({ connected: true, error: "" });

    if (
      kind === "tournament" &&
      this._pbTransportMode === "tv_sse" &&
      !this._canAttachPocketBaseTvSse(normalized)
    ) {
      setTimeout(() => {
        if (this.engine === "pocketbase" && this._pbTransportMode === "tv_sse") {
          this._refreshPocketBaseTransport?.();
        }
      }, 0);
    }
  },

  async _startPocketBasePresenceHeartbeat(pbAdapter) {
    if (this._pbPresenceTimer) {
      clearInterval(this._pbPresenceTimer);
      this._pbPresenceTimer = null;
    }
    const authState = pbAdapter.getAuthState();
    if (!authState.isAuthenticated || !this._pbTournamentId || !this.tournamentSlug) return;

    const sendHeartbeat = async () => {
      if (this.engine !== "pocketbase" || !this.tournamentSlug || document.hidden) return;
      try {
        const sid = this._getPresenceSessionId?.() || `pb_${Date.now()}`;
        const role = this.clientContext.adminUnlocked || this.authStatus.isSystemAdmin ? "admin" : "caddie";
        const rec = await pbAdapter.upsertPresence({
          tournamentPbId: this._pbTournamentId,
          slug: this.tournamentSlug,
          sessionId: sid,
          role,
          uid: authState.uid,
          entityType: this.clientContext.caddieEntityType || "",
          entityId: this.clientContext.caddieEntityId || ""
        });
        if (rec?.id) this._pbPresenceRecordId = rec.id;
      } catch (_) {}
    };

    await sendHeartbeat();
    this._pbPresenceTimer = setInterval(sendHeartbeat, PB_PRESENCE_HEARTBEAT_MS);
  },

  async _startPocketBaseAdminStatsPoll(pbAdapter) {
    if (this._pbStatsTimer) {
      clearInterval(this._pbStatsTimer);
      this._pbStatsTimer = null;
    }
    const authState = pbAdapter.getAuthState();
    if (!authState.isTournamentAdmin || !this.tournamentSlug) return;

    const pollStats = async () => {
      if (this.engine !== "pocketbase" || !this.tournamentSlug || document.hidden) return;
      try {
        const res = await pbAdapter.fetchServerStats(this.tournamentSlug);
        if (res?.ok) {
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
    this._pbStatsTimer = setInterval(pollStats, PB_STATS_POLL_MS);
  },

  async _refreshPocketBaseTransport() {
    if (this.engine !== "pocketbase" || !this.tournamentSlug || !this.isPocketBaseConfigured()) return;

    this._detachPocketBaseListenersOnly();
    if (this._ecoPollTimer) {
      clearTimeout(this._ecoPollTimer);
      this._ecoPollTimer = null;
    }

    // 1. Khán giả công khai:
    //    - Không bật TV Mode: 0 SSE, chỉ Edge Cache (TTL 4s) + Polling nhanh (8s/20s/30s).
    //    - Đang bật TV Mode trên Leaderboard: ưu tiên SSE Realtime (<1s), tự động lùi về Edge Cache 5s
    //      nếu là Match Play đang ẩn cặp đấu Ngày 2/3 hoặc SSE gặp lỗi.
    if (this._isPublicPocketBaseViewer()) {
      const slugAtStart = this.tournamentSlug;
      if (!this.clientContext.tvMode || this.clientContext.view !== "leaderboard") {
        this._pbTransportMode = "edge_rest";
        this._emitConnection({ connected: navigator.onLine !== false, error: "" });
        if (!document.hidden) {
          await this.fetchPocketBaseOnce(false);
          this._scheduleNextEcoPoll();
        }
        return;
      }

      // TV Mode công khai: nếu chưa có settings (mở thẳng ?tv=1), đọc qua Edge Cache trước để kiểm tra privacy
      const hadInitialData = Boolean(this._currentData?.settings);
      if (!hadInitialData) {
        await this.fetchPocketBaseOnce(false);
        if (
          this.engine !== "pocketbase" ||
          this.tournamentSlug !== slugAtStart ||
          !this.clientContext.tvMode
        ) {
          return;
        }
      }

      if (!this._canAttachPocketBaseTvSse(this._currentData)) {
        this._pbTransportMode = "edge_rest";
        this._emitConnection({ connected: navigator.onLine !== false, error: "" });
        if (!document.hidden) {
          if (hadInitialData) {
            await this.fetchPocketBaseOnce(false);
          }
          this._scheduleNextEcoPoll();
        }
        return;
      }

      await this.fetchPocketBaseOnce(false, { skipEdge: true });
      if (
        this.engine !== "pocketbase" ||
        this.tournamentSlug !== slugAtStart ||
        !this.clientContext.tvMode
      ) {
        return;
      }

      if (!this._canAttachPocketBaseTvSse(this._currentData)) {
        this._pbTransportMode = "edge_rest";
        this._emitConnection({ connected: navigator.onLine !== false, error: "" });
        if (!document.hidden) {
          this._scheduleNextEcoPoll();
        }
        return;
      }

      try {
        const pbAdapter = await this._loadPocketBaseAdapter();
        this._pbAdapterInstance = pbAdapter;
        if (this._pbTournamentId) {
          await pbAdapter.subscribeTournamentSettings(this._pbTournamentId, (ev) => {
            this._applyPocketBaseRealtimeEvent("tournament", ev);
          });
        }
        const isStroke = isStrokePlayFormat(this._currentData?.settings?.formatType);
        if (isStroke) {
          await pbAdapter.subscribeTournamentFlights(slugAtStart, (ev) => {
            this._applyPocketBaseRealtimeEvent("flight", ev);
          });
        } else {
          await pbAdapter.subscribeTournamentMatches(slugAtStart, (ev) => {
            this._applyPocketBaseRealtimeEvent("match", ev);
          });
        }
        this._pbTransportMode = "tv_sse";
        this._emitConnection({ connected: true, error: "" });
      } catch (err) {
        log.warn("PocketBase TV Mode SSE attach failed, falling back to fast polling", {
          details: { error: err?.message || String(err) }
        });
        this._pbTransportMode = "edge_rest";
        this._emitConnection({ connected: navigator.onLine !== false, error: "" });
        if (!document.hidden) {
          this._scheduleNextEcoPoll();
        }
      }
      return;
    }

    // 2. Caddie hoặc Admin: tải snapshot ban đầu để có pbId trước khi mở SSE
    const slugAtStart = this.tournamentSlug;
    await this.fetchPocketBaseOnce(false);
    if (this.engine !== "pocketbase" || this.tournamentSlug !== slugAtStart) return;

    try {
      const pbAdapter = await this._loadPocketBaseAdapter();
      this._pbAdapterInstance = pbAdapter;
      const isAdmin = Boolean(this.clientContext.adminUnlocked || this.authStatus.isSystemAdmin);

      if (this._pbTournamentId) {
        await pbAdapter.subscribeTournamentSettings(this._pbTournamentId, (ev) => {
          this._applyPocketBaseRealtimeEvent("tournament", ev);
        });
      }

      if (this.clientContext.view === "caddie" && !isAdmin) {
        const entityType = this.clientContext.caddieEntityType === "match" ? "match" : "flight";
        const entityId = String(this.clientContext.caddieEntityId || "").trim();
        const pbId =
          entityType === "match"
            ? this._pbEntityIdMap?.matches?.[entityId]
            : this._pbEntityIdMap?.flights?.[entityId];

        this._pbTransportMode = "caddie_sse";
        this._pbNarrowTargetKey = `${entityType}:${entityId}`;
        if (pbId) {
          if (entityType === "match") {
            await pbAdapter.subscribeSingleMatch(pbId, (ev) => {
              this._applyPocketBaseRealtimeEvent("match", ev);
            });
          } else {
            await pbAdapter.subscribeSingleFlight(pbId, (ev) => {
              this._applyPocketBaseRealtimeEvent("flight", ev);
            });
          }
        }
        await this._startPocketBasePresenceHeartbeat(pbAdapter);
      } else {
        // Admin: nghe toàn giải theo formatType (flights hoặc matches)
        this._pbTransportMode = "admin_sse";
        const isStroke = isStrokePlayFormat(this._currentData?.settings?.formatType);
        if (isStroke) {
          await pbAdapter.subscribeTournamentFlights(slugAtStart, (ev) => {
            this._applyPocketBaseRealtimeEvent("flight", ev);
          });
        } else {
          await pbAdapter.subscribeTournamentMatches(slugAtStart, (ev) => {
            this._applyPocketBaseRealtimeEvent("match", ev);
          });
        }
        await this._startPocketBasePresenceHeartbeat(pbAdapter);
        await this._startPocketBaseAdminStatsPoll(pbAdapter);
      }

      this._emitConnection({ connected: true, error: "" });
    } catch (err) {
      log.warn("PocketBase SSE attach failed, keeping HTTP fallback", {
        details: { error: err?.message || String(err) }
      });
    }
  }
};
