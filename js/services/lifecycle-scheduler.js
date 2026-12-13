/**
 * ============================================================================
 * CENTRALIZED LIFECYCLE SCHEDULER & DISPOSER (P2.2)
 * ============================================================================
 * Quản lý tập trung toàn bộ timer (`setTimeout`, `setInterval`) và `AbortController`
 * cho polling, presence, stats, backup, ops refresh, persistence và TV mode:
 * - Chống tạo timer trùng cùng key (`scheduleTimeout` / `scheduleInterval` tự hủy bản cũ).
 * - Hỗ trợ pause/resume tự động khi tab ẩn (`pauseWhenHidden`) hoặc idle (`pauseWhenIdle`).
 * - Hỗ trợ hủy theo nhóm (`cancelGroup("tv")`, `cancelGroup("sync")`, ...).
 * - Theo dõi `activeTimerCount` / `getSnapshot()` phục vụ Ops Monitor & test transition.
 */

export class LifecycleScheduler {
  constructor() {
    this._timers = new Map();
    this._abortControllers = new Map();
    this._hidden =
      typeof document !== "undefined" ? Boolean(document.hidden) : false;
    this._idle = false;
    this._boundVisibilityHandler = null;
    this._nextSeq = 1;
  }

  _shouldPauseEntry(entry) {
    if (!entry) return false;
    if (entry.pauseWhenHidden && this._hidden) return true;
    if (entry.pauseWhenIdle && this._idle) return true;
    return false;
  }

  _clearNativeHandle(entry) {
    if (!entry || entry.handle == null) return;
    if (entry.kind === "interval") {
      clearInterval(entry.handle);
    } else {
      clearTimeout(entry.handle);
    }
    entry.handle = null;
  }

  _armEntry(entry) {
    if (!entry || entry.disposed) return;
    this._clearNativeHandle(entry);

    if (this._shouldPauseEntry(entry)) {
      entry.paused = true;
      return;
    }

    entry.paused = false;
    const mySeq = entry.seq;

    if (entry.kind === "interval") {
      entry.handle = setInterval(() => {
        const current = this._timers.get(entry.key);
        if (!current || current.seq !== mySeq || current.disposed) return;
        if (this._shouldPauseEntry(current)) {
          this._clearNativeHandle(current);
          current.paused = true;
          return;
        }
        current.fn();
      }, entry.delayMs);
      return;
    }

    const remainingMs =
      entry.remainingMs != null ? Math.max(0, entry.remainingMs) : entry.delayMs;

    entry.remainingMs = remainingMs;
    entry.armedAt = Date.now();
    entry.handle = setTimeout(() => {
      const current = this._timers.get(entry.key);
      if (!current || current.seq !== mySeq || current.disposed) return;
      this._timers.delete(entry.key);
      current.handle = null;
      current.fn();
    }, remainingMs);
  }

  scheduleTimeout(key, fn, delayMs = 0, options = {}) {
    const cleanKey = String(key || "");
    if (!cleanKey || typeof fn !== "function") return () => {};

    this.cancelTimer(cleanKey);

    const entry = {
      key: cleanKey,
      seq: this._nextSeq++,
      kind: "timeout",
      fn,
      delayMs: Math.max(0, Number(delayMs) || 0),
      remainingMs: Math.max(0, Number(delayMs) || 0),
      armedAt: Date.now(),
      pausedAt: 0,
      group: String(options.group || "default"),
      pauseWhenHidden: Boolean(options.pauseWhenHidden),
      pauseWhenIdle: Boolean(options.pauseWhenIdle),
      paused: false,
      disposed: false,
      handle: null
    };

    this._timers.set(cleanKey, entry);
    this._armEntry(entry);

    return () => {
      const current = this._timers.get(cleanKey);
      if (current && current.seq === entry.seq) {
        this.cancelTimer(cleanKey);
      }
    };
  }

  scheduleInterval(key, fn, intervalMs = 1000, options = {}) {
    const cleanKey = String(key || "");
    if (!cleanKey || typeof fn !== "function") return () => {};

    this.cancelTimer(cleanKey);

    const entry = {
      key: cleanKey,
      seq: this._nextSeq++,
      kind: "interval",
      fn,
      delayMs: Math.max(10, Number(intervalMs) || 1000),
      remainingMs: null,
      armedAt: Date.now(),
      pausedAt: 0,
      group: String(options.group || "default"),
      pauseWhenHidden: Boolean(options.pauseWhenHidden),
      pauseWhenIdle: Boolean(options.pauseWhenIdle),
      paused: false,
      disposed: false,
      handle: null
    };

    this._timers.set(cleanKey, entry);
    this._armEntry(entry);

    return () => {
      const current = this._timers.get(cleanKey);
      if (current && current.seq === entry.seq) {
        this.cancelTimer(cleanKey);
      }
    };
  }

  cancelTimer(key) {
    const cleanKey = String(key || "");
    const entry = this._timers.get(cleanKey);
    if (!entry) return false;
    entry.disposed = true;
    this._clearNativeHandle(entry);
    this._timers.delete(cleanKey);
    return true;
  }

  cancel(key) {
    const timerCancelled = this.cancelTimer(key);
    const aborted = this.abort(key);
    return timerCancelled || aborted;
  }

  cancelGroup(group) {
    const cleanGroup = String(group || "default");
    let count = 0;
    for (const [key, entry] of Array.from(this._timers.entries())) {
      if (entry.group === cleanGroup) {
        if (this.cancelTimer(key)) count++;
      }
    }
    count += this.abortGroup(cleanGroup);
    return count;
  }

  createAbortController(key, options = {}) {
    const cleanKey = String(key || "");
    if (cleanKey) {
      this.abort(cleanKey);
    }
    if (typeof AbortController === "undefined") {
      return {
        signal: undefined,
        aborted: false,
        abort() {
          this.aborted = true;
        }
      };
    }
    const controller = new AbortController();
    if (cleanKey) {
      this._abortControllers.set(cleanKey, {
        key: cleanKey,
        controller,
        group: String(options.group || "default"),
        createdAt: Date.now()
      });
    }
    return controller;
  }

  releaseAbortController(key, controller = null) {
    const cleanKey = String(key || "");
    const existing = this._abortControllers.get(cleanKey);
    if (!existing) return false;
    if (controller && existing.controller !== controller) return false;
    this._abortControllers.delete(cleanKey);
    return true;
  }

  abort(key) {
    const cleanKey = String(key || "");
    const existing = this._abortControllers.get(cleanKey);
    if (!existing) return false;
    this._abortControllers.delete(cleanKey);
    try {
      if (!existing.controller.signal?.aborted) {
        existing.controller.abort();
      }
    } catch (_) {}
    return true;
  }

  abortGroup(group) {
    const cleanGroup = String(group || "default");
    let count = 0;
    for (const [key, entry] of Array.from(this._abortControllers.entries())) {
      if (entry.group === cleanGroup) {
        if (this.abort(key)) count++;
      }
    }
    return count;
  }

  _reconcilePauseState() {
    const now = Date.now();
    for (const entry of this._timers.values()) {
      if (entry.disposed) continue;
      const shouldPause = this._shouldPauseEntry(entry);
      if (shouldPause && !entry.paused) {
        if (entry.kind === "timeout") {
          const base = entry.remainingMs != null ? entry.remainingMs : entry.delayMs;
          const elapsed = Math.max(0, now - (entry.armedAt || now));
          entry.remainingMs = Math.max(0, base - elapsed);
          entry.pausedAt = now;
        }
        this._clearNativeHandle(entry);
        entry.paused = true;
      } else if (!shouldPause && entry.paused) {
        entry.paused = false;
        if (entry.kind === "timeout") {
          entry.pausedAt = 0;
        }
        this._armEntry(entry);
      }
    }
  }

  setHidden(isHidden) {
    const next = Boolean(isHidden);
    if (next === this._hidden) return;
    this._hidden = next;
    this._reconcilePauseState();
  }

  setIdle(isIdle) {
    const next = Boolean(isIdle);
    if (next === this._idle) return;
    this._idle = next;
    this._reconcilePauseState();
  }

  bindLifecycleEvents() {
    if (this._boundVisibilityHandler || typeof document === "undefined" || typeof document.addEventListener !== "function") {
      return false;
    }
    this._hidden = Boolean(document.hidden);
    this._boundVisibilityHandler = () => {
      this.setHidden(Boolean(document.hidden));
    };
    document.addEventListener("visibilitychange", this._boundVisibilityHandler);
    return true;
  }

  unbindLifecycleEvents() {
    if (!this._boundVisibilityHandler || typeof document === "undefined" || typeof document.removeEventListener !== "function") {
      this._boundVisibilityHandler = null;
      return false;
    }
    document.removeEventListener("visibilitychange", this._boundVisibilityHandler);
    this._boundVisibilityHandler = null;
    return true;
  }

  getHandle(key) {
    return this._timers.get(String(key || ""))?.handle ?? null;
  }

  getActiveCount(group = null) {
    if (!group) return this._timers.size;
    const cleanGroup = String(group);
    let count = 0;
    for (const entry of this._timers.values()) {
      if (entry.group === cleanGroup) count++;
    }
    return count;
  }

  getSnapshot() {
    const byGroup = {};
    let pausedTimerCount = 0;
    const keys = [];
    for (const [key, entry] of this._timers.entries()) {
      keys.push(key);
      if (entry.paused) pausedTimerCount++;
      byGroup[entry.group] = (byGroup[entry.group] || 0) + 1;
    }
    return {
      activeTimerCount: this._timers.size,
      runningTimerCount: Math.max(0, this._timers.size - pausedTimerCount),
      pausedTimerCount,
      activeAbortCount: this._abortControllers.size,
      byGroup,
      keys,
      hidden: this._hidden,
      idle: this._idle
    };
  }

  disposeAll() {
    for (const key of Array.from(this._timers.keys())) {
      this.cancelTimer(key);
    }
    for (const key of Array.from(this._abortControllers.keys())) {
      this.abort(key);
    }
    this.unbindLifecycleEvents();
  }
}

export const appScheduler = new LifecycleScheduler();
