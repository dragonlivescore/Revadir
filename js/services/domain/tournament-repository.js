/**
 * ============================================================================
 * TOURNAMENT REPOSITORY (P2.3)
 * ============================================================================
 * Quản lý state giải đấu đang mở, entity map theo ID, revision & persistence
 * tách khỏi singleton `DataService` thông qua dependency injection `{ host, scheduler }`.
 */

export class TournamentRepository {
  constructor({ host = null, scheduler = null } = {}) {
    this.host = host;
    this.scheduler = scheduler;
    this.started = false;
    this.disposed = false;
    this.activeSlug = "";
  }

  start(slug = "") {
    if (this.disposed) this.disposed = false;
    this.activeSlug = String(slug || this.host?.tournamentSlug || "");
    this.started = true;
    return this;
  }

  stop() {
    this.started = false;
    this.scheduler?.cancelGroup?.("persistence");
    this.flushPersistence();
    this.activeSlug = "";
  }

  dispose() {
    this.stop();
    this.clearVolatileCaches();
    this.disposed = true;
  }

  getCurrentSlug() {
    return String(this.host?.tournamentSlug || this.activeSlug || "");
  }

  getRevision() {
    return Math.max(0, Number(this.host?._tournamentRevision || this.host?._currentData?.revision || 0));
  }

  getCurrentTournament() {
    return this.host?._currentData || null;
  }

  getEntity(kind, id) {
    const bucket = kind === "match" ? "matches" : "flights";
    const map = this.host?._entityMap?.[bucket];
    if (map instanceof Map && map.has(id)) {
      return map.get(id);
    }
    const list = this.host?._currentData?.[bucket];
    return Array.isArray(list) ? list.find((item) => item && item.id === id) || null : null;
  }

  setCachedData(data) {
    if (!this.host || !data) return null;
    this.host._currentData = data;
    return data;
  }

  flushPersistence() {
    if (typeof this.host?.flushPendingPersistence === "function") {
      return this.host.flushPendingPersistence();
    }
    return false;
  }

  clearVolatileCaches() {
    if (!this.host) return;
    this.host._etagCache?.clear?.();
    this.host._portalPageCache?.clear?.();
    this.host._lastServerEntityRev?.clear?.();
    this.host._entityMap?.flights?.clear?.();
    this.host._entityMap?.matches?.clear?.();
  }

  getState() {
    return {
      name: "TournamentRepository",
      started: this.started,
      disposed: this.disposed,
      activeSlug: this.getCurrentSlug(),
      revision: this.getRevision(),
      hasCurrentData: Boolean(this.host?._currentData),
      flightCount: Array.isArray(this.host?._currentData?.flights) ? this.host._currentData.flights.length : 0,
      matchCount: Array.isArray(this.host?._currentData?.matches) ? this.host._currentData.matches.length : 0
    };
  }
}
