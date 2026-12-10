/**
 * ============================================================================
 * FIREBASE MODULAR SDK ADAPTER (v11+ ESM, TREE-SHAKABLE)
 * ============================================================================
 * Bọc các hàm modular (`firebase/app`, `firebase/auth`, `firebase/firestore`,
 * `firebase/database`) thành giao diện gọn nhẹ tương thích 100% với các lời gọi
 * trong `data-service.js` mà không cần tải 4 file compat từ CDN `gstatic.com`.
 */

import { initializeApp as modularInitializeApp, getApps, getApp } from "firebase/app";
import {
  getAuth,
  onAuthStateChanged,
  signInAnonymously,
  signInWithEmailAndPassword,
  signOut,
  setPersistence,
  inMemoryPersistence,
  browserLocalPersistence,
  browserSessionPersistence
} from "firebase/auth";
import {
  getFirestore,
  collection as fsCollection,
  doc as fsDoc,
  getDoc as fsGetDoc,
  getDocs as fsGetDocs,
  setDoc as fsSetDoc,
  updateDoc as fsUpdateDoc,
  deleteDoc as fsDeleteDoc,
  addDoc as fsAddDoc,
  onSnapshot as fsOnSnapshot,
  writeBatch as fsWriteBatch,
  query as fsQuery,
  where as fsWhere,
  orderBy as fsOrderBy,
  limit as fsLimit,
  deleteField,
  serverTimestamp
} from "firebase/firestore";
import {
  getDatabase,
  ref as rtdbRef,
  child as rtdbChild,
  get as rtdbGet,
  set as rtdbSet,
  update as rtdbUpdate,
  remove as rtdbRemove,
  push as rtdbPush,
  onValue as rtdbOnValue,
  onDisconnect as rtdbOnDisconnect,
  query as rtdbQuery,
  orderByChild as rtdbOrderByChild,
  limitToLast as rtdbLimitToLast,
  limitToFirst as rtdbLimitToFirst,
  goOffline as rtdbGoOffline,
  goOnline as rtdbGoOnline,
  serverTimestamp as rtdbServerTimestamp
} from "firebase/database";

let _cachedAuth = null;
let _cachedDb = null;
let _cachedRtdb = null;

function _ensureApp() {
  const apps = getApps();
  if (!apps.length) {
    throw new Error("Firebase App chưa được khởi tạo (initializeApp).");
  }
  return getApp();
}

function _unwrapDocRef(docRef) {
  return docRef && docRef._raw ? docRef._raw : docRef;
}

function _hasOptions(options) {
  return Boolean(options && typeof options === "object" && Object.keys(options).length > 0);
}

// ============================================================================
// FIRESTORE ADAPTER
// ============================================================================
function _wrapDocSnapshot(rawSnap) {
  return {
    id: rawSnap.id,
    exists: typeof rawSnap.exists === "function" ? rawSnap.exists() : Boolean(rawSnap.exists),
    metadata: rawSnap.metadata,
    ref: _wrapDocRef(rawSnap.ref),
    data: () => rawSnap.data(),
    get: (fieldPath) => rawSnap.get(fieldPath)
  };
}

function _wrapQuerySnapshot(rawSnap) {
  const docs = rawSnap.docs.map((d) => _wrapDocSnapshot(d));
  return {
    docs,
    size: rawSnap.size,
    empty: rawSnap.empty,
    metadata: rawSnap.metadata,
    forEach: (cb) => docs.forEach(cb),
    docChanges: () =>
      rawSnap.docChanges().map((chg) => ({
        type: chg.type,
        doc: _wrapDocSnapshot(chg.doc),
        oldIndex: chg.oldIndex,
        newIndex: chg.newIndex
      }))
  };
}

function _wrapDocRef(rawDocRef) {
  return {
    _raw: rawDocRef,
    id: rawDocRef.id,
    path: rawDocRef.path,
    collection(subPath) {
      return _wrapCollectionOrQuery(fsCollection(rawDocRef, subPath), [], true);
    },
    async get() {
      const snap = await fsGetDoc(rawDocRef);
      return _wrapDocSnapshot(snap);
    },
    set(data, options) {
      return _hasOptions(options) ? fsSetDoc(rawDocRef, data, options) : fsSetDoc(rawDocRef, data);
    },
    update(data) {
      return fsUpdateDoc(rawDocRef, data);
    },
    delete() {
      return fsDeleteDoc(rawDocRef);
    },
    onSnapshot(onNext, onError) {
      const wrappedNext = (snap) => onNext(_wrapDocSnapshot(snap));
      return typeof onError === "function"
        ? fsOnSnapshot(rawDocRef, wrappedNext, onError)
        : fsOnSnapshot(rawDocRef, wrappedNext);
    }
  };
}

function _wrapCollectionOrQuery(rawColRef, constraints = [], isBaseCollection = false) {
  const buildTarget = () =>
    constraints.length > 0 ? fsQuery(rawColRef, ...constraints) : rawColRef;

  const wrapper = {
    _raw: rawColRef,
    where(field, opStr, value) {
      return _wrapCollectionOrQuery(rawColRef, [...constraints, fsWhere(field, opStr, value)], false);
    },
    orderBy(field, directionStr) {
      const constraint = directionStr ? fsOrderBy(field, directionStr) : fsOrderBy(field);
      return _wrapCollectionOrQuery(rawColRef, [...constraints, constraint], false);
    },
    limit(count) {
      return _wrapCollectionOrQuery(rawColRef, [...constraints, fsLimit(count)], false);
    },
    async get() {
      const snap = await fsGetDocs(buildTarget());
      return _wrapQuerySnapshot(snap);
    },
    onSnapshot(onNext, onError) {
      const wrappedNext = (snap) => onNext(_wrapQuerySnapshot(snap));
      return typeof onError === "function"
        ? fsOnSnapshot(buildTarget(), wrappedNext, onError)
        : fsOnSnapshot(buildTarget(), wrappedNext);
    }
  };

  if (isBaseCollection) {
    wrapper.id = rawColRef.id;
    wrapper.path = rawColRef.path;
    wrapper.doc = (docId) =>
      docId !== undefined ? _wrapDocRef(fsDoc(rawColRef, String(docId))) : _wrapDocRef(fsDoc(rawColRef));
    wrapper.add = async (data) => {
      const addedRef = await fsAddDoc(rawColRef, data);
      return _wrapDocRef(addedRef);
    };
  }

  return wrapper;
}

function _createFirestoreAdapter(rawDb) {
  return {
    _raw: rawDb,
    collection(path) {
      return _wrapCollectionOrQuery(fsCollection(rawDb, path), [], true);
    },
    doc(path) {
      return _wrapDocRef(fsDoc(rawDb, path));
    },
    batch() {
      const rawBatch = fsWriteBatch(rawDb);
      const batchWrapper = {
        set(docRef, data, options) {
          const target = _unwrapDocRef(docRef);
          if (_hasOptions(options)) rawBatch.set(target, data, options);
          else rawBatch.set(target, data);
          return batchWrapper;
        },
        update(docRef, data) {
          rawBatch.update(_unwrapDocRef(docRef), data);
          return batchWrapper;
        },
        delete(docRef) {
          rawBatch.delete(_unwrapDocRef(docRef));
          return batchWrapper;
        },
        commit() {
          return rawBatch.commit();
        }
      };
      return batchWrapper;
    }
  };
}

// ============================================================================
// REALTIME DATABASE (RTDB) ADAPTER
// ============================================================================
function _wrapRtdbRefOrQuery(rawRef, constraints = [], isBaseRef = false) {
  const listeners = new Map(); // eventType -> Map<callback, unsubscribe>
  const buildTarget = () =>
    constraints.length > 0 ? rtdbQuery(rawRef, ...constraints) : rawRef;

  const wrapper = {
    _raw: rawRef,
    key: rawRef.key,
    orderByChild(path) {
      return _wrapRtdbRefOrQuery(rawRef, [...constraints, rtdbOrderByChild(path)], false);
    },
    limitToLast(limitCount) {
      return _wrapRtdbRefOrQuery(rawRef, [...constraints, rtdbLimitToLast(limitCount)], false);
    },
    limitToFirst(limitCount) {
      return _wrapRtdbRefOrQuery(rawRef, [...constraints, rtdbLimitToFirst(limitCount)], false);
    },
    get() {
      return rtdbGet(buildTarget());
    },
    once(eventType = "value") {
      if (eventType !== "value") {
        throw new Error(`Unsupported RTDB once event type in adapter: ${eventType}`);
      }
      return rtdbGet(buildTarget());
    },
    on(eventType, callback, cancelCallback) {
      if (eventType !== "value" || typeof callback !== "function") {
        throw new Error(`Unsupported RTDB event type in adapter: ${eventType}`);
      }
      let typeMap = listeners.get(eventType);
      if (!typeMap) {
        typeMap = new Map();
        listeners.set(eventType, typeMap);
      }
      // Gỡ đăng ký cũ nếu cùng callback được gắn lại để tránh rò rỉ listener
      if (typeMap.has(callback)) {
        try {
          typeMap.get(callback)();
        } catch (e) {}
      }
      const unsub =
        typeof cancelCallback === "function"
          ? rtdbOnValue(buildTarget(), callback, cancelCallback)
          : rtdbOnValue(buildTarget(), callback);
      typeMap.set(callback, unsub);
      return callback;
    },
    off(eventType, callback) {
      if (!eventType) {
        listeners.forEach((typeMap) => {
          typeMap.forEach((unsub) => {
            try {
              unsub();
            } catch (e) {}
          });
          typeMap.clear();
        });
        listeners.clear();
        return;
      }
      const typeMap = listeners.get(eventType);
      if (!typeMap) return;
      if (typeof callback === "function") {
        const unsub = typeMap.get(callback);
        if (unsub) {
          try {
            unsub();
          } catch (e) {}
          typeMap.delete(callback);
        }
      } else {
        typeMap.forEach((unsub) => {
          try {
            unsub();
          } catch (e) {}
        });
        typeMap.clear();
      }
    }
  };

  if (isBaseRef) {
    wrapper.child = (subPath) => _wrapRtdbRefOrQuery(rtdbChild(rawRef, subPath), [], true);
    wrapper.set = (value) => rtdbSet(rawRef, value);
    wrapper.update = (values) => rtdbUpdate(rawRef, values);
    wrapper.remove = () => rtdbRemove(rawRef);
    wrapper.onDisconnect = () => rtdbOnDisconnect(rawRef);
    wrapper.push = function (value) {
      if (arguments.length > 0 && value !== undefined) {
        return rtdbPush(rawRef, value);
      }
      return _wrapRtdbRefOrQuery(rtdbPush(rawRef), [], true);
    };
  }

  return wrapper;
}

function _createRtdbAdapter(rawRtdb) {
  let socketStarted = false;
  let socketOffline = false;
  return {
    _raw: rawRtdb,
    isSocketActive() {
      return socketStarted && !socketOffline;
    },
    isSocketStarted() {
      return socketStarted;
    },
    goOffline() {
      // Tuyệt đối không gọi rtdbGoOffline trên DB chưa từng mở ref() vì SDK sẽ khởi tạo repo trước khi ngắt!
      if (!socketStarted && rawRtdb?._instanceStarted !== true) {
        socketOffline = true;
        return false;
      }
      try {
        rtdbGoOffline(rawRtdb);
        socketOffline = true;
        return true;
      } catch (e) {
        return false;
      }
    },
    goOnline() {
      if (!socketStarted && rawRtdb?._instanceStarted !== true) {
        socketOffline = false;
        return false;
      }
      try {
        rtdbGoOnline(rawRtdb);
        socketOffline = false;
        return true;
      } catch (e) {
        return false;
      }
    },
    ref(path) {
      socketStarted = true;
      if (socketOffline) {
        try {
          rtdbGoOnline(rawRtdb);
        } catch (e) {}
        socketOffline = false;
      }
      return _wrapRtdbRefOrQuery(
        path !== undefined ? rtdbRef(rawRtdb, path) : rtdbRef(rawRtdb),
        [],
        true
      );
    }
  };
}

// ============================================================================
// AUTH ADAPTER
// ============================================================================
function _createAuthAdapter(rawAuth) {
  return {
    _raw: rawAuth,
    get currentUser() {
      return rawAuth.currentUser;
    },
    onAuthStateChanged(cb) {
      return onAuthStateChanged(rawAuth, cb);
    },
    signInAnonymously() {
      return signInAnonymously(rawAuth);
    },
    signInWithEmailAndPassword(email, password) {
      return signInWithEmailAndPassword(rawAuth, email, password);
    },
    signOut() {
      return signOut(rawAuth);
    },
    setPersistence(persistence) {
      return setPersistence(rawAuth, persistence);
    }
  };
}

// ============================================================================
// EXPORT ADAPTER TƯƠNG THÍCH `firebase`
// ============================================================================
function firestore() {
  if (!_cachedDb) {
    _cachedDb = _createFirestoreAdapter(getFirestore(_ensureApp()));
  }
  return _cachedDb;
}
firestore.FieldValue = {
  delete: () => deleteField(),
  serverTimestamp: () => serverTimestamp()
};

function database() {
  if (!_cachedRtdb) {
    _cachedRtdb = _createRtdbAdapter(getDatabase(_ensureApp()));
  }
  return _cachedRtdb;
}
database.ServerValue = {
  TIMESTAMP: rtdbServerTimestamp()
};

function auth() {
  if (!_cachedAuth) {
    _cachedAuth = _createAuthAdapter(getAuth(_ensureApp()));
  }
  return _cachedAuth;
}
auth.Auth = {
  Persistence: {
    NONE: inMemoryPersistence,
    LOCAL: browserLocalPersistence,
    SESSION: browserSessionPersistence
  }
};

export const firebase = {
  get apps() {
    return getApps();
  },
  initializeApp(config) {
    if (getApps().length > 0) return getApp();
    return modularInitializeApp(config);
  },
  firestore,
  database,
  auth
};

export default firebase;
