/**
 * ============================================================================
 * FACADE BỘ TÍNH ĐIỂM ĐẤU GẬY ĐA NĂNG (STROKE PLAY ENGINE)
 * ============================================================================
 * Tách theo miền nghiệp vụ trong `js/engines/stroke-play/`:
 * - `config.js`    : Hằng số thể thức, trần điểm, Countback & helper System 36
 * - `handicap.js`  : Phân bảng, gậy chấp hố, trần gậy & công thức điểm hố
 * - `scoring.js`   : Đánh giá từng Golfer & Flight
 * - `countback.js`   : So sánh Countback 9-6-3-1 / 18→1 & xếp hạng
 * - `prize.js`       : Tổng hợp toàn giải & cơ cấu giải thưởng
 * - `team-scoring.js`: Bộ tính điểm Giải Đồng Đội (Best K/N mỗi bảng, trần HDC, tie-break)
 */

import {
  TOURNAMENT_FORMATS,
  MAX_SCORE_CAP_OPTIONS,
  COUNTBACK_RULE_OPTIONS,
  COUNTBACK_SHOTGUN_OPTIONS,
  AUTO_SYS36_HDC_SENTINEL,
  NO_DIVISION_ID,
  normalizeNegCutLimitValue,
  getNoDivisionFallback,
  isAutoSys36Hdc,
  isStrokePlayFormat,
  getDefaultDivisions,
  getDefaultPrizeConfig,
  getDefaultTeamDivisions,
  getDefaultTeamCompetitionConfig,
  normalizeSearchKey,
  normalizeTeamCompetitionConfig,
  normalizeTeamDivisionCode,
  resolvePreferLowerHdcOnTie,
  getDefaultGuestConfig,
  normalizeGuestConfig,
  isGuestClubTag,
  isGuestGolfer,
  isGuestAutoExcluded,
  isPlayerEffectivelyExcluded,
  canGolferWinPrize,
  normalizeManualPrizes
} from "./stroke-play/config.js";
import {
  PEORIA_FORMAT_IDS,
  PEORIA_ROUNDING_OPTIONS,
  PEORIA_CAP_SCOPE_OPTIONS,
  DEFAULT_PEORIA_CONFIG,
  isPeoriaFormat,
  isNoLiveScoreFormat,
  isPeoriaPublicRevealed,
  getDefaultPeoriaConfigForFormat,
  normalizePeoriaConfig,
  roundScore1dp,
  roundPeoriaValue,
  formatPeoriaNumber,
  drawBalancedHiddenHoles,
  calculatePeoriaHandicap
} from "./stroke-play/peoria.js";
import { strokeHandicapMixin } from "./stroke-play/handicap.js";
import { strokeScoringMixin } from "./stroke-play/scoring.js";
import { strokeCountbackMixin } from "./stroke-play/countback.js";
import { strokePrizeMixin } from "./stroke-play/prize.js";
import { strokeTeamScoringMixin } from "./stroke-play/team-scoring.js";

export {
  TOURNAMENT_FORMATS,
  MAX_SCORE_CAP_OPTIONS,
  COUNTBACK_RULE_OPTIONS,
  COUNTBACK_SHOTGUN_OPTIONS,
  AUTO_SYS36_HDC_SENTINEL,
  NO_DIVISION_ID,
  normalizeNegCutLimitValue,
  getNoDivisionFallback,
  isAutoSys36Hdc,
  isStrokePlayFormat,
  getDefaultDivisions,
  getDefaultPrizeConfig,
  getDefaultTeamDivisions,
  getDefaultTeamCompetitionConfig,
  normalizeSearchKey,
  normalizeTeamCompetitionConfig,
  normalizeTeamDivisionCode,
  resolvePreferLowerHdcOnTie,
  getDefaultGuestConfig,
  normalizeGuestConfig,
  isGuestClubTag,
  isGuestGolfer,
  isGuestAutoExcluded,
  isPlayerEffectivelyExcluded,
  canGolferWinPrize,
  normalizeManualPrizes,
  PEORIA_FORMAT_IDS,
  PEORIA_ROUNDING_OPTIONS,
  PEORIA_CAP_SCOPE_OPTIONS,
  DEFAULT_PEORIA_CONFIG,
  isPeoriaFormat,
  isNoLiveScoreFormat,
  isPeoriaPublicRevealed,
  getDefaultPeoriaConfigForFormat,
  normalizePeoriaConfig,
  roundScore1dp,
  roundPeoriaValue,
  formatPeoriaNumber,
  drawBalancedHiddenHoles,
  calculatePeoriaHandicap
};

export const StrokePlayEngine = {
  ...strokeHandicapMixin,
  ...strokeScoringMixin,
  ...strokeCountbackMixin,
  ...strokePrizeMixin,
  ...strokeTeamScoringMixin
};
