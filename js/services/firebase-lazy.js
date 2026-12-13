/**
 * ============================================================================
 * LAZY FIREBASE SDK LOADER (P2.1)
 * ============================================================================
 * Tách `firebase-adapter.js` (~78 KB gzip SDK modular) khỏi bundle khởi động
 * khi giải đấu đang chạy trên PocketBase VPS hoặc chế độ Local. Chỉ nạp động
 * khi thực sự cần Firebase Auth / Realtime Database.
 */

export const RTDB_SERVER_TIMESTAMP = Object.freeze({ ".sv": "timestamp" });

let _firebasePromise = null;
let _loadedFirebase = null;

export function getLoadedFirebase() {
  return _loadedFirebase;
}

export async function loadFirebaseAdapter() {
  if (_loadedFirebase) return _loadedFirebase;
  if (!_firebasePromise) {
    _firebasePromise = import("./firebase-adapter.js")
      .then((mod) => {
        _loadedFirebase = mod.firebase;
        return _loadedFirebase;
      })
      .catch((err) => {
        _firebasePromise = null;
        throw err;
      });
  }
  return _firebasePromise;
}
