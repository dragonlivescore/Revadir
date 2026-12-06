import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

import { ExcelService, normalizeTeeTimeCell } from "../js/services/excel-service.js";
import {
  StrokePlayEngine,
  TOURNAMENT_FORMATS,
  MAX_SCORE_CAP_OPTIONS,
  COUNTBACK_RULE_OPTIONS,
  COUNTBACK_SHOTGUN_OPTIONS,
  AUTO_SYS36_HDC_SENTINEL,
  isAutoSys36Hdc,
  isStrokePlayFormat,
  getDefaultDivisions,
  getDefaultPrizeConfig,
  resolvePreferLowerHdcOnTie
} from "../js/engines/stroke-play-engine.js";
import { syncLifecycleMixin } from "../js/services/data/sync-lifecycle.js";
import { DataService } from "../js/services/data-service.js";
import { CaddieUI } from "../js/ui/caddie-ui.js";
import { adminActionsMixin } from "../js/app/admin-actions.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const JS_ROOT = path.resolve(__dirname, "../js");

function collectJsFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectJsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      results.push(full);
    }
  }
  return results;
}

function extractLocalImports(filePath) {
  const source = fs.readFileSync(filePath, "utf8");
  const deps = [];
  const staticRegex = /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["']([^"']+)["']/g;
  const dynamicRegex = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;

  for (const regex of [staticRegex, dynamicRegex]) {
    let match;
    while ((match = regex.exec(source)) !== null) {
      const spec = match[1];
      if (!spec.startsWith(".")) continue;
      const resolved = path.resolve(path.dirname(filePath), spec);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        deps.push(resolved);
      }
    }
  }
  return deps;
}

describe("Task P1.3 — Backward-Compatible Facades & Zero Circular Imports", () => {
  it("1. ExcelService facade giữ nguyên toàn bộ exports & methods", () => {
    expect(typeof normalizeTeeTimeCell).toBe("function");
    const expectedMethods = [
      "ensureSheetJsLoaded",
      "downloadDynamicTemplate",
      "downloadStrokePlayTemplate",
      "downloadMatchPlayTemplate",
      "readUploadedFile",
      "validateAndParseRows",
      "_parseStrokeRosterSheet",
      "_parseMatchRosterSheet",
      "_parsePinOnlySheet"
    ];
    for (const method of expectedMethods) {
      expect(typeof ExcelService[method], `ExcelService.${method}`).toBe("function");
    }
  });

  it("2. StrokePlayEngine facade giữ nguyên toàn bộ 10 named exports và 15 methods", () => {
    expect(Array.isArray(TOURNAMENT_FORMATS)).toBe(true);
    expect(Array.isArray(MAX_SCORE_CAP_OPTIONS)).toBe(true);
    expect(Array.isArray(COUNTBACK_RULE_OPTIONS)).toBe(true);
    expect(Array.isArray(COUNTBACK_SHOTGUN_OPTIONS)).toBe(true);
    expect(AUTO_SYS36_HDC_SENTINEL).toBe(-999);
    expect(typeof isAutoSys36Hdc).toBe("function");
    expect(typeof isStrokePlayFormat).toBe("function");
    expect(typeof getDefaultDivisions).toBe("function");
    expect(typeof getDefaultPrizeConfig).toBe("function");
    expect(typeof resolvePreferLowerHdcOnTie).toBe("function");

    const expectedMethods = [
      "normalizeDivisions",
      "getHandicapStrokesOnHole",
      "applyMaxScoreCap",
      "calcSystem36Points",
      "calcStablefordPoints",
      "classifyGolfSymbol",
      "formatToPar",
      "normalizePlayerScores",
      "resolveDivisionForPlayer",
      "evaluateGolfer",
      "evaluateSingleFlight",
      "_getCountbackSliceMetric",
      "compareByCountback",
      "rankGolfers",
      "evaluateTournament"
    ];
    for (const method of expectedMethods) {
      expect(typeof StrokePlayEngine[method], `StrokePlayEngine.${method}`).toBe("function");
    }
  });

  it("3. syncLifecycleMixin & DataService giữ nguyên toàn bộ methods vòng đời kết nối, failover & chuyển DB", () => {
    const expectedMethods = [
      "_emitNotFound",
      "disconnectTournament",
      "_loadCachedEngineMeta",
      "_saveCachedEngineMeta",
      "connectTournament",
      "_peekLocalCache",
      "setClientContext",
      "_teardownActiveTransport",
      "_activateEngine",
      "_handleMissingRemoteTournament",
      "_checkEmbeddedEngineHint",
      "_isEcoPollingActive",
      "_bindLifecycleOptimizationEvents",
      "_pollActiveEngineOnce",
      "_scheduleNextEcoPoll",
      "manualRefresh",
      "_recordFailoverEvent",
      "_isQuotaExhaustedError",
      "_isRtdbFailoverError",
      "_tryAutoFailoverToRtdb",
      "_tryAutoFailoverToFirestore",
      "_readLatestFromEngine",
      "countScoredEntries",
      "_readEngineSnapshotRaw",
      "_peekTargetScoredEntries",
      "verifyEngineParity",
      "syncToStandbyDatabase",
      "switchDatabaseEngine",
      "rollbackLastEngineSwitch",
      "clearDeviceEngineOverride",
      "setFirestoreReadMode"
    ];
    for (const method of expectedMethods) {
      expect(typeof syncLifecycleMixin[method], `syncLifecycleMixin.${method}`).toBe("function");
      expect(typeof DataService[method], `DataService.${method}`).toBe("function");
    }
  });

  it("4. CaddieUI facade giữ nguyên render, stroke entry, match entry & lock banner", () => {
    const expectedMethods = [
      "render",
      "renderStrokeFlightView",
      "_buildStrokeHoleCardHTML",
      "renderMatchPlayView",
      "_renderLockBanner"
    ];
    for (const method of expectedMethods) {
      expect(typeof CaddieUI[method], `CaddieUI.${method}`).toBe("function");
    }
  });

  it("5. adminActionsMixin facade giữ nguyên toàn bộ methods Setup, Stroke Roster, Match Roster & Excel/PIN", () => {
    const expectedMethods = [
      "toggleAdminAccordion",
      "openNewTournamentWizard",
      "quickAddRosterItem",
      "updateSetupField",
      "toggleSetupCourseCombo",
      "selectAllSetupCourses",
      "onSetupCourseComboChange",
      "onSetupMatchDaysChange",
      "onSetupFormatTypeChange",
      "onSetupMatchStrategyChange",
      "updateSetupDivision",
      "addSetupDivision",
      "removeSetupDivision",
      "updateSetupPrize",
      "saveQuickAutoLockConfig",
      "saveSetupToCurrentTournament",
      "createNewTournamentFromWizard",
      "updateFlightDraftField",
      "onFlightDraftCourseChange",
      "setAdminFlightCourseFilter",
      "updateFlightDraftPlayer",
      "addFlightDraftPlayer",
      "removeFlightDraftPlayer",
      "editAdminFlight",
      "cancelEditFlight",
      "saveAdminFlight",
      "deleteAdminFlight",
      "updateAdminFlightStartHole",
      "populateStartHoleSelectForCombo",
      "populateStartHoleSelect",
      "onMatchCourseChange",
      "suggestNextMatchNumber",
      "suggestNextPin",
      "onMatchDayChange",
      "onMatchFormatChange",
      "setManualUpInputs",
      "readManualUpInputs",
      "renderUpBadgePreview",
      "onManualUpChange",
      "resetManualUpToAuto",
      "updateUpPreview",
      "resetMatchForm",
      "editAdminMatch",
      "saveAdminMatch",
      "deleteAdminMatch",
      "setAdminDayFilter",
      "updateAdminMatchStartHole",
      "toggleDay2Public",
      "syncOfficialDay2Only",
      "toggleAdminPinsVisibility",
      "downloadDynamicExcelTemplate",
      "handleExcelUpload",
      "cancelPendingExcelImport",
      "applyPendingExcelImport",
      "randomizeAllPins"
    ];
    for (const method of expectedMethods) {
      expect(typeof adminActionsMixin[method], `adminActionsMixin.${method}`).toBe("function");
    }
  });

  it("6. Đồ thị import trong toàn bộ js/**/*.js không có bất kỳ vòng lặp (circular dependency) nào", () => {
    const files = collectJsFiles(JS_ROOT);
    expect(files.length).toBeGreaterThanOrEqual(30);

    const graph = new Map();
    for (const f of files) {
      graph.set(f, extractLocalImports(f));
    }

    const state = new Map(); // 0=unvisited, 1=visiting, 2=visited
    const stack = [];
    const cycles = [];

    function dfs(node) {
      state.set(node, 1);
      stack.push(node);
      for (const dep of graph.get(node) || []) {
        const depState = state.get(dep) || 0;
        if (depState === 1) {
          const cycleStart = stack.indexOf(dep);
          const cyclePaths = stack
            .slice(cycleStart)
            .concat(dep)
            .map((p) => path.relative(JS_ROOT, p).replace(/\\/g, "/"));
          cycles.push(cyclePaths.join(" -> "));
        } else if (depState === 0) {
          dfs(dep);
        }
      }
      stack.pop();
      state.set(node, 2);
    }

    for (const f of files) {
      if ((state.get(f) || 0) === 0) dfs(f);
    }

    expect(cycles, `Found circular imports: ${cycles.join("; ")}`).toEqual([]);
  });
});
