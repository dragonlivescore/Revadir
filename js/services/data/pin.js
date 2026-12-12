/**
 * Xác thực mã PIN giải đấu (SHA-256 hash claims), kho PIN bí mật Admin & caddie_sessions.
 */

import { isStrokePlayFormat } from "../../engines/stroke-play-engine.js";
import { sha256Hex } from "../../utils/dom.js";
import { ERROR_CODES, createAppError } from "../../utils/errors.js";
import { createLogger } from "../../utils/logger.js";
import {
  FIRESTORE_COLLECTION,
  PIN_HASH_NAMESPACE,
  FIRESTORE_BATCH_CHUNK_LIMIT,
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

    // 1. Kiểm tra qua `pin_claims/{pinHash}` trên Firebase (chuẩn Sharded v2)
    if (this.mode === "firebase" && pinHash) {
      const authRes = await this._ensureAuthUserForPinSession();
      const authUser = authRes?.user || null;
      let claim = null;
      let fsLookupError = null;
      let rtdbLookupError = null;

      const lookupFirestoreClaim = async () => {
        if (!this.db) return null;
        try {
          const claimSnap = await this.db
            .collection(FIRESTORE_COLLECTION)
            .doc(slug)
            .collection("pin_claims")
            .doc(pinHash)
            .get();
          this.stats.firestoreReads++;
          this._bumpStats();
          return claimSnap.exists ? claimSnap.data() || null : null;
        } catch (err) {
          fsLookupError = {
            code: String(err?.code || "FIRESTORE_ERR"),
            message: String(err?.message || "")
          };
          log.warn("Firestore pin_claims lookup error", { details: fsLookupError });
          return null;
        }
      };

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

      // Tra pin_claims trên engine đang hoạt động trước; chỉ fallback sang engine còn lại khi không tìm thấy/lỗi
      if (this.engine === "rtdb") {
        claim = await lookupRtdbClaim();
        if (!claim) claim = await lookupFirestoreClaim();
      } else {
        claim = await lookupFirestoreClaim();
        if (!claim) claim = await lookupRtdbClaim();
      }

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

        let fsSessionErr = null;
        let rtdbSessionErr = null;

        const writeFirestoreSession = async () => {
          if (!this.db) return;
          try {
            await this.db
              .collection(FIRESTORE_COLLECTION)
              .doc(slug)
              .collection("caddie_sessions")
              .doc(authUser.uid)
              .set(sessionDoc);
            this.stats.firestoreWrites++;
            this._bumpStats();
          } catch (e) {
            fsSessionErr = { code: String(e?.code || "SESSION_WRITE_ERR"), message: String(e?.message || "") };
            log.warn("Firestore caddie_session write error", { details: fsSessionErr });
          }
        };

        const writeRtdbSession = async () => {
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
            return;
          }
          if (!this.rtdb) return;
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
        };

        // Ghi phiên lên engine đang hoạt động trước (await để phát hiện lỗi ngay);
        // engine còn lại ghi nền không await để loại bỏ độ trễ nối tiếp.
        const hasRtdbTarget = Boolean(useRtdbRest || this.rtdb);
        if (this.engine === "rtdb" && hasRtdbTarget) {
          await writeRtdbSession();
          if (this.db) {
            writeFirestoreSession().catch((e) => {
              log.warn("Firestore background caddie_session write error", { details: { code: e?.code || "", message: e?.message || "" } });
            });
          }
        } else if (this.db) {
          await writeFirestoreSession();
          if (hasRtdbTarget) {
            writeRtdbSession().catch((e) => {
              log.warn("RTDB background caddie_session write error", { details: { code: e?.code || "", message: e?.message || "" } });
            });
          }
        } else if (hasRtdbTarget) {
          await writeRtdbSession();
        }

        // Nếu đang là Caddie thường (chưa đăng nhập System Admin) mà không ghi được phiên caddie_sessions -> báo lỗi ngay thay vì vào màn hình rồi lỗi ghi điểm!
        if (!this.authStatus.isSystemAdmin) {
          const activeErr =
            this.engine === "rtdb"
              ? hasRtdbTarget
                ? rtdbSessionErr
                : fsSessionErr
              : this.db
                ? fsSessionErr
                : rtdbSessionErr;
          if (activeErr) {
            const codeLower = activeErr.code.toLowerCase();
            if (codeLower.includes("permission") || codeLower.includes("unauthenticated")) {
              return {
                ok: false,
                code: "RULES_DENIED",
                error: `[RULES_DENIED] Không thể tạo phiên Caddie trên ${this.engine === "rtdb" ? "RTDB" : "Firestore"} (${activeErr.code}). Kiểm tra Security Rules cho caddie_sessions!`
              };
            }
            if (isTransientNetworkError(activeErr)) {
              return {
                ok: false,
                code: "NETWORK_ERR",
                error: `[NETWORK_ERR] Mất kết nối khi tạo phiên Caddie (${activeErr.code}). Vui lòng kiểm tra sóng 4G/Wi-Fi và thử lại!`
              };
            }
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

      // Nếu giải đã ở chuẩn `sharded_v2` và không tìm được `pin_claims` -> phân loại chính xác nguyên nhân lỗi để chẩn đoán ngay trên điện thoại
      if (this.storageLayout === "sharded_v2") {
        if (!authUser?.uid) {
          const authCode = authRes?.errorCode || "ANON_DISABLED";
          return {
            ok: false,
            code: "AUTH_ERR",
            error: `[AUTH_ERR] Chưa xác thực được phiên ẩn danh (${authCode}). BTC cần vào Firebase Console → Authentication → Sign-in method → Bật "Anonymous"!`
          };
        }

        const primaryErr = this.engine === "rtdb" ? rtdbLookupError || fsLookupError : fsLookupError || rtdbLookupError;
        if (primaryErr) {
          const errLower = primaryErr.code.toLowerCase();
          if (errLower.includes("permission") || errLower.includes("unauthenticated")) {
            return {
              ok: false,
              code: "RULES_DENIED",
              error: `[RULES_DENIED] Bị từ chối quyền kiểm tra mã PIN (${primaryErr.code}). Kiểm tra lại Firestore/RTDB Rules cho mục pin_claims!`
            };
          }
          if (isTransientNetworkError(primaryErr)) {
            return {
              ok: false,
              code: "NETWORK_ERR",
              error: `[NETWORK_ERR] Không thể kết nối máy chủ kiểm tra PIN (${primaryErr.code}). Kiểm tra sóng 4G/Wi-Fi rồi thử lại!`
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

  async _readPrivateVaultRemote(cleanSlug) {
    if (this.engine === "pocketbase" && this.isPocketBaseConfigured()) {
      try {
        const pbAdapter = await this._loadPocketBaseAdapter();
        const vault = await pbAdapter.getPrivatePins(cleanSlug);
        if (vault) return vault;
      } catch (_) {}
    }

    const readRtdb = async () => {
      if (!this.rtdb) return null;
      try {
        const snap = await this.rtdb.ref(`${this.rtdbPath}/private_pins/${cleanSlug}`).get();
        this.stats.rtdbEvents++;
        this._bumpStats();
        return snap.exists() ? snap.val() : null;
      } catch (e) {
        return null;
      }
    };

    const readFirestore = async () => {
      if (!this.db) return null;
      try {
        const snap = await this.db
          .collection(FIRESTORE_COLLECTION)
          .doc(cleanSlug)
          .collection("private_pins")
          .doc("vault")
          .get();
        this.stats.firestoreReads++;
        this._bumpStats();
        return snap.exists ? snap.data() || null : null;
      } catch (e) {
        return null;
      }
    };

    // Ưu tiên đọc từ engine đang chạy trước (tránh tốn Firestore read khi chạy RTDB!)
    const preferRtdb = this.engine === "rtdb" || (this.engine !== "firestore" && this.getEffectiveEngine() === "rtdb");
    let vault = preferRtdb ? await readRtdb() : await readFirestore();
    if (!vault) {
      vault = preferRtdb ? await readFirestore() : await readRtdb();
    }
    return vault;
  },

  async _ensurePrivateVaultLoaded(slug = this.tournamentSlug) {
    const cleanSlug = sanitizeTournamentSlug(slug || this.tournamentSlug);
    if (!cleanSlug || this.mode !== "firebase") return this._privateVaultCache;
    if (!this.clientContext.adminUnlocked && !this.authStatus.isSystemAdmin) return this._privateVaultCache;
    if (this._privateVaultCache && this._privateVaultCache.slug === cleanSlug) {
      return this._privateVaultCache;
    }

    const vault = await this._readPrivateVaultRemote(cleanSlug);
    if (vault && typeof vault === "object") {
      const norm = this._normalizeVaultObject(vault, cleanSlug);
      this._privateVaultCache = {
        slug: cleanSlug,
        adminPin: norm.adminPin,
        flightPins: { ...norm.flightPins },
        matchPins: { ...norm.matchPins }
      };
    }
    return this._privateVaultCache;
  },

  async _loadAdminPinVaultIfUnlocked() {
    if (this.mode !== "firebase" || !this.tournamentSlug || (!this.clientContext.adminUnlocked && !this.authStatus.isSystemAdmin)) {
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

      // Tự động kiểm tra 1 mã PIN đại diện trong `pin_claims` trên engine đang chạy: nếu thiếu -> tự đồng bộ bù!
      if (this.storageLayout === "sharded_v2") {
        const samplePin =
          Object.values(norm.flightPins)[0] ||
          Object.values(norm.matchPins)[0] ||
          norm.adminPin ||
          "";
        if (samplePin) {
          try {
            const sampleHash = await this.computePinHash(slug, samplePin);
            if (sampleHash) {
              let claimExists = true;
              if (this.engine === "rtdb" && this.rtdb) {
                const checkSnap = await this.rtdb.ref(`${this.rtdbPath}/pin_claims/${slug}/${sampleHash}`).get();
                this.stats.rtdbEvents++;
                this._bumpStats();
                claimExists = checkSnap.exists();
              } else if (this.db) {
                const checkSnap = await this.db
                  .collection(FIRESTORE_COLLECTION)
                  .doc(slug)
                  .collection("pin_claims")
                  .doc(sampleHash)
                  .get();
                this.stats.firestoreReads++;
                this._bumpStats();
                claimExists = checkSnap.exists;
              }
              if (!claimExists) {
                log.warn(`Detected missing pin_claims for /${slug} (${this.engine}), auto-healing from private_pins`);
                await this._syncPinVaultAndClaims(slug, {
                  adminPin: norm.adminPin,
                  flightPins: norm.flightPins,
                  matchPins: norm.matchPins,
                  updatedAt: this.nowServer()
                });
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

  async _commitFirestoreOpsInChunks(ops) {
    if (!this.db || !Array.isArray(ops) || ops.length === 0) return;
    for (let i = 0; i < ops.length; i += FIRESTORE_BATCH_CHUNK_LIMIT) {
      const slice = ops.slice(i, i + FIRESTORE_BATCH_CHUNK_LIMIT);
      const batch = this.db.batch();
      slice.forEach((op) => {
        if (op.type === "set") batch.set(op.ref, op.data, op.options || {});
        else if (op.type === "update") batch.update(op.ref, op.data);
        else if (op.type === "delete") batch.delete(op.ref);
      });
      await batch.commit();
      this.stats.firestoreWrites += slice.length;
    }
    this._bumpStats();
  },

  async _syncPinVaultAndClaims(slug, vault, options = {}) {
    const cleanSlug = sanitizeTournamentSlug(slug);
    if (!cleanSlug || this.mode !== "firebase") return { ok: true, count: 0 };

    const requiredEngine =
      options.requiredEngine === "rtdb" || options.requiredEngine === "firestore"
        ? options.requiredEngine
        : this.engine === "firestore" || this.engine === "rtdb"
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
    const oldHashesSet = new Set();

    if (this._privateVaultCache && this._privateVaultCache.slug === cleanSlug) {
      const oldClaims = await this._buildPinClaimsMap(cleanSlug, this._privateVaultCache);
      Object.keys(oldClaims).forEach((h) => oldHashesSet.add(h));
    } else {
      const prevVault = await this._readPrivateVaultRemote(cleanSlug);
      if (prevVault && typeof prevVault === "object") {
        const prevClaims = await this._buildPinClaimsMap(cleanSlug, prevVault);
        Object.keys(prevClaims).forEach((h) => oldHashesSet.add(h));
      }
    }

    this._privateVaultCache = {
      slug: cleanSlug,
      adminPin: cleanVaultPayload.adminPin,
      flightPins: { ...cleanVaultPayload.flightPins },
      matchPins: { ...cleanVaultPayload.matchPins }
    };

    let rtdbSyncErr = null;
    if (this.rtdb) {
      try {
        await Promise.all([
          this.rtdb.ref(`${this.rtdbPath}/private_pins/${cleanSlug}`).set(cleanVaultPayload),
          this.rtdb.ref(`${this.rtdbPath}/pin_claims/${cleanSlug}`).set(newClaims)
        ]);
        this.stats.rtdbWrites += 2;
        this._bumpStats();
      } catch (err) {
        rtdbSyncErr = err;
        log.warn("RTDB _syncPinVaultAndClaims warning", { details: { code: err?.code || "", message: err?.message || "" } });
      }
    }

    let firestoreSyncErr = null;
    if (this.db) {
      const tRef = this.db.collection(FIRESTORE_COLLECTION).doc(cleanSlug);
      const ops = [
        {
          type: "set",
          ref: tRef.collection("private_pins").doc("vault"),
          data: cleanVaultPayload
        }
      ];

      oldHashesSet.forEach((oldH) => {
        if (!newClaims[oldH]) {
          ops.push({ type: "delete", ref: tRef.collection("pin_claims").doc(oldH) });
        }
      });

      Object.entries(newClaims).forEach(([hash, claimDoc]) => {
        ops.push({ type: "set", ref: tRef.collection("pin_claims").doc(hash), data: claimDoc });
      });

      try {
        await this._commitFirestoreOpsInChunks(ops);
      } catch (err) {
        firestoreSyncErr = err;
        log.warn("Firestore _syncPinVaultAndClaims warning", { details: { code: err?.code || "", message: err?.message || "" } });
      }
    }

    if (rtdbSyncErr && (requiredEngine === "rtdb" || firestoreSyncErr)) {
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

    if (firestoreSyncErr && (requiredEngine === "firestore" || rtdbSyncErr)) {
      const code = String(firestoreSyncErr?.code || "FIRESTORE_PIN_SYNC_ERROR");
      const wrapped = createAppError(ERROR_CODES.PIN_SYNC_FAILED, {
        legacyCode: "PIN_SYNC_FAILED",
        message: `Không thể đồng bộ bảng mã PIN (pin_claims) lên Firestore (${code}). Caddie sẽ không thể đăng nhập bằng mã PIN cho tới khi khắc phục quyền ghi Rules!`,
        details: { originalCode: code, target: "firestore" },
        cause: firestoreSyncErr,
        retryable: true,
        affectsData: true
      });
      wrapped.originalCode = code;
      throw wrapped;
    }

    return { ok: true, count: Object.keys(newClaims).length };
  }
};
