/**
 * Thao tác Quản trị giải đấu: thiết lập thể thức, quản lý Flight/Trận, Excel & sinh mã PIN.
 * Facade module giữ nguyên 100% API của adminActionsMixin,
 * ủy quyền nghiệp vụ cho các module con trong ./admin/*.
 */

import { adminTournamentSetupMixin } from "./admin/tournament-setup.js";
import { adminStrokeRosterMixin } from "./admin/stroke-roster.js";
import { adminMatchRosterMixin } from "./admin/match-roster.js";
import { adminExcelPinsMixin } from "./admin/excel-pins.js";
import { adminScoreEntryActionsMixin } from "./admin/score-entry-actions.js";
import { adminScorecardScanActionsMixin } from "./admin/scorecard-scan-actions.js";
import { adminTeamRosterActionsMixin } from "./admin/team-roster.js";
import { adminBrandingActionsMixin, applyAdminBrandingWrappers } from "./admin/branding-actions.js";
import { dashboardActionsMixin } from "./dashboard-actions.js";
import { backupToolsMixin } from "./backup-tools.js";

export const adminActionsMixin = applyAdminBrandingWrappers({
  ...backupToolsMixin,
  ...dashboardActionsMixin,
  ...adminBrandingActionsMixin,
  ...adminTournamentSetupMixin,
  ...adminStrokeRosterMixin,
  ...adminMatchRosterMixin,
  ...adminExcelPinsMixin,
  ...adminScoreEntryActionsMixin,
  ...adminScorecardScanActionsMixin,
  ...adminTeamRosterActionsMixin
});
