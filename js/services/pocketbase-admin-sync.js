/**
 * Đồng bộ cục bộ metadata & PIN từng Flight/Match lên PocketBase (`entity-meta` & `entity-pins`).
 * Đặt trong lazy chunk `pocketbase` để giữ `core-shell` gọn nhẹ (< 500 KB) cho khán giả & Caddie.
 */

import { sanitizeTournamentSlug, formatDateRangeVN } from "./data/constants.js";
import { estimatePayloadBytes } from "./engine-telemetry.js";
import { appScheduler } from "./lifecycle-scheduler.js";
import { ERROR_CODES, createAppError } from "../utils/errors.js";

const PB_PRESENCE_HEARTBEAT_MS = 45 * 1000;
const PB_STATS_POLL_MS = 15 * 1000;

export async function executePbFullTournamentSync(ds, slug, normalizedData, options = {}) {
  const cleanSlug = sanitizeTournamentSlug(slug);
  if (!cleanSlug || !ds.isPocketBaseConfigured()) return null;

  const includeEntities = options.includeEntities !== false;
  const includePins = options.includePins !== false;
  const overwriteScores = options.overwriteScores === true;
  const allowClearAllPins = options.allowClearAllPins === true;

  if (includePins && !options.vaultOverride) {
    await ds._ensurePrivateVaultLoaded(cleanSlug, { strict: true });
  } else {
    await ds._ensurePrivateVaultLoaded(cleanSlug);
  }

  const normalized = ds.normalizeTournament(normalizedData);
  const now = ds.nowServer();
  const publicSettings = ds._sanitizeSettingsForPublic(normalized.settings);

  const payload = {
    slug: cleanSlug,
    schemaVersion: 6,
    storageLayout: "sharded_v2",
    overwriteScores,
    settings: publicSettings,
    meta: {
      name: String(publicSettings.name || publicSettings.tournamentName || cleanSlug),
      subtitle: String(publicSettings.subtitle || "Dragon Golf Links"),
      startDate: String(publicSettings.startDate || ""),
      endDate: String(publicSettings.endDate || ""),
      dateRangeText: formatDateRangeVN(publicSettings.startDate, publicSettings.endDate),
      formatType: String(publicSettings.formatType || "stroke_net"),
      courseCombo: String(publicSettings.courseCombo || "AB"),
      activeCourseCombos: Array.isArray(publicSettings.activeCourseCombos)
        ? publicSettings.activeCourseCombos
        : [String(publicSettings.courseCombo || "AB")],
      bannerThumbUrl: String(publicSettings.bannerThumbUrl || ""),
      status: String(publicSettings.resultStatus || "LIVE").trim()
    }
  };
  if (typeof options.isPublicOnPortal === "boolean") {
    payload.isPublicOnPortal = options.isPublicOnPortal;
  }
  if (options.clearRtdbPurgePause === true) {
    payload.clearRtdbPurgePause = true;
  }
  if (allowClearAllPins) {
    payload.allowClearAllPins = true;
  }

  if (includeEntities) {
    payload.flights = normalized.flights.map((fl) =>
      ds._serializeFlight(fl, normalized.settings, { includePin: false, updatedAt: now })
    );
    payload.matches = normalized.matches.map((m) =>
      ds._serializeMatch(m, normalized.settings, { includePin: false, updatedAt: now })
    );
  }

  if (includePins) {
    const vault = options.vaultOverride || ds._extractVaultFromNormalized(normalized, cleanSlug);
    if (!allowClearAllPins && normalized.settings?.hasAdminPin && !vault.adminPin) {
      throw createAppError(ERROR_CODES.PIN_SYNC_FAILED, {
        legacyCode: "PIN_VAULT_UNAVAILABLE",
        message: "Kho mã PIN Admin chưa tải thành công — đã chặn thao tác đồng bộ để bảo vệ mã PIN hiện có.",
        userMessage:
          "Kho mã PIN Admin chưa tải thành công do mạng chập chờn — đã chặn lưu để bảo vệ mã PIN giải đấu. Vui lòng thử lại!",
        retryable: true,
        affectsData: false
      });
    }
    payload.privatePins = {
      adminPin: vault.adminPin || "",
      flightPins: vault.flightPins || {},
      matchPins: vault.matchPins || {},
      updatedAt: now
    };
    const pinClaims = {};
    if (vault.adminPin) {
      const h = await ds.computePinHash(cleanSlug, vault.adminPin);
      if (h) pinClaims[h] = { role: "admin", entityType: "tournament", entityId: "admin" };
    }
    for (const [fid, rawP] of Object.entries(vault.flightPins || {})) {
      const h = await ds.computePinHash(cleanSlug, rawP);
      if (h) pinClaims[h] = { role: "caddie", entityType: "flight", entityId: fid };
    }
    for (const [mid, rawP] of Object.entries(vault.matchPins || {})) {
      const h = await ds.computePinHash(cleanSlug, rawP);
      if (h) pinClaims[h] = { role: "caddie", entityType: "match", entityId: mid };
    }
    payload.pinClaims = pinClaims;
  }

  const pbAdapter = await ds._loadPocketBaseAdapter();
  const res = await pbAdapter.syncTournamentAdmin(payload);
  if (res?.pbId && cleanSlug === ds.tournamentSlug) {
    ds._pbTournamentId = String(res.pbId);
  }
  if (cleanSlug === ds.tournamentSlug) {
    const srvRev = Number(res?.rev ?? res?.revision) || 0;
    if (!includeEntities) {
      const base = ds._serverConfirmedData || ds._currentData;
      if (base && typeof ds.patchTournamentSettings === "function") {
        ds._serverConfirmedData = ds.patchTournamentSettings(base, normalized.settings, {
          serverRev: srvRev
        });
      }
    } else if (overwriteScores) {
      ds._serverConfirmedData = normalized;
    }
  }
  ds.stats.pbWrites = (ds.stats.pbWrites || 0) + 1;
  ds.stats.pbBytesWritten = (ds.stats.pbBytesWritten || 0) + estimatePayloadBytes(payload);
  if (
    options.skipStandbyLagBump !== true &&
    ds.standbyState &&
    ds.standbyState.targetEngine === "rtdb"
  ) {
    ds.standbyState.inSync = false;
    ds.standbyState.scoreLag = (Number(ds.standbyState.scoreLag) || 0) + 1;
  }
  ds._bumpStats();
  return res;
}

export async function executePbEntityMeta(ds, slug, payload = {}) {
  const cleanSlug = sanitizeTournamentSlug(slug);
  if (!cleanSlug || !ds.isPocketBaseConfigured()) return null;

  const pbAdapter = await ds._loadPocketBaseAdapter();
  if (typeof pbAdapter.patchEntityMetaAdmin !== "function") {
    return ds._writeFullTournamentToPocketBase(cleanSlug, ds._currentData, {
      includeEntities: true,
      includePins: false,
      overwriteScores: false
    });
  }

  const reqBody = { slug: cleanSlug, ...payload };
  let res = null;
  try {
    res = await pbAdapter.patchEntityMetaAdmin(reqBody);
  } catch (err) {
    if (Number(err?.cause?.status) === 404) {
      return ds._writeFullTournamentToPocketBase(cleanSlug, ds._currentData, {
        includeEntities: true,
        includePins: false,
        overwriteScores: false
      });
    }
    throw err;
  }

  if (res?.pbId && cleanSlug === ds.tournamentSlug) {
    ds._pbTournamentId = String(res.pbId);
  }
  if (cleanSlug === ds.tournamentSlug && Array.isArray(res?.entities) && res.entities.length > 0) {
    if (!ds._pbEntityIdMap) ds._pbEntityIdMap = { flights: {}, matches: {} };
    if (!(ds._lastServerEntityRev instanceof Map)) ds._lastServerEntityRev = new Map();

    let nextConfirmed = ds._serverConfirmedData || ds._currentData;
    let anyPatched = false;
    for (const item of res.entities) {
      if (!item?.entityId || !item?.entityType) continue;
      const mapGroup = item.entityType === "match" ? "matches" : "flights";
      const revKey = `${item.entityType}:${item.entityId}`;
      if (item.deleted) {
        delete ds._pbEntityIdMap[mapGroup][item.entityId];
        ds._lastServerEntityRev.delete(revKey);
        if (nextConfirmed && typeof ds.patchTournamentEntity === "function") {
          const patched = ds.patchTournamentEntity(nextConfirmed, item.entityType, item.entityId, null, {
            deleted: true
          });
          if (patched !== nextConfirmed) {
            nextConfirmed = patched;
            anyPatched = true;
          }
        }
      } else if (item.entity) {
        if (item.pbId) ds._pbEntityIdMap[mapGroup][item.entityId] = String(item.pbId);
        const rev = Number(item.rev ?? item.entity.rev) || 0;
        const updatedAt = Number(item.updatedAt ?? item.entity.updatedAt) || 0;
        ds._lastServerEntityRev.set(revKey, { rev, updatedAt, pbId: item.pbId ? String(item.pbId) : "" });
        if (nextConfirmed && typeof ds.patchTournamentEntity === "function") {
          const curList =
            item.entityType === "match" ? ds._currentData?.matches : ds._currentData?.flights;
          const localPin = curList?.find((e) => e && e.id === item.entityId)?.pin || "";
          const entityWithPin =
            localPin && !item.entity.pin ? { ...item.entity, pin: localPin } : item.entity;
          const patched = ds.patchTournamentEntity(
            nextConfirmed,
            item.entityType,
            item.entityId,
            entityWithPin,
            { serverRev: rev }
          );
          if (patched !== nextConfirmed) {
            nextConfirmed = patched;
            anyPatched = true;
          }
        }
      }
    }
    if (anyPatched && nextConfirmed) {
      const guarded =
        typeof ds._guardAgainstStaleSnapshot === "function"
          ? ds._guardAgainstStaleSnapshot(nextConfirmed, { forceAccept: false })
          : nextConfirmed;
      ds._serverConfirmedData = guarded;
      const withQueue = ds._applyOfflineQueueOverlay
        ? ds._applyOfflineQueueOverlay(
            ds._cloneForOfflineOverlay ? ds._cloneForOfflineOverlay(guarded) : guarded
          )
        : guarded;
      const savedLocal = ds.writeLocal(withQueue, { alreadyNormalized: true });
      ds._deliverData(savedLocal, false);
    }
  }

  ds.stats.pbWrites = (ds.stats.pbWrites || 0) + 1;
  ds.stats.pbBytesWritten = (ds.stats.pbBytesWritten || 0) + estimatePayloadBytes(reqBody);
  if (ds.standbyState && ds.standbyState.targetEngine === "rtdb") {
    ds.standbyState.inSync = false;
    ds.standbyState.scoreLag = (Number(ds.standbyState.scoreLag) || 0) + 1;
  }
  ds._bumpStats();
  return res;
}

export async function executePbEntityPins(ds, slug, patch = {}) {
  const cleanSlug = sanitizeTournamentSlug(slug);
  if (!cleanSlug || !ds.isPocketBaseConfigured()) return null;

  const applyPatchToVaultCache = () => {
    if (!ds._privateVaultCache || ds._privateVaultCache.slug !== cleanSlug) return;
    if (Object.prototype.hasOwnProperty.call(patch, "adminPin")) {
      ds._privateVaultCache.adminPin =
        patch.adminPin === null ? "" : ds._normalizePinValue(patch.adminPin, true);
    }
    if (patch.flightPins && typeof patch.flightPins === "object") {
      for (const [fid, rawP] of Object.entries(patch.flightPins)) {
        const cleanP = rawP === null ? "" : ds._normalizePinValue(rawP, false);
        if (cleanP) ds._privateVaultCache.flightPins[fid] = cleanP;
        else delete ds._privateVaultCache.flightPins[fid];
      }
    }
    if (patch.matchPins && typeof patch.matchPins === "object") {
      for (const [mid, rawP] of Object.entries(patch.matchPins)) {
        const cleanP = rawP === null ? "" : ds._normalizePinValue(rawP, false);
        if (cleanP) ds._privateVaultCache.matchPins[mid] = cleanP;
        else delete ds._privateVaultCache.matchPins[mid];
      }
    }
  };

  const pbAdapter = await ds._loadPocketBaseAdapter();
  if (typeof pbAdapter.patchEntityPinsAdmin !== "function") {
    await ds._ensurePrivateVaultLoaded(cleanSlug, { strict: true });
    applyPatchToVaultCache();
    return ds._writeFullTournamentToPocketBase(cleanSlug, ds._currentData, {
      includeEntities: false,
      includePins: true
    });
  }

  try {
    const res = await pbAdapter.patchEntityPinsAdmin({ slug: cleanSlug, ...patch });
    applyPatchToVaultCache();
    ds.stats.pbWrites = (ds.stats.pbWrites || 0) + 1;
    ds._bumpStats();
    return res;
  } catch (err) {
    if (Number(err?.cause?.status) === 404) {
      await ds._ensurePrivateVaultLoaded(cleanSlug, { strict: true });
      applyPatchToVaultCache();
      return ds._writeFullTournamentToPocketBase(cleanSlug, ds._currentData, {
        includeEntities: false,
        includePins: true
      });
    }
    throw err;
  }
}

export async function executePbSwapFlights(ds, {
  removeEmptySourceFlight,
  flightA,
  flightB,
  playerA,
  playerB,
  isSwap,
  nextIdA,
  nextIdB,
  transferredA,
  transferredB,
  finStateA,
  finStateB,
  now
}) {
  const entities = [];
  if (removeEmptySourceFlight) {
    entities.push({ entityType: "flight", entityId: flightA.id, action: "delete" });
  } else {
    const scorePatchesA = { [playerA.id]: null };
    if (isSwap && nextIdB) {
      scorePatchesA[nextIdB] = transferredB.keptCount > 0 ? transferredB.kept : null;
    }
    entities.push({
      entityType: "flight",
      entityId: flightA.id,
      action: "patch",
      meta: { players: flightA.players },
      scorePlayerPatches: scorePatchesA,
      ...(finStateA === "set"
        ? { nextFinishedAt: now }
        : finStateA === "cleared"
          ? { clearFinishedAt: true }
          : {})
    });
  }

  const scorePatchesB = {};
  if (isSwap && playerB) {
    scorePatchesB[playerB.id] = null;
  }
  scorePatchesB[nextIdA] = transferredA.keptCount > 0 ? transferredA.kept : null;
  entities.push({
    entityType: "flight",
    entityId: flightB.id,
    action: "patch",
    meta: { players: flightB.players },
    scorePlayerPatches: scorePatchesB,
    ...(finStateB === "set"
      ? { nextFinishedAt: now }
      : finStateB === "cleared"
        ? { clearFinishedAt: true }
        : {})
  });

  await executePbEntityMeta(ds, ds.tournamentSlug, { entities });
  if (removeEmptySourceFlight) {
    await executePbEntityPins(ds, ds.tournamentSlug, {
      flightPins: { [flightA.id]: null }
    });
  }
}

export async function startPbPresenceHeartbeat(ds, pbAdapter, isStaleFn = null) {
  const scheduler = ds._scheduler || appScheduler;
  scheduler.cancel("pb:presence-heartbeat");
  if (ds._pbPresenceTimer) {
    ds._pbPresenceTimer = null;
  }
  const authState = pbAdapter.getAuthState();
  if (!authState.isAuthenticated || !ds._pbTournamentId || !ds.tournamentSlug) return;

  const genAtStart = Number(ds._pbSubGeneration) || 0;
  const slugAtStart = ds.tournamentSlug;
  const isGuardStale = () =>
    ds.engine !== "pocketbase" ||
    ds.tournamentSlug !== slugAtStart ||
    (Number(ds._pbSubGeneration) || 0) !== genAtStart ||
    (typeof isStaleFn === "function" && isStaleFn());

  const sendHeartbeat = async () => {
    if (isGuardStale()) {
      scheduler.cancel("pb:presence-heartbeat");
      ds._pbPresenceTimer = null;
      return;
    }
    if (typeof document !== "undefined" && document.hidden) return;
    try {
      const sid = ds._getPresenceSessionId?.() || `pb_${Date.now()}`;
      const role = ds.clientContext.adminUnlocked || ds.authStatus.isSystemAdmin ? "admin" : "caddie";
      const rec = await pbAdapter.upsertPresence({
        tournamentPbId: ds._pbTournamentId,
        slug: ds.tournamentSlug,
        sessionId: sid,
        role,
        uid: authState.uid,
        entityType: ds.clientContext.caddieEntityType || "",
        entityId: ds.clientContext.caddieEntityId || ""
      });
      if (rec?.id && !isGuardStale()) ds._pbPresenceRecordId = rec.id;
    } catch (_) {}
  };

  await sendHeartbeat();
  if (isGuardStale()) return;
  ds._pbPresenceTimer = scheduler.scheduleInterval(
    "pb:presence-heartbeat",
    sendHeartbeat,
    PB_PRESENCE_HEARTBEAT_MS,
    { group: "presence", pauseWhenHidden: true }
  );
}

export async function startPbAdminStatsPoll(ds, pbAdapter, isStaleFn = null) {
  const scheduler = ds._scheduler || appScheduler;
  scheduler.cancel("pb:stats-poll");
  if (ds._pbStatsTimer) {
    ds._pbStatsTimer = null;
  }
  const authState = pbAdapter.getAuthState();
  if (!authState.isTournamentAdmin || !ds.tournamentSlug) return;

  const genAtStart = Number(ds._pbSubGeneration) || 0;
  const slugAtStart = ds.tournamentSlug;
  const isGuardStale = () =>
    ds.engine !== "pocketbase" ||
    ds.tournamentSlug !== slugAtStart ||
    (Number(ds._pbSubGeneration) || 0) !== genAtStart ||
    (typeof isStaleFn === "function" && isStaleFn());

  const pollStats = async () => {
    if (isGuardStale()) {
      scheduler.cancel("pb:stats-poll");
      ds._pbStatsTimer = null;
      return;
    }
    if (typeof document !== "undefined" && document.hidden) return;
    try {
      const res = await pbAdapter.fetchServerStats(ds.tournamentSlug);
      if (res?.ok && !isGuardStale()) {
        const total = Number(res.presence?.total) || 0;
        const caddie = Number(res.presence?.caddie) || 0;
        const admin = Number(res.presence?.admin) || 0;
        const sseClients = Number(res.sseClients) || 0;
        const now = Date.now();
        ds.presenceStats = {
          ...ds.presenceStats,
          supported: true,
          total,
          caddie,
          admin,
          wsTotal: sseClients,
          sseClients,
          peakTotal: Math.max(Number(ds.presenceStats?.peakTotal) || 0, total),
          peakCaddie: Math.max(Number(ds.presenceStats?.peakCaddie) || 0, caddie),
          peakAdmin: Math.max(Number(ds.presenceStats?.peakAdmin) || 0, admin),
          peakWsTotal: Math.max(Number(ds.presenceStats?.peakWsTotal) || 0, sseClients),
          updatedAt: now
        };
        if (typeof ds.onPresenceChange === "function") {
          ds.onPresenceChange({ ...ds.presenceStats });
        }
      }
    } catch (_) {}
  };

  await pollStats();
  if (isGuardStale()) return;
  ds._pbStatsTimer = scheduler.scheduleInterval(
    "pb:stats-poll",
    pollStats,
    PB_STATS_POLL_MS,
    { group: "stats", pauseWhenHidden: true }
  );
}
