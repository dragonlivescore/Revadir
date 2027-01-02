/**
 * Khởi tạo kết nối PocketBase (Chính) / Firebase RTDB Auth (Dự phòng) và Quản trị hệ thống.
 */

import { sha256Hex } from "../../utils/dom.js";
import { createLogger } from "../../utils/logger.js";
import { getLoadedFirebase, loadFirebaseAdapter } from "../firebase-lazy.js";
const HAS_SYS_ADMIN_HINT_KEY = "dragon_ls_has_sys_admin_hint";

function _shouldPreloadFirebaseOnBoot(self) {
  try {
    if (typeof window !== "undefined") {
      if (window.location?.hash === "#dashboard") return true;
      const search = String(window.location?.search || "");
      const params = new URLSearchParams(search);
      const dbParam = String(params.get("db") || "").trim().toLowerCase();
      if (dbParam === "rtdb" || dbParam === "realtime" || search.includes("engine=rtdb")) {
        return true;
      }
      if (typeof localStorage !== "undefined") {
        if (localStorage.getItem(HAS_SYS_ADMIN_HINT_KEY) === "1") return true;
        const rawSlug =
          params.get("t") ||
          String(window.location?.pathname || "").replace(/^\/+|\/+$/g, "").split("/")[0] ||
          "";
        const initialSlug = String(rawSlug || "").trim().toLowerCase();
        const isSlugForcedRtdb = (cleanSlug) => {
          if (!cleanSlug) return false;
          if (localStorage.getItem(`dragon_ls_engine_override_${cleanSlug}`) === "rtdb") return true;
          const cachedGlobal = localStorage.getItem(`dragon_ls_engine_global_${cleanSlug}`);
          if (cachedGlobal && JSON.parse(cachedGlobal)?.activeEngine === "rtdb") return true;
          return false;
        };
        if (initialSlug && isSlugForcedRtdb(initialSlug)) return true;

        const rawResume = localStorage.getItem("dgl_caddie_resume_v1");
        if (rawResume) {
          const parsedResume = JSON.parse(rawResume);
          const resumeSlug = String(parsedResume?.slug || initialSlug || "").trim().toLowerCase();
          const resumeEngine = String(parsedResume?.engine || "").trim().toLowerCase();
          const resumeUid = String(parsedResume?.uid || "");
          const pbConfigured = Boolean(window.APP_CONFIG?.pocketbaseUrl);
          const defaultIsRtdb =
            String(window.APP_CONFIG?.defaultEngine || "").trim().toLowerCase() === "rtdb";
          const usesRtdb =
            resumeEngine === "rtdb" ||
            isSlugForcedRtdb(resumeSlug) ||
            !pbConfigured ||
            (defaultIsRtdb && resumeEngine !== "pocketbase" && !resumeUid.startsWith("pb_"));
          if (usesRtdb) return true;
        }
      }
    } else if (typeof localStorage !== "undefined") {
      if (localStorage.getItem(HAS_SYS_ADMIN_HINT_KEY) === "1") return true;
    }
    if (self?.urlOverrideEngine === "rtdb" || self?.deviceOverrideEngine === "rtdb" || self?.engine === "rtdb") {
      return true;
    }
  } catch (_) {}
  return false;
}
import {
  SYSTEM_ADMINS_COLLECTION,
  LOCAL_ADMIN_HASH_KEY,
  DEFAULT_ADMIN_EMAIL_DOMAIN,
  DEFAULT_LOCAL_DEMO_PASS
} from "./constants.js";

const log = createLogger("auth");

export const authMixin = {
  onSystemAuthStateChange(cb) {
    if (typeof cb === "function") {
      this._onAuthListeners.push(cb);
      if (this.authStatus.initialized) {
        const snapshot = { ...this.authStatus };
        queueMicrotask(() => {
          try {
            cb(snapshot);
          } catch (e) {}
        });
      }
    }
  },

  _notifyAuthListeners() {
    const snapshot = { ...this.authStatus };
    this._onAuthListeners.forEach((fn) => {
      try {
        fn(snapshot);
      } catch (e) {}
    });
  },

  async ensureFirebaseRuntimeLoaded(options = {}) {
    if (!this.isRtdbConfigured()) return false;
    if (this.rtdb && (!this.isAuthConfigured() || this.auth)) {
      return true;
    }
    if (this._firebaseRuntimeLoadPromise) {
      return this._firebaseRuntimeLoadPromise;
    }
    const skipTransportRefresh = Boolean(options?.skipTransportRefresh);
    this._firebaseRuntimeLoadPromise = (async () => {
      try {
        const firebase = await loadFirebaseAdapter();
        if (!firebase) return false;
        if (!firebase.apps.length) {
          firebase.initializeApp(window.FIREBASE_CONFIG);
        }
        if (!this.rtdb) {
          this.rtdb = firebase.database();
        }
        if (this.isAuthConfigured() && !this.auth) {
          this.auth = firebase.auth();
          this._bindAuthListenerOnce();
        }
        this._firebaseInitialized = true;
        this.mode = "firebase";
        if (this.tournamentSlug && this.engine === "rtdb") {
          if (this._shouldUseRtdbWebSocket?.()) {
            this._ensureRtdbSocketOnline?.();
            this._ensureRtdbRefs?.();
          }
          if (this._shouldConnectRtdbControl?.() && !this.rtdbControlRef) {
            this._startRtdbControlChannel?.();
          }
          if ((this.clientContext?.adminUnlocked || this.authStatus?.isSystemAdmin) && !this._rtdbPresenceWatchRef) {
            this._startRtdbPresenceWatch?.();
          }
          if (!skipTransportRefresh) {
            const needsCaddieRestUpgrade =
              this.clientContext?.view === "caddie" &&
              this._rtdbTransportMode !== "caddie_rest" &&
              this._isCaddieRestMode?.();
            const missingWsListeners =
              !this._rtdbTransportMode ||
              (!this._rtdbValueHandler && !this._rtdbEntityHandler && this._shouldUseRtdbWebSocket?.());
            if (needsCaddieRestUpgrade || missingWsListeners) {
              this._refreshRtdbTransport?.();
            }
          }
        }
        return true;
      } catch (err) {
        log.logError(err, { message: "Firebase RTDB lazy init failed" });
        if (this.engine === "rtdb") {
          this._emitConnection?.({
            connected: false,
            error: err?.message || "FIREBASE_LOAD_FAILED"
          });
        }
        return false;
      } finally {
        this._firebaseRuntimeLoadPromise = null;
      }
    })();
    return this._firebaseRuntimeLoadPromise;
  },

  ensureFirebaseReady() {
    this.rtdbPath = String(window.FIREBASE_TOURNAMENT_PATH || "dragon_livescore_tournament").trim();
    if (this._firebaseInitialized && this.mode === "firebase") {
      return true;
    }

    const hasRtdb = this.isRtdbConfigured();
    const hasPb = this.isPocketBaseConfigured();

    if (hasRtdb) {
      const loadedFb = getLoadedFirebase();
      if (loadedFb) {
        try {
          if (!loadedFb.apps.length) {
            loadedFb.initializeApp(window.FIREBASE_CONFIG);
          }
          if (!this.rtdb) {
            this.rtdb = loadedFb.database();
          }
          if (this.isAuthConfigured() && !this.auth) {
            this.auth = loadedFb.auth();
            this._bindAuthListenerOnce();
          }
          this._firebaseInitialized = true;
          this.mode = "firebase";
          return true;
        } catch (err) {
          log.logError(err, { message: "Firebase RTDB init failed" });
        }
      }
      this._firebaseInitialized = true;
      this.mode = "firebase";
      if (!hasPb || _shouldPreloadFirebaseOnBoot(this)) {
        this.ensureFirebaseRuntimeLoaded().catch(() => {});
      }
      return true;
    }

    if (hasPb) {
      this._firebaseInitialized = true;
      this.mode = "firebase";
      return true;
    }

    this.mode = "local";
    this.engine = "local";
    return false;
  },

  _bindAuthListenerOnce() {
    if (!this.auth || this._authListenerBound) return;
    this._authListenerBound = true;

    this.auth.onAuthStateChanged(async (user) => {
      this.authStatus.initialized = true;
      if (!user) {
        this.authStatus.uid = "";
        this.authStatus.email = "";
        this.authStatus.isAnonymous = false;
        this.authStatus.isSystemAdmin = false;
        this._notifyAuthListeners();
        return;
      }

      this.authStatus.uid = user.uid || "";
      this.authStatus.email = user.email || "";
      this.authStatus.isAnonymous = Boolean(user.isAnonymous);

      if (!user.isAnonymous) {
        const verified = await this._ensureOrVerifySystemAdminUid(user);
        this.authStatus.isSystemAdmin = verified;
        if (verified) {
          this.clientContext.adminUnlocked = true;
          if (this.tournamentSlug) {
            this._syncRtdbAuthUpgrade?.();
            this._loadAdminPinVaultIfUnlocked().catch(() => {});
          }
        }
      } else {
        this.authStatus.isSystemAdmin = false;
      }

      this._notifyAuthListeners();
    });
  },

  async _ensureOrVerifySystemAdminUid(user) {
    if (!user || user.isAnonymous) return false;

    // 1. Kiểm tra `system_admins/{uid}` trên RTDB qua REST trước (0 WebSocket khi ở Trang chủ / Dashboard)
    if (this._canUseAuthenticatedRtdbRest?.() && !this.rtdb?.isSocketActive?.()) {
      try {
        const val = await this._rtdbRestGet(
          `${this.rtdbPath}/${SYSTEM_ADMINS_COLLECTION}/${user.uid}`,
          { requireAuth: true, timeoutMs: 6000 }
        );
        this._bumpStats();
        if (val !== null && val !== undefined) {
          return true;
        }
      } catch (e) {}
    } else if (this.rtdb) {
      try {
        const rtdbSnap = await this.rtdb
          .ref(`${this.rtdbPath}/${SYSTEM_ADMINS_COLLECTION}/${user.uid}`)
          .get();
        this.stats.rtdbEvents++;
        this._bumpStats();
        if (rtdbSnap.exists()) {
          return true;
        }
      } catch (e) {}
    }

    // 2. Nếu nhánh `system_admins` trên RTDB còn trống -> tự bootstrap tài khoản Owner đầu tiên
    if (this.rtdb) {
      try {
        const allSnap = await this.rtdb.ref(`${this.rtdbPath}/${SYSTEM_ADMINS_COLLECTION}`).get();
        if (!allSnap.exists()) {
          const now = this.nowServer();
          await this.rtdb
            .ref(`${this.rtdbPath}/${SYSTEM_ADMINS_COLLECTION}/${user.uid}`)
            .set({ email: user.email || "", role: "owner", createdAt: now });
          this.stats.rtdbWrites++;
          this._bumpStats();
          return true;
        }
        return false;
      } catch (err) {
        log.warn("RTDB Admin UID registry check failed", {
          details: { code: err?.code || "", message: err?.message || "" }
        });
        return false;
      }
    }
    return false;
  },

  async _ensureAuthUserForPinSession() {
    if (this.mode === "firebase" && !this.auth && this.isAuthConfigured?.()) {
      await this.ensureFirebaseRuntimeLoaded().catch(() => false);
    }
    if (this.mode !== "firebase" || !this.auth) {
      return { user: null, errorCode: "AUTH_NOT_CONFIGURED", errorMessage: "Firebase Auth chưa sẵn sàng" };
    }
    if (this.auth.currentUser) {
      try {
        await this.auth.currentUser.getIdToken(false);
      } catch (tokenErr) {
        log.warn("Firebase Auth token check warning", { details: { code: tokenErr?.code || "", message: tokenErr?.message || "" } });
      }
      return { user: this.auth.currentUser, errorCode: "", errorMessage: "" };
    }

    const trySignInAnon = async () => {
      const cred = await this.auth.signInAnonymously();
      const user = cred?.user || this.auth.currentUser || null;
      if (user) {
        await user.getIdToken(false).catch(() => {});
      }
      return user;
    };

    try {
      const user = await trySignInAnon();
      if (user) {
        this.authStatus.anonymousSupported = true;
        return { user, errorCode: "", errorMessage: "" };
      }
      return { user: null, errorCode: "EMPTY_ANON_USER", errorMessage: "signInAnonymously không trả về UID" };
    } catch (err) {
      const code = String(err?.code || err?.message || "AUTH_UNKNOWN");
      // Một số trình duyệt Tab Ẩn danh / Safari chặn IndexedDB persistence -> fallback về Persistence.NONE rồi thử lại 1 lần
      const persistenceNone = getLoadedFirebase()?.auth?.Auth?.Persistence?.NONE;
      if (
        (code.includes("web-storage-unsupported") || code.includes("operation-not-supported")) &&
        typeof persistenceNone !== "undefined"
      ) {
        try {
          await this.auth.setPersistence(persistenceNone);
          const retryUser = await trySignInAnon();
          if (retryUser) {
            this.authStatus.anonymousSupported = true;
            return { user: retryUser, errorCode: "", errorMessage: "" };
          }
        } catch (retryErr) {
          const rCode = String(retryErr?.code || retryErr?.message || code);
          return { user: null, errorCode: rCode, errorMessage: String(retryErr?.message || "") };
        }
      }

      if (
        code.includes("operation-not-allowed") ||
        code.includes("configuration-not-found") ||
        code.includes("admin-restricted-operation")
      ) {
        this.authStatus.anonymousSupported = false;
      }
      log.warn("Anonymous auth failed", { details: { code, message: err?.message || "" } });
      return { user: null, errorCode: code, errorMessage: String(err?.message || "") };
    }
  },


  /**
   * Đăng nhập Quản trị hệ thống:
   * - Chế độ Firebase: bắt buộc xác thực qua Firebase Authentication (Email & Password).
   *   Nếu gõ tên ngắn không có `@` (VD: `admin`), tự nối `@dragon-livescore.local`.
   * - Chế độ Demo Offline (Local): kiểm tra băm SHA-256 trên máy.
   */
  async verifySystemAdminLogin(usernameOrEmail, password) {
    this.ensureFirebaseReady();
    const rawUser = String(usernameOrEmail || "").trim().toLowerCase();
    const cleanPass = String(password || "").trim();
    if (!rawUser || !cleanPass) {
      return { ok: false, error: "Vui lòng nhập đầy đủ Email/Tài khoản và Mật khẩu!" };
    }

    if (this.getEffectiveEngine() === "pocketbase" && this.isPocketBaseConfigured()) {
      const defaultDomain = String(window.FIREBASE_ADMIN_EMAIL_DOMAIN || DEFAULT_ADMIN_EMAIL_DOMAIN).trim();
      const email = rawUser.includes("@") ? rawUser : `${rawUser}@${defaultDomain}`;
      try {
        const pbAdapter = await this._loadPocketBaseAdapter();
        const pbLogin = await pbAdapter.loginAdminWithPassword(email, cleanPass, {
          allowSuperuser: true
        });
        this.authStatus.initialized = true;
        this.authStatus.uid = pbLogin.authState.uid || "pb_admin";
        this.authStatus.email = pbLogin.authState.email || email;
        this.authStatus.isAnonymous = false;
        this.authStatus.isSystemAdmin = true;
        this.clientContext.adminUnlocked = true;
        try {
          localStorage.setItem(HAS_SYS_ADMIN_HINT_KEY, "1");
        } catch (_) {}
        this._notifyAuthListeners();
        // Đăng nhập nền vào Firebase Auth (nếu cùng email/mật khẩu) để RTDB dự phòng sẵn sàng chép nóng tức thì
        if (this.isAuthConfigured?.() && !this.auth) {
          this.ensureFirebaseRuntimeLoaded()
            .then((ok) => {
              if (ok && this.auth && typeof this.auth.signInWithEmailAndPassword === "function") {
                return this.auth.signInWithEmailAndPassword(email, cleanPass);
              }
            })
            .catch(() => {});
        } else if (this.auth && typeof this.auth.signInWithEmailAndPassword === "function") {
          this.auth.signInWithEmailAndPassword(email, cleanPass).catch(() => {});
        }
        if (this.tournamentSlug && this.engine === "pocketbase") {
          this._refreshPocketBaseTransport?.();
          this._loadAdminPinVaultIfUnlocked?.().catch(() => {});
        }
        return { ok: true, username: this.authStatus.email };
      } catch (pbErr) {
        return {
          ok: false,
          error: pbErr?.userMessage || `Sai Email quản trị PocketBase (${email}) hoặc mật khẩu!`
        };
      }
    }

    if (this.mode === "firebase" && !this.auth && this.isAuthConfigured?.()) {
      await this.ensureFirebaseRuntimeLoaded().catch(() => false);
    }
    if (this.mode === "firebase" && this.auth) {
      const defaultDomain = String(window.FIREBASE_ADMIN_EMAIL_DOMAIN || DEFAULT_ADMIN_EMAIL_DOMAIN).trim();
      const email = rawUser.includes("@") ? rawUser : `${rawUser}@${defaultDomain}`;

      try {
        const cred = await this.auth.signInWithEmailAndPassword(email, cleanPass);
        const user = cred?.user;
        if (!user) {
          return { ok: false, error: "Không thể xác thực tài khoản quản trị." };
        }
        const allowed = await this._ensureOrVerifySystemAdminUid(user);
        if (!allowed) {
          await this.auth.signOut();
          return {
            ok: false,
            error: "Tài khoản này chưa được cấp quyền Quản trị hệ thống trong `system_admins`!"
          };
        }

        this.authStatus.uid = user.uid;
        this.authStatus.email = user.email || email;
        this.authStatus.isAnonymous = false;
        this.authStatus.isSystemAdmin = true;
        this.clientContext.adminUnlocked = true;
        try {
          localStorage.setItem(HAS_SYS_ADMIN_HINT_KEY, "1");
        } catch (_) {}
        if (this.isPocketBaseConfigured()) {
          this.loginPocketBaseAdmin?.(this.authStatus.email, cleanPass).catch(() => {});
        }
        return { ok: true, username: user.email || rawUser };
      } catch (err) {
        const code = String(err?.code || "");
        if (code.includes("operation-not-allowed") || code.includes("configuration-not-found")) {
          this.authStatus.emailAuthSupported = false;
          return {
            ok: false,
            code: "AUTH_NOT_ENABLED",
            error:
              `Chưa bật Email/Password trong Firebase Console! Vào Firebase Console → Authentication → Sign-in method → Bật "Email/Password" & "Anonymous", sau đó tạo tài khoản "${email}" trong tab Users.`
          };
        }
        if (
          code.includes("wrong-password") ||
          code.includes("user-not-found") ||
          code.includes("invalid-credential") ||
          code.includes("invalid-email")
        ) {
          return {
            ok: false,
            error: `Sai Email quản trị (${email}) hoặc mật khẩu!`
          };
        }
        if (code.includes("too-many-requests")) {
          return {
            ok: false,
            error: "Đăng nhập sai quá nhiều lần. Vui lòng đợi ít phút rồi thử lại!"
          };
        }
        return { ok: false, error: `Lỗi xác thực Firebase Auth (${code || "NETWORK"}).` };
      }
    }

    // Chế độ Demo Offline (Local Mode) — chỉ kiểm tra băm SHA-256 cục bộ
    const defaultHash = await sha256Hex(`dgl_local_admin_v2:admin:${DEFAULT_LOCAL_DEMO_PASS}`);
    let expectedUser = "admin";
    let expectedHash = defaultHash;
    try {
      const stored = localStorage.getItem(LOCAL_ADMIN_HASH_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed?.username) expectedUser = String(parsed.username).trim().toLowerCase();
        if (parsed?.passHash) expectedHash = String(parsed.passHash);
      }
    } catch (e) {}

    const inputHash = await sha256Hex(`dgl_local_admin_v2:${rawUser}:${cleanPass}`);
    const ok = rawUser === expectedUser && inputHash === expectedHash;
    return {
      ok,
      username: expectedUser,
      error: ok ? "" : "Sai tài khoản hoặc mật khẩu chế độ Demo Local!"
    };
  },

  async signOutSystemAdmin() {
    this.authStatus.isSystemAdmin = false;
    this.clientContext.adminUnlocked = false;
    try {
      localStorage.removeItem(HAS_SYS_ADMIN_HINT_KEY);
    } catch (_) {}
    this._privateVaultCache = null;
    this._lastRtdbIdToken = "";
    this._stopRtdbPresenceWatch?.();
    this._stopRtdbControlChannel?.();
    this._detachRtdbListenersOnly?.();
    this._detachPocketBaseListenersOnly?.();
    this._releaseRtdbSocketIfIdle?.();
    if (this.isPocketBaseConfigured()) {
      this._loadPocketBaseAdapter?.()
        .then((pbAdapter) => pbAdapter.logout())
        .catch(() => {});
    }
    if (this.mode === "firebase" && this.auth && this.auth.currentUser && !this.auth.currentUser.isAnonymous) {
      try {
        await this.auth.signOut();
      } catch (e) {}
    }
    if (this.tournamentSlug && this.engine === "rtdb") {
      this._refreshRtdbTransport?.();
    }
  }
};
