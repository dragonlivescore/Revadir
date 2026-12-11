/**
 * ============================================================================
 * GIAO DIỆN NHẬP ĐIỂM CADDIE MOBILE-FIRST (STROKE PLAY & MATCH PLAY)
 * ============================================================================
 * Facade module giữ nguyên 100% public API của CaddieUI,
 * ủy quyền nghiệp vụ cho các module con trong ./caddie/*.
 */

import { isStrokePlayFormat } from "../engines/stroke-play-engine.js";
import { toggleElHidden, caddieStatusMixin } from "./caddie/status.js";
import { caddieStrokeEntryMixin } from "./caddie/stroke-entry.js";
import { caddieStrokeKeypadMixin } from "./caddie/stroke-keypad.js";
import { caddieSinglePlayerMixin } from "./caddie/single-player-entry.js";
import { caddieScorecardGridMixin } from "./caddie/scorecard-grid.js";
import { caddieMatchEntryMixin } from "./caddie/match-entry.js";
import { getCaddieUiVersion, isCaddieUiV2, setCaddieUiVersion } from "./caddie/ui-flag.js";

export const CaddieUI = {
  getUiVersion: getCaddieUiVersion,
  setUiVersion: setCaddieUiVersion,
  isV2: isCaddieUiV2,

  render(app) {
    if (!app.state.tournament || !app.state.evaluation) return;
    const isStroke = isStrokePlayFormat(app.state.tournament.settings.formatType);
    const uiVersion = getCaddieUiVersion();
    const scoringMode =
      app.state.tournament.settings?.caddieScoringMode === "single_player" ? "single_player" : "flight";

    toggleElHidden("caddie-header-match-box", isStroke);
    toggleElHidden("caddie-header-stroke-box", !isStroke);

    if (isStroke) {
      if (uiVersion === "v2" && scoringMode === "single_player" && typeof this.renderStrokeSinglePlayerView === "function") {
        this.renderStrokeSinglePlayerView(app);
      } else if (uiVersion === "v2" && typeof this.renderStrokeFlightV2View === "function") {
        this.renderStrokeFlightV2View(app);
      } else {
        this.cleanupStrokeV2Ui?.();
        this.renderStrokeFlightView(app);
      }
    } else {
      this.cleanupStrokeV2Ui?.();
      this.renderMatchPlayView(app);
    }
  },

  ...caddieStatusMixin,
  ...caddieStrokeEntryMixin,
  ...caddieStrokeKeypadMixin,
  ...caddieSinglePlayerMixin,
  ...caddieScorecardGridMixin,
  ...caddieMatchEntryMixin
};
