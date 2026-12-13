/**
 * ============================================================================
 * PRESENCE SERVICE (P2.3)
 * ============================================================================
 * Quản lý phiên heartbeat Caddie/Admin và thống kê người dùng/SSE đang kết nối.
 */

export class PresenceService {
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
    this.scheduler?.cancelGroup?.("presence");
    this.scheduler?.cancelGroup?.("stats");
    this.host?._stopRtdbPresenceHeartbeat?.();
    this.host?._stopRtdbPresenceWatch?.();
    this.activeSlug = "";
  }

  dispose() {
    this.stop();
    this.disposed = true;
  }

  getActiveCount() {
    return Number(this.host?.presenceStats?.total) || 0;
  }

  getState() {
    const stats = this.host?.presenceStats || {};
    return {
      name: "PresenceService",
      started: this.started,
      disposed: this.disposed,
      activeSlug: String(this.host?.tournamentSlug || this.activeSlug || ""),
      total: Number(stats.total) || 0,
      caddie: Number(stats.caddie) || 0,
      admin: Number(stats.admin) || 0,
      sseClients: Number(stats.sseClients ?? stats.wsTotal) || 0,
      activeTimers:
        (this.scheduler?.getActiveCount?.("presence") ?? 0) +
        (this.scheduler?.getActiveCount?.("stats") ?? 0)
    };
  }
}
