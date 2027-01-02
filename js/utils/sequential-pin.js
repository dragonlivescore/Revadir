/**
 * Tiện ích thuần túy sinh/gợi ý mã PIN tuần tự (3+ chữ số hoặc tiền tố + số).
 * Tách khỏi `js/services/excel/schema.js` để tránh kéo toàn bộ chunk Excel
 * vào `admin-ui` / `admin-actions` khi chỉ cần gợi ý PIN cho Flight/Trận mới.
 */

export function parseSequentialPinPattern(rawPin) {
  const clean = String(rawPin ?? "")
    .replace(/^'/, "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
  if (!clean) return null;
  const m = clean.match(/^([A-Z_-]*)(\d+)$/);
  if (!m) return null;
  const prefix = m[1] || "";
  const digits = m[2];
  const num = parseInt(digits, 10);
  if (!Number.isFinite(num)) return null;
  return { prefix, num, width: Math.max(prefix ? digits.length : 3, digits.length) };
}

export function formatSequentialPin(prefix, num, width = 3) {
  const safeNum = Math.max(0, Math.round(Number(num) || 0));
  const padded = String(safeNum).padStart(Math.max(1, width), "0");
  return `${prefix || ""}${padded}`;
}

/**
 * Tự động điền mã PIN 3 số nối tiếp cho các Flight / Trận đấu để trống cột PIN:
 * - Kéo nối tiếp theo đầu số người dùng đặt ở 1–2 Flight đầu (VD: 101 -> 102, 103...; 201 -> 202, 203...).
 * - Nếu giữa danh sách người dùng đặt đầu số mới (VD: Flight 11 = 201), tự kéo nối tiếp 202, 203... từ đó trở đi.
 * - Nếu để trống toàn bộ cột PIN, mặc định đánh mã 3 chữ số bắt đầu từ `defaultStart` (101, 102...).
 */
export function fillSequentialPins(items, { defaultStart = 101, usedPins = new Set(), adminPin = "" } = {}) {
  const blocked = new Set(usedPins);
  const cleanAdminPin = String(adminPin || "").trim().toUpperCase();
  if (cleanAdminPin) blocked.add(cleanAdminPin);

  const list = Array.isArray(items) ? items : [];
  list.forEach((it) => {
    const p = String(it?.pin || "").trim().toUpperCase();
    if (p) blocked.add(p);
  });

  let cursor = { prefix: "", num: defaultStart - 1, width: 3 };
  const firstSeedIdx = list.findIndex((it) => parseSequentialPinPattern(it?.pin) !== null);
  if (firstSeedIdx > 0) {
    const seed = parseSequentialPinPattern(list[firstSeedIdx].pin);
    if (seed) {
      const inferredStart = seed.num - firstSeedIdx;
      cursor = {
        prefix: seed.prefix,
        num: inferredStart >= 1 ? inferredStart - 1 : defaultStart - 1,
        width: seed.width
      };
    }
  }

  const generated = [];
  list.forEach((it) => {
    const existing = String(it?.pin || "").trim().toUpperCase();
    if (existing) {
      const parsed = parseSequentialPinPattern(existing);
      if (parsed) {
        cursor = { prefix: parsed.prefix, num: parsed.num, width: parsed.width };
      }
      return;
    }

    let candidateNum = cursor.num + 1;
    let candidate = formatSequentialPin(cursor.prefix, candidateNum, cursor.width);
    let guard = 0;
    while (blocked.has(candidate) && guard < 10000) {
      candidateNum++;
      candidate = formatSequentialPin(cursor.prefix, candidateNum, cursor.width);
      guard++;
    }
    cursor.num = candidateNum;
    blocked.add(candidate);
    if (usedPins instanceof Set) usedPins.add(candidate);
    it.pin = candidate;
    generated.push(candidate);
  });

  return { count: generated.length, generated };
}

/**
 * Gợi ý mã PIN 3 số nối tiếp khi thêm Flight / Trận mới thủ công trên trang Admin.
 */
export function suggestNextSequentialPin(existingItems = [], { defaultStart = 101, adminPin = "" } = {}) {
  const blocked = new Set();
  const cleanAdmin = String(adminPin || "").trim().toUpperCase();
  if (cleanAdmin) blocked.add(cleanAdmin);

  const list = Array.isArray(existingItems) ? existingItems : [];
  list.forEach((it) => {
    const p = String(it?.pin || "").trim().toUpperCase();
    if (p) blocked.add(p);
  });

  let cursor = { prefix: "", num: defaultStart - 1, width: 3 };
  for (let i = list.length - 1; i >= 0; i--) {
    const parsed = parseSequentialPinPattern(list[i]?.pin);
    if (parsed) {
      cursor = parsed;
      break;
    }
  }

  let candidateNum = cursor.num + 1;
  let candidate = formatSequentialPin(cursor.prefix, candidateNum, cursor.width);
  let guard = 0;
  while (blocked.has(candidate) && guard < 10000) {
    candidateNum++;
    candidate = formatSequentialPin(cursor.prefix, candidateNum, cursor.width);
    guard++;
  }
  return candidate;
}
