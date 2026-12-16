/**
 * ============================================================================
 * ENGINE FAILOVER CONTROLLER (P2.3)
 * ============================================================================
 * Quản lý state machine failover 2 chiều (PocketBase ⇄ RTDB), chuyển đổi DB
 * và kiểm tra parity dữ liệu giữa primary và standby.
 */

export class EngineFailoverController {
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
    if (this.host) {
      this.host._failoverInFlight = false;
    }
    this.activeSlug = "";
  }

  dispose() {
    this.stop();
    this.disposed = true;
  }

  getFailoverState() {
    return { ...(this.host?.failoverState || { status: "healthy" }) };
  }

  switchEngine(targetEngine, scopeOrOpts = "global", opts = {}) {
    if (typeof this.host?.switchDatabaseEngine === "function") {
      if (scopeOrOpts && typeof scopeOrOpts === "object") {
        const { scope = "global", ...rest } = scopeOrOpts;
        return this.host.switchDatabaseEngine(targetEngine, scope, rest);
      }
      return this.host.switchDatabaseEngine(targetEngine, scopeOrOpts, opts);
    }
    return Promise.resolve({ ok: false });
  }

  rollback() {
    if (typeof this.host?.rollbackLastEngineSwitch === "function") {
      return this.host.rollbackLastEngineSwitch();
    }
    return Promise.resolve({ ok: false });
  }

  verifyParity() {
    if (typeof this.host?.verifyEngineParity === "function") {
      return this.host.verifyEngineParity();
    }
    return Promise.resolve(null);
  }

  getState() {
    const fs = this.getFailoverState();
    return {
      name: "EngineFailoverController",
      started: this.started,
      disposed: this.disposed,
      activeSlug: String(this.host?.tournamentSlug || this.activeSlug || ""),
      engine: String(this.host?.engine || "local"),
      globalEngine: String(this.host?.globalEngine || ""),
      failoverStatus: String(fs.status || "healthy"),
      inFlight: Boolean(this.host?._failoverInFlight)
    };
  }
}
