/// <reference path="../pb_data/types.d.ts" />
/**
 * ============================================================================
 * Dragon Golf Links — Transactional Scoring & Lock Hooks (PocketBase v0.40.6)
 * ============================================================================
 * Các route ghi nguyên tử (mọi thao tác chạy trong `$app.runInTransaction`):
 *   - POST /api/dgl/flight-hole       (gộp điểm từng hố cho flight, không ghi đè hố khác)
 *   - POST /api/dgl/flight-bulk-holes (gộp nhiều hố của 1 flight trong 1 transaction)
 *   - POST /api/dgl/match-hole        (gộp kết quả từng hố cho match)
 *   - POST /api/dgl/start-hole        (cập nhật hố xuất phát)
 *   - POST /api/dgl/lock              (khóa/mở khóa phiếu điểm đúng quyền Caddie/Admin)
 */

routerAdd(
  "POST",
  "/api/dgl/flight-hole",
  (e) => {
    const lib = require(`${__hooks}/dgl_lib.js`);
    const body = e.requestInfo().body || {};

    const slug = lib.sanitizeSlug(body.slug);
    const flightId = String(body.flightId || "").trim();
    const holeNum = lib.clampHoleNumber(body.holeKey != null ? body.holeKey : body.holeNumber);
    const patchMap = body.playerStrokeMap && typeof body.playerStrokeMap === "object" ? body.playerStrokeMap : null;

    if (!slug || !flightId || holeNum === null || !patchMap) {
      throw lib.fail(400, "VALIDATION", "Thiếu tham số slug, flightId, holeKey hoặc playerStrokeMap.");
    }

    const holeKey = String(holeNum);
    const nowMs = Date.now();
    const opId = body.opId ? String(body.opId) : "";
    let resultPayload = null;

    $app.runInTransaction((txApp) => {
      const tournament = lib.findTournamentBySlug(txApp, slug);
      if (!tournament) {
        throw lib.fail(404, "TOURNAMENT_NOT_FOUND", "Không tìm thấy giải đấu.");
      }
      const actor = lib.resolveActor(txApp, e.auth, slug);
      const flight = lib.findEntityRecord(txApp, "flight", tournament.id, flightId);
      if (!flight) {
        throw lib.fail(404, "ENTITY_NOT_FOUND", "Không tìm thấy Flight.");
      }

      const settings = lib.readJsonField(tournament, "settings", {});
      lib.assertScoringAllowed({
        settings: settings,
        entityRecord: flight,
        entityType: "flight",
        entityId: flightId,
        actor: actor,
        nowMs: nowMs
      });

      if (lib.checkAndRecordOpId(txApp, slug, opId, "flight", flightId, nowMs)) {
        resultPayload = {
          ok: true,
          deduplicated: true,
          pbId: flight.id,
          flightId: flightId,
          rev: flight.getInt("rev"),
          updatedAt: Number(flight.getFloat("updatedAt")) || nowMs,
          scores: lib.readJsonField(flight, "scores", {}),
          startHole: flight.getInt("startHole"),
          finishedAt: Number(flight.getFloat("finishedAt")) || null
        };
        return;
      }

      // Gộp nguyên tử từng golfer cho holeKey — giữ nguyên các hố & golfer khác
      const allowedPlayerIds = lib.buildAllowedFlightPlayerIds(flight);
      const rawScores = lib.readJsonField(flight, "scores", {});
      const scores = Object.create(null);
      if (rawScores && typeof rawScores === "object") {
        const existingPids = Object.keys(rawScores);
        for (let i = 0; i < existingPids.length; i++) {
          const ep = existingPids[i];
          if (lib.isForbiddenObjectKey(ep)) continue;
          const val = rawScores[ep];
          if (val && typeof val === "object") {
            scores[ep] = val;
          }
        }
      }
      let clearedAnyHole = false;
      let appliedCount = 0;
      const skippedPlayerIds = [];
      const keys = Object.keys(patchMap);
      if (keys.length > 16) {
        throw lib.fail(400, "VALIDATION", "Danh sách điểm gửi lên vượt quá giới hạn cho phép.");
      }
      for (let i = 0; i < keys.length; i++) {
        const pid = String(keys[i] || "").trim();
        if (!pid) continue;
        if (lib.isForbiddenObjectKey(pid)) {
          throw lib.fail(400, "VALIDATION", "Mã golfer không hợp lệ.");
        }
        const rawVal = patchMap[pid];
        if (!allowedPlayerIds[pid]) {
          // Cho phép xóa điểm mồ côi nếu golfer đã rời nhóm; bỏ qua ID lạ khi patch chứa người hợp lệ (tránh kẹt offline-queue)
          if (rawVal === null || rawVal === undefined || rawVal === "") {
            if (
              Object.prototype.hasOwnProperty.call(scores, pid) &&
              scores[pid] &&
              typeof scores[pid] === "object" &&
              Object.prototype.hasOwnProperty.call(scores[pid], holeKey)
            ) {
              delete scores[pid][holeKey];
              clearedAnyHole = true;
              if (Object.keys(scores[pid]).length === 0) {
                delete scores[pid];
              }
            }
            appliedCount++;
            continue;
          }
          skippedPlayerIds.push(pid);
          continue;
        }
        if (rawVal === null || rawVal === undefined || rawVal === "") {
          if (
            Object.prototype.hasOwnProperty.call(scores, pid) &&
            scores[pid] &&
            typeof scores[pid] === "object" &&
            Object.prototype.hasOwnProperty.call(scores[pid], holeKey)
          ) {
            delete scores[pid][holeKey];
            clearedAnyHole = true;
            if (Object.keys(scores[pid]).length === 0) {
              delete scores[pid];
            }
          }
          appliedCount++;
        } else {
          const strokes = parseInt(String(rawVal), 10);
          if (isNaN(strokes) || strokes < 1 || strokes > 25) {
            throw lib.fail(400, "VALIDATION", `Số gậy không hợp lệ cho ${pid} tại hố ${holeKey}.`);
          }
          if (!Object.prototype.hasOwnProperty.call(scores, pid) || !scores[pid] || typeof scores[pid] !== "object") {
            scores[pid] = {};
          }
          scores[pid][holeKey] = strokes;
          appliedCount++;
        }
      }

      if (appliedCount === 0 && skippedPlayerIds.length > 0) {
        throw lib.fail(400, "VALIDATION", "Mã golfer không thuộc nhóm (Flight) này.");
      }

      const plainScores = {};
      const outPids = Object.keys(scores);
      for (let i = 0; i < outPids.length; i++) {
        const op = outPids[i];
        plainScores[op] = scores[op];
      }

      flight.set("scores", plainScores);

      if (body.autoStartHole !== null && body.autoStartHole !== undefined) {
        const autoHole = lib.clampHoleNumber(body.autoStartHole);
        if (autoHole !== null && !flight.getBool("startHoleExplicit")) {
          flight.set("startHole", autoHole);
        }
      }

      if (Object.prototype.hasOwnProperty.call(body, "nextFinishedAt")) {
        const fin = Number(body.nextFinishedAt);
        if (actor.isAdmin) {
          flight.set("finishedAt", !isNaN(fin) && fin > 0 ? fin : 0);
        } else {
          const existingFin = Number(flight.getFloat("finishedAt")) || 0;
          if (!isNaN(fin) && fin > 0) {
            // Caddie chỉ được chốt mốc hoàn thành bằng giờ máy chủ khi flight chưa có finishedAt
            if (existingFin <= 0) {
              flight.set("finishedAt", nowMs);
            }
          } else if (clearedAnyHole) {
            // Chỉ cho phép xóa finishedAt nếu vừa gỡ điểm ít nhất 1 hố (đang trong thời gian ân hạn)
            flight.set("finishedAt", 0);
          }
        }
      }

      const nextRev = (flight.getInt("rev") || 0) + 1;
      flight.set("rev", nextRev);
      flight.set("updatedAt", nowMs);
      txApp.save(flight);

      const finalFin = Number(flight.getFloat("finishedAt")) || 0;
      resultPayload = {
        ok: true,
        deduplicated: false,
        pbId: flight.id,
        flightId: flightId,
        rev: nextRev,
        updatedAt: nowMs,
        scores: plainScores,
        skippedPlayerIds: skippedPlayerIds.length > 0 ? skippedPlayerIds : undefined,
        startHole: flight.getInt("startHole"),
        finishedAt: finalFin > 0 ? finalFin : null
      };
    });

    return e.json(200, resultPayload);
  },
  $apis.requireAuth()
);

routerAdd(
  "POST",
  "/api/dgl/flight-bulk-holes",
  (e) => {
    const lib = require(`${__hooks}/dgl_lib.js`);
    const body = e.requestInfo().body || {};

    const slug = lib.sanitizeSlug(body.slug);
    const flightId = String(body.flightId || "").trim();
    const holePatches =
      body.holePatches && typeof body.holePatches === "object" && !Array.isArray(body.holePatches)
        ? body.holePatches
        : null;

    if (!slug || !flightId || !holePatches) {
      throw lib.fail(400, "VALIDATION", "Thiếu tham số slug, flightId hoặc holePatches.");
    }

    const rawHoleKeys = Object.keys(holePatches);
    if (rawHoleKeys.length === 0 || rawHoleKeys.length > 27) {
      throw lib.fail(400, "VALIDATION", "Số lượng hố cập nhật gộp không hợp lệ (1–27 hố).");
    }

    const normalizedPatches = [];
    for (let i = 0; i < rawHoleKeys.length; i++) {
      const rawHk = rawHoleKeys[i];
      if (lib.isForbiddenObjectKey(rawHk)) {
        throw lib.fail(400, "VALIDATION", "Mã hố không hợp lệ.");
      }
      const holeNum = lib.clampHoleNumber(rawHk);
      const patchMap = holePatches[rawHk];
      if (holeNum === null || !patchMap || typeof patchMap !== "object" || Array.isArray(patchMap)) {
        throw lib.fail(400, "VALIDATION", `Dữ liệu điểm không hợp lệ tại hố ${rawHk}.`);
      }
      const pids = Object.keys(patchMap);
      if (pids.length > 16) {
        throw lib.fail(400, "VALIDATION", `Danh sách golfer vượt quá giới hạn tại hố ${holeNum}.`);
      }
      normalizedPatches.push({ holeKey: String(holeNum), patchMap: patchMap, keys: pids });
    }

    const nowMs = Date.now();
    const opId = body.opId ? String(body.opId) : "";
    let resultPayload = null;

    $app.runInTransaction((txApp) => {
      const tournament = lib.findTournamentBySlug(txApp, slug);
      if (!tournament) {
        throw lib.fail(404, "TOURNAMENT_NOT_FOUND", "Không tìm thấy giải đấu.");
      }
      const actor = lib.resolveActor(txApp, e.auth, slug);
      const flight = lib.findEntityRecord(txApp, "flight", tournament.id, flightId);
      if (!flight) {
        throw lib.fail(404, "ENTITY_NOT_FOUND", "Không tìm thấy Flight.");
      }

      const settings = lib.readJsonField(tournament, "settings", {});
      lib.assertScoringAllowed({
        settings: settings,
        entityRecord: flight,
        entityType: "flight",
        entityId: flightId,
        actor: actor,
        nowMs: nowMs
      });

      if (lib.checkAndRecordOpId(txApp, slug, opId, "flight", flightId, nowMs)) {
        resultPayload = {
          ok: true,
          deduplicated: true,
          pbId: flight.id,
          flightId: flightId,
          rev: flight.getInt("rev"),
          updatedAt: Number(flight.getFloat("updatedAt")) || nowMs,
          scores: lib.readJsonField(flight, "scores", {}),
          startHole: flight.getInt("startHole"),
          finishedAt: Number(flight.getFloat("finishedAt")) || null
        };
        return;
      }

      const allowedPlayerIds = lib.buildAllowedFlightPlayerIds(flight);
      const rawScores = lib.readJsonField(flight, "scores", {});
      const scores = Object.create(null);
      if (rawScores && typeof rawScores === "object") {
        const existingPids = Object.keys(rawScores);
        for (let i = 0; i < existingPids.length; i++) {
          const ep = existingPids[i];
          if (lib.isForbiddenObjectKey(ep)) continue;
          const val = rawScores[ep];
          if (val && typeof val === "object") {
            scores[ep] = val;
          }
        }
      }

      let clearedAnyHole = false;
      let appliedCount = 0;
      const skippedSet = Object.create(null);
      const skippedPlayerIds = [];

      for (let h = 0; h < normalizedPatches.length; h++) {
        const entry = normalizedPatches[h];
        const holeKey = entry.holeKey;
        const patchMap = entry.patchMap;
        const keys = entry.keys;
        for (let i = 0; i < keys.length; i++) {
          const pid = String(keys[i] || "").trim();
          if (!pid) continue;
          if (lib.isForbiddenObjectKey(pid)) {
            throw lib.fail(400, "VALIDATION", "Mã golfer không hợp lệ.");
          }
          const rawVal = patchMap[pid];
          if (!allowedPlayerIds[pid]) {
            if (rawVal === null || rawVal === undefined || rawVal === "") {
              if (
                Object.prototype.hasOwnProperty.call(scores, pid) &&
                scores[pid] &&
                typeof scores[pid] === "object" &&
                Object.prototype.hasOwnProperty.call(scores[pid], holeKey)
              ) {
                delete scores[pid][holeKey];
                clearedAnyHole = true;
                if (Object.keys(scores[pid]).length === 0) {
                  delete scores[pid];
                }
              }
              appliedCount++;
              continue;
            }
            if (!skippedSet[pid]) {
              skippedSet[pid] = true;
              skippedPlayerIds.push(pid);
            }
            continue;
          }
          if (rawVal === null || rawVal === undefined || rawVal === "") {
            if (
              Object.prototype.hasOwnProperty.call(scores, pid) &&
              scores[pid] &&
              typeof scores[pid] === "object" &&
              Object.prototype.hasOwnProperty.call(scores[pid], holeKey)
            ) {
              delete scores[pid][holeKey];
              clearedAnyHole = true;
              if (Object.keys(scores[pid]).length === 0) {
                delete scores[pid];
              }
            }
            appliedCount++;
          } else {
            const strokes = parseInt(String(rawVal), 10);
            if (isNaN(strokes) || strokes < 1 || strokes > 25) {
              throw lib.fail(400, "VALIDATION", `Số gậy không hợp lệ cho ${pid} tại hố ${holeKey}.`);
            }
            if (!Object.prototype.hasOwnProperty.call(scores, pid) || !scores[pid] || typeof scores[pid] !== "object") {
              scores[pid] = {};
            }
            scores[pid][holeKey] = strokes;
            appliedCount++;
          }
        }
      }

      if (appliedCount === 0 && skippedPlayerIds.length > 0) {
        throw lib.fail(400, "VALIDATION", "Mã golfer không thuộc nhóm (Flight) này.");
      }

      const plainScores = {};
      const outPids = Object.keys(scores);
      for (let i = 0; i < outPids.length; i++) {
        const op = outPids[i];
        plainScores[op] = scores[op];
      }

      flight.set("scores", plainScores);

      if (Object.prototype.hasOwnProperty.call(body, "nextFinishedAt")) {
        const fin = Number(body.nextFinishedAt);
        if (actor.isAdmin) {
          flight.set("finishedAt", !isNaN(fin) && fin > 0 ? fin : 0);
        } else {
          const existingFin = Number(flight.getFloat("finishedAt")) || 0;
          if (!isNaN(fin) && fin > 0) {
            if (existingFin <= 0) {
              flight.set("finishedAt", nowMs);
            }
          } else if (clearedAnyHole) {
            flight.set("finishedAt", 0);
          }
        }
      }

      const nextRev = (flight.getInt("rev") || 0) + 1;
      flight.set("rev", nextRev);
      flight.set("updatedAt", nowMs);
      txApp.save(flight);

      const finalFin = Number(flight.getFloat("finishedAt")) || 0;
      resultPayload = {
        ok: true,
        deduplicated: false,
        pbId: flight.id,
        flightId: flightId,
        holeCount: normalizedPatches.length,
        rev: nextRev,
        updatedAt: nowMs,
        scores: plainScores,
        skippedPlayerIds: skippedPlayerIds.length > 0 ? skippedPlayerIds : undefined,
        startHole: flight.getInt("startHole"),
        finishedAt: finalFin > 0 ? finalFin : null
      };
    });

    return e.json(200, resultPayload);
  },
  $apis.requireAuth()
);

routerAdd(
  "POST",
  "/api/dgl/match-hole",
  (e) => {
    const lib = require(`${__hooks}/dgl_lib.js`);
    const body = e.requestInfo().body || {};

    const slug = lib.sanitizeSlug(body.slug);
    const matchId = String(body.matchId || "").trim();
    const holeNum = lib.clampHoleNumber(body.holeKey != null ? body.holeKey : body.holeNumber);

    if (!slug || !matchId || holeNum === null) {
      throw lib.fail(400, "VALIDATION", "Thiếu tham số slug, matchId hoặc holeKey.");
    }

    let cleanVal = null;
    if (body.value !== null && body.value !== undefined && body.value !== "") {
      const upper = String(body.value).trim().toUpperCase();
      if (upper === "A" || upper === "TIGER") {
        cleanVal = "TIGER";
      } else if (upper === "B" || upper === "LION") {
        cleanVal = "LION";
      } else if (upper === "H" || upper === "AS" || upper === "TIED") {
        cleanVal = "TIED";
      } else {
        throw lib.fail(400, "VALIDATION", "Kết quả hố đối kháng phải là A/TIGER, B/LION, H/TIED hoặc null.");
      }
    }

    const holeKey = String(holeNum);
    const nowMs = Date.now();
    const opId = body.opId ? String(body.opId) : "";
    let resultPayload = null;

    $app.runInTransaction((txApp) => {
      const tournament = lib.findTournamentBySlug(txApp, slug);
      if (!tournament) {
        throw lib.fail(404, "TOURNAMENT_NOT_FOUND", "Không tìm thấy giải đấu.");
      }
      const actor = lib.resolveActor(txApp, e.auth, slug);
      const match = lib.findEntityRecord(txApp, "match", tournament.id, matchId);
      if (!match) {
        throw lib.fail(404, "ENTITY_NOT_FOUND", "Không tìm thấy trận đấu.");
      }

      const settings = lib.readJsonField(tournament, "settings", {});
      lib.assertScoringAllowed({
        settings: settings,
        entityRecord: match,
        entityType: "match",
        entityId: matchId,
        actor: actor,
        nowMs: nowMs
      });

      if (lib.checkAndRecordOpId(txApp, slug, opId, "match", matchId, nowMs)) {
        resultPayload = {
          ok: true,
          deduplicated: true,
          pbId: match.id,
          matchId: matchId,
          rev: match.getInt("rev"),
          updatedAt: Number(match.getFloat("updatedAt")) || nowMs,
          holes: lib.readJsonField(match, "holes", {}),
          startHole: match.getInt("startHole"),
          finishedAt: Number(match.getFloat("finishedAt")) || null
        };
        return;
      }

      const holes = lib.readJsonField(match, "holes", {});
      if (cleanVal === null) {
        delete holes[holeKey];
      } else {
        holes[holeKey] = cleanVal;
      }
      match.set("holes", holes);

      const nextStartRaw =
        body.autoStartHole !== null && body.autoStartHole !== undefined
          ? body.autoStartHole
          : body.resetStartHole !== null && body.resetStartHole !== undefined
            ? body.resetStartHole
            : null;
      if (nextStartRaw !== null) {
        const nextStart = lib.clampHoleNumber(nextStartRaw);
        if (nextStart !== null && !match.getBool("startHoleExplicit")) {
          match.set("startHole", nextStart);
        }
      }

      if (Object.prototype.hasOwnProperty.call(body, "nextFinishedAt")) {
        const fin = Number(body.nextFinishedAt);
        if (actor.isAdmin) {
          match.set("finishedAt", !isNaN(fin) && fin > 0 ? fin : 0);
        } else {
          const existingFin = Number(match.getFloat("finishedAt")) || 0;
          if (!isNaN(fin) && fin > 0) {
            if (existingFin <= 0) {
              match.set("finishedAt", nowMs);
            }
          } else if (cleanVal === null) {
            match.set("finishedAt", 0);
          }
        }
      }

      const nextRev = (match.getInt("rev") || 0) + 1;
      match.set("rev", nextRev);
      match.set("updatedAt", nowMs);
      txApp.save(match);

      const finalFin = Number(match.getFloat("finishedAt")) || 0;
      resultPayload = {
        ok: true,
        deduplicated: false,
        pbId: match.id,
        matchId: matchId,
        rev: nextRev,
        updatedAt: nowMs,
        holes: holes,
        startHole: match.getInt("startHole"),
        finishedAt: finalFin > 0 ? finalFin : null
      };
    });

    return e.json(200, resultPayload);
  },
  $apis.requireAuth()
);

routerAdd(
  "POST",
  "/api/dgl/start-hole",
  (e) => {
    const lib = require(`${__hooks}/dgl_lib.js`);
    const body = e.requestInfo().body || {};

    const slug = lib.sanitizeSlug(body.slug);
    const entityType = body.entityType === "match" ? "match" : "flight";
    const entityId = String(body.entityId || "").trim();
    const startHole = lib.clampHoleNumber(body.startHole);

    if (!slug || !entityId || startHole === null) {
      throw lib.fail(400, "VALIDATION", "Thiếu slug, entityId hoặc startHole hợp lệ (1–27).");
    }

    const nowMs = Date.now();
    const opId = body.opId ? String(body.opId) : "";
    let resultPayload = null;

    $app.runInTransaction((txApp) => {
      const tournament = lib.findTournamentBySlug(txApp, slug);
      if (!tournament) {
        throw lib.fail(404, "TOURNAMENT_NOT_FOUND", "Không tìm thấy giải đấu.");
      }
      const actor = lib.resolveActor(txApp, e.auth, slug);
      const entity = lib.findEntityRecord(txApp, entityType, tournament.id, entityId);
      if (!entity) {
        throw lib.fail(404, "ENTITY_NOT_FOUND", "Không tìm thấy Flight/Trận đấu.");
      }

      const settings = lib.readJsonField(tournament, "settings", {});
      lib.assertScoringAllowed({
        settings: settings,
        entityRecord: entity,
        entityType: entityType,
        entityId: entityId,
        actor: actor,
        nowMs: nowMs
      });

      if (lib.checkAndRecordOpId(txApp, slug, opId, entityType, entityId, nowMs)) {
        resultPayload = {
          ok: true,
          deduplicated: true,
          pbId: entity.id,
          entityId: entityId,
          startHole: entity.getInt("startHole"),
          startHoleExplicit: entity.getBool("startHoleExplicit"),
          rev: entity.getInt("rev"),
          updatedAt: Number(entity.getFloat("updatedAt")) || nowMs
        };
        return;
      }

      const nextRev = (entity.getInt("rev") || 0) + 1;
      entity.set("startHole", startHole);
      entity.set("startHoleExplicit", true);
      entity.set("rev", nextRev);
      entity.set("updatedAt", nowMs);
      txApp.save(entity);

      resultPayload = {
        ok: true,
        deduplicated: false,
        pbId: entity.id,
        entityId: entityId,
        startHole: startHole,
        startHoleExplicit: true,
        rev: nextRev,
        updatedAt: nowMs
      };
    });

    return e.json(200, resultPayload);
  },
  $apis.requireAuth()
);

routerAdd(
  "POST",
  "/api/dgl/lock",
  (e) => {
    const lib = require(`${__hooks}/dgl_lib.js`);
    const body = e.requestInfo().body || {};

    const slug = lib.sanitizeSlug(body.slug);
    const entityType = body.entityType === "match" ? "match" : "flight";
    const entityId = String(body.entityId || "").trim();

    if (!slug || !entityId) {
      throw lib.fail(400, "VALIDATION", "Thiếu slug hoặc entityId.");
    }

    const hasLocked = Object.prototype.hasOwnProperty.call(body, "locked");
    const hasOverride = Object.prototype.hasOwnProperty.call(body, "adminUnlockedOverride");
    const hasFinishedAt = Object.prototype.hasOwnProperty.call(body, "finishedAt");
    const nowMs = Date.now();
    let resultPayload = null;

    $app.runInTransaction((txApp) => {
      const tournament = lib.findTournamentBySlug(txApp, slug);
      if (!tournament) {
        throw lib.fail(404, "TOURNAMENT_NOT_FOUND", "Không tìm thấy giải đấu.");
      }
      const actor = lib.resolveActor(txApp, e.auth, slug);
      const entity = lib.findEntityRecord(txApp, entityType, tournament.id, entityId);
      if (!entity) {
        throw lib.fail(404, "ENTITY_NOT_FOUND", "Không tìm thấy Flight/Trận đấu.");
      }

      const settings = lib.readJsonField(tournament, "settings", {});
      if (!actor.isAdmin) {
        const resStatus = String(settings.resultStatus || "").trim().toUpperCase();
        if (resStatus === "OFFICIAL" || resStatus === "ARCHIVED") {
          throw lib.fail(403, "TOURNAMENT_OFFICIAL", "Giải đấu đã chốt kết quả chính thức — không thể khóa hoặc thay đổi phiếu điểm.");
        }
        if (lib.isPeoriaFormat(settings.formatType)) {
          throw lib.fail(403, "NO_LIVE_SCORE_FORMAT", "Thể thức giải không hỗ trợ Caddie Live Score.");
        }
        // Caddie chỉ được phép khóa chính phiếu điểm của mình (locked=true, adminUnlockedOverride=false)
        if (!actor.isCaddie || actor.entityType !== entityType || actor.entityId !== entityId) {
          throw lib.fail(403, "PERMISSION_DENIED", "Không có quyền khóa phiếu điểm này.");
        }
        if ((hasLocked && body.locked !== true) || (hasOverride && body.adminUnlockedOverride === true) || hasFinishedAt) {
          throw lib.fail(403, "PERMISSION_DENIED", "Chỉ Ban Tổ Chức mới có quyền mở khóa hoặc đổi thời điểm hoàn thành.");
        }
      }

      if (hasLocked) entity.set("locked", Boolean(body.locked));
      if (hasOverride) entity.set("adminUnlockedOverride", Boolean(body.adminUnlockedOverride));
      if (hasFinishedAt) {
        const fin = Number(body.finishedAt);
        entity.set("finishedAt", !isNaN(fin) && fin > 0 ? fin : 0);
      }

      const nextRev = (entity.getInt("rev") || 0) + 1;
      entity.set("rev", nextRev);
      entity.set("updatedAt", nowMs);
      txApp.save(entity);

      const finalFin = Number(entity.getFloat("finishedAt")) || 0;
      resultPayload = {
        ok: true,
        pbId: entity.id,
        entityId: entityId,
        locked: entity.getBool("locked"),
        adminUnlockedOverride: entity.getBool("adminUnlockedOverride"),
        finishedAt: finalFin > 0 ? finalFin : null,
        rev: nextRev,
        updatedAt: nowMs
      };
    });

    return e.json(200, resultPayload);
  },
  $apis.requireAuth()
);
