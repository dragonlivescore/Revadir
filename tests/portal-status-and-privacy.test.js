import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { DataService, classifyPortalTournamentStatus } from "../js/services/data-service.js";
import { projectPortalIndexEntry } from "../js/services/data/portal-index.js";
import { navigationMixin } from "../js/app/navigation.js";
import { AdminUI } from "../js/ui/admin-ui.js";

function createClassList() {
  const set = new Set();
  return {
    add: (...cls) => cls.forEach((c) => set.add(c)),
    remove: (...cls) => cls.forEach((c) => set.delete(c)),
    toggle: (c, force) => {
      if (force === undefined) {
        if (set.has(c)) set.delete(c);
        else set.add(c);
      } else if (force) {
        set.add(c);
      } else {
        set.delete(c);
      }
    },
    contains: (c) => set.has(c)
  };
}

describe("Portal status grouping, editable dates, and slug privacy", () => {
  const prevDocument = globalThis.document;

  beforeEach(() => {
    const elements = new Map();
    const mkEl = (id) => {
      const el = {
        id,
        innerHTML: "",
        textContent: "",
        value: "",
        classList: createClassList()
      };
      elements.set(id, el);
      return el;
    };
    [
      "portal-public-list",
      "portal-public-empty",
      "portal-public-load-more-wrap",
      "btn-portal-login",
      "btn-portal-dashboard",
      "btn-portal-logout",
      "admin-setup-wizard-body",
      "acc-badge-setup"
    ].forEach(mkEl);

    globalThis.document = {
      getElementById: (id) => elements.get(id) || null
    };
  });

  afterEach(() => {
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  });

  it("classifyPortalTournamentStatus classifies upcoming, ongoing, and ARCHIVED tournaments accurately", () => {
    const today = "2026-12-13";
    expect(classifyPortalTournamentStatus({ startDate: "2026-12-15", status: "LIVE" }, today)).toBe("upcoming");
    expect(classifyPortalTournamentStatus({ startDate: "2026-12-13", status: "active" }, today)).toBe("ongoing");
    expect(classifyPortalTournamentStatus({ startDate: "2026-12-10", status: "LIVE" }, today)).toBe("ongoing");
    expect(classifyPortalTournamentStatus({ dateRangeText: "20/12/2026 - 21/12/2026", status: "LIVE" }, today)).toBe("upcoming");
    expect(classifyPortalTournamentStatus({ startDate: "2026-12-20", status: "ARCHIVED" }, today)).toBe("ended");
    expect(classifyPortalTournamentStatus({ startDate: "2026-12-01", resultStatus: "archived" }, today)).toBe("ended");
    expect(classifyPortalTournamentStatus({ status: "active" }, today)).toBe("ongoing");
  });

  it("projectPortalIndexEntry prefers freshly computed formatDateRangeVN(startDate, endDate) over stale dateRangeText", () => {
    const projected = projectPortalIndexEntry({
      slug: "tat-nien-ocean-park",
      name: "Tất niên Ocean Park 2026",
      startDate: "2026-12-15",
      endDate: "2026-12-15",
      dateRangeText: "11/12/2026",
      isPublicOnPortal: true,
      status: "LIVE"
    });
    expect(projected.startDate).toBe("2026-12-15");
    expect(projected.dateRangeText).toBe("15/12/2026");
  });

  it("renderPortalPublicTournaments groups by status, hides slugs from public guests, and allows direct open only for System Admin", () => {
    const todayYear = new Date().getFullYear() + 1;
    const pastYear = new Date().getFullYear() - 1;
    const app = {
      state: {
        systemAdminLoggedIn: false,
        portalHasMore: false,
        portalPublicTournaments: [
          {
            slug: "secret-upcoming-slug",
            name: "Giải Sắp Diễn Ra",
            startDate: `${todayYear}-05-15`,
            endDate: `${todayYear}-05-15`,
            formatType: "stroke_net",
            courseCombo: "AB",
            activeCourseCombos: ["AB"],
            isPublicOnPortal: true,
            status: "LIVE",
            updatedAt: 100
          },
          {
            slug: "secret-ongoing-slug",
            name: "Giải Đang Diễn Ra",
            startDate: `${pastYear}-12-01`,
            endDate: `${pastYear}-12-01`,
            formatType: "stroke_sys36",
            courseCombo: "BC",
            activeCourseCombos: ["BC"],
            isPublicOnPortal: true,
            status: "LIVE",
            updatedAt: 200
          },
          {
            slug: "secret-ended-slug",
            name: "Giải Đã Kết Thúc",
            startDate: `${pastYear}-01-10`,
            endDate: `${pastYear}-01-10`,
            formatType: "match_up_cap",
            courseCombo: "CA",
            activeCourseCombos: ["CA"],
            isPublicOnPortal: true,
            status: "ARCHIVED",
            updatedAt: 50
          }
        ]
      },
      renderPortalAuthButtons: navigationMixin.renderPortalAuthButtons,
      renderPortalPublicTournaments: navigationMixin.renderPortalPublicTournaments
    };

    // Chế độ Khách (chưa đăng nhập Admin)
    app.renderPortalPublicTournaments();
    const guestHtml = document.getElementById("portal-public-list").innerHTML;
    expect(guestHtml).toContain('data-portal-status-group="ongoing"');
    expect(guestHtml).toContain('data-portal-status-group="upcoming"');
    expect(guestHtml).toContain('data-portal-status-group="ended"');
    expect(guestHtml).toContain("Đang diễn ra");
    expect(guestHtml).toContain("Sắp diễn ra");
    expect(guestHtml).toContain("Đã kết thúc");

    // Bảo mật: không rò rỉ slug ra DOM khi chưa đăng nhập Admin
    expect(guestHtml).not.toContain("secret-upcoming-slug");
    expect(guestHtml).not.toContain("secret-ongoing-slug");
    expect(guestHtml).not.toContain("secret-ended-slug");
    expect(guestHtml).toContain("App.openPortalPrivateNotice(");
    expect(guestHtml).not.toContain("App.openTournamentSlug(");

    // Chế độ System Admin (đã đăng nhập) -> bấm vào mở trực tiếp tất cả các giải
    app.state.systemAdminLoggedIn = true;
    app.renderPortalPublicTournaments();
    const adminHtml = document.getElementById("portal-public-list").innerHTML;
    expect(adminHtml).toContain("App.openTournamentSlug('secret-ongoing-slug')");
    expect(adminHtml).toContain("App.openTournamentSlug('secret-upcoming-slug')");
    expect(adminHtml).toContain("App.openTournamentSlug('secret-ended-slug')");
    expect(adminHtml).not.toContain("App.openPortalPrivateNotice(");
  });

  it("Admin Setup draft & panel allow editing tournament startDate and endDate", () => {
    const tournament = DataService.normalizeTournament({
      settings: {
        name: "Tất niên Ocean Park 2026",
        subtitle: "Dragon Golf Links • 15/12/2026 • Sân AB",
        startDate: "2026-12-11",
        endDate: "2026-12-11",
        formatType: "stroke_net",
        courseCombo: "AB",
        activeCourseCombos: ["AB"]
      },
      flights: []
    });
    const app = {
      state: {
        tournament,
        setupDraft: null,
        showAdminPins: false
      }
    };

    AdminUI.initSetupDraftFromCurrent(app);
    expect(app.state.setupDraft.startDate).toBe("2026-12-11");
    expect(app.state.setupDraft.endDate).toBe("2026-12-11");

    AdminUI.renderTournamentSetupPanel(app);
    const setupHtml = document.getElementById("admin-setup-wizard-body").innerHTML;
    expect(setupHtml).toContain('id="setup-input-start-date"');
    expect(setupHtml).toContain('id="setup-input-end-date"');
    expect(setupHtml).toContain('value="2026-12-11"');
  });
});
