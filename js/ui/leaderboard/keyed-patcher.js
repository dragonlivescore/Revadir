/**
 * Tiện ích cập nhật DOM theo khóa ổn định (Keyed DOM Patching) cho Live Leaderboard (Task P1.2).
 * - Tái sử dụng node không đổi, bảo toàn event handler, focus, scroll position & filter state.
 * - Chỉ cập nhật đúng cell/slot có nội dung hoặc class thay đổi.
 */

const htmlCache = new WeakMap();
const textCache = new WeakMap();
const classCache = new WeakMap();
const cellCache = new WeakMap();
const slotCache = new WeakMap();
const rowVersionCache = new WeakMap();

function getDatasetOrAttr(el, camel, attr) {
  if (!el) return "";
  if (el.dataset && el.dataset[camel] !== undefined) {
    return String(el.dataset[camel]);
  }
  if (typeof el.getAttribute === "function") {
    return String(el.getAttribute(attr) || "");
  }
  return "";
}

function setDatasetOrAttr(el, camel, attr, val) {
  if (!el) return;
  const str = String(val ?? "");
  if (el.dataset) {
    el.dataset[camel] = str;
  } else if (typeof el.setAttribute === "function") {
    el.setAttribute(attr, str);
  }
}

function collectSlotElements(root) {
  const map = new Map();
  if (!root) return map;

  if (typeof root.querySelectorAll === "function") {
    const list = root.querySelectorAll("[data-slot-key]");
    for (let i = 0; i < list.length; i++) {
      const el = list[i];
      const key = getDatasetOrAttr(el, "slotKey", "data-slot-key");
      if (key) {
        map.set(key, {
          el,
          html: undefined,
          text: undefined,
          className: typeof el.className === "string" ? el.className : undefined
        });
      }
    }
    return map;
  }

  const walk = (node) => {
    const children = node?.children;
    if (!children) return;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      const key = getDatasetOrAttr(child, "slotKey", "data-slot-key");
      if (key) {
        map.set(key, {
          el: child,
          html: undefined,
          text: undefined,
          className: typeof child.className === "string" ? child.className : undefined
        });
      }
      walk(child);
    }
  };
  walk(root);
  return map;
}

export function resetElementCache(el) {
  if (!el) return;
  htmlCache.delete(el);
  textCache.delete(el);
  classCache.delete(el);
  cellCache.delete(el);
  slotCache.delete(el);
  rowVersionCache.delete(el);
}

export function patchHtmlIfChanged(el, nextHtml) {
  if (!el) return false;
  const htmlStr = String(nextHtml ?? "");
  if (!textCache.has(el) && htmlCache.get(el) === htmlStr) return false;
  el.innerHTML = htmlStr;
  htmlCache.set(el, htmlStr);
  textCache.delete(el);
  return true;
}

export function patchTextIfChanged(el, nextText) {
  if (!el) return false;
  const str = String(nextText ?? "");
  const hadHtml = htmlCache.has(el);
  const cached = textCache.get(el);
  if (!hadHtml && (cached === str || el.textContent === str)) {
    textCache.set(el, str);
    return false;
  }
  el.textContent = str;
  textCache.set(el, str);
  htmlCache.delete(el);
  return true;
}

export function patchClassIfChanged(el, nextClass) {
  if (!el) return false;
  const clsStr = String(nextClass ?? "");
  const cached = classCache.get(el);
  if (cached === clsStr || el.className === clsStr) {
    classCache.set(el, clsStr);
    return false;
  }
  el.className = clsStr;
  classCache.set(el, clsStr);
  return true;
}

export function patchKeyedCells(rowEl, cellModels, { tagName = "td" } = {}) {
  if (!rowEl || !Array.isArray(cellModels)) {
    return { cellsPatched: 0, mutated: false };
  }

  const cached = cellCache.get(rowEl);
  const needsRebuild =
    !cached ||
    cached.length !== cellModels.length ||
    cellModels.some((m, idx) => cached[idx].key !== m.key);

  if (needsRebuild) {
    while (rowEl.firstChild) {
      rowEl.removeChild(rowEl.firstChild);
    }
    const nextCache = [];
    for (let i = 0; i < cellModels.length; i++) {
      const m = cellModels[i];
      const cellEl = document.createElement(tagName);
      setDatasetOrAttr(cellEl, "cellKey", "data-cell-key", m.key);
      const clsStr = String(m.className ?? "");
      const htmlStr = String(m.html ?? "");
      if (clsStr) cellEl.className = clsStr;
      cellEl.innerHTML = htmlStr;
      rowEl.appendChild(cellEl);
      nextCache.push({ key: m.key, el: cellEl, html: htmlStr, className: clsStr });
    }
    cellCache.set(rowEl, nextCache);
    return { cellsPatched: cellModels.length, mutated: true };
  }

  let cellsPatched = 0;
  for (let i = 0; i < cellModels.length; i++) {
    const m = cellModels[i];
    const entry = cached[i];
    const clsStr = String(m.className ?? "");
    const htmlStr = String(m.html ?? "");
    let cellMutated = false;

    if (entry.className !== clsStr) {
      entry.el.className = clsStr;
      entry.className = clsStr;
      cellMutated = true;
    }
    if (entry.html !== htmlStr) {
      entry.el.innerHTML = htmlStr;
      entry.html = htmlStr;
      cellMutated = true;
    }
    if (cellMutated) cellsPatched++;
  }

  return { cellsPatched, mutated: cellsPatched > 0 };
}

export function patchKeyedSlots(cardEl, slotModels) {
  if (!cardEl || !Array.isArray(slotModels)) {
    return { slotsPatched: 0, mutated: false };
  }

  let map = slotCache.get(cardEl);
  if (!map) {
    map = collectSlotElements(cardEl);
    slotCache.set(cardEl, map);
  }

  let slotsPatched = 0;
  for (let i = 0; i < slotModels.length; i++) {
    const m = slotModels[i];
    const entry = map.get(m.key);
    if (!entry) continue;

    let slotMutated = false;
    if (m.className !== undefined) {
      const clsStr = String(m.className);
      if (entry.className !== clsStr) {
        entry.el.className = clsStr;
        entry.className = clsStr;
        slotMutated = true;
      }
    }
    if (m.text !== undefined) {
      const textStr = String(m.text ?? "");
      if (entry.text !== textStr && entry.el.textContent !== textStr) {
        entry.el.textContent = textStr;
        slotMutated = true;
      }
      entry.text = textStr;
    } else if (m.html !== undefined) {
      const htmlStr = String(m.html ?? "");
      if (entry.html !== htmlStr) {
        entry.el.innerHTML = htmlStr;
        entry.html = htmlStr;
        slotMutated = true;
      }
    }
    if (slotMutated) slotsPatched++;
  }

  return { slotsPatched, mutated: slotsPatched > 0 };
}

export function patchKeyedList(
  container,
  items,
  { getKey, createNode, patchNode, getItemVersion, forceFullRebuild = false, forcePatch = false } = {}
) {
  const stats = {
    total: Array.isArray(items) ? items.length : 0,
    created: 0,
    reused: 0,
    moved: 0,
    removed: 0,
    nodesPatched: 0,
    cellsPatched: 0
  };
  if (!container || !Array.isArray(items) || typeof getKey !== "function") {
    return stats;
  }

  if (forceFullRebuild) {
    while (container.firstChild) {
      const dead = container.firstChild;
      stats.removed++;
      resetElementCache(dead);
      container.removeChild(dead);
    }
  }

  const nextKeys = new Set();
  for (let i = 0; i < items.length; i++) {
    nextKeys.add(String(getKey(items[i], i)));
  }

  const existingByKey = new Map();
  const initialChildren = Array.from(container.children || []);
  for (let i = 0; i < initialChildren.length; i++) {
    const child = initialChildren[i];
    const key = getDatasetOrAttr(child, "rowKey", "data-row-key");
    if (!key || !nextKeys.has(key) || existingByKey.has(key)) {
      resetElementCache(child);
      container.removeChild(child);
      stats.removed++;
    } else {
      existingByKey.set(key, child);
    }
  }

  const hasVersionFn = typeof getItemVersion === "function";

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const key = String(getKey(item, i));
    const nextVersion = hasVersionFn ? getItemVersion(item, i) : undefined;
    let node = existingByKey.get(key);

    if (node) {
      stats.reused++;
      const versionUnchanged =
        hasVersionFn &&
        !forcePatch &&
        rowVersionCache.has(node) &&
        rowVersionCache.get(node) === nextVersion;
      if (!versionUnchanged && typeof patchNode === "function") {
        const res = patchNode(node, item, i);
        const count = Number(res?.cellsPatched ?? res?.slotsPatched) || 0;
        stats.cellsPatched += count;
        if (res?.mutated || count > 0) {
          stats.nodesPatched++;
        }
        if (hasVersionFn) {
          rowVersionCache.set(node, nextVersion);
        }
      }
      const currentAtIdx = (container.children && container.children[i]) || null;
      if (currentAtIdx !== node) {
        container.insertBefore(node, currentAtIdx);
        stats.moved++;
      }
    } else {
      node = createNode(item, i);
      setDatasetOrAttr(node, "rowKey", "data-row-key", key);
      if (hasVersionFn) {
        rowVersionCache.set(node, nextVersion);
      }
      stats.created++;
      stats.nodesPatched++;
      const refNode = (container.children && container.children[i]) || null;
      container.insertBefore(node, refNode);
    }
  }

  return stats;
}
