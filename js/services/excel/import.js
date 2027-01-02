/**
 * Đọc file Excel/CSV & kiểm tra hợp lệ dữ liệu Roster Đấu Gậy, Đối Kháng và cập nhật riêng Mã PIN.
 */

import {
  getCourseData,
  normalizeCourseComboId,
  normalizeActiveCourseCombos,
  parseCourseComboInput,
  inferCourseComboFromHole
} from "../../config/courses.js";
import { MatchPlayEngine, normalizeMatchDay } from "../../engines/match-play-engine.js";
import {
  StrokePlayEngine,
  isStrokePlayFormat,
  AUTO_SYS36_HDC_SENTINEL,
  isAutoSys36Hdc,
  isGuestClubTag,
  isGuestAutoExcluded,
  normalizeTeamCompetitionConfig,
  normalizeTeamDivisionCode
} from "../../engines/stroke-play-engine.js";
import {
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_ROWS,
  ensureSheetJsLoaded,
  normalizeHeaderText,
  normalizeTeeTimeCell,
  parseCsvText,
  parseMatchSidePlayers,
  parseExplicitUpValue,
  fillSequentialPins
} from "./schema.js";
import { ERROR_CODES } from "../../utils/errors.js";

export const excelImportMixin = {
  async readUploadedFile(file, tournament) {
    if (!file) {
      return { fileName: "", valid: false, errorCode: ERROR_CODES.VALIDATION, errors: ["Chưa chọn tệp tải lên."] };
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return {
        fileName: file.name,
        valid: false,
        errorCode: ERROR_CODES.VALIDATION,
        errors: [`Tệp "${file.name}" quá lớn (${(file.size / 1024 / 1024).toFixed(1)} MB). Dung lượng tối đa cho phép là 5 MB.`]
      };
    }

    const isCsv = file.name.toLowerCase().endsWith(".csv");
    if (!isCsv) {
      await ensureSheetJsLoaded();
    }

    return new Promise((resolve) => {
      const reader = new FileReader();

      reader.onload = (e) => {
        try {
          let rawRows = [];
          if (isCsv) {
            rawRows = parseCsvText(e.target.result);
          } else if (typeof window.XLSX !== "undefined") {
            const data = new Uint8Array(e.target.result);
            const wb = window.XLSX.read(data, { type: "array", codepage: 65001, cellDates: true });
            const firstSheetName = wb.SheetNames[0];
            const ws = wb.Sheets[firstSheetName];
            // raw: false giúp giữ nguyên định dạng hiển thị (VD `06:30` thay vì số thập phân `0.270833...`)
            rawRows = window.XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", raw: false });
          } else {
            resolve({
              fileName: file.name,
              valid: false,
              errorCode: ERROR_CODES.MODULE_LOAD_FAILED,
              errors: ["Không tải được thư viện đọc file Excel (.xlsx). Vui lòng kiểm tra mạng hoặc lưu file dạng .CSV (UTF-8)."]
            });
            return;
          }

          if (rawRows.length > MAX_UPLOAD_ROWS) {
            resolve({
              fileName: file.name,
              valid: false,
              errorCode: ERROR_CODES.VALIDATION,
              errors: [`File chứa ${rawRows.length} dòng (vượt quá giới hạn an toàn ${MAX_UPLOAD_ROWS} dòng).`]
            });
            return;
          }

          const parsed = this.validateAndParseRows(rawRows, tournament);
          resolve({
            fileName: file.name,
            ...parsed
          });
        } catch (err) {
          resolve({
            fileName: file.name,
            valid: false,
            errorCode: ERROR_CODES.VALIDATION,
            errors: [`Không đọc được file "${file.name}": ${err.message}`]
          });
        }
      };

      reader.onerror = () => {
        resolve({
          fileName: file.name,
          valid: false,
          errorCode: ERROR_CODES.VALIDATION,
          errors: [`Lỗi đọc tệp "${file.name}".`]
        });
      };

      if (isCsv) reader.readAsText(file, "utf-8");
      else reader.readAsArrayBuffer(file);
    });
  },

  validateAndParseRows(rawRows, tournament) {
    const settings = tournament?.settings || {};
    const isStroke = isStrokePlayFormat(settings.formatType);
    const rows = (Array.isArray(rawRows) ? rawRows : []).filter(
      (r) => Array.isArray(r) && r.some((cell) => String(cell == null ? "" : cell).trim() !== "")
    );

    if (rows.length < 2) {
      return {
        valid: false,
        errorCode: ERROR_CODES.VALIDATION,
        errors: ["File không có đủ dữ liệu (cần ít nhất dòng tiêu đề và 1 dòng dữ liệu)."]
      };
    }

    // Dòng tiêu đề hợp lệ phải có ít nhất 2 cột không rỗng chứa từ khóa tiêu đề (tránh nhầm banner tiêu đề 1 ô đầu trang)
    let headerIdx = 0;
    for (let i = 0; i < Math.min(8, rows.length); i++) {
      const nonEmptyCells = rows[i].map((c) => normalizeHeaderText(c)).filter(Boolean);
      if (nonEmptyCells.length < 2) continue;
      const joined = nonEmptyCells.join(" | ");
      if (
        joined.includes("golfer") ||
        joined.includes("ho va ten") ||
        joined.includes("flight") ||
        joined.includes("so tran") ||
        joined.includes("he thong") ||
        joined.includes("pin")
      ) {
        headerIdx = i;
        break;
      }
    }

    const headers = rows[headerIdx].map((h) => normalizeHeaderText(h));
    const hasSystemIdCol = headers.some((h) => h.includes("he thong") || h === "match_id" || h === "flight_id");
    const hasSeparateHdcCols = headers.some((h) => h === "hdc san" || h === "hdc a" || h === "hdc");

    if (hasSystemIdCol && !hasSeparateHdcCols) {
      return this._parsePinOnlySheet(rows, headerIdx, headers, tournament);
    }

    if (isStroke) {
      return this._parseStrokeRosterSheet(rows, headerIdx, headers, tournament);
    }
    return this._parseMatchRosterSheet(rows, headerIdx, headers, tournament);
  },

  _parseStrokeRosterSheet(rows, headerIdx, headers, tournament) {
    const settings = tournament?.settings || {};
    const defaultCombo = normalizeCourseComboId(settings.courseCombo || "AB");
    const activeCombos = normalizeActiveCourseCombos(settings.activeCourseCombos, defaultCombo);
    const divisions = StrokePlayEngine.normalizeDivisions(settings.divisions);
    const teamCfg = normalizeTeamCompetitionConfig(settings.teamCompetition);
    const adminPin = String(settings.adminPin || "").trim().toUpperCase();

    const findCol = (fn) => headers.findIndex(fn);
    const teamDivCol = findCol(
      (h) =>
        h.includes("dong doi") ||
        h.includes("team div") ||
        h.includes("team group") ||
        h.includes("team roster") ||
        h.includes("bang dd") ||
        h.includes("doi hinh")
    );
    const flightCol = findCol((h) => h.includes("flight") || (h.includes("nhom") && !h.includes("ma nhom")));
    const courseCol = findCol((h) => h.includes("cum san") || h === "san" || h === "course");
    const teeCol = findCol((h) => h.includes("tee") || h.includes("gio"));
    const startHoleCol = findCol((h) => h.includes("xuat phat") || h.includes("start"));
    const pinCol = findCol((h) => h.includes("pin") || h.includes("ma nhom"));
    const nameCol = findCol((h) => h.includes("ten") || h.includes("golfer") || h.includes("player"));
    const vgaCol = findCol((h) => h.includes("vga") || h.includes("ma vga"));
    const hdcCol = findCol((h) => h.includes("hdc") || h.includes("handicap"));
    const divCol = findCol((h, idx) => idx !== teamDivCol && (h.includes("bang") || h.includes("division")));
    const clubCol = findCol(
      (h, idx) =>
        idx !== teamDivCol &&
        (h.includes("clb") ||
          h.includes("club") ||
          h === "doi" ||
          h.includes("clb / doi") ||
          h.includes("doi / clb") ||
          h.includes("cau lac bo"))
    );

    if (nameCol === -1) {
      return {
        valid: false,
        errorCode: ERROR_CODES.VALIDATION,
        importKind: "stroke_roster",
        errors: ["Không tìm thấy cột 'Họ và Tên Golfer' trong file. Vui lòng tải File Excel Mẫu Đấu Gậy để đúng cấu trúc cột."]
      };
    }

    const errors = [];
    const warnings = [];
    const flightGroups = new Map();
    let flightSeq = 0;
    let lastFlightLabel = "";

    for (let r = headerIdx + 1; r < rows.length; r++) {
      const row = rows[r];
      const lineNo = r + 1;
      const golferName = String(row[nameCol] == null ? "" : row[nameCol])
        .replace(/^'/, "")
        .trim();
      if (!golferName) continue;

      const explicitFlightLabel =
        flightCol !== -1 && String(row[flightCol] || "").trim()
          ? String(row[flightCol]).replace(/^'/, "").trim()
          : "";
      if (explicitFlightLabel) {
        lastFlightLabel = explicitFlightLabel;
      }
      const rawFlightLabel =
        explicitFlightLabel ||
        lastFlightLabel ||
        `Flight ${String(Math.floor((r - headerIdx - 1) / 4) + 1).padStart(2, "0")}`;
      const groupKey = normalizeHeaderText(rawFlightLabel);

      if (!flightGroups.has(groupKey)) {
        flightSeq++;
        const digitsMatch = rawFlightLabel.match(/\d+/);
        const flightNum = digitsMatch ? parseInt(digitsMatch[0], 10) : flightSeq;
        flightGroups.set(groupKey, {
          key: groupKey,
          seq: flightSeq,
          flightNumber: flightNum,
          flightName: /^\d+$/.test(rawFlightLabel)
            ? `Flight ${String(flightNum).padStart(2, "0")}`
            : rawFlightLabel,
          courseCombo: null,
          rawStartHoleCell: null,
          startHoleLine: lineNo,
          teeTime: "",
          pin: "",
          players: []
        });
      }

      const group = flightGroups.get(groupKey);

      if (courseCol !== -1 && String(row[courseCol] ?? "").trim() !== "") {
        const parsedCombo = parseCourseComboInput(row[courseCol]);
        if (!parsedCombo) {
          errors.push(`Dòng ${lineNo} (${group.flightName}): Cụm sân "${row[courseCol]}" không hợp lệ (chỉ nhận AB, BC hoặc CA).`);
        } else if (!group.courseCombo) {
          group.courseCombo = parsedCombo;
        } else if (group.courseCombo !== parsedCombo) {
          errors.push(
            `Dòng ${lineNo}: Nhóm "${group.flightName}" có 2 cụm sân khác nhau ("${group.courseCombo}" và "${parsedCombo}"). Các golfer cùng 1 Flight phải đánh cùng cụm sân!`
          );
        }
      }

      if (teeCol !== -1 && String(row[teeCol] ?? "").trim() && !group.teeTime) {
        group.teeTime = normalizeTeeTimeCell(row[teeCol]);
      }

      if (startHoleCol !== -1 && String(row[startHoleCol] ?? "").trim() !== "" && group.rawStartHoleCell === null) {
        group.rawStartHoleCell = row[startHoleCol];
        group.startHoleLine = lineNo;
      }

      if (pinCol !== -1 && String(row[pinCol] ?? "").trim() !== "") {
        const rowPin = String(row[pinCol]).replace(/^'/, "").trim().toUpperCase().replace(/\s+/g, "");
        if (!group.pin) {
          group.pin = rowPin;
        } else if (group.pin !== rowPin) {
          errors.push(
            `Dòng ${lineNo}: Nhóm "${group.flightName}" có 2 mã PIN khác nhau ("${group.pin}" và "${rowPin}"). Các golfer cùng Flight phải dùng chung 1 mã PIN!`
          );
        }
      }

      let hdcVal = 0;
      let isBlankHdc = false;
      const rawHdcCell = hdcCol !== -1 ? row[hdcCol] : "";
      if (hdcCol === -1 || isAutoSys36Hdc(rawHdcCell)) {
        isBlankHdc = true;
        hdcVal = AUTO_SYS36_HDC_SENTINEL;
      } else {
        const parsedHdc = Number(String(rawHdcCell).replace(/^'/, "").trim().replace(",", "."));
        if (!Number.isFinite(parsedHdc) || parsedHdc < -10 || parsedHdc > 60) {
          errors.push(
            `Dòng ${lineNo}: HDC Sân "${rawHdcCell}" của golfer "${golferName}" không hợp lệ (cần từ -10 đến 60, hoặc để trống để tự tính System 36).`
          );
        } else {
          hdcVal = Math.round(parsedHdc);
        }
      }

      const rawVga = vgaCol !== -1 ? String(row[vgaCol] ?? "").replace(/^'/, "").trim() : "";
      const rawDiv = divCol !== -1 ? String(row[divCol] ?? "").replace(/^'/, "").trim() : "";
      const rawClub = clubCol !== -1 ? String(row[clubCol] ?? "").replace(/^'/, "").trim().slice(0, 80) : "";
      const rawTeamDivCell =
        teamDivCol !== -1 ? String(row[teamDivCol] ?? "").replace(/^'/, "").trim() : "";
      let resolvedTeamDivCode = "";
      if (rawTeamDivCell) {
        const matchedTeamDiv = StrokePlayEngine.resolveTeamDivisionForPlayer(
          rawTeamDivCell,
          isBlankHdc ? 36 : hdcVal,
          teamCfg
        );
        if (matchedTeamDiv) {
          resolvedTeamDivCode = matchedTeamDiv.code;
          if (
            !isBlankHdc &&
            teamCfg.capHdcToDivisionMax !== false &&
            hdcVal > matchedTeamDiv.maxHdc
          ) {
            warnings.push(
              `Dòng ${lineNo} (${golferName}): HDC ${hdcVal} đăng ký Đồng đội ${matchedTeamDiv.name} -> sẽ áp trần HDC ${matchedTeamDiv.maxHdc} riêng ở bảng Đồng Đội.`
            );
          }
          if (!rawClub) {
            warnings.push(
              `Dòng ${lineNo} (${golferName}): Đã đánh dấu Đồng đội ${matchedTeamDiv.name} nhưng đang để trống cột 'CLB / Đội'!`
            );
          }
        } else {
          const fallbackToken = normalizeTeamDivisionCode(rawTeamDivCell, teamCfg.divisions);
          if (fallbackToken) {
            warnings.push(
              `Dòng ${lineNo} (${golferName}): Giá trị cột Đồng Đội "${rawTeamDivCell}" không khớp các bảng (${teamCfg.divisions.map((d) => d.code).join(", ")}) -> đã bỏ qua.`
            );
          }
        }
      }

      const divRes =
        isBlankHdc && !rawDiv
          ? {
              division: { id: "", name: "Sys36" },
              isAuto: true
            }
          : StrokePlayEngine.resolveDivisionForPlayer(rawDiv, isBlankHdc ? 0 : hdcVal, divisions);

      group.players.push({
        id: `p${group.players.length + 1}_f${group.seq}_${group.players.length + 1}`,
        name: golferName,
        vga: rawVga,
        club: rawClub,
        hdc: hdcVal,
        useSystem36: isBlankHdc,
        divisionId: divRes.isAuto ? "" : divRes.division.id,
        divisionName: divRes.division.name,
        isAutoDivision: divRes.isAuto,
        teamDivision: resolvedTeamDivCode
      });
    }

    const flightsList = Array.from(flightGroups.values());
    if (flightsList.length === 0) {
      errors.push("Không tìm thấy dữ liệu Golfer nào trong file.");
    }

    const usedPins = new Set(adminPin ? [adminPin] : []);
    flightsList.forEach((fl) => {
      const resolvedCombo =
        fl.courseCombo || inferCourseComboFromHole(fl.rawStartHoleCell, activeCombos, defaultCombo);
      const flCourse = getCourseData(resolvedCombo);
      fl.courseCombo = resolvedCombo;

      if (fl.rawStartHoleCell !== null) {
        const parsedHole = parseInt(fl.rawStartHoleCell, 10);
        if (!Number.isFinite(parsedHole) || !flCourse.holeMap.has(parsedHole)) {
          warnings.push(
            `Dòng ${fl.startHoleLine} (${fl.flightName}): Hố xuất phát "${fl.rawStartHoleCell}" không thuộc ${flCourse.name} (${flCourse.shortRangeLabel}) -> đã gán về Hố ${flCourse.defaultStartHole}.`
          );
          fl.startHole = flCourse.defaultStartHole;
          fl.startHoleExplicit = false;
        } else {
          fl.startHole = parsedHole;
          fl.startHoleExplicit = parsedHole !== flCourse.defaultStartHole;
        }
      } else {
        fl.startHole = flCourse.defaultStartHole;
        fl.startHoleExplicit = false;
      }

      if (fl.pin) {
        if (adminPin && fl.pin === adminPin) {
          errors.push(`Nhóm "${fl.flightName}": Mã PIN "${fl.pin}" trùng với Mã PIN Admin.`);
        } else if (usedPins.has(fl.pin)) {
          errors.push(`Trùng Mã PIN "${fl.pin}" ở nhóm "${fl.flightName}". Mỗi Flight phải có mã PIN riêng biệt!`);
        } else {
          usedPins.add(fl.pin);
        }
      }
      if (fl.players.length > 4) {
        warnings.push(`Nhóm "${fl.flightName}" đang có ${fl.players.length} golfer (thông thường 1–4 golfer/Flight).`);
      }
    });

    flightsList.forEach((fl) => {
      fl._pinAutoGenerated = !fl.pin;
    });

    const pinAutoRes = fillSequentialPins(flightsList, {
      defaultStart: 101,
      usedPins,
      adminPin
    });
    if (pinAutoRes.count > 0) {
      const sampleRange =
        pinAutoRes.generated.length > 1
          ? `${pinAutoRes.generated[0]} → ${pinAutoRes.generated[pinAutoRes.generated.length - 1]}`
          : pinAutoRes.generated[0];
      warnings.push(
        `Đã tự động điền mã PIN nối tiếp (${sampleRange}) cho ${pinAutoRes.count} Flight để trống cột PIN.`
      );
    }

    const guestAutoExcluded = isGuestAutoExcluded(settings.guestConfig, settings.prizeConfig);
    let guestAutoOBCount = 0;
    flightsList.forEach((fl) => {
      (fl.players || []).forEach((p) => {
        if (guestAutoExcluded && isGuestClubTag(p.club)) guestAutoOBCount++;
      });
    });
    if (guestAutoOBCount > 0) {
      warnings.push(
        `Phát hiện ${guestAutoOBCount} Golfer Khách mời (cột CLB/Đội ghi KM): sẽ tự động đánh dấu OB (không tính điểm lên bảng xếp hạng) theo cấu hình giải.`
      );
    }

    const divisionCounts = {};
    divisions.forEach((d) => {
      divisionCounts[d.name] = 0;
    });
    const courseCounts = {};

    let totalGolfers = 0;
    const normalizedFlights = flightsList.map((fl, idx) => {
      totalGolfers += fl.players.length;
      courseCounts[fl.courseCombo] = (courseCounts[fl.courseCombo] || 0) + 1;
      fl.players.forEach((p) => {
        divisionCounts[p.divisionName] = (divisionCounts[p.divisionName] || 0) + 1;
      });
      return {
        id: `fl_${String(idx + 1).padStart(2, "0")}`,
        order: idx + 1,
        day: 1,
        flightNumber: idx + 1,
        flightName: fl.flightName,
        pin: fl.pin,
        pinAutoGenerated: Boolean(fl._pinAutoGenerated),
        teeTime: fl.teeTime,
        courseCombo: fl.courseCombo,
        startHole: fl.startHole,
        startHoleExplicit: fl.startHoleExplicit,
        locked: false,
        adminUnlockedOverride: false,
        finishedAt: null,
        players: fl.players.map((p) => ({
          id: p.id,
          name: p.name,
          vga: p.vga,
          club: p.club || "",
          hdc: p.hdc,
          divisionId: p.divisionId,
          teamDivision: p.teamDivision || ""
        })),
        previewPlayers: fl.players,
        scores: {}
      };
    });

    // Thống kê đội hình Giải Đồng Đội cho màn hình Xem trước (Preview)
    const teamClubStatsMap = new Map();
    let teamAssignedTotal = 0;
    normalizedFlights.forEach((fl) => {
      (fl.players || []).forEach((p) => {
        if (!p.teamDivision) return;
        teamAssignedTotal++;
        const clubLabel = p.club || "(Chưa có CLB)";
        const clubKey = normalizeHeaderText(clubLabel);
        if (!teamClubStatsMap.has(clubKey)) {
          const byDiv = {};
          teamCfg.divisions.forEach((d) => {
            byDiv[d.code] = 0;
          });
          teamClubStatsMap.set(clubKey, { club: clubLabel, total: 0, byDiv });
        }
        const entry = teamClubStatsMap.get(clubKey);
        entry.total++;
        if (entry.byDiv[p.teamDivision] !== undefined) {
          entry.byDiv[p.teamDivision]++;
        }
      });
    });

    const teamRosterSummary =
      teamAssignedTotal > 0 || teamCfg.enabled
        ? {
            hasTeamColumn: teamDivCol !== -1,
            totalAssigned: teamAssignedTotal,
            targetPerDiv: teamCfg.rosterSizePerDivision,
            targetPerTeam: teamCfg.divisions.length * teamCfg.rosterSizePerDivision,
            divisions: teamCfg.divisions.map((d) => d.code),
            clubs: Array.from(teamClubStatsMap.values())
          }
        : null;

    if (teamRosterSummary && teamRosterSummary.clubs.length > 0) {
      teamRosterSummary.clubs.forEach((c) => {
        if (c.club === "(Chưa có CLB)") return;
        const mismatches = teamCfg.divisions
          .filter((d) => (c.byDiv[d.code] || 0) !== teamCfg.rosterSizePerDivision)
          .map((d) => `${d.code}: ${c.byDiv[d.code] || 0}/${teamCfg.rosterSizePerDivision}`);
        if (mismatches.length > 0) {
          warnings.push(`Đội hình Đồng Đội "${c.club}": ${mismatches.join(", ")} (chuẩn ${teamCfg.rosterSizePerDivision} VĐV/bảng).`);
        }
      });
    }

    return {
      valid: errors.length === 0 && normalizedFlights.length > 0,
      importKind: "stroke_roster",
      errors,
      warnings,
      totalFlights: normalizedFlights.length,
      totalGolfers,
      divisionCounts,
      courseCounts,
      teamRosterSummary,
      flights: normalizedFlights
    };
  },

  _parseMatchRosterSheet(rows, headerIdx, headers, tournament) {
    const settings = tournament?.settings || {};
    const strategyId = MatchPlayEngine.resolveHandicapStrategyId(settings);
    const adminPin = String(settings.adminPin || "").trim().toUpperCase();

    const findCol = (fn) => headers.findIndex(fn);
    const dayCol = findCol((h) => h.includes("ngay") || h === "day");
    const numCol = findCol((h) => h.includes("so tran") || h === "match" || h === "#");
    const courseCol = findCol((h) => h.includes("cum san") || h === "san" || h === "course");
    const fmtCol = findCol((h) => h.includes("the thuc") || h.includes("format"));
    const teeCol = findCol((h) => h.includes("tee") || h.includes("gio"));
    const startCol = findCol((h) => h.includes("xuat phat") || h.includes("start"));
    const pinCol = findCol((h) => h.includes("pin") || h.includes("ma tran"));
    const normTeamA = normalizeHeaderText(settings.teamAName || "");
    const normTeamB = normalizeHeaderText(settings.teamBName || "");
    const teamACol = findCol(
      (h) =>
        h.includes("golfer doi a") ||
        h.includes("doi a") ||
        h.includes("team a") ||
        (normTeamA && h.includes(normTeamA))
    );
    const hdcACol = findCol((h) => h === "hdc a" || h.includes("hdc doi a"));
    const teamBCol = findCol(
      (h) =>
        h.includes("golfer doi b") ||
        h.includes("doi b") ||
        h.includes("team b") ||
        (normTeamB && h.includes(normTeamB))
    );
    const hdcBCol = findCol((h) => h === "hdc b" || h.includes("hdc doi b"));
    const upCol = findCol((h) => h.includes("up chap") || h === "up" || h.includes("chap"));

    if (teamACol === -1 || teamBCol === -1) {
      return {
        valid: false,
        errorCode: ERROR_CODES.VALIDATION,
        importKind: "match_roster",
        errors: ["Không tìm thấy cột 'Golfer Đội A' và 'Golfer Đội B'. Hãy tải File Excel Mẫu Đối Kháng để đúng định dạng."]
      };
    }

    const errors = [];
    const warnings = [];
    const matches = [];
    const usedPins = new Set(adminPin ? [adminPin] : []);
    let totalGolfers = 0;

    for (let r = headerIdx + 1; r < rows.length; r++) {
      const row = rows[r];
      const lineNo = r + 1;
      const rawA = String(row[teamACol] ?? "").replace(/^'/, "").trim();
      const rawB = String(row[teamBCol] ?? "").replace(/^'/, "").trim();
      if (!rawA && !rawB) continue;

      if (!rawA || !rawB) {
        errors.push(`Dòng ${lineNo}: Thiếu tên Golfer Đội A hoặc Đội B.`);
        continue;
      }

      const dayDigits = dayCol !== -1 ? String(row[dayCol] || "1").match(/\d+/) : null;
      const day = dayDigits ? normalizeMatchDay(dayDigits[0]) : 1;

      const numDigits = numCol !== -1 ? String(row[numCol] || "").match(/\d+/) : null;
      const matchNumber = numDigits ? parseInt(numDigits[0], 10) : matches.length + 1;

      let explicitCombo = null;
      if (courseCol !== -1 && String(row[courseCol] ?? "").trim() !== "") {
        explicitCombo = parseCourseComboInput(row[courseCol]);
        if (!explicitCombo) {
          errors.push(`Dòng ${lineNo}: Cụm sân "${row[courseCol]}" không hợp lệ (chỉ nhận AB, BC hoặc CA).`);
          continue;
        }
      }

      const rawFmt = fmtCol !== -1 ? String(row[fmtCol] || "").trim().toUpperCase() : "";
      const format =
        rawFmt.includes("4B") || rawFmt.includes("FOUR") || rawA.includes("&") || rawB.includes("&")
          ? "4B"
          : "SM";

      const teamAParsed = parseMatchSidePlayers(rawA, hdcACol !== -1 ? row[hdcACol] : "", format);
      const teamBParsed = parseMatchSidePlayers(rawB, hdcBCol !== -1 ? row[hdcBCol] : "", format);

      const badHdcPlayer = [...teamAParsed, ...teamBParsed].find((p) => p.invalidHdc !== null);
      if (badHdcPlayer) {
        errors.push(`Dòng ${lineNo}: HDC "${badHdcPlayer.invalidHdc}" của golfer "${badHdcPlayer.name}" không hợp lệ (cần từ -10 đến 60).`);
        continue;
      }

      const teamAPlayers = teamAParsed.map(({ name, hdc }) => ({ name, hdc }));
      const teamBPlayers = teamBParsed.map(({ name, hdc }) => ({ name, hdc }));

      if (format === "4B" && (!teamAPlayers[1]?.name || !teamBPlayers[1]?.name)) {
        errors.push(`Dòng ${lineNo} (Trận #${matchNumber} - 4B): Thể thức Fourball (4B) cần nhập đủ 2 Golfer mỗi đội ngăn cách bằng dấu "&".`);
        continue;
      }

      const course = MatchPlayEngine.getCourseForDay(day, settings, explicitCombo ? { courseCombo: explicitCombo } : null);
      let startHole = course.defaultStartHole;
      let startHoleExplicit = false;
      if (startCol !== -1 && String(row[startCol] ?? "").trim() !== "") {
        const parsedH = parseInt(row[startCol], 10);
        if (Number.isFinite(parsedH) && course.holeMap.has(parsedH)) {
          startHole = parsedH;
          startHoleExplicit = parsedH !== course.defaultStartHole;
        } else {
          warnings.push(`Dòng ${lineNo}: Hố xuất phát "${row[startCol]}" không thuộc ${course.name} -> đã đưa về Hố ${course.defaultStartHole}.`);
        }
      }

      let pin =
        pinCol !== -1
          ? String(row[pinCol] ?? "").replace(/^'/, "").trim().toUpperCase().replace(/\s+/g, "")
          : "";
      if (pin) {
        if (adminPin && pin === adminPin) {
          errors.push(`Dòng ${lineNo}: Mã PIN "${pin}" trùng với Mã PIN Admin.`);
        } else if (usedPins.has(pin)) {
          errors.push(`Dòng ${lineNo}: Trùng Mã PIN "${pin}" giữa các trận đấu.`);
        }
        usedPins.add(pin);
      }

      const calc = MatchPlayEngine.calculateStartingUp(
        format,
        teamAPlayers,
        teamBPlayers,
        strategyId,
        settings.matchHandicapConfig
      );
      let startingUp = calc.startingUp;
      if (upCol !== -1) {
        const parsedUp = parseExplicitUpValue(row[upCol], settings.teamAName, settings.teamBName);
        if (!parsedUp.isAuto && parsedUp.value !== null) {
          startingUp = parsedUp.value;
        }
      }

      totalGolfers += teamAPlayers.length + teamBPlayers.length;
      matches.push({
        id: `d${day}_m${String(matchNumber).padStart(2, "0")}_${matches.length + 1}`,
        order: day * 100 + matchNumber,
        day,
        matchNumber,
        format,
        pin,
        teeTime: teeCol !== -1 ? normalizeTeeTimeCell(row[teeCol]) : "",
        courseCombo: course.id,
        startHole,
        startHoleExplicit,
        teamAPlayers,
        teamBPlayers,
        startingUp,
        locked: false,
        adminUnlockedOverride: false,
        finishedAt: null,
        holes: {}
      });
    }

    // Tự động điền mã PIN 3 số nối tiếp theo đầu số từng ngày cho các trận để trống cột PIN
    const matchAutoGenerated = [];
    for (const d of [1, 2, 3]) {
      const dayMatches = matches.filter((m) => m.day === d);
      if (dayMatches.length === 0) continue;
      const res = fillSequentialPins(dayMatches, {
        defaultStart: d * 100 + 1,
        usedPins,
        adminPin
      });
      matchAutoGenerated.push(...res.generated);
    }
    if (matchAutoGenerated.length > 0) {
      const sampleRange =
        matchAutoGenerated.length > 1
          ? `${matchAutoGenerated[0]} → ${matchAutoGenerated[matchAutoGenerated.length - 1]}`
          : matchAutoGenerated[0];
      warnings.push(
        `Đã tự động điền mã PIN nối tiếp (${sampleRange}) cho ${matchAutoGenerated.length} trận để trống cột PIN.`
      );
    }

    if (matches.length === 0 && errors.length === 0) {
      errors.push("Không đọc được trận đấu nào từ file Excel.");
    }

    return {
      valid: errors.length === 0 && matches.length > 0,
      importKind: "match_roster",
      errors,
      warnings,
      totalMatches: matches.length,
      day1Count: matches.filter((m) => m.day === 1).length,
      day2Count: matches.filter((m) => m.day === 2).length,
      day3Count: matches.filter((m) => m.day === 3).length,
      totalGolfers,
      matches
    };
  },

  _parsePinOnlySheet(rows, headerIdx, headers, tournament) {
    const settings = tournament?.settings || {};
    const adminPin = String(settings.adminPin || "").trim().toUpperCase();
    const isStroke = isStrokePlayFormat(settings.formatType);
    const items = isStroke ? tournament?.flights || [] : tournament?.matches || [];
    const errors = [];

    const idCol = headers.findIndex((h) => h.includes("he thong") || h === "id" || h === "match_id" || h === "flight_id");
    const pinCol = headers.findIndex((h) => h.includes("pin") || h.includes("ma tran") || h.includes("ma nhom"));
    if (pinCol === -1) {
      return {
        valid: false,
        errorCode: ERROR_CODES.VALIDATION,
        importKind: "pins_only",
        isStroke,
        errors: ["Không tìm thấy cột 'Mã PIN' trong file cập nhật PIN."]
      };
    }

    const byId = new Map(items.map((it) => [String(it.id).trim(), it]));
    const matchedUpdates = new Map();
    const changes = [];

    for (let r = headerIdx + 1; r < rows.length; r++) {
      const row = rows[r];
      const rawId = idCol !== -1 ? String(row[idCol] ?? "").replace(/^'/, "").trim() : "";
      const item = byId.get(rawId);
      if (!item) continue;

      const newPin = String(row[pinCol] ?? "")
        .replace(/^'/, "")
        .trim()
        .toUpperCase()
        .replace(/\s+/g, "");
      if (!newPin) {
        errors.push(`Dòng ${r + 1}: Mã PIN không được để trống.`);
        continue;
      }
      if (adminPin && newPin === adminPin) {
        errors.push(`Dòng ${r + 1}: Mã PIN "${newPin}" trùng với Mã PIN Admin.`);
        continue;
      }
      matchedUpdates.set(item.id, newPin);
      changes.push({
        id: item.id,
        label: isStroke ? item.flightName : `#${String(item.matchNumber).padStart(2, "0")} (N${item.day})`,
        oldPin: item.pin,
        newPin,
        changed: newPin !== item.pin
      });
    }

    const pinOwners = new Map();
    items.forEach((it) => {
      const finalPin = matchedUpdates.has(it.id) ? matchedUpdates.get(it.id) : it.pin;
      if (!finalPin) return;
      const lbl = isStroke ? it.flightName : `#${String(it.matchNumber).padStart(2, "0")} (N${it.day})`;
      if (pinOwners.has(finalPin)) {
        errors.push(`Trùng mã PIN "${finalPin}" giữa ${pinOwners.get(finalPin)} và ${lbl}.`);
      } else {
        pinOwners.set(finalPin, lbl);
      }
    });

    return {
      valid: errors.length === 0 && changes.length > 0,
      importKind: "pins_only",
      isStroke,
      errors,
      warnings: [],
      changes,
      changedCount: changes.filter((c) => c.changed).length
    };
  }
};
