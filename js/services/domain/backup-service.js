/**
 * ============================================================================
 * BACKUP SERVICE (P2.3)
 * ============================================================================
 * Quản lý snapshot cục bộ và bản sao lưu giải đấu trên Server (PocketBase / RTDB).
 */

export class BackupService {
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
    this.scheduler?.cancelGroup?.("backup");
    this.activeSlug = "";
  }

  dispose() {
    this.stop();
    this.disposed = true;
  }

  createLocalSnapshot(data, reason = "manual") {
    if (typeof this.host?.writeLocal === "function") {
      return this.host.writeLocal(data, { reason });
    }
    return null;
  }

  createServerBackup(dataOrOptions, label = "", silent = false) {
    if (typeof this.host?.saveServerBackup === "function") {
      if (dataOrOptions && typeof dataOrOptions === "object" && !Array.isArray(dataOrOptions) && !dataOrOptions.flights && !dataOrOptions.matches) {
        const opts = dataOrOptions;
        return this.host.saveServerBackup(
          opts.data || this.host._currentData,
          opts.label || "",
          Boolean(opts.silent)
        );
      }
      return this.host.saveServerBackup(dataOrOptions || this.host._currentData, label, silent);
    }
    if (typeof this.host?.createServerBackup === "function") {
      return this.host.createServerBackup(dataOrOptions, label, silent);
    }
    return Promise.resolve({ ok: false });
  }

  listServerBackups(limitCount = 20) {
    if (typeof this.host?.listServerBackups === "function") {
      const resolvedLimit =
        typeof limitCount === "number" && Number.isFinite(limitCount) && limitCount > 0
          ? limitCount
          : 20;
      return this.host.listServerBackups(resolvedLimit);
    }
    return Promise.resolve([]);
  }

  getState() {
    return {
      name: "BackupService",
      started: this.started,
      disposed: this.disposed,
      activeSlug: String(this.host?.tournamentSlug || this.activeSlug || ""),
      activeBackupTimers: this.scheduler?.getActiveCount?.("backup") ?? 0
    };
  }
}
