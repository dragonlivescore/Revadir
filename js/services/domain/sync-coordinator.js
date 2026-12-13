/**
 * ============================================================================
 * SYNC COORDINATOR (P2.3)
 * ============================================================================
 * Điều phối vòng đời kết nối transport (PocketBase SSE/Edge REST vs RTDB),
 * context hiện tại và hủy timer/request đang chạy khi chuyển route/engine.
 */

export class SyncCoordinator {
  constructor({ host = null, scheduler = null } = {}) {
    this.host = host;
    this.scheduler = scheduler;
    this.started = false;
    this.disposed = false;
    this.activeSlug = "";
  }

  start(slug = "", callbacks = null) {
    if (this.disposed) this.disposed = false;
    const cleanSlug = String(slug || this.host?.tournamentSlug || "");
    if (callbacks && typeof callbacks === "object" && typeof this.host?.connectTournament === "function") {
      this.activeSlug = cleanSlug;
      this.started = true;
      return this.host.connectTournament(cleanSlug, callbacks);
    }
    this.activeSlug = cleanSlug;
    this.started = true;
    return this;
  }

  stop() {
    this.started = false;
    this.abortInFlight();
    this.scheduler?.cancelGroup?.("sync");
    this.host?._teardownActiveTransport?.();
    this.activeSlug = "";
  }

  dispose() {
    this.stop();
    this.disposed = true;
  }

  setContext(ctx = {}) {
    if (typeof this.host?.setClientContext === "function") {
      return this.host.setClientContext(ctx);
    }
    if (this.host) {
      this.host.clientContext = { ...(this.host.clientContext || {}), ...ctx };
    }
    return this.host?.clientContext || null;
  }

  manualRefresh() {
    if (typeof this.host?.manualRefresh === "function") {
      return this.host.manualRefresh();
    }
    return Promise.resolve({ ok: false, throttled: false });
  }

  abortInFlight() {
    this.scheduler?.abortGroup?.("sync");
  }

  getState() {
    return {
      name: "SyncCoordinator",
      started: this.started,
      disposed: this.disposed,
      activeSlug: String(this.host?.tournamentSlug || this.activeSlug || ""),
      mode: String(this.host?.mode || "local"),
      engine: String(this.host?.engine || "local"),
      pbTransportMode: String(this.host?._pbTransportMode || ""),
      rtdbTransportMode: String(this.host?._rtdbTransportMode || ""),
      activeSyncTimers: this.scheduler?.getActiveCount?.("sync") ?? 0
    };
  }
}
