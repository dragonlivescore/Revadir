/**
 * ============================================================================
 * AUDIT REPOSITORY (P2.3)
 * ============================================================================
 * Quản lý ghi append-only audit log, hàng đợi audit pending và cache đã ghi.
 */

export class AuditRepository {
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
    this.activeSlug = "";
  }

  dispose() {
    this.stop();
    this.host?._writtenAuditEventIds?.clear?.();
    this.disposed = true;
  }

  writeEvent(input) {
    if (typeof this.host?.recordAuditEvent === "function") {
      return this.host.recordAuditEvent(input);
    }
    return Promise.resolve(null);
  }

  flushPending(slug = this.host?.tournamentSlug) {
    if (typeof this.host?.flushPendingAuditEvents === "function") {
      return this.host.flushPendingAuditEvents(slug);
    }
    return Promise.resolve(0);
  }

  getLocalLogs(slug = this.host?.tournamentSlug) {
    if (typeof this.host?.getLocalAuditLogs === "function") {
      return this.host.getLocalAuditLogs(slug);
    }
    return [];
  }

  getState() {
    return {
      name: "AuditRepository",
      started: this.started,
      disposed: this.disposed,
      activeSlug: String(this.host?.tournamentSlug || this.activeSlug || ""),
      localLogCount: this.getLocalLogs().length,
      flushing: Boolean(this.host?._flushingAuditQueue),
      hasWarning: Boolean(this.host?.lastAuditWarning)
    };
  }
}
