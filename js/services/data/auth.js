/**
 * Firebase SDK init, Firebase Authentication (Anonymous & Email/Password) và Quản trị hệ thống.
 */

import { sha256Hex } from "../../utils/dom.js";
import { createLogger } from "../../utils/logger.js";
import { firebase } from "../firebase-adapter.js";
import {
  SYSTEM_CONFIG_COLLECTION,
  SYSTEM_ADMINS_COLLECTION,
  ADMIN_BOOTSTRAP_DOC_ID,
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

  ensureFirebaseReady() {
    this.rtdbPath = String(window.FIREBASE_TOURNAMENT_PATH || "dragon_livescore_tournament").trim();
    if (this._firebaseInitialized && this.mode === "firebase") {
      return true;
    }

    if (this.isFirebaseConfigured()) {
      try {
        if (!firebase.apps.length) {
          firebase.initializeApp(window.FIREBASE_CONFIG);
        }
        if (this.isFirestoreConfigured() && !this.db) {
          this.db = firebase.firestore();
        }
        if (this.isRtdbConfigured() && !this.rtdb) {
          this.rtdb = firebase.database();
        }
        if (this.isAuthConfigured() && !this.auth) {
          this.auth = firebase.auth();
          this._bindAuthListenerOnce();
        }
        this._firebaseInitialized = true;
        this.mode = "firebase";
        return true;
      } catch (err) {
        log.logError(err, { message: "Firebase init failed, switching to Local mode" });
      }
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
    const preferRtdb = this.getEffectiveEngine() === "rtdb";

    // 1. Ưu tiên kiểm tra `system_admins/{uid}` trên RTDB trước (0 lượt đọc Firestore khi chạy RTDB!)
    // Dùng REST nếu WebSocket chưa mở để không mở kết nối thừa ở Trang chủ / Dashboard
    if (preferRtdb && this._canUseAuthenticatedRtdbRest?.() && !this.rtdb?.isSocketActive?.()) {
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
    } else if (preferRtdb && this.rtdb) {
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

    if (!this.db) {
      // Nếu không cấu hình Firestore nhưng có RTDB và nhánh `system_admins` còn trống -> tự bootstrap trên RTDB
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
        } catch (e) {}
      }
      return true;
    }

    try {
      const adminDocRef = this.db.collection(SYSTEM_ADMINS_COLLECTION).doc(user.uid);
      const existingAdminSnap = await adminDocRef.get();
      this.stats.firestoreReads++;
      this._bumpStats();
      if (existingAdminSnap.exists) {
        // Tự đồng bộ ngược UID Admin sẵn có sang RTDB để các lần sau 0 tốn Firestore read & khớp `database.rules.json`
        if (this.rtdb) {
          const data = existingAdminSnap.data() || {};
          this.rtdb
            .ref(`${this.rtdbPath}/${SYSTEM_ADMINS_COLLECTION}/${user.uid}`)
            .set({
              email: data.email || user.email || "",
              role: data.role || "owner",
              createdAt: Number(data.createdAt) || this.nowServer()
            })
            .catch(() => {});
        }
        return true;
      }

      // Kiểm tra bootstrap tài khoản Admin đầu tiên của hệ thống
      const bootstrapRef = this.db.collection(SYSTEM_CONFIG_COLLECTION).doc(ADMIN_BOOTSTRAP_DOC_ID);
      const bootSnap = await bootstrapRef.get();
      this.stats.firestoreReads++;
      this._bumpStats();

      if (!bootSnap.exists) {
        const now = this.nowServer();
        await bootstrapRef.set({
          ownerUid: user.uid,
          ownerEmail: user.email || "",
          createdAt: now
        });
        await adminDocRef.set({
          uid: user.uid,
          email: user.email || "",
          role: "owner",
          createdAt: now
        });
        if (this.rtdb) {
          this.rtdb
            .ref(`${this.rtdbPath}/${SYSTEM_ADMINS_COLLECTION}/${user.uid}`)
            .set({ email: user.email || "", role: "owner", createdAt: now })
            .catch(() => {});
        }
        this.stats.firestoreWrites += 2;
        this._bumpStats();
        return true;
      }

      const bootData = bootSnap.data() || {};
      if (bootData.ownerUid === user.uid) {
        const now = this.nowServer();
        await adminDocRef.set({
          uid: user.uid,
          email: user.email || "",
          role: "owner",
          createdAt: now
        });
        if (this.rtdb) {
          this.rtdb
            .ref(`${this.rtdbPath}/${SYSTEM_ADMINS_COLLECTION}/${user.uid}`)
            .set({ email: user.email || "", role: "owner", createdAt: now })
            .catch(() => {});
        }
        return true;
      }

      return false;
    } catch (err) {
      // Nếu Security Rules chưa được cập nhật cho `system_admins`, vẫn chấp nhận user Email/Password hợp lệ của project
      log.warn("Admin UID registry check skipped", { details: { code: err?.code || "", message: err?.message || "" } });
      return true;
    }
  },

  async _ensureAuthUserForPinSession() {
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
      if (
        (code.includes("web-storage-unsupported") || code.includes("operation-not-supported")) &&
        typeof firebase?.auth?.Auth?.Persistence?.NONE !== "undefined"
      ) {
        try {
          await this.auth.setPersistence(firebase.auth.Auth.Persistence.NONE);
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
        this._notifyAuthListeners();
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
