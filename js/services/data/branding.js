/**
 * Chuẩn hóa & bảo toàn Logo giải đấu, Logo 2 đội, danh sách CLB và trường `club` của Golfer.
 */

const MAX_LOGO_URL_LENGTH = 260000;
export const MAX_TOURNAMENT_LOGOS = 4;
export const MAX_BANNER_URL_LENGTH = 360000;
export const MAX_BANNER_THUMB_LENGTH = 60000;
export const BANNER_WIDE_RATIO_THRESHOLD = 2.1;

function sanitizeImageUrlWithLimit(raw, maxLen) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s || s.length > maxLen) return "";
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(s)) {
    return s.replace(/\s+/g, "");
  }
  if (/^https?:\/\/[^\s"'<>]+$/i.test(s)) {
    return s;
  }
  if (/^\/[^\s"'<>]+$/.test(s)) {
    return s;
  }
  return "";
}

export function sanitizeLogoUrl(raw) {
  return sanitizeImageUrlWithLimit(raw, MAX_LOGO_URL_LENGTH);
}

export function sanitizeBannerUrl(raw) {
  return sanitizeImageUrlWithLimit(raw, MAX_BANNER_URL_LENGTH);
}

export function sanitizeBannerThumbUrl(raw, fallbackBannerUrl = "") {
  const direct = sanitizeImageUrlWithLimit(raw, MAX_BANNER_THUMB_LENGTH);
  if (direct) return direct;
  const fallback = sanitizeBannerUrl(fallbackBannerUrl);
  if (fallback && !/^data:image\//i.test(fallback)) {
    return fallback;
  }
  return "";
}

export function normalizeBannerDisplayMode(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "split" || s === "full" || s === "overlay" || s === "auto") return s;
  return "auto";
}

export function normalizeBannerMetaPosition(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "corners" || s === "top_left" || s === "top_right" || s === "bar") return s;
  return "corners";
}

export function normalizeBannerOverlaySize(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "compact" || s === "standard" || s === "tall") return s;
  return "standard";
}

export function normalizeBannerAspectRatio(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0.4 || n > 8.0) return 0;
  return Math.round(n * 100) / 100;
}

export function resolveEffectiveBannerLayout(displayMode = "auto", aspectRatio = 0) {
  const mode = normalizeBannerDisplayMode(displayMode);
  if (mode === "overlay") return "overlay";
  if (mode === "full") return "full";
  if (mode === "split") return "split";
  const ratio = normalizeBannerAspectRatio(aspectRatio);
  return ratio > BANNER_WIDE_RATIO_THRESHOLD ? "full" : "split";
}

export function normalizeTournamentLogoUrls(rawList, legacySingleUrl = "") {
  const hasExplicitList =
    Array.isArray(rawList) || (rawList && typeof rawList === "object");
  let rawItems = [];
  if (Array.isArray(rawList)) {
    rawItems = rawList;
  } else if (rawList && typeof rawList === "object") {
    rawItems = Object.keys(rawList)
      .sort((a, b) => Number(a) - Number(b))
      .map((k) => rawList[k]);
  }
  const clean = [];
  for (const item of rawItems) {
    const safe = sanitizeLogoUrl(item);
    if (safe) {
      clean.push(safe);
      if (clean.length >= MAX_TOURNAMENT_LOGOS) break;
    }
  }
  if (!hasExplicitList && clean.length === 0) {
    const legacy = sanitizeLogoUrl(legacySingleUrl);
    if (legacy) clean.push(legacy);
  }
  return clean;
}

export function sanitizeClubName(raw) {
  return String(raw == null ? "" : raw).trim().slice(0, 80);
}

export function normalizeClubsList(rawClubs) {
  if (!Array.isArray(rawClubs)) return [];
  const seen = new Set();
  const out = [];
  rawClubs.forEach((c, idx) => {
    if (!c || typeof c !== "object") return;
    const name = sanitizeClubName(c.name);
    const logoUrl = sanitizeLogoUrl(c.logoUrl);
    if (!name && !logoUrl) return;
    let id = String(c.id || `club_${idx + 1}`).trim() || `club_${idx + 1}`;
    while (seen.has(id)) id = `${id}_${idx + 1}`;
    seen.add(id);
    out.push({ id, name, logoUrl });
  });
  return out;
}

export function applyLogoFieldsToSettings(targetSettings, sourceSettings = null, pendingPatch = null) {
  if (!targetSettings || typeof targetSettings !== "object") return targetSettings;
  const src = sourceSettings && typeof sourceSettings === "object" ? sourceSettings : targetSettings;
  const rawLogosList = pendingPatch
    ? pendingPatch.tournamentLogoUrls
    : src.tournamentLogoUrls !== undefined
      ? src.tournamentLogoUrls
      : src.tournamentLogoUrl !== undefined
        ? undefined
        : targetSettings.tournamentLogoUrls;
  const rawLegacySingle = pendingPatch
    ? pendingPatch.tournamentLogoUrl
    : src.tournamentLogoUrl !== undefined
      ? src.tournamentLogoUrl
      : targetSettings.tournamentLogoUrl;
  const normalizedLogos = normalizeTournamentLogoUrls(rawLogosList, rawLegacySingle);
  targetSettings.tournamentLogoUrls = normalizedLogos;
  targetSettings.tournamentLogoUrl = normalizedLogos[0] || "";
  targetSettings.teamALogoUrl = sanitizeLogoUrl(
    pendingPatch ? pendingPatch.teamALogoUrl : src.teamALogoUrl ?? targetSettings.teamALogoUrl
  );
  targetSettings.teamBLogoUrl = sanitizeLogoUrl(
    pendingPatch ? pendingPatch.teamBLogoUrl : src.teamBLogoUrl ?? targetSettings.teamBLogoUrl
  );
  targetSettings.clubs = normalizeClubsList(
    pendingPatch ? pendingPatch.clubs : src.clubs ?? targetSettings.clubs
  );
  const rawBannerUrl = pendingPatch
    ? pendingPatch.bannerUrl
    : src.bannerUrl !== undefined
      ? src.bannerUrl
      : targetSettings.bannerUrl;
  const cleanBannerUrl = sanitizeBannerUrl(rawBannerUrl);
  targetSettings.bannerUrl = cleanBannerUrl;
  const rawBannerThumb = pendingPatch
    ? pendingPatch.bannerThumbUrl
    : src.bannerThumbUrl !== undefined
      ? src.bannerThumbUrl
      : targetSettings.bannerThumbUrl;
  targetSettings.bannerThumbUrl = cleanBannerUrl
    ? sanitizeBannerThumbUrl(rawBannerThumb, cleanBannerUrl)
    : "";
  const rawBannerRatio = pendingPatch
    ? pendingPatch.bannerAspectRatio
    : src.bannerAspectRatio !== undefined
      ? src.bannerAspectRatio
      : targetSettings.bannerAspectRatio;
  targetSettings.bannerAspectRatio = cleanBannerUrl
    ? normalizeBannerAspectRatio(rawBannerRatio)
    : 0;
  const rawBannerMode = pendingPatch
    ? pendingPatch.bannerDisplayMode
    : src.bannerDisplayMode !== undefined
      ? src.bannerDisplayMode
      : targetSettings.bannerDisplayMode;
  targetSettings.bannerDisplayMode = normalizeBannerDisplayMode(rawBannerMode);
  const rawMetaPos = pendingPatch
    ? pendingPatch.bannerMetaPosition
    : src.bannerMetaPosition !== undefined
      ? src.bannerMetaPosition
      : targetSettings.bannerMetaPosition;
  targetSettings.bannerMetaPosition = normalizeBannerMetaPosition(rawMetaPos);
  const rawOverlaySize = pendingPatch
    ? pendingPatch.bannerOverlaySize
    : src.bannerOverlaySize !== undefined
      ? src.bannerOverlaySize
      : targetSettings.bannerOverlaySize;
  targetSettings.bannerOverlaySize = normalizeBannerOverlaySize(rawOverlaySize);
  const rawHideHeader = pendingPatch
    ? pendingPatch.bannerHideDefaultHeader
    : src.bannerHideDefaultHeader !== undefined
      ? src.bannerHideDefaultHeader
      : targetSettings.bannerHideDefaultHeader;
  targetSettings.bannerHideDefaultHeader = rawHideHeader !== false;
  const rawTvInterlude = pendingPatch
    ? pendingPatch.bannerTvInterlude
    : src.bannerTvInterlude !== undefined
      ? src.bannerTvInterlude
      : targetSettings.bannerTvInterlude;
  targetSettings.bannerTvInterlude = rawTvInterlude !== false;
  return targetSettings;
}

export function enrichPlayersWithClub(normalizedPlayers, rawPlayers = null, pendingClubsMap = null, flightId = "") {
  if (!Array.isArray(normalizedPlayers)) return [];
  const srcList = Array.isArray(rawPlayers) ? rawPlayers : [];
  const usePending = Boolean(
    pendingClubsMap &&
      (!pendingClubsMap.flightId || !flightId || pendingClubsMap.flightId === flightId)
  );

  return normalizedPlayers.map((p, idx) => {
    if (!p || typeof p !== "object") return p;
    let clubVal = p.club;
    const src = srcList.find((rp) => rp && rp.id && p.id && rp.id === p.id) || srcList[idx];
    if (src && src.club !== undefined) {
      clubVal = src.club;
    }
    if (usePending) {
      const normName = String(p.name || "").trim().toLowerCase();
      if (p.id && pendingClubsMap.byId && pendingClubsMap.byId.has(p.id)) {
        clubVal = pendingClubsMap.byId.get(p.id);
      } else if (normName && pendingClubsMap.byName && pendingClubsMap.byName.has(normName)) {
        clubVal = pendingClubsMap.byName.get(normName);
      }
    }
    return {
      ...p,
      club: sanitizeClubName(clubVal)
    };
  });
}

export function enrichTournamentWithLogosAndClubs(normalized, raw, pendingSettingsPatch = null, pendingClubsMap = null) {
  if (!normalized || typeof normalized !== "object") return normalized;
  if (normalized.settings && typeof normalized.settings === "object") {
    applyLogoFieldsToSettings(normalized.settings, raw?.settings || normalized.settings, pendingSettingsPatch);
  }
  if (Array.isArray(normalized.flights)) {
    const rawFlights = Array.isArray(raw?.flights)
      ? raw.flights
      : raw?.flights && typeof raw.flights === "object"
        ? Object.entries(raw.flights).map(([id, f]) => (f && typeof f === "object" ? { id, ...f } : null)).filter(Boolean)
        : [];
    normalized.flights = normalized.flights.map((fl, fIdx) => {
      if (!fl || typeof fl !== "object") return fl;
      const rawFl = rawFlights.find((rf) => rf && rf.id && fl.id && rf.id === fl.id) || rawFlights[fIdx];
      return {
        ...fl,
        players: enrichPlayersWithClub(fl.players, rawFl?.players || fl.players, pendingClubsMap, fl.id || "")
      };
    });
  }
  return normalized;
}

function isPlainDataObject(val) {
  return Boolean(val && typeof val === "object" && !Array.isArray(val) && !(val instanceof Date));
}

function isSettingsLikeObject(obj) {
  return (
    isPlainDataObject(obj) &&
    ("formatType" in obj || "courseCombo" in obj || "teamAName" in obj || "divisions" in obj)
  );
}

function patchArgWithPendingContext(arg, pendingSettingsPatch, pendingClubsMap) {
  if (!arg || typeof arg !== "object") return arg;
  if (Array.isArray(arg)) {
    if (pendingClubsMap && arg.length > 0 && isPlainDataObject(arg[0]) && Array.isArray(arg[0].players)) {
      return arg.map((fl) => ({
        ...fl,
        players: enrichPlayersWithClub(fl.players, fl.players, pendingClubsMap, fl.id || "")
      }));
    }
    return arg;
  }
  if (!isPlainDataObject(arg)) return arg;

  let cloned = arg;
  if (pendingSettingsPatch) {
    if (isPlainDataObject(arg.settings)) {
      cloned = {
        ...cloned,
        settings: applyLogoFieldsToSettings({ ...arg.settings }, arg.settings, pendingSettingsPatch)
      };
    } else if (isSettingsLikeObject(arg)) {
      cloned = applyLogoFieldsToSettings({ ...cloned }, arg, pendingSettingsPatch);
    }
  }
  if (pendingClubsMap) {
    if (Array.isArray(cloned.flights)) {
      cloned = {
        ...cloned,
        flights: cloned.flights.map((fl) =>
          isPlainDataObject(fl) && Array.isArray(fl.players)
            ? {
                ...fl,
                players: enrichPlayersWithClub(fl.players, fl.players, pendingClubsMap, fl.id || "")
              }
            : fl
        )
      };
    } else if (Array.isArray(cloned.players)) {
      cloned = {
        ...cloned,
        players: enrichPlayersWithClub(cloned.players, cloned.players, pendingClubsMap, cloned.id || "")
      };
    }
  }
  return cloned;
}

/**
 * Gắn lớp bảo vệ logo & trường `club` lên các phương thức normalize / write / serialize của DataService.
 */
export function attachBrandingPreservation(service, mixinObjects = []) {
  const _origNormalizeFlightPlayers = service.normalizeFlightPlayers;
  service.normalizeFlightPlayers = function (rawPlayers, ...rest) {
    const baseList =
      typeof _origNormalizeFlightPlayers === "function"
        ? _origNormalizeFlightPlayers.call(this, rawPlayers, ...rest)
        : Array.isArray(rawPlayers)
          ? rawPlayers.map((p) => ({ ...p }))
          : [];
    return enrichPlayersWithClub(baseList, rawPlayers, this._pendingFlightClubsMap);
  };

  const _origNormalizeTournament = service.normalizeTournament;
  if (typeof _origNormalizeTournament === "function") {
    service.normalizeTournament = function (raw, ...rest) {
      const res = _origNormalizeTournament.call(this, raw, ...rest);
      return enrichTournamentWithLogosAndClubs(
        res,
        raw,
        this._pendingSettingsLogoPatch,
        this._pendingFlightClubsMap
      );
    };
  }

  const _origNormalizeSettings = service.normalizeSettings;
  if (typeof _origNormalizeSettings === "function") {
    service.normalizeSettings = function (rawSettings, ...rest) {
      const res = _origNormalizeSettings.call(this, rawSettings, ...rest);
      return applyLogoFieldsToSettings(res, rawSettings, this._pendingSettingsLogoPatch);
    };
  }

  const wrappedKeys = new Set([
    "normalizeFlightPlayers",
    "normalizeTournament",
    "normalizeSettings",
    "normalizeFlight",
    "normalizeFlights"
  ]);

  mixinObjects.forEach((mixinObj) => {
    if (!mixinObj || typeof mixinObj !== "object") return;
    Object.keys(mixinObj).forEach((key) => {
      if (wrappedKeys.has(key) || typeof service[key] !== "function") return;
      const isWriteMethod = /^(save|update|create|upsert|replace|import|write|persist)/i.test(key);
      const isPackMethod = /^(pack|strip|build|serialize|clone)/i.test(key);
      if (!isWriteMethod && !isPackMethod) return;

      wrappedKeys.add(key);
      const origFn = service[key];
      service[key] = function (...args) {
        if (isWriteMethod) {
          this._writeMutationSeq = (this._writeMutationSeq || 0) + 1;
        }
        const nextArgs =
          this._pendingSettingsLogoPatch || this._pendingFlightClubsMap
            ? args.map((a) =>
                patchArgWithPendingContext(a, this._pendingSettingsLogoPatch, this._pendingFlightClubsMap)
              )
            : args;

        const result = origFn.apply(this, nextArgs);

        if (isPackMethod && isPlainDataObject(result) && typeof result.then !== "function") {
          const srcArg = nextArgs.find(
            (a) =>
              isPlainDataObject(a) &&
              (isPlainDataObject(a.settings) || isSettingsLikeObject(a) || Array.isArray(a.flights) || Array.isArray(a.players))
          );
          if (srcArg) {
            if (isPlainDataObject(result.settings)) {
              applyLogoFieldsToSettings(
                result.settings,
                srcArg.settings || srcArg,
                this._pendingSettingsLogoPatch
              );
            } else if (isSettingsLikeObject(result)) {
              applyLogoFieldsToSettings(result, srcArg.settings || srcArg, this._pendingSettingsLogoPatch);
            }
            if (Array.isArray(result.flights)) {
              const srcFlights = Array.isArray(srcArg.flights) ? srcArg.flights : [];
              result.flights = result.flights.map((fl, fIdx) => {
                if (!isPlainDataObject(fl) || !Array.isArray(fl.players)) return fl;
                const srcFl = srcFlights.find((rf) => rf && rf.id && fl.id && rf.id === fl.id) || srcFlights[fIdx];
                return {
                  ...fl,
                  players: enrichPlayersWithClub(
                    fl.players,
                    srcFl?.players || fl.players,
                    this._pendingFlightClubsMap,
                    fl.id || ""
                  )
                };
              });
            } else if (Array.isArray(result.players)) {
              result.players = enrichPlayersWithClub(
                result.players,
                Array.isArray(srcArg.players) ? srcArg.players : result.players,
                this._pendingFlightClubsMap,
                result.id || srcArg.id || ""
              );
            }
          }
        }

        return result;
      };
    });
  });
}

export const brandingMixin = {
  async _persistLogoSettingsFallback(logoPatch) {
    if (!logoPatch || !this._currentData || !this._currentData.settings) return;
    const normalizedLogos = normalizeTournamentLogoUrls(
      logoPatch.tournamentLogoUrls,
      logoPatch.tournamentLogoUrl
    );
    const cleanBannerUrl = sanitizeBannerUrl(logoPatch.bannerUrl);
    const cleanPatch = {
      tournamentLogoUrls: normalizedLogos,
      tournamentLogoUrl: normalizedLogos[0] || "",
      teamALogoUrl: sanitizeLogoUrl(logoPatch.teamALogoUrl),
      teamBLogoUrl: sanitizeLogoUrl(logoPatch.teamBLogoUrl),
      clubs: normalizeClubsList(logoPatch.clubs),
      bannerUrl: cleanBannerUrl,
      bannerThumbUrl: cleanBannerUrl
        ? sanitizeBannerThumbUrl(logoPatch.bannerThumbUrl, cleanBannerUrl)
        : "",
      bannerAspectRatio: cleanBannerUrl
        ? normalizeBannerAspectRatio(logoPatch.bannerAspectRatio)
        : 0,
      bannerDisplayMode: normalizeBannerDisplayMode(logoPatch.bannerDisplayMode),
      bannerMetaPosition: normalizeBannerMetaPosition(logoPatch.bannerMetaPosition),
      bannerOverlaySize: normalizeBannerOverlaySize(logoPatch.bannerOverlaySize),
      bannerHideDefaultHeader: logoPatch.bannerHideDefaultHeader !== false,
      bannerTvInterlude: logoPatch.bannerTvInterlude !== false
    };
    const nextSettings = applyLogoFieldsToSettings({ ...(this._currentData.settings || {}) }, cleanPatch, cleanPatch);
    this._currentData = {
      ...this._currentData,
      settings: nextSettings
    };

    try {
      const key = this.getCacheStorageKey();
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.settings) {
          applyLogoFieldsToSettings(parsed.settings, cleanPatch, cleanPatch);
          localStorage.setItem(key, JSON.stringify(parsed));
        }
      }
    } catch (e) {}

    if (this.mode === "firebase") {
      if (this.engine === "rtdb" && this.rtdbRef) {
        try {
          await this.rtdbRef.child("settings").update(cleanPatch);
          this.stats.rtdbWrites++;
          this._bumpStats();
        } catch (e) {}
      } else if (this.engine === "pocketbase" && this.isPocketBaseConfigured()) {
        try {
          await this._writeFullTournamentToPocketBase(this.tournamentSlug, this._currentData, {
            includeEntities: false,
            includePins: false
          });
        } catch (e) {}
      }
    }

    this._deliverData(this._currentData, true);
  },

  async _persistFlightClubsFallback(flightsToPatch) {
    if (!Array.isArray(flightsToPatch) || flightsToPatch.length === 0 || !this._currentData) return;
    const byId = new Map(flightsToPatch.map((f) => [f.id, f]));

    if (Array.isArray(this._currentData.flights)) {
      const nextFlights = this._currentData.flights.map((fl) => {
        const updated = byId.get(fl.id);
        if (!updated) return fl;
        const merged = { ...fl, players: enrichPlayersWithClub(fl.players, updated.players, null, fl.id) };
        if (this._shardedEntitiesCache?.flights?.[fl.id]) {
          this._shardedEntitiesCache.flights[fl.id] = {
            ...this._shardedEntitiesCache.flights[fl.id],
            players: merged.players
          };
        }
        return merged;
      });
      this._currentData = {
        ...this._currentData,
        flights: nextFlights
      };
    }

    try {
      const key = this.getCacheStorageKey();
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.flights)) {
          parsed.flights = parsed.flights.map((fl) => {
            const updated = byId.get(fl.id);
            return updated ? { ...fl, players: enrichPlayersWithClub(fl.players, updated.players, null, fl.id) } : fl;
          });
          localStorage.setItem(key, JSON.stringify(parsed));
        }
      }
    } catch (e) {}

    if (this.mode === "firebase") {
      if (this.engine === "rtdb" && this.rtdbRef) {
        try {
          const snap = await this.rtdbRef.child("flights").get();
          const val = snap.val();
          if (Array.isArray(val)) {
            const nextArr = val.map((fl) => {
              if (!fl || !byId.has(fl.id)) return fl;
              const curFl = (this._currentData.flights || []).find((x) => x.id === fl.id);
              return curFl ? { ...fl, players: curFl.players } : fl;
            });
            await this.rtdbRef.child("flights").set(nextArr);
            this.stats.rtdbWrites++;
            this._bumpStats();
          } else if (val && typeof val === "object") {
            const updates = {};
            flightsToPatch.forEach((fl) => {
              const curFl = (this._currentData.flights || []).find((x) => x.id === fl.id);
              if (curFl && val[fl.id]) {
                updates[`${fl.id}/players`] = curFl.players;
              }
            });
            if (Object.keys(updates).length > 0) {
              await this.rtdbRef.child("flights").update(updates);
              this.stats.rtdbWrites++;
              this._bumpStats();
            }
          }
        } catch (e) {}
      } else if (this.engine === "pocketbase" && this.isPocketBaseConfigured()) {
        try {
          const entities = [];
          flightsToPatch.forEach((fl) => {
            const curFl = (this._currentData.flights || []).find((x) => x.id === fl.id);
            if (!curFl || !Array.isArray(curFl.players)) return;
            const playerPatches = {};
            curFl.players.forEach((p) => {
              if (p?.id) playerPatches[p.id] = { club: sanitizeClubName(p.club) };
            });
            if (Object.keys(playerPatches).length > 0) {
              entities.push({
                entityType: "flight",
                entityId: curFl.id,
                action: "patch",
                playerPatches
              });
            }
          });
          if (entities.length > 0) {
            await this._writePocketBaseEntityMeta(this.tournamentSlug, { entities });
          }
        } catch (e) {}
      }
    }

    this._deliverData(this._currentData, true);
  }
};
