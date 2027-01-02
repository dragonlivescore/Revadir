/**
 * Đồng bộ cục bộ metadata & PIN từng Flight/Match lên PocketBase (`entity-meta` & `entity-pins`).
 * Đặt trong lazy chunk `pocketbase` để giữ `core-shell` gọn nhẹ (< 500 KB) cho khán giả & Caddie.
 */

import {
  SYSTEM_CONFIG_COLLECTION,
  TOURNAMENTS_INDEX_DOC_ID,
  sanitizeTournamentSlug,
  formatDateRangeVN
} from "./data/constants.js";
import { estimatePayloadBytes } from "./engine-telemetry.js";
import { appScheduler } from "./lifecycle-scheduler.js";
import { ERROR_CODES, createAppError } from "../utils/errors.js";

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

const PB_PRESENCE_HEARTBEAT_MS = 45 * 1000;
const PB_STATS_POLL_MS = 15 * 1000;

function isMissingRoute404(err) {
  const status = Number(err?.cause?.status ?? err?.status);
  const code = String(
    err?.code ||
      err?.legacyCode ||
      err?.cause?.response?.data?.code ||
      err?.cause?.data?.code ||
      ""
  )
    .trim()
    .toUpperCase();
  if (code === "TOURNAMENT_NOT_FOUND" || code === "ENTITY_NOT_FOUND") {
    return false;
  }
  return status === 404 || code === "HTTP_404";
}

function buildTargetedFallbackSyncOptions(reqBody = {}) {
  const rawOps = Array.isArray(reqBody.entities) ? reqBody.entities : [reqBody];
  const targetFlights = new Set();
  const targetMatches = new Set();
  const deleteFlights = new Set();
  const deleteMatches = new Set();
  let clearFinishedAt = false;

  for (const op of rawOps) {
    if (!op || typeof op !== "object") continue;
    const entityType = String(op.entityType || "").trim().toLowerCase();
    const entityId = String(op.entityId || "").trim();
    const action = String(op.action || "patch").trim().toLowerCase();
    if (!entityId || (entityType !== "flight" && entityType !== "match")) continue;
    if (op.clearFinishedAt === true) clearFinishedAt = true;
    if (action === "delete") {
      if (entityType === "match") deleteMatches.add(entityId);
      else deleteFlights.add(entityId);
    } else {
      if (entityType === "match") targetMatches.add(entityId);
      else targetFlights.add(entityId);
    }
  }

  const hasUpsertOrPatch = targetFlights.size > 0 || targetMatches.size > 0;
  return {
    includeEntities: hasUpsertOrPatch,
    includePins: false,
    overwriteScores: false,
    preserveScores: true,
    pruneMissing: false,
    allowClearFinishedAt: clearFinishedAt,
    targetFlightIds: targetFlights.size > 0 ? Array.from(targetFlights) : undefined,
    targetMatchIds: targetMatches.size > 0 ? Array.from(targetMatches) : undefined,
    deleteFlightIds: deleteFlights.size > 0 ? Array.from(deleteFlights) : undefined,
    deleteMatchIds: deleteMatches.size > 0 ? Array.from(deleteMatches) : undefined
  };
}

export async function executePbFullTournamentSync(ds, slug, normalizedData, options = {}) {
  const cleanSlug = sanitizeTournamentSlug(slug);
  if (!cleanSlug || !ds.isPocketBaseConfigured()) return null;

  const includeEntities = options.includeEntities !== false;
  const includePins = options.includePins !== false;
  const preserveScores = options.preserveScores === true;
  const overwriteScores = options.overwriteScores === true && !preserveScores;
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
  if (preserveScores) {
    payload.preserveScores = true;
  }
  if (options.allowClearFinishedAt === true) {
    payload.allowClearFinishedAt = true;
  }
  if (Array.isArray(options.deleteFlightIds) && options.deleteFlightIds.length > 0) {
    payload.deleteFlightIds = options.deleteFlightIds.map((id) => String(id || "").trim()).filter(Boolean);
  }
  if (Array.isArray(options.deleteMatchIds) && options.deleteMatchIds.length > 0) {
    payload.deleteMatchIds = options.deleteMatchIds.map((id) => String(id || "").trim()).filter(Boolean);
  }

  const targetFlightSet = options.targetFlightIds
    ? new Set(Array.from(options.targetFlightIds).map((id) => String(id || "").trim()).filter(Boolean))
    : null;
  const targetMatchSet = options.targetMatchIds
    ? new Set(Array.from(options.targetMatchIds).map((id) => String(id || "").trim()).filter(Boolean))
    : null;
  const hasEntityTargets = Boolean(targetFlightSet || targetMatchSet);
  if (options.pruneMissing === false || (hasEntityTargets && options.pruneMissing !== true)) {
    payload.pruneMissing = false;
  }

  if (includeEntities) {
    if (!hasEntityTargets) {
      payload.flights = normalized.flights.map((fl) =>
        ds._serializeFlight(fl, normalized.settings, { includePin: false, updatedAt: now })
      );
      payload.matches = normalized.matches.map((m) =>
        ds._serializeMatch(m, normalized.settings, { includePin: false, updatedAt: now })
      );
    } else {
      if (targetFlightSet) {
        payload.flights = normalized.flights
          .filter((fl) => targetFlightSet.has(fl.id))
          .map((fl) =>
            ds._serializeFlight(fl, normalized.settings, { includePin: false, updatedAt: now })
          );
      }
      if (targetMatchSet) {
        payload.matches = normalized.matches
          .filter((m) => targetMatchSet.has(m.id))
          .map((m) =>
            ds._serializeMatch(m, normalized.settings, { includePin: false, updatedAt: now })
          );
      }
    }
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
    } else if (overwriteScores && !hasEntityTargets) {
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

  const genAtCall = Number(ds._connectionGen) || 0;
  const engineAtCall = ds.engine;
  const reqBody = { slug: cleanSlug, ...payload };

  const pbAdapter = await ds._loadPocketBaseAdapter();
  if (typeof pbAdapter.patchEntityMetaAdmin !== "function") {
    return ds._writeFullTournamentToPocketBase(
      cleanSlug,
      ds._currentData,
      buildTargetedFallbackSyncOptions(reqBody)
    );
  }

  let res = null;
  try {
    res = await pbAdapter.patchEntityMetaAdmin(reqBody);
  } catch (err) {
    if (isMissingRoute404(err)) {
      return ds._writeFullTournamentToPocketBase(
        cleanSlug,
        ds._currentData,
        buildTargetedFallbackSyncOptions(reqBody)
      );
    }
    throw err;
  }

  const sameSession =
    cleanSlug === ds.tournamentSlug &&
    (Number(ds._connectionGen) || 0) === genAtCall &&
    ds.engine === engineAtCall;

  if (res?.pbId && sameSession) {
    ds._pbTournamentId = String(res.pbId);
  }
  if (sameSession && Array.isArray(res?.entities) && res.entities.length > 0) {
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
        const prevOrder = ds._lastServerEntityRev.get(revKey);
        if (prevOrder && rev > 0 && Number(prevOrder.rev) > rev) {
          continue;
        }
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
    if (isMissingRoute404(err)) {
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
        recordId: ds._pbPresenceRecordId || "",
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

export async function executeInspectFirebaseRtdbData(ds) {
  const { isFbSysAdmin, isPbSysAdmin } = ds._assertSystemAdminForFirebasePurge(
    "quét dữ liệu Firebase RTDB"
  );

  if (ds.isPocketBaseConfigured() && isPbSysAdmin) {
    try {
      const pbAdapter = await ds._loadPocketBaseAdapter();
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
            checkedAt: Number(res.checkedAt) || ds.nowServer()
          };
        }
      }
    } catch (err) {
      if (!isFbSysAdmin) {
        throw err;
      }
    }
  }

  if (!ds.rtdb && ds.isRtdbConfigured?.()) {
    await ds.ensureFirebaseRuntimeLoaded?.().catch(() => false);
  }
  if (!ds.rtdb || typeof ds.rtdb.ref !== "function") {
    throw createAppError(ERROR_CODES.ENGINE_UNAVAILABLE, {
      message: "Chưa cấu hình RTDB_SECRET trên VPS và trình duyệt chưa kết nối Firebase RTDB Admin.",
      userMessage: "Chưa thể quét Firebase RTDB. Hãy cấu hình RTDB_SECRET trên VPS hoặc đăng nhập Firebase System Admin.",
      affectsData: false
    });
  }

  const rtdbSlugSet = Object.create(null);
  const activeBranches = [];
  const tournSnap = await ds.rtdb.ref(`${ds.rtdbPath}/tournaments`).get();
  const tournVal = tournSnap && typeof tournSnap.val === "function" ? tournSnap.val() : null;
  if (tournVal && typeof tournVal === "object" && !Array.isArray(tournVal)) {
    activeBranches.push("tournaments");
    for (const rawKey of Object.keys(tournVal)) {
      if (!rawKey || isForbiddenObjectKey(rawKey)) continue;
      rtdbSlugSet[rawKey] = true;
    }
  }
  try {
    const idxSnap = await ds.rtdb
      .ref(`${ds.rtdbPath}/${SYSTEM_CONFIG_COLLECTION}/${TOURNAMENTS_INDEX_DOC_ID}`)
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
  if (ds.isPocketBaseConfigured() && typeof ds._readPocketBaseIndex === "function") {
    try {
      const pbIdx = await ds._readPocketBaseIndex();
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
    checkedAt: ds.nowServer()
  };
}

export async function executePurgeFirebaseRtdbData(ds, { mode = "inactive_only", confirmToken = "" } = {}) {
  const { isFbSysAdmin, isPbSysAdmin } = ds._assertSystemAdminForFirebasePurge(
    "xóa dữ liệu Firebase RTDB"
  );

  if (
    ds.engine === "rtdb" ||
    ds.getEffectiveEngine?.() === "rtdb" ||
    Boolean(ds.failoverState?.active) ||
    Boolean(ds._switchingEngine)
  ) {
    throw createAppError(ERROR_CODES.SAFETY_BLOCK, {
      message: "Đang vận hành trực tiếp trên Firebase RTDB hoặc đang trong trạng thái Failover — đã khóa lệnh xóa để bảo vệ giải đấu.",
      userMessage: "Đang vận hành trực tiếp trên Firebase RTDB — Đã khóa chức năng xóa. Vui lòng chuyển hệ thống về PocketBase (VPS) trước!",
      affectsData: false
    });
  }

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

  const pendingOffline =
    typeof ds.getOfflineQueueCount === "function" ? Number(ds.getOfflineQueueCount()) || 0 : 0;
  if (pendingOffline > 0) {
    throw createAppError(ERROR_CODES.SAFETY_BLOCK, {
      message: `Còn ${pendingOffline} thao tác điểm trong hàng đợi chưa đồng bộ lên VPS.`,
      userMessage: `Còn ${pendingOffline} thao tác điểm chưa đồng bộ lên PocketBase (VPS). Vui lòng đợi đồng bộ xong trước khi xóa Firebase!`,
      affectsData: false
    });
  }

  if (!ds.isPocketBaseConfigured()) {
    throw createAppError(ERROR_CODES.ENGINE_UNAVAILABLE, {
      message: "Chưa cấu hình máy chủ PocketBase (VPS).",
      userMessage: "Chưa cấu hình địa chỉ PocketBase (VPS) — đã hủy lệnh xóa để bảo toàn bản dự phòng!",
      affectsData: false
    });
  }

  const pbAdapter = await ds._loadPocketBaseAdapter();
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
    const currentClean = sanitizeTournamentSlug(ds.tournamentSlug);
    const currentAffected =
      cleanMode === "all" ||
      (currentClean &&
        purgedSlugs.some((s) => s === currentClean || sanitizeTournamentSlug(s) === currentClean));
    if (currentAffected) {
      ds.standbyState = {
        ...(ds.standbyState || {}),
        targetEngine: "rtdb",
        verified: false,
        inSync: false,
        targetChecksum: "",
        lastParityCheckAt: ds.nowServer(),
        error: "STANDBY_PURGED"
      };
    }
    ds._bumpStats?.();
  };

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

  if (!isFbSysAdmin) {
    throw createAppError(ERROR_CODES.ENGINE_UNAVAILABLE, {
      message: "VPS chưa cấu hình RTDB_SECRET và trình duyệt chưa đăng nhập Firebase System Admin.",
      userMessage: "VPS chưa cấu hình RTDB_SECRET. Vui lòng cấu hình trên VPS hoặc đăng nhập Firebase System Admin để xóa fallback.",
      affectsData: false
    });
  }
  if (!ds.rtdb && ds.isRtdbConfigured?.()) {
    await ds.ensureFirebaseRuntimeLoaded?.().catch(() => false);
  }
  if (!ds.rtdb || typeof ds.rtdb.ref !== "function") {
    throw createAppError(ERROR_CODES.ENGINE_UNAVAILABLE, {
      message: "Firebase RTDB SDK chưa sẵn sàng để thực thi fallback.",
      userMessage: "Firebase RTDB SDK chưa sẵn sàng. Vui lòng kiểm tra cấu hình hoặc thử lại.",
      affectsData: false
    });
  }

  const keepSlugsMap = Object.create(null);
  const keepPortalItems = [];
  if (cleanMode === "inactive_only" && typeof ds._readPocketBaseIndex === "function") {
    if (!isPbSysAdmin) {
      throw createAppError(ERROR_CODES.ENGINE_UNAVAILABLE, {
        message: "Cần phiên System Admin PocketBase để phân loại đầy đủ các giải LIVE ẩn trước khi xóa chế độ inactive_only.",
        userMessage: "Cần đăng nhập Admin hệ thống PocketBase (hoặc cấu hình RTDB_SECRET trên VPS) trước khi xóa chế độ giải cũ, để tránh xóa nhầm giải đang LIVE không hiển thị công khai!",
        affectsData: false
      });
    }
    const pbIdx = await ds._readPocketBaseIndex();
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
  const tournSnap = await ds.rtdb.ref(`${ds.rtdbPath}/tournaments`).get();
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
      await ds.rtdb.ref(`${ds.rtdbPath}/${br}/${rawKey}`).remove().catch(() => {});
    }
    try {
      const presRef = ds.rtdb.ref(`${ds.rtdbPath}/presence/${rawKey}`);
      const presSnap = await presRef.get();
      const presVal = presSnap && typeof presSnap.val === "function" ? presSnap.val() : null;
      if (presVal && typeof presVal === "object" && !Array.isArray(presVal)) {
        for (const sessionId of Object.keys(presVal)) {
          if (!sessionId || isForbiddenObjectKey(sessionId)) continue;
          await ds.rtdb
            .ref(`${ds.rtdbPath}/presence/${rawKey}/${sessionId}`)
            .remove()
            .catch(() => {});
        }
      }
    } catch (_) {}
  }

  const now = ds.nowServer();
  const idxRef = ds.rtdb.ref(
    `${ds.rtdbPath}/${SYSTEM_CONFIG_COLLECTION}/${TOURNAMENTS_INDEX_DOC_ID}`
  );
  if (cleanMode === "all" || keepPortalItems.length === 0) {
    await idxRef.remove().catch(() => {});
  } else {
    await idxRef.set({ initialized: true, items: keepPortalItems, updatedAt: now }).catch(() => {});
  }

  ds.stats.rtdbWrites = (ds.stats.rtdbWrites || 0) + purgedSlugs.length + 1;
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
