/**
 * ============================================================================
 * DỊCH VỤ KIỂM TRA TIỀN KHỞI HÀNH GIẢI ĐẤU (ADMIN PREFLIGHT — TASK P1.10)
 * ============================================================================
 * Module thuần túy (zero DOM imports), đánh giá 10 hạng mục bắt buộc trước khi
 * bắt đầu hoặc phát hành kết quả giải đấu theo 3 mức: OK / WARNING / BLOCKED.
 */

import {
  COURSE_COMBINATIONS,
  getCourseData,
  normalizeActiveCourseCombos,
  parseCourseComboInput
} from "../config/courses.js";
import {
  isAutoSys36Hdc,
  isStrokePlayFormat,
  isPeoriaFormat,
  isNoLiveScoreFormat,
  normalizePeoriaConfig
} from "../engines/stroke-play-engine.js";
import { MatchPlayEngine, normalizeMatchDay } from "../engines/match-play-engine.js";
import { getResultStatusMeta, normalizeResultStatus } from "./audit-service.js";

export const PREFLIGHT_STATUS = Object.freeze({
  OK: "OK",
  WARNING: "WARNING",
  BLOCKED: "BLOCKED"
});

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
const MIN_VALID_HDC = -10;
const MAX_VALID_HDC = 60;

function resolveNowMs(now) {
  if (now instanceof Date && Number.isFinite(now.getTime())) return now.getTime();
  if (typeof now === "number" && Number.isFinite(now) && now > 0) return now;
  if (typeof now === "string" && now.trim()) {
    const parsed = Date.parse(now);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

function getEntityLabel(entity, isStroke, idx = 0) {
  if (isStroke) {
    if (entity?.flightName) return String(entity.flightName);
    const num = Number(entity?.flightNumber);
    return Number.isFinite(num) ? `Flight ${String(num).padStart(2, "0")}` : `Flight #${idx + 1}`;
  }
  const day = Number(entity?.day) || 1;
  const num = Number(entity?.matchNumber);
  const code = entity?.matchCode || (Number.isFinite(num) ? `#${num}` : `#${idx + 1}`);
  return `Ngày ${day} - Trận ${code}`;
}

function hasAnyScoredEntries(tournament, isStroke) {
  if (isStroke) {
    const flights = Array.isArray(tournament?.flights) ? tournament.flights : [];
    for (const fl of flights) {
      const scores = fl?.scores;
      if (!scores || typeof scores !== "object") continue;
      for (const holeMap of Object.values(scores)) {
        if (!holeMap || typeof holeMap !== "object") continue;
        for (const val of Object.values(holeMap)) {
          const n = Number(val);
          if (Number.isFinite(n) && n >= 1 && n <= 25) return true;
        }
      }
    }
    return false;
  }
  const matches = Array.isArray(tournament?.matches) ? tournament.matches : [];
  for (const m of matches) {
    const holes = m?.holes;
    if (!holes || typeof holes !== "object") continue;
    for (const val of Object.values(holes)) {
      if (String(val || "").trim()) return true;
    }
  }
  return false;
}

function extractBackupTimestamp(item) {
  if (!item || typeof item !== "object") return 0;
  const candidates = [item.createdAt, item.savedAt, item.timestamp, item.updatedAt, item.ts, item.at];
  for (const raw of candidates) {
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
    if (raw instanceof Date && Number.isFinite(raw.getTime())) return raw.getTime();
    if (typeof raw === "string" && raw.trim()) {
      const asNum = Number(raw);
      if (Number.isFinite(asNum) && asNum > 0) return asNum;
      const parsed = Date.parse(raw);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return 0;
}

function checkMissingHandicap(tournament, isStroke) {
  const settings = tournament?.settings || {};
  const formatType = settings.formatType || "stroke_net";
  if (isPeoriaFormat(formatType)) {
    return {
      id: "missing_handicap",
      title: "Handicap (HDC) Golfer",
      status: PREFLIGHT_STATUS.OK,
      summary: "Thể thức Peoria tự tính Handicap từ các hố ẩn — không cần nhập HDC trước.",
      details: [],
      actionLabel: "Xem danh sách",
      jumpAction: "setAdminFlightSearch",
      jumpArg: ""
    };
  }
  const invalidList = [];
  const missingList = [];
  const sys36List = [];
  let firstBlockedEntityId = "";
  let firstWarningEntityId = "";

  if (isStroke) {
    const flights = Array.isArray(tournament?.flights) ? tournament.flights : [];
    flights.forEach((fl, fIdx) => {
      const flLabel = getEntityLabel(fl, true, fIdx);
      const flId = String(fl?.id || "");
      (Array.isArray(fl?.players) ? fl.players : []).forEach((p, pIdx) => {
        const pName = String(p?.name || `Golfer #${pIdx + 1}`).trim();
        if (isAutoSys36Hdc(p?.hdc, p?.useSystem36)) {
          sys36List.push(`${flLabel}: ${pName} (System 36 tự động)`);
          if (!firstWarningEntityId) firstWarningEntityId = flId;
          return;
        }
        if (p?.hdc === "" || p?.hdc === null || p?.hdc === undefined) {
          missingList.push(`${flLabel}: ${pName} (thiếu HDC)`);
          if (!firstWarningEntityId) firstWarningEntityId = flId;
          return;
        }
        const num = Number(p.hdc);
        if (!Number.isFinite(num) || num < MIN_VALID_HDC || num > MAX_VALID_HDC) {
          invalidList.push(`${flLabel}: ${pName} (HDC không hợp lệ: "${String(p.hdc)}")`);
          if (!firstBlockedEntityId) firstBlockedEntityId = flId;
        }
      });
    });
  } else {
    const matches = Array.isArray(tournament?.matches) ? tournament.matches : [];
    matches.forEach((m, mIdx) => {
      const mLabel = getEntityLabel(m, false, mIdx);
      const mId = String(m?.id || "");
      const sides = [
        ...(Array.isArray(m?.teamAPlayers) ? m.teamAPlayers : []),
        ...(Array.isArray(m?.teamBPlayers) ? m.teamBPlayers : [])
      ];
      sides.forEach((p, pIdx) => {
        const pName = String(p?.name || `Golfer #${pIdx + 1}`).trim();
        if (p?.hdc === "" || p?.hdc === null || p?.hdc === undefined) {
          missingList.push(`${mLabel}: ${pName} (thiếu HDC)`);
          if (!firstWarningEntityId) firstWarningEntityId = mId;
          return;
        }
        const num = Number(p.hdc);
        if (!Number.isFinite(num) || num < MIN_VALID_HDC || num > MAX_VALID_HDC) {
          invalidList.push(`${mLabel}: ${pName} (HDC không hợp lệ: "${String(p.hdc)}")`);
          if (!firstBlockedEntityId) firstBlockedEntityId = mId;
        }
      });
    });
  }

  const jumpAction = isStroke
    ? firstBlockedEntityId || firstWarningEntityId
      ? "editAdminFlight"
      : "setAdminFlightSearch"
    : "editAdminMatch";
  const jumpArg = firstBlockedEntityId || firstWarningEntityId || "";

  if (invalidList.length > 0) {
    return {
      id: "missing_handicap",
      title: "Handicap (HDC) Golfer",
      status: PREFLIGHT_STATUS.BLOCKED,
      summary: `Có ${invalidList.length} golfer có HDC không hợp lệ (ngoài khoảng ${MIN_VALID_HDC}..${MAX_VALID_HDC} hoặc không phải số).`,
      details: [...invalidList, ...missingList, ...sys36List].slice(0, 12),
      actionLabel: isStroke ? "Sửa Flight lỗi HDC" : "Sửa Trận lỗi HDC",
      jumpAction,
      jumpArg
    };
  }

  const sys36IsWarning = formatType !== "stroke_sys36" && sys36List.length > 0;
  if (missingList.length > 0 || sys36IsWarning) {
    const parts = [];
    if (missingList.length > 0) parts.push(`${missingList.length} golfer thiếu HDC`);
    if (sys36IsWarning) parts.push(`${sys36List.length} golfer dùng System 36 tự động`);
    return {
      id: "missing_handicap",
      title: "Handicap (HDC) Golfer",
      status: PREFLIGHT_STATUS.WARNING,
      summary: `Phát hiện ${parts.join(" và ")} — cần xác nhận trước giờ tee-off.`,
      details: [...missingList, ...sys36List].slice(0, 12),
      actionLabel: isStroke ? "Kiểm tra Flight" : "Kiểm tra Trận đấu",
      jumpAction,
      jumpArg
    };
  }

  return {
    id: "missing_handicap",
    title: "Handicap (HDC) Golfer",
    status: PREFLIGHT_STATUS.OK,
    summary:
      formatType === "stroke_sys36" && sys36List.length > 0
        ? `Tất cả golfer hợp lệ (${sys36List.length} golfer áp dụng System 36 theo thể thức giải).`
        : "Tất cả golfer đều có Handicap hợp lệ.",
    details: [],
    actionLabel: "Xem danh sách",
    jumpAction: isStroke ? "setAdminFlightSearch" : "editAdminMatch",
    jumpArg: ""
  };
}

function checkDuplicateGolferId(tournament, isStroke) {
  const occurrences = new Map();

  if (isStroke) {
    const flights = Array.isArray(tournament?.flights) ? tournament.flights : [];
    flights.forEach((fl, fIdx) => {
      const flLabel = getEntityLabel(fl, true, fIdx);
      const flId = String(fl?.id || "");
      (Array.isArray(fl?.players) ? fl.players : []).forEach((p) => {
        const pid = String(p?.id || "").trim();
        if (!pid) return;
        if (!occurrences.has(pid)) occurrences.set(pid, []);
        occurrences.get(pid).push({
          entityId: flId,
          entityLabel: flLabel,
          name: String(p?.name || "(Không tên)").trim()
        });
      });
    });
  } else {
    const matches = Array.isArray(tournament?.matches) ? tournament.matches : [];
    matches.forEach((m, mIdx) => {
      const mLabel = getEntityLabel(m, false, mIdx);
      const mId = String(m?.id || "");
      const players = [
        ...(Array.isArray(m?.teamAPlayers) ? m.teamAPlayers : []),
        ...(Array.isArray(m?.teamBPlayers) ? m.teamBPlayers : [])
      ];
      players.forEach((p) => {
        const pid = String(p?.id || "").trim();
        if (!pid) return;
        if (!occurrences.has(pid)) occurrences.set(pid, []);
        occurrences.get(pid).push({
          entityId: mId,
          entityLabel: mLabel,
          name: String(p?.name || "(Không tên)").trim()
        });
      });
    });
  }

  const duplicates = [];
  let firstEntityId = "";
  occurrences.forEach((list, pid) => {
    if (list.length > 1) {
      if (!firstEntityId) firstEntityId = list[0].entityId;
      const where = list.map((x) => `${x.name} (${x.entityLabel})`).join(", ");
      duplicates.push(`ID "${pid}" lặp ${list.length} lần: ${where}`);
    }
  });

  if (duplicates.length > 0) {
    return {
      id: "duplicate_golfer_id",
      title: "Trùng mã ID Golfer",
      status: PREFLIGHT_STATUS.BLOCKED,
      summary: `Phát hiện ${duplicates.length} mã ID golfer bị trùng trong toàn giải (có thể gây ghi đè điểm).`,
      details: duplicates.slice(0, 12),
      actionLabel: isStroke ? "Mở Flight bị trùng" : "Mở Trận bị trùng",
      jumpAction: isStroke ? "editAdminFlight" : "editAdminMatch",
      jumpArg: firstEntityId
    };
  }

  return {
    id: "duplicate_golfer_id",
    title: "Trùng mã ID Golfer",
    status: PREFLIGHT_STATUS.OK,
    summary: "Không phát hiện mã ID golfer trùng lặp trong toàn giải.",
    details: [],
    actionLabel: "Kiểm tra danh sách",
    jumpAction: isStroke ? "editAdminFlight" : "editAdminMatch",
    jumpArg: ""
  };
}

function checkEmptyFlightOrMatch(tournament, isStroke) {
  if (isStroke) {
    const flights = Array.isArray(tournament?.flights) ? tournament.flights : [];
    if (flights.length === 0) {
      return {
        id: "empty_flight_or_match",
        title: "Flight & Quân số thi đấu",
        status: PREFLIGHT_STATUS.BLOCKED,
        summary: "Chưa có Flight nào được tạo cho giải đấu.",
        details: ["Cần thêm ít nhất 1 Flight hoặc nạp danh sách Excel trước khi bắt đầu."],
        actionLabel: "Thêm Flight mới",
        jumpAction: "quickAddRosterItem",
        jumpArg: ""
      };
    }

    const emptyFlights = [];
    const underfilledFlights = [];
    let firstEmptyId = "";
    let firstSmallId = "";

    flights.forEach((fl, idx) => {
      const players = Array.isArray(fl?.players) ? fl.players : [];
      const validPlayers = players.filter((p) => String(p?.name || "").trim().length > 0);
      const label = getEntityLabel(fl, true, idx);
      const flId = String(fl?.id || "");
      if (validPlayers.length === 0) {
        emptyFlights.push(`${label}: 0 golfer`);
        if (!firstEmptyId) firstEmptyId = flId;
      } else if (validPlayers.length < 2) {
        underfilledFlights.push(`${label}: chỉ có ${validPlayers.length} golfer`);
        if (!firstSmallId) firstSmallId = flId;
      }
    });

    if (emptyFlights.length > 0) {
      return {
        id: "empty_flight_or_match",
        title: "Flight & Quân số thi đấu",
        status: PREFLIGHT_STATUS.BLOCKED,
        summary: `Có ${emptyFlights.length} Flight chưa có golfer nào.`,
        details: [...emptyFlights, ...underfilledFlights].slice(0, 12),
        actionLabel: "Mở Flight trống",
        jumpAction: "editAdminFlight",
        jumpArg: firstEmptyId
      };
    }

    if (underfilledFlights.length > 0) {
      return {
        id: "empty_flight_or_match",
        title: "Flight & Quân số thi đấu",
        status: PREFLIGHT_STATUS.WARNING,
        summary: `Có ${underfilledFlights.length} Flight ít hơn 2 golfer (nhóm đơn lẻ).`,
        details: underfilledFlights.slice(0, 12),
        actionLabel: "Kiểm tra Flight",
        jumpAction: "editAdminFlight",
        jumpArg: firstSmallId
      };
    }

    return {
      id: "empty_flight_or_match",
      title: "Flight & Quân số thi đấu",
      status: PREFLIGHT_STATUS.OK,
      summary: `Tất cả ${flights.length} Flight đều đủ golfer hợp lệ.`,
      details: [],
      actionLabel: "Thêm Flight",
      jumpAction: "quickAddRosterItem",
      jumpArg: ""
    };
  }

  const matches = Array.isArray(tournament?.matches) ? tournament.matches : [];
  if (matches.length === 0) {
    return {
      id: "empty_flight_or_match",
      title: "Trận đấu & Quân số đối kháng",
      status: PREFLIGHT_STATUS.BLOCKED,
      summary: "Chưa có trận đấu đối kháng nào được tạo cho giải.",
      details: ["Cần tạo ít nhất 1 trận đấu hoặc nạp cặp đấu từ Excel."],
      actionLabel: "Thêm trận đấu",
      jumpAction: "quickAddRosterItem",
      jumpArg: ""
    };
  }

  const badMatches = [];
  let firstBadMatchId = "";
  matches.forEach((m, idx) => {
    const expectedPerSide = String(m?.format || "SM").toUpperCase() === "4B" ? 2 : 1;
    const teamA = (Array.isArray(m?.teamAPlayers) ? m.teamAPlayers : []).filter((p) => String(p?.name || "").trim());
    const teamB = (Array.isArray(m?.teamBPlayers) ? m.teamBPlayers : []).filter((p) => String(p?.name || "").trim());
    if (teamA.length < expectedPerSide || teamB.length < expectedPerSide) {
      const label = getEntityLabel(m, false, idx);
      badMatches.push(
        `${label} (${m?.format || "SM"}): Đội A có ${teamA.length}/${expectedPerSide}, Đội B có ${teamB.length}/${expectedPerSide} golfer`
      );
      if (!firstBadMatchId) firstBadMatchId = String(m?.id || "");
    }
  });

  if (badMatches.length > 0) {
    return {
      id: "empty_flight_or_match",
      title: "Trận đấu & Quân số đối kháng",
      status: PREFLIGHT_STATUS.BLOCKED,
      summary: `Có ${badMatches.length} trận đấu thiếu golfer ở Đội A hoặc Đội B.`,
      details: badMatches.slice(0, 12),
      actionLabel: "Sửa trận thiếu golfer",
      jumpAction: "editAdminMatch",
      jumpArg: firstBadMatchId
    };
  }

  return {
    id: "empty_flight_or_match",
    title: "Trận đấu & Quân số đối kháng",
    status: PREFLIGHT_STATUS.OK,
    summary: `Tất cả ${matches.length} trận đấu đều đủ golfer hai đội.`,
    details: [],
    actionLabel: "Thêm trận đấu",
    jumpAction: "quickAddRosterItem",
    jumpArg: ""
  };
}

function checkInvalidCourseCombo(tournament, isStroke) {
  const settings = tournament?.settings || {};
  const errors = [];
  let firstEntityId = "";

  const rawPrimary = settings.courseCombo;
  const parsedPrimary = parseCourseComboInput(rawPrimary);
  if (!parsedPrimary || !COURSE_COMBINATIONS[parsedPrimary]) {
    errors.push(`Cụm sân mặc định của giải không hợp lệ: "${String(rawPrimary ?? "")}"`);
  }

  const rawActive = settings.activeCourseCombos;
  if (Array.isArray(rawActive)) {
    if (rawActive.length === 0) {
      errors.push("Danh sách cụm sân hoạt động (activeCourseCombos) đang trống.");
    }
    rawActive.forEach((item) => {
      const parsed = parseCourseComboInput(item);
      if (!parsed || !COURSE_COMBINATIONS[parsed]) {
        errors.push(`Cụm sân không hợp lệ trong activeCourseCombos: "${String(item ?? "")}"`);
      }
    });
  }

  const allowedCombos = normalizeActiveCourseCombos(rawActive, parsedPrimary || "AB");

  if (!isStroke) {
    const dayKeys = ["day1CourseCombo", "day2CourseCombo", "day3CourseCombo"];
    dayKeys.forEach((key, idx) => {
      if (settings[key] !== undefined && settings[key] !== null && String(settings[key]).trim() !== "") {
        const parsed = parseCourseComboInput(settings[key]);
        if (!parsed || !COURSE_COMBINATIONS[parsed]) {
          errors.push(`Cụm sân Ngày ${idx + 1} (${key}) không hợp lệ: "${String(settings[key])}"`);
        } else if (!allowedCombos.includes(parsed)) {
          allowedCombos.push(parsed);
        }
      }
    });
  }

  const entities = isStroke
    ? Array.isArray(tournament?.flights)
      ? tournament.flights
      : []
    : Array.isArray(tournament?.matches)
      ? tournament.matches
      : [];

  entities.forEach((entity, idx) => {
    const label = getEntityLabel(entity, isStroke, idx);
    const entityId = String(entity?.id || "");
    const rawCombo = entity?.courseCombo;
    let effectiveCombo = parsedPrimary || allowedCombos[0] || "AB";

    if (rawCombo !== undefined && rawCombo !== null && String(rawCombo).trim() !== "") {
      const parsed = parseCourseComboInput(rawCombo);
      if (!parsed || !COURSE_COMBINATIONS[parsed]) {
        errors.push(`${label}: Cụm sân không hợp lệ "${String(rawCombo)}"`);
        if (!firstEntityId) firstEntityId = entityId;
        return;
      }
      if (!allowedCombos.includes(parsed)) {
        errors.push(`${label}: Cụm sân "${parsed}" chưa được bật trong giải (${allowedCombos.join(", ")})`);
        if (!firstEntityId) firstEntityId = entityId;
      }
      effectiveCombo = parsed;
    } else if (!isStroke) {
      effectiveCombo =
        MatchPlayEngine.getCourseForDay(normalizeMatchDay(entity?.day), settings, entity)?.id ||
        parsedPrimary ||
        "AB";
    }

    const rawStartHole = entity?.startHole;
    if (rawStartHole !== undefined && rawStartHole !== null && String(rawStartHole).trim() !== "") {
      const startHoleNum = Number(rawStartHole);
      const course = getCourseData(effectiveCombo);
      if (!Number.isInteger(startHoleNum) || !course.holeNumbers.includes(startHoleNum)) {
        errors.push(
          `${label}: Hố xuất phát #${String(rawStartHole)} không thuộc cụm sân ${effectiveCombo} (${course.shortRangeLabel})`
        );
        if (!firstEntityId) firstEntityId = entityId;
      }
    }
  });

  if (errors.length > 0) {
    return {
      id: "invalid_course_combo",
      title: "Cụm sân & Hố xuất phát",
      status: PREFLIGHT_STATUS.BLOCKED,
      summary: `Phát hiện ${errors.length} lỗi cấu hình cụm sân hoặc hố xuất phát.`,
      details: errors.slice(0, 12),
      actionLabel: firstEntityId
        ? isStroke
          ? "Sửa cụm sân Flight"
          : "Sửa cụm sân Trận"
        : "Mở cấu hình sân",
      jumpAction: firstEntityId ? (isStroke ? "editAdminFlight" : "editAdminMatch") : "openNewTournamentWizard",
      jumpArg: firstEntityId
    };
  }

  return {
    id: "invalid_course_combo",
    title: "Cụm sân & Hố xuất phát",
    status: PREFLIGHT_STATUS.OK,
    summary: `Cấu hình cụm sân (${allowedCombos.join(", ")}) và hố xuất phát hoàn toàn hợp lệ.`,
    details: [],
    actionLabel: "Cấu hình giải",
    jumpAction: "openNewTournamentWizard",
    jumpArg: ""
  };
}

function checkUnsyncedPins(tournament, isStroke, privateVault) {
  const settings = tournament?.settings || {};
  if (isNoLiveScoreFormat(settings.formatType)) {
    return {
      id: "unsynced_pins",
      title: "Mã PIN Caddie & Kho PIN",
      status: PREFLIGHT_STATUS.OK,
      summary: "Giải không dùng Caddie Live Score — không yêu cầu mã PIN Caddie.",
      details: [],
      actionLabel: "Quản lý PIN",
      jumpAction: "toggleAdminAccordion",
      jumpArg: "excel"
    };
  }
  const entities = isStroke
    ? Array.isArray(tournament?.flights)
      ? tournament.flights
      : []
    : Array.isArray(tournament?.matches)
      ? tournament.matches
      : [];

  const pinSyncFailed = Boolean(
    tournament?.pinSyncFailed || privateVault?.pinSyncFailed || privateVault?.syncFailed
  );
  if (pinSyncFailed) {
    return {
      id: "unsynced_pins",
      title: "Mã PIN Caddie & Kho PIN",
      status: PREFLIGHT_STATUS.BLOCKED,
      summary: "Đồng bộ kho mã PIN lên máy chủ gặp lỗi — Caddie có thể không đăng nhập được.",
      details: ["Vui lòng mở mục Excel/PIN để kiểm tra và đồng bộ lại kho mã PIN."],
      actionLabel: "Mở mục Mã PIN",
      jumpAction: "toggleAdminAccordion",
      jumpArg: "excel"
    };
  }

  const hasVault = Boolean(privateVault && typeof privateVault === "object");
  const vaultPinMap = hasVault
    ? isStroke
      ? privateVault.flightPins || {}
      : privateVault.matchPins || {}
    : {};
  const adminPin = String(privateVault?.adminPin || settings.adminPin || "")
    .trim()
    .toUpperCase();

  const missingEntities = [];
  const adminCollisions = [];
  const vaultMismatches = [];
  const pinToEntities = new Map();
  let nonEmptyLocalCount = 0;

  entities.forEach((entity, idx) => {
    const label = getEntityLabel(entity, isStroke, idx);
    const id = String(entity?.id || "");
    const localPin = String(entity?.pin || "")
      .trim()
      .toUpperCase();
    const vaultPin = hasVault
      ? String(vaultPinMap[id] || "")
          .trim()
          .toUpperCase()
      : "";
    if (localPin) nonEmptyLocalCount++;

    const effectivePin = localPin || vaultPin;
    if (!effectivePin) {
      missingEntities.push(`${label} chưa có mã PIN`);
      return;
    }

    if (hasVault && localPin && vaultPin && localPin !== vaultPin) {
      vaultMismatches.push(`${label} có PIN cục bộ khác với kho PIN máy chủ`);
    }
    if (hasVault && localPin && !vaultPin) {
      vaultMismatches.push(`${label} chưa được đồng bộ PIN lên kho PIN máy chủ`);
    }

    if (adminPin && effectivePin === adminPin) {
      adminCollisions.push(`${label} dùng mã PIN trùng với Admin PIN`);
    }

    if (!pinToEntities.has(effectivePin)) pinToEntities.set(effectivePin, []);
    pinToEntities.get(effectivePin).push(label);
  });

  const duplicateDetails = [];
  pinToEntities.forEach((labels) => {
    if (labels.length > 1) {
      duplicateDetails.push(`Trùng mã PIN giữa: ${labels.join(", ")}`);
    }
  });

  // Nếu chưa có vault (ví dụ public snapshot ẩn PIN) và tất cả PIN cục bộ đều trống -> WARNING
  if (!hasVault && entities.length > 0 && nonEmptyLocalCount === 0) {
    return {
      id: "unsynced_pins",
      title: "Mã PIN Caddie & Kho PIN",
      status: PREFLIGHT_STATUS.WARNING,
      summary: "Chưa tải được kho mã PIN bí mật (private vault) để đối chiếu đầy đủ.",
      details: ["Hãy mở khóa Admin hoặc mở mục Quản lý PIN để kiểm chứng đồng bộ."],
      actionLabel: "Kiểm tra Mã PIN",
      jumpAction: "toggleAdminAccordion",
      jumpArg: "excel"
    };
  }

  const blockingDetails = [...missingEntities, ...duplicateDetails, ...adminCollisions, ...vaultMismatches];
  if (blockingDetails.length > 0) {
    return {
      id: "unsynced_pins",
      title: "Mã PIN Caddie & Kho PIN",
      status: PREFLIGHT_STATUS.BLOCKED,
      summary: `Phát hiện ${blockingDetails.length} vấn đề về mã PIN (thiếu, trùng hoặc lệch kho PIN).`,
      details: blockingDetails.slice(0, 12),
      actionLabel: "Mở mục Mã PIN",
      jumpAction: "toggleAdminAccordion",
      jumpArg: "excel"
    };
  }

  if (!hasVault && entities.length > 0) {
    return {
      id: "unsynced_pins",
      title: "Mã PIN Caddie & Kho PIN",
      status: PREFLIGHT_STATUS.WARNING,
      summary: `Đã kiểm tra ${entities.length} mã PIN cục bộ (không trùng), nhưng chưa đối chiếu với kho PIN server.`,
      details: ["Mở mục Mã PIN để đảm bảo kho PIN trên máy chủ khớp 100%."],
      actionLabel: "Kiểm tra Mã PIN",
      jumpAction: "toggleAdminAccordion",
      jumpArg: "excel"
    };
  }

  return {
    id: "unsynced_pins",
    title: "Mã PIN Caddie & Kho PIN",
    status: PREFLIGHT_STATUS.OK,
    summary:
      entities.length > 0
        ? `Tất cả ${entities.length} mã PIN đều đầy đủ, duy nhất và đồng bộ kho PIN.`
        : "Chưa phát sinh lỗi đồng bộ mã PIN.",
    details: [],
    actionLabel: "Quản lý PIN",
    jumpAction: "toggleAdminAccordion",
    jumpArg: "excel"
  };
}

function checkEngineParity(parityReport) {
  if (!parityReport || typeof parityReport !== "object") {
    return {
      id: "engine_parity",
      title: "Đối chiếu PocketBase / RTDB Parity",
      status: PREFLIGHT_STATUS.WARNING,
      summary: "Chưa chạy kiểm tra đối chiếu dữ liệu giữa PocketBase và Firebase RTDB.",
      details: ["Nên chạy kiểm tra Parity trước khi giải đấu bắt đầu hoặc trước khi chốt kết quả."],
      actionLabel: "Mở kiểm tra Engine",
      jumpAction: "openEngineModal",
      jumpArg: ""
    };
  }

  if (
    parityReport.singleEngine === true ||
    parityReport.standbyConfigured === false ||
    parityReport.readinessStatus === "STANDBY_UNAVAILABLE"
  ) {
    return {
      id: "engine_parity",
      title: "Đối chiếu PocketBase / RTDB Parity",
      status: PREFLIGHT_STATUS.WARNING,
      summary: "Hệ thống đang chạy 1 engine đơn lẻ — chưa cấu hình engine dự phòng.",
      details: parityReport.summaryText ? [String(parityReport.summaryText)] : [],
      actionLabel: "Cấu hình Engine",
      jumpAction: "openEngineModal",
      jumpArg: ""
    };
  }

  const scoreLag = Number(parityReport.scoreLag || 0);
  const missingCount = Array.isArray(parityReport.missingInTarget) ? parityReport.missingInTarget.length : 0;
  const extraCount = Array.isArray(parityReport.extraInTarget) ? parityReport.extraInTarget.length : 0;
  const diffCount = Array.isArray(parityReport.entityDiffs) ? parityReport.entityDiffs.length : 0;
  const hasChecksumMismatch =
    parityReport.sourceDigest?.checksum &&
    parityReport.targetDigest?.checksum &&
    parityReport.sourceDigest.checksum !== parityReport.targetDigest.checksum;

  if (
    parityReport.inSync === false ||
    scoreLag !== 0 ||
    missingCount > 0 ||
    extraCount > 0 ||
    diffCount > 0 ||
    hasChecksumMismatch
  ) {
    const details = [];
    if (parityReport.summaryText) details.push(String(parityReport.summaryText));
    if (missingCount > 0) details.push(`Thiếu trên engine dự phòng: ${missingCount} mục`);
    if (extraCount > 0) details.push(`Thừa trên engine dự phòng: ${extraCount} mục`);
    if (diffCount > 0) details.push(`Sai khác dữ liệu: ${diffCount} mục`);
    if (parityReport.error) details.push(`Lỗi: ${String(parityReport.error)}`);
    return {
      id: "engine_parity",
      title: "Đối chiếu PocketBase / RTDB Parity",
      status: PREFLIGHT_STATUS.BLOCKED,
      summary:
        String(parityReport.summaryText || "").trim() ||
        "Dữ liệu giữa PocketBase và RTDB đang bị lệch checksum/điểm số.",
      details: details.slice(0, 8),
      actionLabel: "Đồng bộ Engine ngay",
      jumpAction: "openEngineModal",
      jumpArg: ""
    };
  }

  if (parityReport.inSync === true) {
    return {
      id: "engine_parity",
      title: "Đối chiếu PocketBase / RTDB Parity",
      status: PREFLIGHT_STATUS.OK,
      summary:
        String(parityReport.summaryText || "").trim() ||
        "Dữ liệu giữa PocketBase và Firebase RTDB khớp 100%.",
      details: [],
      actionLabel: "Xem trạng thái Engine",
      jumpAction: "openEngineModal",
      jumpArg: ""
    };
  }

  return {
    id: "engine_parity",
    title: "Đối chiếu PocketBase / RTDB Parity",
    status: PREFLIGHT_STATUS.WARNING,
    summary: "Chưa xác minh được trạng thái đối chiếu hai engine.",
    details: [],
    actionLabel: "Kiểm tra Parity",
    jumpAction: "openEngineModal",
    jumpArg: ""
  };
}

function checkLatestBackup(tournament, isStroke, localSnapshots, serverBackups, nowMs) {
  const locals = Array.isArray(localSnapshots) ? localSnapshots : [];
  const servers = Array.isArray(serverBackups) ? serverBackups : [];
  const allBackups = [...locals, ...servers];

  if (allBackups.length === 0) {
    return {
      id: "latest_backup",
      title: "Bản sao lưu (Backup) gần nhất",
      status: PREFLIGHT_STATUS.WARNING,
      summary: "Chưa có bản sao lưu cục bộ hoặc trên máy chủ nào cho giải này.",
      details: ["Khuyến nghị tạo ít nhất 1 bản sao lưu trước khi mở nhập điểm."],
      actionLabel: "Tạo Backup ngay",
      jumpAction: "toggleAdminAccordion",
      jumpArg: "backup"
    };
  }

  let latestTs = 0;
  allBackups.forEach((item) => {
    const ts = extractBackupTimestamp(item);
    if (ts > latestTs) latestTs = ts;
  });

  const hasScores = hasAnyScoredEntries(tournament, isStroke);
  const ageMs = latestTs > 0 ? Math.max(0, nowMs - latestTs) : Infinity;

  if (hasScores && ageMs > TWENTY_FOUR_HOURS_MS) {
    const hoursOld = Number.isFinite(ageMs) ? Math.floor(ageMs / (60 * 60 * 1000)) : null;
    return {
      id: "latest_backup",
      title: "Bản sao lưu (Backup) gần nhất",
      status: PREFLIGHT_STATUS.WARNING,
      summary:
        hoursOld !== null
          ? `Bản sao lưu gần nhất đã cũ hơn 24 giờ (${hoursOld} giờ trước) trong khi giải đã có điểm.`
          : "Không xác định được thời gian bản sao lưu gần nhất trong khi giải đã có điểm.",
      details: [`Hiện có ${locals.length} bản cục bộ và ${servers.length} bản máy chủ.`],
      actionLabel: "Sao lưu ngay",
      jumpAction: "toggleAdminAccordion",
      jumpArg: "backup"
    };
  }

  const ageMin = Number.isFinite(ageMs) ? Math.round(ageMs / 60000) : null;
  const ageDesc =
    ageMin === null
      ? ""
      : ageMin < 60
        ? ` (~${ageMin} phút trước)`
        : ` (~${Math.round(ageMin / 60)} giờ trước)`;

  return {
    id: "latest_backup",
    title: "Bản sao lưu (Backup) gần nhất",
    status: PREFLIGHT_STATUS.OK,
    summary: `Đã có ${locals.length} bản cục bộ và ${servers.length} bản máy chủ${ageDesc}.`,
    details: [],
    actionLabel: "Mở mục Backup",
    jumpAction: "toggleAdminAccordion",
    jumpArg: "backup"
  };
}

function checkEndpointHealth(endpointHealth) {
  if (!endpointHealth || typeof endpointHealth !== "object") {
    return {
      id: "endpoint_health",
      title: "Kết nối SSE / Edge Endpoint",
      status: PREFLIGHT_STATUS.WARNING,
      summary: "Chưa đo kiểm trạng thái phản hồi của Edge Worker & PocketBase.",
      details: ["Mở Ops Dashboard để kiểm tra kết nối trực tiếp."],
      actionLabel: "Mở Ops Dashboard",
      jumpAction: "openOpsDashboard",
      jumpArg: ""
    };
  }

  const rawStatus = String(endpointHealth.status || "")
    .trim()
    .toLowerCase();
  const edgeOk =
    endpointHealth.edgeOk !== undefined
      ? Boolean(endpointHealth.edgeOk)
      : endpointHealth.edgeHealthy !== undefined
        ? Boolean(endpointHealth.edgeHealthy)
        : null;
  const pbOk =
    endpointHealth.pbOk !== undefined
      ? Boolean(endpointHealth.pbOk)
      : endpointHealth.pocketbaseOk !== undefined
        ? Boolean(endpointHealth.pocketbaseOk)
        : endpointHealth.pbHealthy !== undefined
          ? Boolean(endpointHealth.pbHealthy)
          : null;
  const sseOk =
    endpointHealth.sseOk !== undefined
      ? Boolean(endpointHealth.sseOk)
      : endpointHealth.sseConnected !== undefined
        ? Boolean(endpointHealth.sseConnected)
        : null;
  const fallbackActive = Boolean(
    endpointHealth.fallbackActive || endpointHealth.isFallback || endpointHealth.usingFallback
  );

  const details = [];
  if (edgeOk !== null) details.push(`Edge API: ${edgeOk ? "OK" : "Lỗi"}`);
  if (pbOk !== null) details.push(`PocketBase VPS: ${pbOk ? "OK" : "Lỗi"}`);
  if (sseOk !== null) details.push(`Kênh SSE: ${sseOk ? "Hoạt động" : "Gián đoạn"}`);
  if (endpointHealth.message) details.push(String(endpointHealth.message));

  if (
    rawStatus === "down" ||
    rawStatus === "error" ||
    rawStatus === "blocked" ||
    rawStatus === "offline" ||
    (edgeOk === false && pbOk === false)
  ) {
    return {
      id: "endpoint_health",
      title: "Kết nối SSE / Edge Endpoint",
      status: PREFLIGHT_STATUS.BLOCKED,
      summary: "Cả Edge API và PocketBase VPS đều không phản hồi.",
      details,
      actionLabel: "Mở Ops Dashboard",
      jumpAction: "openOpsDashboard",
      jumpArg: ""
    };
  }

  if (
    fallbackActive ||
    rawStatus === "degraded" ||
    rawStatus === "fallback" ||
    rawStatus === "warning" ||
    edgeOk === false ||
    pbOk === false ||
    sseOk === false
  ) {
    return {
      id: "endpoint_health",
      title: "Kết nối SSE / Edge Endpoint",
      status: PREFLIGHT_STATUS.WARNING,
      summary: fallbackActive
        ? "Hệ thống đang chạy chế độ dự phòng (fallback) — cần kiểm tra lại endpoint chính."
        : "Một phần endpoint (Edge/PocketBase/SSE) đang suy giảm hoặc chưa ổn định.",
      details,
      actionLabel: "Mở Ops Dashboard",
      jumpAction: "openOpsDashboard",
      jumpArg: ""
    };
  }

  if (rawStatus === "ok" || rawStatus === "healthy" || edgeOk === true || pbOk === true) {
    return {
      id: "endpoint_health",
      title: "Kết nối SSE / Edge Endpoint",
      status: PREFLIGHT_STATUS.OK,
      summary: "Các endpoint Edge API, PocketBase và SSE đang phản hồi ổn định.",
      details,
      actionLabel: "Xem Ops Dashboard",
      jumpAction: "openOpsDashboard",
      jumpArg: ""
    };
  }

  return {
    id: "endpoint_health",
    title: "Kết nối SSE / Edge Endpoint",
    status: PREFLIGHT_STATUS.WARNING,
    summary: "Chưa có dữ liệu probe hợp lệ cho Edge / PocketBase.",
    details,
    actionLabel: "Mở Ops Dashboard",
    jumpAction: "openOpsDashboard",
    jumpArg: ""
  };
}

function checkServiceWorkerVersion(swStatus) {
  if (!swStatus || typeof swStatus !== "object") {
    return {
      id: "service_worker_version",
      title: "Service Worker & Phiên bản Cache",
      status: PREFLIGHT_STATUS.WARNING,
      summary: "Chưa kiểm tra được trạng thái Service Worker trên trình duyệt.",
      details: [],
      actionLabel: "Cập nhật ứng dụng",
      jumpAction: "applyServiceWorkerUpdate",
      jumpArg: ""
    };
  }

  const versionText = String(swStatus.version || swStatus.cacheVersion || "").trim();

  if (swStatus.supported === false) {
    return {
      id: "service_worker_version",
      title: "Service Worker & Phiên bản Cache",
      status: PREFLIGHT_STATUS.WARNING,
      summary: "Trình duyệt không hỗ trợ Service Worker — bộ đệm offline bị hạn chế.",
      details: [],
      actionLabel: "Tải lại ứng dụng",
      jumpAction: "applyServiceWorkerUpdate",
      jumpArg: ""
    };
  }

  if (swStatus.hasUpdate === true || swStatus.waiting === true || Boolean(swStatus.waitingWorker)) {
    return {
      id: "service_worker_version",
      title: "Service Worker & Phiên bản Cache",
      status: PREFLIGHT_STATUS.WARNING,
      summary: "Đã có phiên bản ứng dụng mới đang chờ kích hoạt.",
      details: versionText ? [`Phiên bản hiện tại: ${versionText}`] : [],
      actionLabel: "Cập nhật ngay",
      jumpAction: "applyServiceWorkerUpdate",
      jumpArg: ""
    };
  }

  if (swStatus.registered === false) {
    return {
      id: "service_worker_version",
      title: "Service Worker & Phiên bản Cache",
      status: PREFLIGHT_STATUS.WARNING,
      summary: "Service Worker chưa được đăng ký cho phiên hiện tại.",
      details: [],
      actionLabel: "Kích hoạt cập nhật",
      jumpAction: "applyServiceWorkerUpdate",
      jumpArg: ""
    };
  }

  if (swStatus.registered === true || swStatus.active === true || versionText) {
    return {
      id: "service_worker_version",
      title: "Service Worker & Phiên bản Cache",
      status: PREFLIGHT_STATUS.OK,
      summary: versionText
        ? `Service Worker đang chạy phiên bản mới nhất (${versionText}).`
        : "Service Worker đã sẵn sàng và đang chạy phiên bản mới nhất.",
      details: [],
      actionLabel: "Kiểm tra cập nhật",
      jumpAction: "applyServiceWorkerUpdate",
      jumpArg: ""
    };
  }

  return {
    id: "service_worker_version",
    title: "Service Worker & Phiên bản Cache",
    status: PREFLIGHT_STATUS.WARNING,
    summary: "Trạng thái Service Worker chưa xác định.",
    details: [],
    actionLabel: "Kiểm tra cập nhật",
    jumpAction: "applyServiceWorkerUpdate",
    jumpArg: ""
  };
}

function checkResultStatus(tournament) {
  const settings = tournament?.settings || {};
  const status = normalizeResultStatus(settings.resultStatus, "LIVE");
  const meta = getResultStatusMeta(status);
  const scoringLocked = Boolean(settings.scoringLocked === true);

  if (status === "LIVE") {
    return {
      id: "result_status",
      title: "Trạng thái phát hành giải đấu",
      status: PREFLIGHT_STATUS.OK,
      summary: `Giải đang ở trạng thái ${meta.label}.`,
      details: scoringLocked
        ? ["Lưu ý: Khóa nhập điểm toàn giải (scoringLocked) hiện đang BẬT."]
        : [],
      actionLabel: "Quản lý trạng thái",
      jumpAction: "openAuditModal",
      jumpArg: ""
    };
  }

  if (status === "DRAFT") {
    return {
      id: "result_status",
      title: "Trạng thái phát hành giải đấu",
      status: PREFLIGHT_STATUS.WARNING,
      summary: "Giải đang ở trạng thái NHÁP (DRAFT) — Caddie chưa thể nhập điểm; hãy kiểm tra xong rồi chuyển sang LIVE.",
      details: [meta.description],
      actionLabel: "Mở trạng thái giải",
      jumpAction: "openAuditModal",
      jumpArg: ""
    };
  }

  if (status === "PROVISIONAL") {
    return {
      id: "result_status",
      title: "Trạng thái phát hành giải đấu",
      status: PREFLIGHT_STATUS.WARNING,
      summary: "Giải đang ở trạng thái TẠM THỜI (PROVISIONAL) — chờ BTC đối chiếu và chốt CHÍNH THỨC.",
      details: [meta.description],
      actionLabel: "Chốt kết quả",
      jumpAction: "openAuditModal",
      jumpArg: ""
    };
  }

  return {
    id: "result_status",
    title: "Trạng thái phát hành giải đấu",
    status: PREFLIGHT_STATUS.WARNING,
    summary: `Giải đang ở trạng thái ${status} (${meta.shortLabel}) — đang khóa nhập điểm Caddie.`,
    details: [meta.description],
    actionLabel: "Xem trạng thái / Audit",
    jumpAction: "openAuditModal",
    jumpArg: ""
  };
}

function checkPeoriaHiddenHoles(tournament) {
  const settings = tournament?.settings || {};
  const formatType = settings.formatType || "stroke_double_peoria";
  const peoriaCfg = normalizePeoriaConfig(settings.peoriaConfig, formatType);
  const activeCombos = normalizeActiveCourseCombos(settings.activeCourseCombos, settings.courseCombo);
  const comboSet = new Set(activeCombos);
  const flights = Array.isArray(tournament?.flights) ? tournament.flights : [];
  flights.forEach((fl) => {
    const parsed = parseCourseComboInput(fl?.courseCombo);
    if (parsed && COURSE_COMBINATIONS[parsed]) {
      comboSet.add(parsed);
    }
  });

  const combos = Array.from(comboSet);
  const emptyCombos = [];
  const mismatchCombos = [];

  combos.forEach((comboId) => {
    const list = Array.isArray(peoriaCfg.hiddenHolesByCombo?.[comboId])
      ? peoriaCfg.hiddenHolesByCombo[comboId]
      : [];
    if (list.length === 0) {
      emptyCombos.push(`Cụm sân ${comboId}: chưa chọn hố ẩn (0/${peoriaCfg.hiddenHoleCount})`);
    } else if (list.length !== peoriaCfg.hiddenHoleCount) {
      mismatchCombos.push(`Cụm sân ${comboId}: đã chọn ${list.length}/${peoriaCfg.hiddenHoleCount} hố ẩn`);
    }
  });

  if (emptyCombos.length > 0) {
    return {
      id: "peoria_hidden_holes",
      title: "Hố ẩn Peoria",
      status: PREFLIGHT_STATUS.BLOCKED,
      summary: `Có ${emptyCombos.length} cụm sân chưa thiết lập hố ẩn Peoria.`,
      details: [...emptyCombos, ...mismatchCombos].slice(0, 12),
      actionLabel: "Thiết lập hố ẩn",
      jumpAction: "toggleAdminAccordion",
      jumpArg: "setup"
    };
  }

  if (mismatchCombos.length > 0) {
    return {
      id: "peoria_hidden_holes",
      title: "Hố ẩn Peoria",
      status: PREFLIGHT_STATUS.WARNING,
      summary: `Số lượng hố ẩn trên ${mismatchCombos.length} cụm sân chưa khớp cấu hình (${peoriaCfg.hiddenHoleCount} hố).`,
      details: mismatchCombos.slice(0, 12),
      actionLabel: "Kiểm tra hố ẩn",
      jumpAction: "toggleAdminAccordion",
      jumpArg: "setup"
    };
  }

  return {
    id: "peoria_hidden_holes",
    title: "Hố ẩn Peoria",
    status: PREFLIGHT_STATUS.OK,
    summary: `Đã cấu hình đủ ${peoriaCfg.hiddenHoleCount} hố ẩn cho ${combos.length} cụm sân (${combos.join(", ")}).`,
    details: [],
    actionLabel: "Xem cấu hình hố ẩn",
    jumpAction: "toggleAdminAccordion",
    jumpArg: "setup"
  };
}

/**
 * Đánh giá toàn diện 10 hạng mục Preflight trước khi bắt đầu hoặc phát hành giải đấu.
 */
export function evaluateTournamentPreflight(context = {}) {
  const safeCtx = context && typeof context === "object" ? context : {};
  const tournament = safeCtx.tournament && typeof safeCtx.tournament === "object" ? safeCtx.tournament : {};
  const isStroke = isStrokePlayFormat(tournament?.settings?.formatType);
  const nowMs = resolveNowMs(safeCtx.now);

  const checks = [
    checkMissingHandicap(tournament, isStroke),
    checkDuplicateGolferId(tournament, isStroke),
    checkEmptyFlightOrMatch(tournament, isStroke),
    checkInvalidCourseCombo(tournament, isStroke),
    checkUnsyncedPins(tournament, isStroke, safeCtx.privateVault),
    checkEngineParity(safeCtx.parityReport),
    checkLatestBackup(tournament, isStroke, safeCtx.localSnapshots, safeCtx.serverBackups, nowMs),
    checkEndpointHealth(safeCtx.endpointHealth),
    checkServiceWorkerVersion(safeCtx.swStatus),
    checkResultStatus(tournament)
  ];

  if (isPeoriaFormat(tournament?.settings?.formatType)) {
    checks.push(checkPeoriaHiddenHoles(tournament));
  }

  let ok = 0;
  let warning = 0;
  let blocked = 0;
  checks.forEach((c) => {
    if (c.status === PREFLIGHT_STATUS.BLOCKED) blocked++;
    else if (c.status === PREFLIGHT_STATUS.WARNING) warning++;
    else ok++;
  });

  const overall =
    blocked > 0
      ? PREFLIGHT_STATUS.BLOCKED
      : warning > 0
        ? PREFLIGHT_STATUS.WARNING
        : PREFLIGHT_STATUS.OK;

  return {
    overall,
    counts: {
      ok,
      warning,
      blocked,
      total: checks.length
    },
    checkedAt: new Date(nowMs).toISOString(),
    checks
  };
}
