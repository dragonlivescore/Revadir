/**
 * ============================================================================
 * BRANDING HELPERS (P2.1)
 * ============================================================================
 * Helper thuần để chuẩn hóa & đối chiếu Logo giải, Logo 2 đội, Banner và CLB
 * trước khi nạp toàn bộ chunk Admin.
 */

import {
  sanitizeLogoUrl,
  sanitizeBannerUrl,
  sanitizeBannerThumbUrl,
  normalizeBannerDisplayMode,
  normalizeBannerMetaPosition,
  normalizeBannerOverlaySize,
  normalizeBannerAspectRatio,
  normalizeTournamentLogoUrls,
  normalizeClubsList,
  sanitizeClubName
} from "../services/data-service.js";

export function extractLogoSettingsFromDraft(draft) {
  if (!draft || typeof draft !== "object") return null;
  const tournamentLogoUrls = normalizeTournamentLogoUrls(
    draft.tournamentLogoUrls,
    draft.tournamentLogoUrl
  );
  const bannerUrl = sanitizeBannerUrl(draft.bannerUrl);
  return {
    tournamentLogoUrls,
    tournamentLogoUrl: tournamentLogoUrls[0] || "",
    teamALogoUrl: sanitizeLogoUrl(draft.teamALogoUrl),
    teamBLogoUrl: sanitizeLogoUrl(draft.teamBLogoUrl),
    clubs: normalizeClubsList(draft.clubs),
    bannerUrl,
    bannerThumbUrl: bannerUrl ? sanitizeBannerThumbUrl(draft.bannerThumbUrl, bannerUrl) : "",
    bannerAspectRatio: bannerUrl ? normalizeBannerAspectRatio(draft.bannerAspectRatio) : 0,
    bannerDisplayMode: normalizeBannerDisplayMode(draft.bannerDisplayMode),
    bannerMetaPosition: normalizeBannerMetaPosition(draft.bannerMetaPosition),
    bannerOverlaySize: normalizeBannerOverlaySize(draft.bannerOverlaySize),
    bannerHideDefaultHeader: draft.bannerHideDefaultHeader !== false,
    bannerTvInterlude: draft.bannerTvInterlude !== false
  };
}

export function settingsMatchesLogoPatch(settings, patch) {
  if (!settings || !patch) return true;
  const curLogos = normalizeTournamentLogoUrls(
    settings.tournamentLogoUrls,
    settings.tournamentLogoUrl
  );
  if (JSON.stringify(curLogos) !== JSON.stringify(patch.tournamentLogoUrls || [])) return false;
  if (sanitizeLogoUrl(settings.tournamentLogoUrl) !== patch.tournamentLogoUrl) return false;
  if (sanitizeLogoUrl(settings.teamALogoUrl) !== patch.teamALogoUrl) return false;
  if (sanitizeLogoUrl(settings.teamBLogoUrl) !== patch.teamBLogoUrl) return false;
  if (sanitizeBannerUrl(settings.bannerUrl) !== patch.bannerUrl) return false;
  if (sanitizeBannerThumbUrl(settings.bannerThumbUrl, settings.bannerUrl) !== patch.bannerThumbUrl) return false;
  if (normalizeBannerAspectRatio(settings.bannerAspectRatio) !== patch.bannerAspectRatio) return false;
  if (normalizeBannerDisplayMode(settings.bannerDisplayMode) !== patch.bannerDisplayMode) return false;
  if (normalizeBannerMetaPosition(settings.bannerMetaPosition) !== patch.bannerMetaPosition) return false;
  if (normalizeBannerOverlaySize(settings.bannerOverlaySize) !== patch.bannerOverlaySize) return false;
  if ((settings.bannerHideDefaultHeader !== false) !== patch.bannerHideDefaultHeader) return false;
  if ((settings.bannerTvInterlude !== false) !== patch.bannerTvInterlude) return false;
  return JSON.stringify(normalizeClubsList(settings.clubs)) === JSON.stringify(patch.clubs);
}

export function buildPendingClubsSnapshotFromPlayers(players, flightId = "") {
  const byId = new Map();
  const byName = new Map();
  if (Array.isArray(players)) {
    players.forEach((p) => {
      if (!p) return;
      const clubVal = sanitizeClubName(p.club);
      if (p.id) byId.set(p.id, clubVal);
      const normName = String(p.name || "").trim().toLowerCase();
      if (normName) byName.set(normName, clubVal);
    });
  }
  return { byId, byName, flightId };
}
