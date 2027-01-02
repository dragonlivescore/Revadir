/**
 * Đối chiếu toàn vẹn 2 DB, chép dự phòng, chuyển đổi nóng & Rollback giữa PocketBase (CHÍNH) <-> Firebase RTDB (DỰ PHÒNG).
 */

import { normalizeCourseComboId } from "../../../config/courses.js";
import { MatchPlayEngine, normalizeMatchDay } from "../../../engines/match-play-engine.js";
import { StrokePlayEngine, isStrokePlayFormat } from "../../../engines/stroke-play-engine.js";
import {
  SYSTEM_CONFIG_COLLECTION,
  TOURNAMENTS_INDEX_DOC_ID,
  sanitizeTournamentSlug,
  formatDateRangeVN,
  hasValidTournamentPayload
} from "../constants.js";
import {
  computeTournamentParityDigest,
  compareEnginePayloads,
  estimatePayloadBytes,
  FAILOVER_STATES,
  createFailoverStateMachineState,
  recordFailoverRecoveryProbe
} from "../../engine-telemetry.js";
import { ERROR_CODES, createAppError } from "../../../utils/errors.js";

const RTDB_CLIENT_PURGE_BRANCHES = [
  "tournaments",
  "private_matches",
  "private_pins",
  "pin_claims",
  "control",
  "tournament_backups"
];
const RTDB_PROTECTED_BRANCHES = ["system_admins"];
const RTDB_SERVER_ONLY_BRANCHES = ["audit_logs", "caddie_sessions"];

function isForbiddenObjectKey(key) {
  const k = String(key || "");
  return k === "__proto__" || k === "constructor" || k === "prototype";
}

function isMirrorEligibleResultStatus(settingsOrStatus) {
  const raw =
    settingsOrStatus && typeof settingsOrStatus === "object"
      ? settingsOrStatus.resultStatus !== undefined &&
        settingsOrStatus.resultStatus !== null &&
        String(settingsOrStatus.resultStatus).trim() !== ""
        ? settingsOrStatus.resultStatus
        : settingsOrStatus.status
      : settingsOrStatus;
  const normalized = String(raw || "LIVE").trim().toUpperCase();
  return normalized === "LIVE" || normalized === "PROVISIONAL" || normalized === "ACTIVE";
}

export const syncEngineSwitchMixin = {
  async _readLatestFromEngine(sourceEngine) {
    if (sourceEngine === "pocketbase" && this.isPocketBaseConfigured()) {
      await this.fetchPocketBaseOnce?.(true).catch(() => {});
      if (this._currentData) return this._cloneCurrent();
    } else if (sourceEngine === "rtdb") {
      if (!this.rtdbRef && this.rtdb && this.tournamentSlug) {
        this._ensureRtdbRefs?.();
      }
      if (this.rtdbRef) {
        try {
          const snap = await this.rtdbRef.get();
          this.stats.rtdbEvents++;
          this._bumpStats();
          let val = snap.val();
          if (hasValidTournamentPayload(val)) {
            if (
              (this.clientContext.adminUnlocked || this.authStatus.isSystemAdmin) &&
              this._shouldHideMatchPlayLaterDays?.(val.settings) &&
              this.rtdb &&
              typeof this.rtdb.ref === "function"
            ) {
              try {
                const privSnap = await this.rtdb
                  .ref(`${this.rtdbPath}/private_matches/${this.tournamentSlug}`)
                  .get();
                const privVal = privSnap && typeof privSnap.val === "function" ? privSnap.val() : null;
                val = this._mergePrivateMatchesIntoRaw?.(val, privVal) || val;
              } catch (_) {}
            }
            return this.normalizeTournament(val);
          }
        } catch (err) {}
      } else if (this.getRtdbDatabaseUrl() && this.tournamentSlug) {
        try {
          const val = await this._rtdbRestGet(`${this.rtdbPath}/tournaments/${this.tournamentSlug}`, {
            requireAuth: false,
            timeoutMs: 8000
          });
          if (hasValidTournamentPayload(val)) {
            return this.normalizeTournament(val);
          }
        } catch (err) {}
      }
    }
    return this._currentData || this.loadLocal();
  },

  countScoredEntries(tournamentData) {
    if (!tournamentData) return 0;
    let total = 0;
    const settings = tournamentData.settings || {};

    if (Array.isArray(tournamentData.matches)) {
      tournamentData.matches.forEach((m) => {
        const day = normalizeMatchDay(m.day);
        total += Object.keys(MatchPlayEngine.normalizeHoles(m.holes, day, settings, m)).length;
      });
    }
    if (Array.isArray(tournamentData.flights)) {
      tournamentData.flights.forEach((fl) => {
        const combo = normalizeCourseComboId(fl.courseCombo || settings.courseCombo || "AB");
        const scores = fl.scores || {};
        Object.keys(scores).forEach((pid) => {
          total += Object.keys(StrokePlayEngine.normalizePlayerScores(scores[pid], combo)).length;
        });
      });
    }
    return total;
  },

  async _readEngineSnapshotRaw(targetEngine, slugOverride = "") {
    const targetSlug = String(slugOverride || this.tournamentSlug || "").trim();
    if (targetEngine === "pocketbase") {
      if (!this.isPocketBaseConfigured() || !targetSlug) {
        return { supported: false, data: null };
      }
      const pbAdapter = await this._loadPocketBaseAdapter();
      try {
        const res = await pbAdapter.fetchPublicTournament(targetSlug);
        this.stats.pbHits = (this.stats.pbHits || 0) + 1;
        this.stats.pbBytesRead = (this.stats.pbBytesRead || 0) + estimatePayloadBytes(res?.data);
        this._bumpStats();
        if (!res?.ok || !hasValidTournamentPayload(res.data)) {
          return { supported: true, data: null };
        }
        return { supported: true, data: this.normalizeTournament(res.data) };
      } catch (err) {
        if (err?.cause?.status === 404 || String(err?.legacyCode || "").includes("404")) {
          return { supported: true, data: null };
        }
        throw err;
      }
    }

    if (targetEngine === "rtdb") {
      if (!this.rtdb && !this.rtdbRef && this.isRtdbConfigured()) {
        await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
      }
      if (!this.isRtdbConfigured() && !this.rtdb && !this.rtdbRef) {
        return { supported: false, data: null };
      }
      const useCurrentRef = !slugOverride || slugOverride === this.tournamentSlug;
      if ((useCurrentRef && this.rtdbRef) || (this.rtdb && targetSlug)) {
        const ref =
          useCurrentRef && this.rtdbRef
            ? this.rtdbRef
            : this.rtdb.ref(`${this.rtdbPath}/tournaments/${targetSlug}`);
        if (ref && typeof ref.get === "function") {
          const snap = await ref.get();
          let val = snap && typeof snap.val === "function" ? snap.val() : null;
          this.stats.rtdbEvents++;
          this.stats.rtdbBytesRead = (this.stats.rtdbBytesRead || 0) + estimatePayloadBytes(val);
          this._bumpStats();
          if (!hasValidTournamentPayload(val)) {
            return { supported: true, data: null };
          }
          if (
            (this.clientContext.adminUnlocked || this.authStatus.isSystemAdmin) &&
            this._shouldHideMatchPlayLaterDays?.(val.settings) &&
            this.rtdb &&
            typeof this.rtdb.ref === "function"
          ) {
            try {
              const privSnap = await this.rtdb
                .ref(`${this.rtdbPath}/private_matches/${targetSlug}`)
                .get();
              const privVal = privSnap && typeof privSnap.val === "function" ? privSnap.val() : null;
              val = this._mergePrivateMatchesIntoRaw?.(val, privVal) || val;
            } catch (_) {}
          }
          return { supported: true, data: this.normalizeTournament(val) };
        }
      }
      const baseUrl = this.getRtdbDatabaseUrl();
      if (baseUrl && targetSlug && typeof fetch === "function") {
        const val = await this._rtdbRestGet(`${this.rtdbPath}/tournaments/${targetSlug}`, {
          requireAuth: false,
          timeoutMs: 8000
        });
        this.stats.rtdbBytesRead = (this.stats.rtdbBytesRead || 0) + estimatePayloadBytes(val);
        this._bumpStats();
        if (!hasValidTournamentPayload(val)) {
          return { supported: true, data: null };
        }
        return { supported: true, data: this.normalizeTournament(val) };
      }
      return { supported: false, data: null };
    }

    return { supported: false, data: null };
  },

  async dryRunParityCheck(slug = this.tournamentSlug) {
    const targetSlug = String(slug || this.tournamentSlug || "").trim();
    const primaryEngine = this.engine === "rtdb" ? "rtdb" : "pocketbase";
    const standbyEngine = primaryEngine === "pocketbase" ? "rtdb" : "pocketbase";
    const checkedAt = typeof this.nowServer === "function" ? this.nowServer() : Date.now();

    let primaryData = null;
    let standbyData = null;
    const errors = { primary: "", standby: "" };

    try {
      const pRes = await this._readEngineSnapshotRaw(primaryEngine, targetSlug);
      primaryData = pRes.data;
      if (!pRes.supported) errors.primary = "PRIMARY_NOT_CONFIGURED";
    } catch (err) {
      errors.primary = String(err?.standardCode || err?.code || err?.message || "READ_ERROR");
    }

    if (!primaryData && (!slug || targetSlug === this.tournamentSlug) && this._currentData) {
      primaryData = this._cloneCurrent();
    }

    try {
      const sRes = await this._readEngineSnapshotRaw(standbyEngine, targetSlug);
      standbyData = sRes.data;
      if (!sRes.supported) errors.standby = "STANDBY_NOT_CONFIGURED";
    } catch (err) {
      errors.standby = String(err?.standardCode || err?.code || err?.message || "READ_ERROR");
    }

    const parity = compareEnginePayloads(primaryData, standbyData, {
      sourceEngine: primaryEngine,
      targetEngine: standbyEngine
    });

    const ok = Boolean(!errors.primary && !errors.standby);
    const match = Boolean(ok && primaryData && standbyData && parity.inSync);

    return {
      ok,
      match,
      inSync: Boolean(parity.inSync),
      slug: targetSlug,
      primaryEngine,
      standbyEngine,
      summary: parity.summaryText,
      primaryChecksum: primaryData ? parity.sourceDigest.checksum : null,
      standbyChecksum: standbyData ? parity.targetDigest.checksum : null,
      lastKnownGoodChecksum: this.failoverState?.lastKnownGoodChecksum || null,
      scoreLag: parity.scoreLag,
      differences: {
        missingInTarget: parity.missingInTarget,
        extraInTarget: parity.extraInTarget,
        entityDiffs: parity.entityDiffs
      },
      primaryDigest: parity.sourceDigest,
      standbyDigest: parity.targetDigest,
      errors,
      checkedAt
    };
  },

  async syncStandbyBeforeFailback(slug = this.tournamentSlug, options = {}) {
    this._requireAdmin("đồng bộ dự phòng trước khi failback");
    const targetSlug = String(slug || this.tournamentSlug || "").trim();
    if (!targetSlug) {
      throw createAppError(ERROR_CODES.VALIDATION, {
        message: "Thiếu slug giải đấu để đồng bộ trước khi failback.",
        userMessage: "Thiếu slug giải đấu để đồng bộ trước khi failback.",
        affectsData: false
      });
    }

    if (typeof this.flushOfflineQueue === "function") {
      await this.flushOfflineQueue().catch(() => {});
    }

    const activeEngine = this.engine === "rtdb" ? "rtdb" : "pocketbase";
    const curFailover = createFailoverStateMachineState(this.failoverState || {});
    const targetEngine =
      curFailover.active && curFailover.fromEngine && curFailover.fromEngine !== activeEngine
        ? curFailover.fromEngine
        : activeEngine === "pocketbase"
          ? "rtdb"
          : "pocketbase";

    const preParity = await this.dryRunParityCheck(targetSlug);

    let latest = null;
    try {
      const activeSnap = await this._readEngineSnapshotRaw(activeEngine, targetSlug);
      latest = activeSnap.data;
    } catch (_) {}
    if (!latest && targetSlug === this.tournamentSlug) {
      latest = await this._readLatestFromEngine(activeEngine);
    }
    if (!latest) {
      throw createAppError(ERROR_CODES.VALIDATION, {
        message: "Không có dữ liệu giải đấu để đồng bộ trước khi failback.",
        userMessage: "Không có dữ liệu giải đấu để đồng bộ trước khi failback.",
        affectsData: false
      });
    }

    const sourceScored = this.countScoredEntries(latest);
    if (!options.forceOverwrite) {
      let targetSnap = null;
      try {
        const res = await this._readEngineSnapshotRaw(targetEngine, targetSlug);
        targetSnap = res.data;
      } catch (_) {}
      if (targetSnap) {
        const targetScored = this.countScoredEntries(targetSnap);
        if (targetSnap.settings?.name === latest.settings?.name && targetScored > sourceScored) {
          const msg = `CHẶN AN TOÀN: ${targetEngine.toUpperCase()} đang có ${targetScored} lượt điểm, nhiều hơn engine đang chạy (${sourceScored}). Hãy kiểm tra đối chiếu trước khi ghi đè!`;
          throw createAppError(ERROR_CODES.SAFETY_BLOCK, {
            message: msg,
            userMessage: msg,
            affectsData: false
          });
        }
      }
    }

    await this._writeFullShardedTournamentRemote(targetSlug, latest, {
      requiredEngine: targetEngine
    });

    const postParity = await this.dryRunParityCheck(targetSlug);
    const now = typeof this.nowServer === "function" ? this.nowServer() : Date.now();
    const srcDigest = computeTournamentParityDigest(latest);

    this.standbyState = {
      targetEngine,
      lastSyncedAt: now,
      lastParityCheckAt: now,
      verified: Boolean(postParity.ok),
      inSync: Boolean(postParity.match),
      sourceChecksum: postParity.primaryChecksum || srcDigest.checksum,
      targetChecksum: postParity.standbyChecksum || "",
      scoreLag: Number(postParity.scoreLag) || 0,
      error: postParity.errors?.standby || postParity.errors?.primary || ""
    };

    const prevStatus = curFailover.status;
    let nextFailover = curFailover;
    if (
      curFailover.status === FAILOVER_STATES.FAILED_OVER ||
      curFailover.status === FAILOVER_STATES.RECOVERING ||
      curFailover.active
    ) {
      const probeRes = recordFailoverRecoveryProbe(
        {
          ...curFailover,
          status:
            curFailover.status === FAILOVER_STATES.HEALTHY
              ? FAILOVER_STATES.FAILED_OVER
              : curFailover.status
        },
        {
          now,
          ok: Boolean(postParity.match),
          reason: postParity.match ? "SYNC_STANDBY_VERIFIED" : "SYNC_STANDBY_MISMATCH"
        }
      );
      nextFailover = probeRes.state;
      // Giữ ở trạng thái recovering cho tới khi Admin thực hiện failback chuyển engine rõ ràng
      if (postParity.match && nextFailover.status === FAILOVER_STATES.HEALTHY) {
        nextFailover = {
          ...nextFailover,
          status: FAILOVER_STATES.RECOVERING,
          active: true
        };
      }
      this.failoverState = nextFailover;
      this._recordFailoverEvent?.({
        from: prevStatus,
        to: nextFailover.status,
        activeEngine,
        targetEngine,
        reason: postParity.match ? "SYNC_STANDBY_BEFORE_FAILBACK_OK" : "SYNC_STANDBY_BEFORE_FAILBACK_MISMATCH",
        readyForFailback: Boolean(postParity.match),
        ok: Boolean(postParity.match)
      });
    }

    this._bumpStats?.();

    return {
      ok: Boolean(postParity.match),
      slug: targetSlug,
      activeEngine,
      targetEngine,
      preParity,
      postParity,
      readyForFailback: Boolean(postParity.match),
      failoverState: { ...this.failoverState }
    };
  },

  async _peekTargetScoredEntries(targetEngine) {
    try {
      const readRes = await this._readEngineSnapshotRaw(targetEngine);
      if (readRes.data) {
        return {
          name: readRes.data.settings?.name || "",
          scored: this.countScoredEntries(readRes.data),
          digest: computeTournamentParityDigest(readRes.data)
        };
      }
    } catch (e) {}
    return { name: "", scored: 0, digest: null };
  },

  async verifyEngineParity() {
    this._requireAdmin("kiểm tra khớp dữ liệu giữa 2 Database");
    const activeEngine = this.engine === "rtdb" ? "rtdb" : "pocketbase";
    const standbyEngine = activeEngine === "pocketbase" ? "rtdb" : "pocketbase";

    let sourceNorm = null;
    try {
      const srcRes = await this._readEngineSnapshotRaw(activeEngine);
      sourceNorm = srcRes.data;
    } catch (e) {}
    if (!sourceNorm && this._currentData) {
      sourceNorm = this._cloneCurrent();
    }

    let targetNorm = null;
    let targetReadErr = "";
    try {
      const tgtRes = await this._readEngineSnapshotRaw(standbyEngine);
      targetNorm = tgtRes.data;
    } catch (err) {
      targetReadErr = err?.code || err?.message || "READ_ERROR";
    }

    const parity = compareEnginePayloads(sourceNorm, targetNorm, {
      sourceEngine: activeEngine,
      targetEngine: standbyEngine
    });
    const now = this.nowServer();
    this.standbyState = {
      targetEngine: standbyEngine,
      lastSyncedAt: Number(this.standbyState?.lastSyncedAt) || 0,
      lastParityCheckAt: now,
      verified: Boolean(targetNorm),
      inSync: parity.inSync,
      sourceChecksum: parity.sourceDigest.checksum,
      targetChecksum: targetNorm ? parity.targetDigest.checksum : "",
      scoreLag: parity.scoreLag,
      error: targetReadErr || (!targetNorm ? "TARGET_EMPTY" : "")
    };
    this._bumpStats();
    return parity;
  },

  async syncToStandbyDatabase(currentTournament) {
    this._requireAdmin("đồng bộ dự phòng giữa 2 Database");
    if (typeof this.flushOfflineQueue === "function") {
      await this.flushOfflineQueue().catch(() => {});
    }
    const sourceEngine = this.engine === "rtdb" ? "rtdb" : "pocketbase";
    const targetEngine = sourceEngine === "pocketbase" ? "rtdb" : "pocketbase";
    const latest = currentTournament
      ? this.normalizeTournament(currentTournament)
      : await this._readLatestFromEngine(sourceEngine);
    if (!latest) {
      throw createAppError(ERROR_CODES.VALIDATION, {
        message: "Không có dữ liệu giải đấu để đồng bộ.",
        userMessage: "Không có dữ liệu giải đấu để đồng bộ.",
        affectsData: false
      });
    }

    const sourceScored = this.countScoredEntries(latest);
    const targetInfo = await this._peekTargetScoredEntries(targetEngine);
    if (targetInfo.name === latest.settings?.name && targetInfo.scored > sourceScored) {
      const msg = `CHẶN AN TOÀN: ${targetEngine.toUpperCase()} đích đang có ${targetInfo.scored} lượt điểm, nhiều hơn nguồn hiện tại (${sourceScored}). Hãy bấm "Làm mới" trước!`;
      throw createAppError(ERROR_CODES.SAFETY_BLOCK, {
        message: msg,
        userMessage: msg,
        affectsData: false
      });
    }

    await this._writeFullShardedTournamentRemote(this.tournamentSlug, latest, {
      requiredEngine: targetEngine
    });

    const now = this.nowServer();
    let pauseClearError = "";
    if (
      sourceEngine === "pocketbase" &&
      targetEngine === "rtdb" &&
      isMirrorEligibleResultStatus(latest.settings)
    ) {
      const cleanSlug = sanitizeTournamentSlug(this.tournamentSlug);
      if (cleanSlug && this.rtdb && typeof this.rtdb.ref === "function") {
        try {
          const st = latest.settings || {};
          // Không tự mặc định isPublicOnPortal = true nếu không có cờ rõ ràng (tránh lộ giải unlisted)
          let isPublicOnPortal = false;
          if (typeof latest.isPublicOnPortal === "boolean") {
            isPublicOnPortal = latest.isPublicOnPortal;
          } else if (typeof st.isPublicOnPortal === "boolean") {
            isPublicOnPortal = st.isPublicOnPortal;
          } else if (typeof this._readPocketBaseIndex === "function") {
            const pbIdx = await this._readPocketBaseIndex().catch(() => null);
            const matched = pbIdx?.ok && Array.isArray(pbIdx.list)
              ? pbIdx.list.find((it) => sanitizeTournamentSlug(it?.slug) === cleanSlug)
              : null;
            isPublicOnPortal = Boolean(matched?.isPublicOnPortal === true);
          }

          const indexRef = this.rtdb.ref(
            `${this.rtdbPath}/${SYSTEM_CONFIG_COLLECTION}/${TOURNAMENTS_INDEX_DOC_ID}`
          );
          const snap = await indexRef.get();
          const rawIdx = snap && typeof snap.val === "function" ? snap.val() : null;
          const existingItems = Array.isArray(rawIdx?.items)
            ? rawIdx.items.filter(
                (it) => it && isMirrorEligibleResultStatus(it.status) && it.isPublicOnPortal === true
              )
            : [];
          const merged = existingItems.filter((it) => sanitizeTournamentSlug(it?.slug) !== cleanSlug);
          if (isPublicOnPortal) {
            const entry = {
              slug: cleanSlug,
              name: String(st.name || st.tournamentName || cleanSlug),
              subtitle: String(st.subtitle || "Dragon Golf Links"),
              startDate: String(st.startDate || ""),
              endDate: String(st.endDate || ""),
              dateRangeText: formatDateRangeVN(st.startDate, st.endDate) || String(st.dateRangeText || ""),
              formatType: String(st.formatType || "stroke_net"),
              courseCombo: String(st.courseCombo || "AB"),
              activeCourseCombos: Array.isArray(st.activeCourseCombos)
                ? st.activeCourseCombos
                : [String(st.courseCombo || "AB")],
              bannerThumbUrl: String(st.bannerThumbUrl || ""),
              isPublicOnPortal: true,
              status: String(st.resultStatus || "LIVE"),
              createdAt: Number(st.createdAt) || now,
              updatedAt: now
            };
            const projected = this.projectPortalIndexEntry?.(entry) || entry;
            merged.push(projected);
          }
          if (merged.length > 0) {
            await indexRef.set({ initialized: true, items: merged, updatedAt: now });
          } else {
            await indexRef.remove();
          }
          this.stats.rtdbWrites = (this.stats.rtdbWrites || 0) + 1;
        } catch (_) {}
      }

      if (
        this.isPocketBaseConfigured() &&
        this.getPocketBaseAuthSummary?.()?.isSystemAdmin &&
        typeof this._writeFullTournamentToPocketBase === "function"
      ) {
        try {
          await this._writeFullTournamentToPocketBase(this.tournamentSlug, latest, {
            includeEntities: false,
            includePins: false,
            clearRtdbPurgePause: true,
            skipStandbyLagBump: true
          });
        } catch (err) {
          pauseClearError = String(err?.userMessage || err?.message || "PAUSE_CLEAR_FAILED");
        }
      }
    }

    let parity = null;
    let verifyErr = "";
    try {
      const targetBack = await this._readEngineSnapshotRaw(targetEngine);
      if (targetBack.supported) {
        parity = compareEnginePayloads(latest, targetBack.data, {
          sourceEngine,
          targetEngine
        });
      }
    } catch (err) {
      verifyErr = err?.code || err?.message || "VERIFY_FAILED";
    }

    const srcDigest = computeTournamentParityDigest(latest);
    this.standbyState = {
      targetEngine,
      lastSyncedAt: now,
      lastParityCheckAt: now,
      verified: Boolean(parity),
      inSync: parity ? parity.inSync : !verifyErr,
      sourceChecksum: srcDigest.checksum,
      targetChecksum: parity ? parity.targetDigest.checksum : srcDigest.checksum,
      scoreLag: parity ? parity.scoreLag : 0,
      error: verifyErr
    };
    this._bumpStats();

    const itemCount = isStrokePlayFormat(latest.settings.formatType)
      ? latest.flights.length
      : latest.matches.length;
    return { targetEngine, itemCount, parity, pauseClearError };
  },

  async syncTournamentToPocketBase(currentTournament) {
    this._requireAdmin("chép giải đấu sang PocketBase");
    if (!this.isPocketBaseConfigured()) {
      throw createAppError(ERROR_CODES.ENGINE_UNAVAILABLE, {
        message: "Chưa cấu hình URL PocketBase (window.APP_CONFIG.pocketbaseUrl).",
        userMessage: "Chưa cấu hình địa chỉ máy chủ PocketBase.",
        affectsData: false
      });
    }
    if (typeof this.flushOfflineQueue === "function") {
      await this.flushOfflineQueue().catch(() => {});
    }
    const latest = currentTournament
      ? this.normalizeTournament(currentTournament)
      : await this._readLatestFromEngine(this.engine);
    if (!latest) {
      throw createAppError(ERROR_CODES.VALIDATION, {
        message: "Không có dữ liệu giải đấu để chép sang PocketBase.",
        userMessage: "Không có dữ liệu giải đấu để chép sang PocketBase.",
        affectsData: false
      });
    }
    const res = await this._writeFullTournamentToPocketBase(this.tournamentSlug, latest, {
      overwriteScores: true
    });
    const itemCount = isStrokePlayFormat(latest.settings.formatType)
      ? latest.flights.length
      : latest.matches.length;
    return { targetEngine: "pocketbase", itemCount, result: res };
  },

  async switchDatabaseEngine(targetEngine, scope = "global", options = {}) {
    this._requireAdmin("chuyển đổi Database");
    if (targetEngine !== "rtdb" && targetEngine !== "pocketbase") {
      throw createAppError(ERROR_CODES.VALIDATION, {
        message: "Engine không hợp lệ (chỉ hỗ trợ pocketbase hoặc rtdb).",
        userMessage: "Engine cơ sở dữ liệu không hợp lệ.",
        affectsData: false
      });
    }
    if (targetEngine === "pocketbase" && !this.isPocketBaseConfigured()) {
      throw createAppError(ERROR_CODES.ENGINE_UNAVAILABLE, {
        message: "Chưa cấu hình máy chủ PocketBase.",
        userMessage: "Chưa cấu hình địa chỉ máy chủ PocketBase.",
        affectsData: false
      });
    }
    if (targetEngine === "rtdb" && !this.isRtdbConfigured() && !this.rtdb && !this.rtdbRef) {
      throw createAppError(ERROR_CODES.ENGINE_UNAVAILABLE, {
        message: "Chưa cấu hình Firebase RTDB dự phòng.",
        userMessage: "Chưa cấu hình Firebase RTDB dự phòng.",
        affectsData: false
      });
    }
    if (this._switchingEngine) {
      throw createAppError(ERROR_CODES.CONFLICT, {
        message: "Đang xử lý chuyển đổi, vui lòng đợi giây lát...",
        userMessage: "Đang xử lý chuyển đổi, vui lòng đợi giây lát...",
        retryable: true,
        affectsData: false
      });
    }

    this._switchingEngine = true;
    try {
      if (typeof this.flushOfflineQueue === "function") {
        await this.flushOfflineQueue().catch(() => {});
      }

      const previousEngine = this.engine === "rtdb" ? "rtdb" : "pocketbase";
      const sourceData = await this._readLatestFromEngine(this.engine);
      if (!sourceData) {
        throw createAppError(ERROR_CODES.VALIDATION, {
          message: "Không tìm thấy dữ liệu giải đấu để đồng bộ sang cơ sở dữ liệu đích.",
          userMessage: "Không tìm thấy dữ liệu giải đấu để đồng bộ sang cơ sở dữ liệu đích.",
          affectsData: false
        });
      }

      const sourceScored = this.countScoredEntries(sourceData);
      const targetInfo = await this._peekTargetScoredEntries(targetEngine);
      if (
        !options.forceOverwrite &&
        targetInfo.name === sourceData.settings?.name &&
        targetInfo.scored > sourceScored
      ) {
        const msg = `CHẶN AN TOÀN: ${targetEngine.toUpperCase()} đang có ${targetInfo.scored} lượt điểm, nhiều hơn dữ liệu nguồn (${sourceScored}). Đã hủy ghi đè để bảo toàn điểm số!`;
        throw createAppError(ERROR_CODES.SAFETY_BLOCK, {
          message: msg,
          userMessage: msg,
          affectsData: false
        });
      }

      const now = this.nowServer();
      const enriched = {
        ...sourceData,
        storageLayout: "sharded_v2",
        settings: {
          ...sourceData.settings,
          ...(scope === "global"
            ? {
                preferredEngine: targetEngine,
                engineUpdatedAt: now
              }
            : {})
        }
      };

      const preSwitchDigest = computeTournamentParityDigest(enriched);
      await this._writeFullShardedTournamentRemote(this.tournamentSlug, enriched, {
        requiredEngine: targetEngine,
        overwriteScores: true
      });

      // Đọc kiểm chứng ngay trên DB đích trước khi phát tín hiệu chuyển toàn giải!
      let parity = null;
      const verifyRes = await this._readEngineSnapshotRaw(targetEngine).catch((err) => {
        const msg = `Không đọc kiểm chứng được dữ liệu trên ${targetEngine.toUpperCase()}: ${err?.message || err?.code || "READ_ERROR"}`;
        throw createAppError(ERROR_CODES.ENGINE_UNAVAILABLE, {
          message: msg,
          userMessage: msg,
          cause: err,
          retryable: true,
          affectsData: false
        });
      });
      if (verifyRes.supported) {
        if (!verifyRes.data) {
          const msg = `CHẶN AN TOÀN: ${targetEngine.toUpperCase()} chưa trả về dữ liệu sau khi ghi — giữ nguyên engine hiện tại!`;
          throw createAppError(ERROR_CODES.SAFETY_BLOCK, {
            message: msg,
            userMessage: msg,
            affectsData: false
          });
        }
        parity = compareEnginePayloads(enriched, verifyRes.data, {
          sourceEngine: previousEngine,
          targetEngine
        });
        if (!parity.inSync && (parity.missingInTarget.length > 0 || parity.scoreLag > 0)) {
          const msg = `CHẶN AN TOÀN: Kiểm chứng ${targetEngine.toUpperCase()} bị lệch (${parity.summaryText}) — đã giữ nguyên engine hiện tại!`;
          throw createAppError(ERROR_CODES.SAFETY_BLOCK, {
            message: msg,
            userMessage: msg,
            affectsData: false
          });
        }
      }

      if (scope === "device") {
        this.deviceOverrideEngine = targetEngine;
        try {
          localStorage.setItem(this.getEngineOverrideKey(), targetEngine);
        } catch (e) {}
      } else {
        this.deviceOverrideEngine = "";
        this.urlOverrideEngine = "";
        try {
          localStorage.removeItem(this.getEngineOverrideKey());
        } catch (e) {}

        this.globalEngine = targetEngine;
        this._lastControlUpdatedAt = now;
        this._saveCachedEngineMeta();

        if (this.isRtdbConfigured() && !this.rtdbControlRef) {
          if (!this.rtdb) {
            await this.ensureFirebaseRuntimeLoaded?.({ skipTransportRefresh: true }).catch(() => false);
          }
          if (this.rtdb) {
            this._ensureRtdbRefs?.();
          }
        }
        if (this.rtdbControlRef) {
          await this.rtdbControlRef
            .update({
              activeEngine: targetEngine,
              updatedAt: now
            })
            .catch(() => {});
        }
        if (previousEngine === "pocketbase" && targetEngine === "rtdb" && this.isPocketBaseConfigured()) {
          await this._writeFullTournamentToPocketBase(this.tournamentSlug, enriched, {
            includeEntities: false,
            includePins: false
          }).catch(() => {});
        }
      }

      this.lastSwitchRecord = {
        fromEngine: previousEngine,
        toEngine: targetEngine,
        scope,
        switchedAt: now,
        preSwitchChecksum: preSwitchDigest.checksum,
        postSwitchChecksum: parity?.targetDigest?.checksum || preSwitchDigest.checksum,
        parityVerified: Boolean(parity ? parity.inSync : false),
        scoredEntries: sourceScored
      };

      const newStandby = targetEngine === "pocketbase" ? "rtdb" : "pocketbase";
      this.standbyState = {
        targetEngine: newStandby,
        lastSyncedAt: now,
        lastParityCheckAt: now,
        verified: Boolean(parity),
        inSync: true,
        sourceChecksum: parity?.targetDigest?.checksum || preSwitchDigest.checksum,
        targetChecksum: preSwitchDigest.checksum,
        scoreLag: 0,
        error: ""
      };

      const savedLocal = this.writeLocal(enriched);
      const prevFailover = createFailoverStateMachineState(this.failoverState || {});
      this.failoverState = createFailoverStateMachineState({
        status: FAILOVER_STATES.HEALTHY,
        active: false,
        attempted: false,
        fromEngine: null,
        toEngine: null,
        reason: null,
        error: null,
        at: 0,
        lastTransitionAt: now,
        lastKnownGoodChecksum: parity?.targetDigest?.checksum || preSwitchDigest.checksum,
        lastKnownGoodAt: now,
        history: prevFailover.history
      });
      this._deliverData(savedLocal, true);
      this._activateEngine(this.getEffectiveEngine());
      return {
        ok: true,
        engine: this.engine,
        scope,
        parity,
        switchRecord: { ...this.lastSwitchRecord }
      };
    } finally {
      this._switchingEngine = false;
    }
  },

  async rollbackLastEngineSwitch() {
    this._requireAdmin("hoàn tác (rollback) chuyển đổi Database");
    const targetEngine =
      this.lastSwitchRecord?.fromEngine || (this.engine === "rtdb" ? "pocketbase" : "rtdb");
    const scope = this.lastSwitchRecord?.scope || "global";
    const res = await this.switchDatabaseEngine(targetEngine, scope);
    return { ...res, rolledBack: true };
  },

  clearDeviceEngineOverride() {
    this.deviceOverrideEngine = "";
    try {
      localStorage.removeItem(this.getEngineOverrideKey());
    } catch (e) {}
    const next = this.getEffectiveEngine();
    if (next !== this.engine) {
      this._activateEngine(next);
    } else {
      this._emitConnection({ connected: this.connected });
    }
  },

  _assertSystemAdminForFirebasePurge(actionLabel) {
    const pbAuth = this.getPocketBaseAuthSummary?.() || {};
    const isFbSysAdmin = Boolean(this.authStatus?.isSystemAdmin);
    const isPbSysAdmin = Boolean(pbAuth.isSystemAdmin);
    if (!isFbSysAdmin && !isPbSysAdmin) {
      throw createAppError(ERROR_CODES.PERMISSION_DENIED, {
        message: `Chỉ tài khoản Chủ hệ thống (System Admin) mới có quyền ${actionLabel}.`,
        userMessage: `Chỉ tài khoản Chủ hệ thống (System Admin) mới có quyền ${actionLabel}.`,
        affectsData: false
      });
    }
    return { isFbSysAdmin, isPbSysAdmin };
  },

  async inspectFirebaseRtdbData() {
    const { isFbSysAdmin, isPbSysAdmin } = this._assertSystemAdminForFirebasePurge(
      "quét dữ liệu Firebase RTDB"
    );

    if (this.isPocketBaseConfigured() && isPbSysAdmin) {
      try {
        const pbAdapter = await this._loadPocketBaseAdapter();
        if (typeof pbAdapter?.inspectFirebaseStandbyAdmin === "function") {
          const res = await pbAdapter.inspectFirebaseStandbyAdmin();
          if (res?.configuredOnVps === true) {
            return {
              ok: true,
              source: "vps",
              configuredOnVps: true,
              rtdbSlugs: Array.isArray(res.rtdbSlugs) ? res.rtdbSlugs : [],
              activeLiveSlugs: Array.isArray(res.activeLiveSlugs) ? res.activeLiveSlugs : [],
              pausedLiveSlugs: Array.isArray(res.pausedLiveSlugs) ? res.pausedLiveSlugs : [],
              inactiveOrOrphanSlugs: Array.isArray(res.inactiveOrOrphanSlugs)
                ? res.inactiveOrOrphanSlugs
                : [],
              activeBranches: Array.isArray(res.activeBranches) ? res.activeBranches : [],
              protectedBranches: Array.isArray(res.protectedBranches)
                ? res.protectedBranches
                : [...RTDB_PROTECTED_BRANCHES],
              checkedAt: Number(res.checkedAt) || this.nowServer()
            };
          }
        }
      } catch (err) {
        if (!isFbSysAdmin) {
          throw err;
        }
      }
    }

    if (!this.rtdb && this.isRtdbConfigured?.()) {
      await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
    }
    if (!this.rtdb || typeof this.rtdb.ref !== "function") {
      throw createAppError(ERROR_CODES.ENGINE_UNAVAILABLE, {
        message: "Chưa cấu hình RTDB_SECRET trên VPS và trình duyệt chưa kết nối Firebase RTDB Admin.",
        userMessage: "Chưa thể quét Firebase RTDB. Hãy cấu hình RTDB_SECRET trên VPS hoặc đăng nhập Firebase System Admin.",
        affectsData: false
      });
    }

    const rtdbSlugSet = Object.create(null);
    const activeBranches = [];
    const tournSnap = await this.rtdb.ref(`${this.rtdbPath}/tournaments`).get();
    const tournVal = tournSnap && typeof tournSnap.val === "function" ? tournSnap.val() : null;
    if (tournVal && typeof tournVal === "object" && !Array.isArray(tournVal)) {
      activeBranches.push("tournaments");
      for (const rawKey of Object.keys(tournVal)) {
        if (!rawKey || isForbiddenObjectKey(rawKey)) continue;
        rtdbSlugSet[rawKey] = true;
      }
    }
    try {
      const idxSnap = await this.rtdb
        .ref(`${this.rtdbPath}/${SYSTEM_CONFIG_COLLECTION}/${TOURNAMENTS_INDEX_DOC_ID}`)
        .get();
      const idxVal = idxSnap && typeof idxSnap.val === "function" ? idxSnap.val() : null;
      if (idxVal && Array.isArray(idxVal.items) && idxVal.items.length > 0) {
        activeBranches.push("system_config");
        for (const it of idxVal.items) {
          const s = sanitizeTournamentSlug(it?.slug);
          if (s && !isForbiddenObjectKey(s)) rtdbSlugSet[s] = true;
        }
      }
    } catch (_) {}

    const activeLiveMap = Object.create(null);
    if (this.isPocketBaseConfigured() && typeof this._readPocketBaseIndex === "function") {
      try {
        const pbIdx = await this._readPocketBaseIndex();
        if (pbIdx?.ok && Array.isArray(pbIdx.list)) {
          for (const it of pbIdx.list) {
            const s = sanitizeTournamentSlug(it?.slug);
            if (!s || isForbiddenObjectKey(s)) continue;
            if (isMirrorEligibleResultStatus(it?.status)) {
              activeLiveMap[s] = true;
            }
          }
        }
      } catch (_) {}
    }

    const rtdbSlugs = Object.keys(rtdbSlugSet);
    const inactiveOrOrphanSlugs = rtdbSlugs.filter((rawKey) => {
      const cleanKey = sanitizeTournamentSlug(rawKey);
      return !activeLiveMap[rawKey] && (!cleanKey || !activeLiveMap[cleanKey]);
    });

    return {
      ok: true,
      source: "client_sdk",
      configuredOnVps: false,
      rtdbSlugs,
      activeLiveSlugs: Object.keys(activeLiveMap),
      pausedLiveSlugs: [],
      inactiveOrOrphanSlugs,
      activeBranches,
      protectedBranches: [...RTDB_PROTECTED_BRANCHES],
      skippedServerOnlyBranches: [...RTDB_SERVER_ONLY_BRANCHES],
      note: "VPS chưa cấu hình RTDB_SECRET — chế độ quét fallback không kiểm tra/xóa được audit_logs và caddie_sessions.",
      checkedAt: this.nowServer()
    };
  },

  async purgeFirebaseRtdbData({ mode = "inactive_only", confirmToken = "" } = {}) {
    // Chốt chặn 1: Quyền System Admin
    const { isFbSysAdmin, isPbSysAdmin } = this._assertSystemAdminForFirebasePurge(
      "xóa dữ liệu Firebase RTDB"
    );

    // Chốt chặn 2: Không được đang vận hành trực tiếp trên Firebase RTDB, đang Failover, hoặc đang chuyển engine
    if (
      this.engine === "rtdb" ||
      this.getEffectiveEngine?.() === "rtdb" ||
      Boolean(this.failoverState?.active) ||
      Boolean(this._switchingEngine)
    ) {
      throw createAppError(ERROR_CODES.SAFETY_BLOCK, {
        message: "Đang vận hành trực tiếp trên Firebase RTDB hoặc đang trong trạng thái Failover — đã khóa lệnh xóa để bảo vệ giải đấu.",
        userMessage: "Đang vận hành trực tiếp trên Firebase RTDB — Đã khóa chức năng xóa. Vui lòng chuyển hệ thống về PocketBase (VPS) trước!",
        affectsData: false
      });
    }

    // Chốt chặn 4: Xác nhận mã token & mode hợp lệ
    const cleanMode = String(mode || "inactive_only").trim().toLowerCase();
    if (cleanMode !== "inactive_only" && cleanMode !== "all") {
      throw createAppError(ERROR_CODES.VALIDATION, {
        message: "Chế độ xóa không hợp lệ.",
        userMessage: "Chế độ xóa không hợp lệ.",
        affectsData: false
      });
    }
    const cleanToken = String(confirmToken || "").trim().toUpperCase();
    if (cleanToken !== "XOA FIREBASE") {
      throw createAppError(ERROR_CODES.VALIDATION, {
        message: "Mã xác nhận không khớp XOA FIREBASE.",
        userMessage: "Vui lòng nhập chính xác cụm từ xác nhận: XOA FIREBASE.",
        affectsData: false
      });
    }

    // Chốt chặn 3a: Hàng đợi Offline phải trống
    const pendingOffline =
      typeof this.getOfflineQueueCount === "function" ? Number(this.getOfflineQueueCount()) || 0 : 0;
    if (pendingOffline > 0) {
      throw createAppError(ERROR_CODES.SAFETY_BLOCK, {
        message: `Còn ${pendingOffline} thao tác điểm trong hàng đợi chưa đồng bộ lên VPS.`,
        userMessage: `Còn ${pendingOffline} thao tác điểm chưa đồng bộ lên PocketBase (VPS). Vui lòng đợi đồng bộ xong trước khi xóa Firebase!`,
        affectsData: false
      });
    }

    // Chốt chặn 3b: Ping sức khỏe trực tiếp PocketBase VPS
    if (!this.isPocketBaseConfigured()) {
      throw createAppError(ERROR_CODES.ENGINE_UNAVAILABLE, {
        message: "Chưa cấu hình máy chủ PocketBase (VPS).",
        userMessage: "Chưa cấu hình địa chỉ PocketBase (VPS) — đã hủy lệnh xóa để bảo toàn bản dự phòng!",
        affectsData: false
      });
    }

    const pbAdapter = await this._loadPocketBaseAdapter();
    try {
      if (typeof pbAdapter?.healthCheck === "function") {
        await pbAdapter.healthCheck({ timeoutMs: 6000 });
      } else if (typeof pbAdapter?.fetchPortalIndex === "function") {
        const ping = await pbAdapter.fetchPortalIndex({ perPage: 1 });
        if (ping && ping.ok === false) {
          throw new Error("VPS health ping failed");
        }
      } else {
        throw new Error("No VPS health check available");
      }
    } catch (err) {
      throw createAppError(ERROR_CODES.ENGINE_UNAVAILABLE, {
        message: `PocketBase VPS không phản hồi kiểm tra sức khỏe: ${err?.message || "OFFLINE"}`,
        userMessage: "PocketBase (VPS) không phản hồi! Đã hủy lệnh xóa để bảo toàn bản dự phòng trên Firebase.",
        cause: err,
        affectsData: false
      });
    }

    const markStandbyPurgedIfAffected = (purgedSlugs = []) => {
      const currentClean = sanitizeTournamentSlug(this.tournamentSlug);
      const currentAffected =
        cleanMode === "all" ||
        (currentClean &&
          purgedSlugs.some((s) => s === currentClean || sanitizeTournamentSlug(s) === currentClean));
      if (currentAffected) {
        this.standbyState = {
          ...(this.standbyState || {}),
          targetEngine: "rtdb",
          verified: false,
          inSync: false,
          targetChecksum: "",
          lastParityCheckAt: this.nowServer(),
          error: "STANDBY_PURGED"
        };
      }
      this._bumpStats?.();
    };

    // Đường ưu tiên: Gọi VPS dùng RTDB_SECRET xóa sạch cả 10 nhánh
    if (isPbSysAdmin && typeof pbAdapter?.purgeFirebaseStandbyAdmin === "function") {
      const res = await pbAdapter.purgeFirebaseStandbyAdmin({
        mode: cleanMode,
        confirmToken: cleanToken
      });
      if (res?.configuredOnVps === true) {
        const purgedSlugs = Array.isArray(res.purgedSlugs) ? res.purgedSlugs : [];
        markStandbyPurgedIfAffected(purgedSlugs);
        return {
          ...res,
          ok: true,
          source: "vps",
          configuredOnVps: true,
          mode: cleanMode
        };
      }
    }

    // Fallback qua Firebase Client SDK khi VPS chưa có RTDB_SECRET
    if (!isFbSysAdmin) {
      throw createAppError(ERROR_CODES.ENGINE_UNAVAILABLE, {
        message: "VPS chưa cấu hình RTDB_SECRET và trình duyệt chưa đăng nhập Firebase System Admin.",
        userMessage: "VPS chưa cấu hình RTDB_SECRET. Vui lòng cấu hình trên VPS hoặc đăng nhập Firebase System Admin để xóa fallback.",
        affectsData: false
      });
    }
    if (!this.rtdb && this.isRtdbConfigured?.()) {
      await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
    }
    if (!this.rtdb || typeof this.rtdb.ref !== "function") {
      throw createAppError(ERROR_CODES.ENGINE_UNAVAILABLE, {
        message: "Firebase RTDB SDK chưa sẵn sàng để thực thi fallback.",
        userMessage: "Firebase RTDB SDK chưa sẵn sàng. Vui lòng kiểm tra cấu hình hoặc thử lại.",
        affectsData: false
      });
    }

    const keepSlugsMap = Object.create(null);
    const keepPortalItems = [];
    if (cleanMode === "inactive_only" && typeof this._readPocketBaseIndex === "function") {
      if (!isPbSysAdmin) {
        throw createAppError(ERROR_CODES.ENGINE_UNAVAILABLE, {
          message: "Cần phiên System Admin PocketBase để phân loại đầy đủ các giải LIVE ẩn trước khi xóa chế độ inactive_only.",
          userMessage: "Cần đăng nhập Admin hệ thống PocketBase (hoặc cấu hình RTDB_SECRET trên VPS) trước khi xóa chế độ giải cũ, để tránh xóa nhầm giải đang LIVE không hiển thị công khai!",
          affectsData: false
        });
      }
      const pbIdx = await this._readPocketBaseIndex();
      if (!pbIdx?.ok) {
        throw createAppError(ERROR_CODES.ENGINE_UNAVAILABLE, {
          message: "Không đọc được danh sách giải trên PocketBase để phân loại giải LIVE.",
          userMessage: "Không đọc được danh sách giải trên PocketBase — đã hủy lệnh xóa để tránh xóa nhầm giải đang LIVE!",
          affectsData: false
        });
      }
      for (const it of pbIdx.list || []) {
        const s = sanitizeTournamentSlug(it?.slug);
        if (!s || isForbiddenObjectKey(s)) continue;
        if (isMirrorEligibleResultStatus(it?.status)) {
          keepSlugsMap[s] = true;
          if (it?.isPublicOnPortal === true) {
            keepPortalItems.push(it);
          }
        }
      }
    }

    const candidateSlugSet = Object.create(null);
    const tournSnap = await this.rtdb.ref(`${this.rtdbPath}/tournaments`).get();
    const tournVal = tournSnap && typeof tournSnap.val === "function" ? tournSnap.val() : null;
    if (tournVal && typeof tournVal === "object" && !Array.isArray(tournVal)) {
      for (const rawKey of Object.keys(tournVal)) {
        if (!rawKey || isForbiddenObjectKey(rawKey)) continue;
        candidateSlugSet[rawKey] = true;
      }
    }

    const purgedSlugs = [];
    for (const rawKey of Object.keys(candidateSlugSet)) {
      const cleanKey = sanitizeTournamentSlug(rawKey);
      if (cleanMode === "inactive_only" && (keepSlugsMap[rawKey] || (cleanKey && keepSlugsMap[cleanKey]))) {
        continue;
      }
      purgedSlugs.push(rawKey);
      for (const br of RTDB_CLIENT_PURGE_BRANCHES) {
        await this.rtdb.ref(`${this.rtdbPath}/${br}/${rawKey}`).remove().catch(() => {});
      }
      // Tuân thủ Wave 3 database.rules.json: system_admins chỉ có .write ở cấp presence/$slug/$sessionId
      try {
        const presRef = this.rtdb.ref(`${this.rtdbPath}/presence/${rawKey}`);
        const presSnap = await presRef.get();
        const presVal = presSnap && typeof presSnap.val === "function" ? presSnap.val() : null;
        if (presVal && typeof presVal === "object" && !Array.isArray(presVal)) {
          for (const sessionId of Object.keys(presVal)) {
            if (!sessionId || isForbiddenObjectKey(sessionId)) continue;
            await this.rtdb
              .ref(`${this.rtdbPath}/presence/${rawKey}/${sessionId}`)
              .remove()
              .catch(() => {});
          }
        }
      } catch (_) {}
    }

    const now = this.nowServer();
    const idxRef = this.rtdb.ref(
      `${this.rtdbPath}/${SYSTEM_CONFIG_COLLECTION}/${TOURNAMENTS_INDEX_DOC_ID}`
    );
    if (cleanMode === "all" || keepPortalItems.length === 0) {
      await idxRef.remove().catch(() => {});
    } else {
      await idxRef.set({ initialized: true, items: keepPortalItems, updatedAt: now }).catch(() => {});
    }

    this.stats.rtdbWrites = (this.stats.rtdbWrites || 0) + purgedSlugs.length + 1;
    markStandbyPurgedIfAffected(purgedSlugs);

    return {
      ok: true,
      source: "client_sdk",
      configuredOnVps: false,
      mode: cleanMode,
      purgedSlugs,
      keptSlugs: Object.keys(keepSlugsMap),
      skippedServerOnlyBranches: [...RTDB_SERVER_ONLY_BRANCHES],
      keptBranches: [...RTDB_PROTECTED_BRANCHES],
      purgedAt: now
    };
  }
};
