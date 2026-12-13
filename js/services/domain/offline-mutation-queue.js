/**
 * ============================================================================
 * OFFLINE MUTATION QUEUE SERVICE (P2.3)
 * ============================================================================
 * Bao bọc hàng đợi lưu điểm ngoại tuyến, history mutation bị từ chối và retry timer.
 */

export class OfflineMutationQueue {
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
    this.scheduler?.cancelGroup?.("offline");
    if (this.host) {
      this.host._offlineFlushTimer = null;
    }
    this.activeSlug = "";
  }

  dispose() {
    this.stop();
    this.disposed = true;
  }

  getPendingCount(slug = this.host?.tournamentSlug) {
    if (typeof this.host?.getOfflineQueueCount === "function") {
      return this.host.getOfflineQueueCount(slug);
    }
    return Array.isArray(this.host?.offlineQueue) ? this.host.offlineQueue.length : 0;
  }

  getRejected(slug = this.host?.tournamentSlug) {
    if (typeof this.host?.getRejectedOfflineMutations === "function") {
      return this.host.getRejectedOfflineMutations(slug);
    }
    return [];
  }

  flush() {
    if (typeof this.host?.flushOfflineQueue === "function") {
      return this.host.flushOfflineQueue();
    }
    return Promise.resolve({ flushed: 0, rejected: 0 });
  }

  scheduleFlush(delayMs, opts = {}) {
    if (typeof this.host?._scheduleOfflineQueueFlush === "function") {
      return this.host._scheduleOfflineQueueFlush(delayMs, opts);
    }
    return undefined;
  }

  getTelemetry(slug = this.host?.tournamentSlug) {
    const queue = typeof this.host?._readOfflineQueue === "function" ? this.host._readOfflineQueue(slug) : [];
    const rejected = this.getRejected(slug);
    return {
      pendingCount: Array.isArray(queue) ? queue.length : 0,
      rejectedCount: Array.isArray(rejected) ? rejected.length : 0,
      flushing: Boolean(this.host?._flushingOfflineQueue),
      timerReason: String(this.host?._offlineFlushTimerReason || "")
    };
  }

  getState() {
    return {
      name: "OfflineMutationQueue",
      started: this.started,
      disposed: this.disposed,
      activeSlug: String(this.host?.tournamentSlug || this.activeSlug || ""),
      ...this.getTelemetry()
    };
  }
}
