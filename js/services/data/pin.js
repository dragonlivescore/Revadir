/**
 * Xác thực mã PIN giải đấu (SHA-256 hash claims), kho PIN bí mật Admin & caddie_sessions.
 */

import { isStrokePlayFormat } from "../../engines/stroke-play-engine.js";
import { sha256Hex } from "../../utils/dom.js";
import { ERROR_CODES, createAppError } from "../../utils/errors.js";
import { createLogger } from "../../utils/logger.js";
import {
  PIN_HASH_NAMESPACE,
  sanitizeTournamentSlug,
  isTransientNetworkError
} from "./constants.js";

const log = createLogger("pin");

export const pinMixin = {
  _normalizePinValue(rawPin, isAdmin = false) {
    if (rawPin === null || rawPin === undefined) return "";
    const trimmed = String(rawPin).trim();
    if (!trimmed) return "";
    return isAdmin ? trimmed : trimmed.toUpperCase().replace(/\s+/g, "");
  },

  async computePinHash(slug, rawPin) {
    const cleanSlug = sanitizeTournamentSlug(slug);
    const cleanPin = this._normalizePinValue(rawPin, false);
    if (!cleanSlug || !cleanPin) return "";
    return sha256Hex(`${PIN_HASH_NAMESPACE}:${cleanSlug}:${cleanPin}`);
  },


  /**
   * Xác thực Mã PIN Giải đấu (dành cho cả `targetRole = "caddie"` lẫn `"admin"`):
   * - Trên giải `sharded_v2`: tra cứu trực tiếp document băm `pin_claims/{pinHash}` (1 read,
   *   không thể liệt kê danh sách PIN) và gắn phiên `caddie_sessions/{uid}` trên Server.
   * - Trên giải `legacy_v1` hoặc Local Mode: fallback an toàn để không làm gián đoạn giải cũ.
   */
  async verifyTournamentPin(rawPin, targetRole = "caddie") {
    const slug = sanitizeTournamentSlug(this.tournamentSlug);
    const tournament = this._currentData;
    if (!slug || !tournament) {
      return { ok: false, code: "NOT_READY", error: "Chưa tải xong dữ liệu giải đấu." };
    }

    const cleanPin = this._normalizePinValue(rawPin, targetRole === "admin");
    if (!cleanPin) {
      return { ok: false, code: "EMPTY_PIN", error: "Vui lòng nhập mã PIN!" };
    }

    const pinHash = await this.computePinHash(slug, cleanPin);

    // 0. PocketBase engine: xác thực trực tiếp qua POST /api/dgl/pin-login (1 HTTP call, cấp JWT token)
    if (this.engine === "pocketbase" && this.isPocketBaseConfigured()) {
      try {
        const pbAdapter = await this._loadPocketBaseAdapter();
        const res = await pbAdapter.loginWithPin(slug, cleanPin, targetRole);
        const claim = res?.claim || {};
        if (claim.entityPbId) {
          if (!this._pbEntityIdMap) this._pbEntityIdMap = { flights: {}, matches: {} };
          if (claim.entityType === "match") {
            this._pbEntityIdMap.matches[claim.entityId] = String(claim.entityPbId);
          } else if (claim.entityType === "flight") {
            this._pbEntityIdMap.flights[claim.entityId] = String(claim.entityPbId);
          }
        }
        if (claim.tournamentPbId) {
          this._pbTournamentId = String(claim.tournamentPbId);
        }
        return {
          ok: true,
          role: claim.role || targetRole,
          entityType: claim.entityType || (targetRole === "admin" ? "tournament" : "flight"),
          entityId: claim.entityId || (targetRole === "admin" ? "admin" : ""),
          pinHash: claim.pinHash || pinHash
        };
      } catch (err) {
        return {
          ok: false,
          code: err?.legacyCode || err?.standardCode || "PIN_INVALID",
          error: err?.userMessage || err?.message || "Mã PIN không chính xác!"
        };
      }
    }

    // 1. Kiểm tra qua `pin_claims/{pinHash}` trên Firebase RTDB (chuẩn Sharded v2)
    if (this.mode === "firebase" && pinHash) {
      const authRes = await this._ensureAuthUserForPinSession();
      const authUser = authRes?.user || null;
      let claim = null;
      let rtdbLookupError = null;

      const useRtdbRest = this._canUseAuthenticatedRtdbRest?.() && !this.rtdb?.isSocketActive?.();

      const lookupRtdbClaim = async () => {
        if (useRtdbRest) {
          try {
            const val = await this._rtdbRestGet(`${this.rtdbPath}/pin_claims/${slug}/${pinHash}`, {
              requireAuth: true,
              timeoutMs: 8000
            });
            this._bumpStats();
            return val && typeof val === "object" ? val : null;
          } catch (err) {
            rtdbLookupError = {
              code: String(err?.code || "RTDB_ERR"),
              message: String(err?.message || "")
            };
            log.warn("RTDB REST pin_claims lookup error", { details: rtdbLookupError });
            return null;
          }
        }
        if (!this.rtdb && this.isRtdbConfigured?.()) {
          await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
        }
        if (!this.rtdb) return null;
        try {
          const snap = await this.rtdb.ref(`${this.rtdbPath}/pin_claims/${slug}/${pinHash}`).get();
          this.stats.rtdbEvents++;
          this._bumpStats();
          return snap.exists() ? snap.val() : null;
        } catch (err) {
          rtdbLookupError = {
            code: String(err?.code || "RTDB_ERR"),
            message: String(err?.message || "")
          };
          log.warn("RTDB pin_claims lookup error", { details: rtdbLookupError });
          return null;
        }
      };

      claim = await lookupRtdbClaim();

      if (claim && typeof claim === "object") {
        if (targetRole === "admin" && claim.role !== "admin") {
          return { ok: false, code: "WRONG_ROLE", error: "Mã PIN Admin không chính xác!" };
        }
        if (targetRole === "caddie" && claim.role !== "caddie") {
          return { ok: false, code: "WRONG_ROLE", error: "Mã PIN nhóm/trận không hợp lệ!" };
        }

        if (targetRole === "caddie" && claim.entityType === "match") {
          const foundMatch = tournament.matches.find((m) => m.id === claim.entityId);
          const isHiddenLaterDay =
            foundMatch &&
            foundMatch.day >= 2 &&
            tournament.settings.multiDayMatchPlay &&
            !tournament.settings.showDay2Public &&
            !this.clientContext.adminUnlocked;
          if (isHiddenLaterDay) {
            return { ok: false, code: "DAY_HIDDEN", error: "Lịch thi đấu ngày này chưa được BTC mở công khai!" };
          }
        }

        // Gắn phiên làm việc vào UID hiện tại để Security Rules kiểm tra trên mỗi thao tác ghi
        if (!authUser?.uid) {
          return {
            ok: false,
            code: "AUTH_ERR",
            error: `[AUTH_ERR] Không tạo được phiên đăng nhập ẩn danh (${authRes?.errorCode || "NO_UID"}). BTC cần bật "Anonymous" trong Firebase Console → Authentication → Sign-in method.`
          };
        }

        const sessionDoc = {
          role: claim.role,
          entityType: claim.entityType,
          entityId: claim.entityId,
          pinHash,
          updatedAt: this.nowServer()
        };

        let rtdbSessionErr = null;
        if (useRtdbRest) {
          try {
            await this._rtdbRestPut(`${this.rtdbPath}/caddie_sessions/${slug}/${authUser.uid}`, sessionDoc, {
              requireAuth: true,
              silent: true,
              timeoutMs: 8000
            });
            this.stats.rtdbWrites++;
            this._bumpStats();
          } catch (e) {
            rtdbSessionErr = { code: String(e?.code || "RTDB_SESSION_ERR"), message: String(e?.message || "") };
            log.warn("RTDB REST caddie_session write error", { details: rtdbSessionErr });
          }
        } else if (this.rtdb) {
          try {
            await this.rtdb
              .ref(`${this.rtdbPath}/caddie_sessions/${slug}/${authUser.uid}`)
              .set(sessionDoc);
            this.stats.rtdbWrites++;
            this._bumpStats();
          } catch (e) {
            rtdbSessionErr = { code: String(e?.code || "RTDB_SESSION_ERR"), message: String(e?.message || "") };
            log.warn("RTDB caddie_session write error", { details: rtdbSessionErr });
          }
        }

        // Nếu đang là Caddie thường (chưa đăng nhập System Admin) mà không ghi được phiên caddie_sessions -> báo lỗi ngay
        if (!this.authStatus.isSystemAdmin && rtdbSessionErr) {
          const codeLower = rtdbSessionErr.code.toLowerCase();
          if (codeLower.includes("permission") || codeLower.includes("unauthenticated")) {
            return {
              ok: false,
              code: "RULES_DENIED",
              error: `[RULES_DENIED] Không thể tạo phiên Caddie trên RTDB (${rtdbSessionErr.code}). Kiểm tra Security Rules cho caddie_sessions!`
            };
          }
          if (isTransientNetworkError(rtdbSessionErr)) {
            return {
              ok: false,
              code: "NETWORK_ERR",
              error: `[NETWORK_ERR] Mất kết nối khi tạo phiên Caddie (${rtdbSessionErr.code}). Vui lòng kiểm tra sóng 4G/Wi-Fi và thử lại!`
            };
          }
        }

        if (claim.role === "admin") {
          this.clientContext.adminUnlocked = true;
          this._ensureRtdbSocketOnline?.();
          this._ensureRtdbRefs?.();
          await this._loadAdminPinVaultIfUnlocked();
          return { ok: true, role: "admin" };
        }

        return {
          ok: true,
          role: "caddie",
          entityType: claim.entityType,
          entityId: claim.entityId
        };
      }

      // Nếu giải đã ở chuẩn `sharded_v2` và không tìm được `pin_claims` -> phân loại chính xác nguyên nhân lỗi
      if (this.storageLayout === "sharded_v2") {
        if (!authUser?.uid) {
          const authCode = authRes?.errorCode || "ANON_DISABLED";
          return {
            ok: false,
            code: "AUTH_ERR",
            error: `[AUTH_ERR] Chưa xác thực được phiên ẩn danh (${authCode}). BTC cần vào Firebase Console → Authentication → Sign-in method → Bật "Anonymous"!`
          };
        }

        if (rtdbLookupError) {
          const errLower = rtdbLookupError.code.toLowerCase();
          if (errLower.includes("permission") || errLower.includes("unauthenticated")) {
            return {
              ok: false,
              code: "RULES_DENIED",
              error: `[RULES_DENIED] Bị từ chối quyền kiểm tra mã PIN (${rtdbLookupError.code}). Kiểm tra lại RTDB Rules cho mục pin_claims!`
            };
          }
          if (isTransientNetworkError(rtdbLookupError)) {
            return {
              ok: false,
              code: "NETWORK_ERR",
              error: `[NETWORK_ERR] Không thể kết nối máy chủ kiểm tra PIN (${rtdbLookupError.code}). Kiểm tra sóng 4G/Wi-Fi rồi thử lại!`
            };
          }
        }

        return {
          ok: false,
          code: "CLAIM_NOT_FOUND",
          error:
            targetRole === "admin"
              ? `[CLAIM_NOT_FOUND] Mã PIN Admin không khớp trên máy chủ (/${slug}).`
              : `[CLAIM_NOT_FOUND] Mã PIN không khớp hoặc chưa đồng bộ bảng PIN cho giải "/${slug}". Kiểm tra lại phiếu mã từ BTC hoặc nhờ Admin mở Quản trị để đồng bộ lại!`
        };
      }
    }

    // 2. Fallback cho chế độ Local Demo hoặc giải cũ `legacy_v1` chưa nâng cấp sang Sharded v2
    if (targetRole === "admin") {
      const expected = this._normalizePinValue(tournament.settings?.adminPin, true);
      if (expected && cleanPin === expected) {
        this.clientContext.adminUnlocked = true;
        return { ok: true, role: "admin" };
      }
      return { ok: false, code: "WRONG_PIN", error: "Mã PIN Admin không chính xác!" };
    }

    const isStroke = isStrokePlayFormat(tournament.settings?.formatType);
    if (isStroke) {
      const flight = (tournament.flights || []).find(
        (f) => f.pin && this._normalizePinValue(f.pin, false) === cleanPin
      );
      if (flight) {
        return { ok: true, role: "caddie", entityType: "flight", entityId: flight.id };
      }
      return { ok: false, code: "WRONG_PIN", error: "Mã PIN Flight không hợp lệ. Vui lòng kiểm tra lại phiếu mã từ BTC!" };
    }

    const match = (tournament.matches || []).find(
      (m) => m.pin && this._normalizePinValue(m.pin, false) === cleanPin
    );
    const isHiddenLaterDay =
      match &&
      match.day >= 2 &&
      tournament.settings.multiDayMatchPlay &&
      !tournament.settings.showDay2Public &&
      !this.clientContext.adminUnlocked;
    if (match && !isHiddenLaterDay) {
      return { ok: true, role: "caddie", entityType: "match", entityId: match.id };
    }
    return { ok: false, code: "WRONG_PIN", error: "Mã PIN trận không hợp lệ!" };
  },

  _normalizeVaultObject(vault = {}, slug = "") {
    const cleanSlug = sanitizeTournamentSlug(slug || this.tournamentSlug);
    const adminPin = this._normalizePinValue(vault.adminPin, true);
    const flightPins = {};
    Object.entries(vault.flightPins && typeof vault.flightPins === "object" ? vault.flightPins : {}).forEach(([id, rawP]) => {
      const clean = this._normalizePinValue(rawP, false);
      if (id && clean) flightPins[String(id)] = clean;
    });
    const matchPins = {};
    Object.entries(vault.matchPins && typeof vault.matchPins === "object" ? vault.matchPins : {}).forEach(([id, rawP]) => {
      const clean = this._normalizePinValue(rawP, false);
      if (id && clean) matchPins[String(id)] = clean;
    });
    return {
      slug: cleanSlug,
      adminPin,
      flightPins,
      matchPins,
      updatedAt: Number(vault.updatedAt) || this.nowServer()
    };
  },

  _isAdminVaultAuthorized() {
    return Boolean(
      this.clientContext?.adminUnlocked ||
        this.authStatus?.isSystemAdmin ||
        this.getPocketBaseAuthSummary?.()?.isAdmin
    );
  },

  async _readPrivateVaultRemoteDetailed(cleanSlug) {
    const readPocketBase = async () => {
      if (!this.isPocketBaseConfigured()) return { status: "unavailable", data: null, error: null };
      try {
        const pbAdapter = await this._loadPocketBaseAdapter();
        if (typeof pbAdapter.getPrivatePins !== "function") {
          return { status: "not_found", data: null, error: null };
        }
        const data = await pbAdapter.getPrivatePins(cleanSlug);
        return data && typeof data === "object"
          ? { status: "found", data, error: null }
          : { status: "not_found", data: null, error: null };
      } catch (err) {
        return { status: "error", data: null, error: err };
      }
    };

    const readRtdb = async () => {
      if (!this.rtdb && this.isRtdbConfigured?.()) {
        await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
      }
      if (!this.rtdb) return { status: "unavailable", data: null, error: null };
      try {
        const snap = await this.rtdb.ref(`${this.rtdbPath}/private_pins/${cleanSlug}`).get();
        this.stats.rtdbEvents++;
        this._bumpStats();
        return snap.exists()
          ? { status: "found", data: snap.val(), error: null }
          : { status: "not_found", data: null, error: null };
      } catch (err) {
        return { status: "error", data: null, error: err };
      }
    };

    const preferPb =
      this.engine === "pocketbase" ||
      (this.engine !== "rtdb" && this.getEffectiveEngine() === "pocketbase");

    if (preferPb) {
      // Khi đang chạy PocketBase làm DB chính: không tự ý fallback sang bản mirror RTDB (trễ 5 phút) khi PB lỗi mạng!
      const pbRes = await readPocketBase();
      if (pbRes.status !== "unavailable") return pbRes;
      return readRtdb();
    }

    const rtdbRes = await readRtdb();
    if (rtdbRes.status === "found" || rtdbRes.status === "error") return rtdbRes;
    const pbRes = await readPocketBase();
    if (pbRes.status === "found") return pbRes;
    if (rtdbRes.status === "not_found" || pbRes.status === "not_found") {
      return { status: "not_found", data: null, error: null };
    }
    if (pbRes.status === "error") return pbRes;
    return { status: "unavailable", data: null, error: null };
  },

  async _readPrivateVaultRemote(cleanSlug) {
    const res = await this._readPrivateVaultRemoteDetailed(cleanSlug);
    return res.data;
  },

  async _ensurePrivateVaultLoaded(slug = this.tournamentSlug, options = {}) {
    const cleanSlug = sanitizeTournamentSlug(slug || this.tournamentSlug);
    if (!cleanSlug || this.mode !== "firebase") return this._privateVaultCache;
    if (!this._isAdminVaultAuthorized()) return this._privateVaultCache;
    if (
      this._privateVaultCache &&
      this._privateVaultCache.slug === cleanSlug &&
      this._privateVaultCache.loaded !== false
    ) {
      return this._privateVaultCache;
    }

    const res = await this._readPrivateVaultRemoteDetailed(cleanSlug);
    if (res.status === "found" && res.data && typeof res.data === "object") {
      const norm = this._normalizeVaultObject(res.data, cleanSlug);
      this._privateVaultCache = {
        slug: cleanSlug,
        loaded: true,
        existsRemote: true,
        adminPin: norm.adminPin,
        flightPins: { ...norm.flightPins },
        matchPins: { ...norm.matchPins }
      };
      return this._privateVaultCache;
    }

    if (res.status === "not_found") {
      this._privateVaultCache = {
        slug: cleanSlug,
        loaded: true,
        existsRemote: false,
        adminPin: "",
        flightPins: {},
        matchPins: {}
      };
      return this._privateVaultCache;
    }

    if (options?.strict === true && (res.status === "error" || res.status === "unavailable")) {
      throw createAppError(ERROR_CODES.PIN_SYNC_FAILED, {
        legacyCode: "PIN_VAULT_UNAVAILABLE",
        message:
          "Không tải được kho mã PIN từ máy chủ do mạng chập chờn. Đã chặn thao tác lưu để bảo vệ mã PIN hiện có.",
        userMessage:
          "Không tải được kho mã PIN từ máy chủ do mạng chập chờn. Đã chặn thao tác lưu để bảo vệ mã PIN hiện có — vui lòng thử lại!",
        retryable: true,
        affectsData: false,
        cause: res.error
      });
    }
    return this._privateVaultCache;
  },

  async _patchPocketBaseEntityPins(slug, patch = {}) {
    const { executePbEntityPins } = await import("../pocketbase-admin-sync.js");
    return executePbEntityPins(this, slug, patch);
  },

  async _loadAdminPinVaultIfUnlocked() {
    if (this.mode !== "firebase" || !this.tournamentSlug || !this._isAdminVaultAuthorized()) {
      return null;
    }
    const slug = sanitizeTournamentSlug(this.tournamentSlug);
    if (!slug) return null;

    const vault = await this._readPrivateVaultRemote(slug);
    if (vault && typeof vault === "object") {
      const norm = this._normalizeVaultObject(vault, slug);
      this._privateVaultCache = {
        slug,
        adminPin: norm.adminPin,
        flightPins: { ...norm.flightPins },
        matchPins: { ...norm.matchPins }
      };

      if (this._currentData) {
        const merged = this.normalizeTournament(this._currentData);
        this._deliverData(merged, true);
      }

      // Tự động kiểm tra 1 mã PIN đại diện trong `pin_claims` khi chạy RTDB: nếu thiếu -> tự đồng bộ bù!
      if (this.storageLayout === "sharded_v2" && this.engine === "rtdb" && this.rtdb) {
        const samplePin =
          Object.values(norm.flightPins)[0] ||
          Object.values(norm.matchPins)[0] ||
          norm.adminPin ||
          "";
        if (samplePin) {
          try {
            const sampleHash = await this.computePinHash(slug, samplePin);
            if (sampleHash) {
              const checkSnap = await this.rtdb.ref(`${this.rtdbPath}/pin_claims/${slug}/${sampleHash}`).get();
              this.stats.rtdbEvents++;
              this._bumpStats();
              if (!checkSnap.exists()) {
                log.warn(`Detected missing pin_claims for /${slug} (rtdb), auto-healing from private_pins`);
                await this._syncPinVaultAndClaims(slug, {
                  adminPin: norm.adminPin,
                  flightPins: norm.flightPins,
                  matchPins: norm.matchPins,
                  updatedAt: this.nowServer()
                }, { requiredEngine: "rtdb" });
              }
            }
          } catch (healErr) {
            log.warn("pin_claims self-heal check warning", { details: { code: healErr?.code || "", message: healErr?.message || "" } });
          }
        }
      }
    }
    return this._privateVaultCache;
  },

  _applyLocalPinVaultPatch(targetSlug, patch = {}) {
    const cleanSlug = sanitizeTournamentSlug(targetSlug || this.tournamentSlug);
    if (!cleanSlug || !this._privateVaultCache || this._privateVaultCache.slug !== cleanSlug) {
      return () => {};
    }
    const cache = this._privateVaultCache;
    const prevAdmin = cache.adminPin;
    const hasAdminPatch = Object.prototype.hasOwnProperty.call(patch, "adminPin");
    const prevFlights = {};
    const prevMatches = {};

    if (hasAdminPatch) {
      cache.adminPin = patch.adminPin === null ? "" : this._normalizePinValue(patch.adminPin, true);
    }
    if (patch.flightPins && typeof patch.flightPins === "object") {
      if (!cache.flightPins || typeof cache.flightPins !== "object") cache.flightPins = {};
      Object.entries(patch.flightPins).forEach(([fid, rawP]) => {
        prevFlights[fid] = {
          existed: Object.prototype.hasOwnProperty.call(cache.flightPins, fid),
          value: cache.flightPins[fid]
        };
        const cleanP = rawP === null ? "" : this._normalizePinValue(rawP, false);
        if (cleanP) cache.flightPins[fid] = cleanP;
        else delete cache.flightPins[fid];
      });
    }
    if (patch.matchPins && typeof patch.matchPins === "object") {
      if (!cache.matchPins || typeof cache.matchPins !== "object") cache.matchPins = {};
      Object.entries(patch.matchPins).forEach(([mid, rawP]) => {
        prevMatches[mid] = {
          existed: Object.prototype.hasOwnProperty.call(cache.matchPins, mid),
          value: cache.matchPins[mid]
        };
        const cleanP = rawP === null ? "" : this._normalizePinValue(rawP, false);
        if (cleanP) cache.matchPins[mid] = cleanP;
        else delete cache.matchPins[mid];
      });
    }

    return () => {
      if (!this._privateVaultCache || this._privateVaultCache.slug !== cleanSlug) return;
      if (hasAdminPatch) {
        this._privateVaultCache.adminPin = prevAdmin;
      }
      Object.entries(prevFlights).forEach(([fid, entry]) => {
        if (!this._privateVaultCache.flightPins) this._privateVaultCache.flightPins = {};
        if (entry.existed) this._privateVaultCache.flightPins[fid] = entry.value;
        else delete this._privateVaultCache.flightPins[fid];
      });
      Object.entries(prevMatches).forEach(([mid, entry]) => {
        if (!this._privateVaultCache.matchPins) this._privateVaultCache.matchPins = {};
        if (entry.existed) this._privateVaultCache.matchPins[mid] = entry.value;
        else delete this._privateVaultCache.matchPins[mid];
      });
    };
  },

  _extractVaultFromNormalized(normalized, targetSlug = this.tournamentSlug) {
    const cleanSlug = sanitizeTournamentSlug(targetSlug || this.tournamentSlug);
    const prev =
      this._privateVaultCache && this._privateVaultCache.slug === cleanSlug
        ? this._privateVaultCache
        : { adminPin: "", flightPins: {}, matchPins: {} };

    const adminPin =
      this._normalizePinValue(normalized.settings?.adminPin, true) ||
      this._normalizePinValue(prev.adminPin, true);

    const flightPins = {};
    (normalized.flights || []).forEach((fl) => {
      const p =
        this._normalizePinValue(fl.pin, false) ||
        this._normalizePinValue(prev.flightPins?.[fl.id], false);
      if (p) flightPins[fl.id] = p;
    });

    const matchPins = {};
    (normalized.matches || []).forEach((m) => {
      const p =
        this._normalizePinValue(m.pin, false) ||
        this._normalizePinValue(prev.matchPins?.[m.id], false);
      if (p) matchPins[m.id] = p;
    });

    return {
      adminPin,
      flightPins,
      matchPins,
      updatedAt: this.nowServer()
    };
  },

  async _buildPinClaimsMap(slug, vault) {
    const cleanSlug = sanitizeTournamentSlug(slug);
    const claims = {};
    const now = this.nowServer();
    if (!cleanSlug || !vault || typeof vault !== "object") return claims;

    const cleanAdminPin = this._normalizePinValue(vault.adminPin, true);
    if (cleanAdminPin) {
      const h = await this.computePinHash(cleanSlug, cleanAdminPin);
      if (h) {
        claims[h] = {
          role: "admin",
          entityType: "admin",
          entityId: "_admin",
          updatedAt: now
        };
      }
    }

    for (const [flightId, pin] of Object.entries(vault.flightPins || {})) {
      const cleanPin = this._normalizePinValue(pin, false);
      const h = cleanPin ? await this.computePinHash(cleanSlug, cleanPin) : "";
      if (h && !claims[h]) {
        claims[h] = {
          role: "caddie",
          entityType: "flight",
          entityId: String(flightId),
          updatedAt: now
        };
      }
    }

    for (const [matchId, pin] of Object.entries(vault.matchPins || {})) {
      const cleanPin = this._normalizePinValue(pin, false);
      const h = cleanPin ? await this.computePinHash(cleanSlug, cleanPin) : "";
      if (h && !claims[h]) {
        claims[h] = {
          role: "caddie",
          entityType: "match",
          entityId: String(matchId),
          updatedAt: now
        };
      }
    }

    return claims;
  },

  async _syncPinVaultAndClaims(slug, vault, options = {}) {
    const cleanSlug = sanitizeTournamentSlug(slug);
    if (!cleanSlug || this.mode !== "firebase") return { ok: true, count: 0 };

    const requiredEngine =
      options.requiredEngine === "rtdb" || options.requiredEngine === "pocketbase"
        ? options.requiredEngine
        : this.engine === "pocketbase" || this.engine === "rtdb"
          ? this.engine
          : this.getEffectiveEngine();

    const normalizedVaultObj = this._normalizeVaultObject(vault, cleanSlug);
    const cleanVaultPayload = {
      adminPin: normalizedVaultObj.adminPin,
      flightPins: normalizedVaultObj.flightPins,
      matchPins: normalizedVaultObj.matchPins,
      updatedAt: this.nowServer()
    };

    const newClaims = await this._buildPinClaimsMap(cleanSlug, cleanVaultPayload);

    this._privateVaultCache = {
      slug: cleanSlug,
      adminPin: cleanVaultPayload.adminPin,
      flightPins: { ...cleanVaultPayload.flightPins },
      matchPins: { ...cleanVaultPayload.matchPins }
    };

    let pbSyncErr = null;
    if (requiredEngine === "pocketbase" && this.isPocketBaseConfigured()) {
      try {
        const baseTournament =
          this._currentData && cleanSlug === this.tournamentSlug
            ? this._cloneCurrent()
            : { settings: {}, flights: [], matches: [] };
        await this._writeFullTournamentToPocketBase(cleanSlug, baseTournament, {
          includeEntities: false,
          includePins: true,
          vaultOverride: cleanVaultPayload
        });
      } catch (err) {
        pbSyncErr = err;
        log.warn("PocketBase _syncPinVaultAndClaims warning", {
          details: { code: err?.code || err?.standardCode || "", message: err?.message || "" }
        });
      }
    }

    let rtdbSyncErr = null;
    if ((requiredEngine === "rtdb" || options.mirrorRtdb === true) && !this.rtdb && this.isRtdbConfigured?.()) {
      await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
    }
    if (this.rtdb && (requiredEngine === "rtdb" || options.mirrorRtdb === true)) {
      try {
        await Promise.all([
          this.rtdb.ref(`${this.rtdbPath}/private_pins/${cleanSlug}`).set(cleanVaultPayload),
          this.rtdb.ref(`${this.rtdbPath}/pin_claims/${cleanSlug}`).set(newClaims)
        ]);
        this.stats.rtdbWrites += 2;
        this._bumpStats();
      } catch (err) {
        rtdbSyncErr = err;
        log.warn("RTDB _syncPinVaultAndClaims warning", {
          details: { code: err?.code || "", message: err?.message || "" }
        });
      }
    }

    if (pbSyncErr && requiredEngine === "pocketbase") {
      const code = String(pbSyncErr?.standardCode || pbSyncErr?.code || "PB_PIN_SYNC_ERROR");
      const wrapped = createAppError(ERROR_CODES.PIN_SYNC_FAILED, {
        legacyCode: "PIN_SYNC_FAILED",
        message: `Không thể đồng bộ bảng mã PIN (pin_claims) lên PocketBase (${code}).`,
        details: { originalCode: code, target: "pocketbase" },
        cause: pbSyncErr,
        retryable: true,
        affectsData: true
      });
      wrapped.originalCode = code;
      throw wrapped;
    }

    if (rtdbSyncErr && requiredEngine === "rtdb") {
      const code = String(rtdbSyncErr?.code || "RTDB_PIN_SYNC_ERROR");
      const wrapped = createAppError(ERROR_CODES.PIN_SYNC_FAILED, {
        legacyCode: "PIN_SYNC_FAILED",
        message: `Không thể đồng bộ bảng mã PIN (pin_claims) lên RTDB (${code}).`,
        details: { originalCode: code, target: "rtdb" },
        cause: rtdbSyncErr,
        retryable: true,
        affectsData: true
      });
      wrapped.originalCode = code;
      throw wrapped;
    }

    return { ok: true, count: Object.keys(newClaims).length };
  }
};
