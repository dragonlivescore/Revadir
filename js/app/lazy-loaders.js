/**
 * ============================================================================
 * ACYCLIC VIEW-LEVEL LAZY LOADERS (P2.1)
 * ============================================================================
 * Chỉ được import bởi `main.js`, `navigation.js`, `modals-utils.js`.
 * KHÔNG BAO GIỜ import file này từ `helpers.js`, `admin/*`, `caddie-*` hay `tv-mode.js`
 * để đảm bảo đồ thị import không có vòng lặp (zero circular dependencies).
 */

let _caddieUiModule = null;
let _caddiePocketGuardModule = null;
let _caddieBottomSheetModule = null;
let _caddieLoadPromise = null;

let _adminActionsPromise = null;
let _adminActionsLoaded = false;

let _tvModePromise = null;
let _tvModeLoaded = false;

export function getCaddieUI() {
  return _caddieUiModule;
}

export function getCaddiePocketGuard() {
  return _caddiePocketGuardModule;
}

export function getCaddieBottomSheet() {
  return _caddieBottomSheetModule;
}

export function isCaddieLoaded() {
  return Boolean(_caddieUiModule && _caddieLoadPromise);
}

export async function loadCaddieModule(app) {
  if (!_caddieLoadPromise) {
    _caddieLoadPromise = Promise.all([
      import("../ui/caddie-ui.js"),
      import("./caddie-actions.js"),
      import("../ui/caddie/pocket-guard.js"),
      import("../ui/caddie/bottom-sheet.js")
    ])
      .then(([uiMod, actionsMod, guardMod, sheetMod]) => {
        _caddieUiModule = uiMod.CaddieUI;
        _caddiePocketGuardModule = guardMod.PocketGuard;
        _caddieBottomSheetModule = sheetMod;
        if (app && typeof app === "object" && !app._caddieActionsLoaded) {
          Object.assign(app, actionsMod.caddieActionsMixin);
          app._caddieActionsLoaded = true;
        }
        return _caddieUiModule;
      })
      .catch((err) => {
        _caddieLoadPromise = null;
        throw err;
      });
  }
  const ui = await _caddieLoadPromise;
  if (app && typeof app === "object" && !app._caddieActionsLoaded) {
    const actionsMod = await import("./caddie-actions.js");
    Object.assign(app, actionsMod.caddieActionsMixin);
    app._caddieActionsLoaded = true;
  }
  return ui;
}

export function isAdminActionsLoaded() {
  return _adminActionsLoaded;
}

export async function loadAdminActions(app) {
  if (!_adminActionsPromise) {
    _adminActionsPromise = import("./admin-actions.js")
      .then((mod) => mod.adminActionsMixin)
      .catch((err) => {
        _adminActionsPromise = null;
        throw err;
      });
  }
  const mixin = await _adminActionsPromise;
  if (app && typeof app === "object" && !app._adminActionsLoaded) {
    Object.assign(app, mixin);
    app._adminActionsLoaded = true;
  }
  _adminActionsLoaded = true;
  return mixin;
}

export function isTvModeLoaded() {
  return _tvModeLoaded;
}

export async function loadTvMode(app) {
  if (!_tvModePromise) {
    _tvModePromise = import("./tv-mode.js")
      .then((mod) => mod.tvModeMixin)
      .catch((err) => {
        _tvModePromise = null;
        throw err;
      });
  }
  const mixin = await _tvModePromise;
  if (app && typeof app === "object" && !app._tvModeLoaded) {
    Object.assign(app, mixin);
    app._tvModeLoaded = true;
  }
  _tvModeLoaded = true;
  return mixin;
}
