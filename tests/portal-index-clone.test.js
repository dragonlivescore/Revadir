import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { DataService, createBlankTournament } from "../js/services/data-service.js";
import { adminSetupMixin } from "../js/ui/admin/setup-view.js";
import { adminTournamentSetupMixin } from "../js/app/admin/tournament-setup.js";

function createMemoryStorage() {
  const store = new Map();
  return {
    get length() {
      return store.size;
    },
    key: (idx) => Array.from(store.keys())[idx] ?? null,
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
}

function createFakePortalBackend({ failRtdbRead = false, failPbRead = false, denyRtdbTournamentsRoot = false } = {}) {
  const rtdbTree = {};
  const pbTournaments = new Map();
  let pbIndexItems = [];

  const deepGet = (obj, path) => {
    const parts = String(path || "").split("/").filter(Boolean);
    let cur = obj;
    for (const p of parts) {
      if (!cur || typeof cur !== "object") return null;
      cur = cur[p];
    }
    return cur === undefined ? null : JSON.parse(JSON.stringify(cur));
  };

  const deepSet = (obj, path, val) => {
    const parts = String(path || "").split("/").filter(Boolean);
    if (parts.length === 0) return;
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      const k = parts[i];
      if (!cur[k] || typeof cur[k] !== "object") cur[k] = {};
      cur = cur[k];
    }
    const leaf = parts[parts.length - 1];
    if (val === null || val === undefined) {
      delete cur[leaf];
    } else {
      cur[leaf] = JSON.parse(JSON.stringify(val));
    }
  };

  const makeRtdbRef = (path) => ({
    path,
    get: vi.fn(async () => {
      if (failRtdbRead) throw new Error("RTDB_READ_FAILED");
      if (denyRtdbTournamentsRoot && path.endsWith("/tournaments")) {
        throw new Error("PERMISSION_DENIED");
      }
      return { val: () => deepGet(rtdbTree, path) };
    }),
    set: vi.fn(async (val) => {
      deepSet(rtdbTree, path, val);
    }),
    update: vi.fn(async (patch) => {
      Object.entries(patch || {}).forEach(([k, v]) => deepSet(rtdbTree, `${path}/${k}`, v));
    }),
    remove: vi.fn(async () => {
      deepSet(rtdbTree, path, null);
    })
  });

  const pbAdapter = {
    fetchPortalIndex: vi.fn(async () => {
      if (failPbRead) throw new Error("POCKETBASE_READ_FAILED");
      const fromMap = Array.from(pbTournaments.entries()).map(([slug, data]) => ({
        slug,
        name: data?.settings?.name || slug,
        subtitle: data?.settings?.subtitle || "Dragon Golf Links",
        formatType: data?.settings?.formatType || "stroke_net",
        courseCombo: data?.settings?.courseCombo || "AB",
        isPublicOnPortal: Boolean(data?.isPublicOnPortal),
        updatedAt: Number(data?.updatedAt) || 1700000001000
      }));
      const bySlug = new Map();
      pbIndexItems.forEach((it) => bySlug.set(it.slug, JSON.parse(JSON.stringify(it))));
      fromMap.forEach((it) => {
        if (!bySlug.has(it.slug)) bySlug.set(it.slug, it);
      });
      const list = Array.from(bySlug.values());
      return {
        ok: true,
        tournaments: list,
        updatedAt: list.reduce((m, it) => Math.max(m, Number(it.updatedAt) || 0), 0)
      };
    }),
    fetchPublicTournament: vi.fn(async (slug) => {
      if (failPbRead) throw new Error("POCKETBASE_READ_FAILED");
      const found = pbTournaments.get(slug);
      if (!found) {
        const err = new Error("Not found");
        err.cause = { status: 404 };
        throw err;
      }
      return { ok: true, serverTime: Date.now(), data: JSON.parse(JSON.stringify(found)) };
    }),
    syncTournamentAdmin: vi.fn(async (body) => {
      const slug = body.slug;
      const existing = pbTournaments.get(slug) || {};
      pbTournaments.set(slug, {
        ...existing,
        pbId: `pb_${slug}`,
        settings: body.settings || existing.settings || {},
        flights: body.flights || existing.flights || [],
        matches: body.matches || existing.matches || [],
        updatedAt: Date.now()
      });
      return { ok: true, pbId: `pb_${slug}` };
    }),
    updateTournamentPortalMeta: vi.fn(async (slug, patch) => {
      const existing = pbTournaments.get(slug) || { settings: { name: slug } };
      pbTournaments.set(slug, {
        ...existing,
        isPublicOnPortal:
          typeof patch?.isPublicOnPortal === "boolean" ? patch.isPublicOnPortal : existing.isPublicOnPortal,
        updatedAt: Date.now()
      });
      return { ok: true };
    })
  };

  const rtdb = {
    ref: (path) => makeRtdbRef(path)
  };

  return {
    rtdbTree,
    pbTournaments,
    setPbIndex: (items) => {
      pbIndexItems = JSON.parse(JSON.stringify(items || []));
    },
    pbAdapter,
    rtdb,
    deepSet,
    deepGet
  };
}

function makeSampleTournament(name, { withScores = false } = {}) {
  const t = createBlankTournament({
    name,
    subtitle: `Dragon Golf Links • ${name}`,
    formatType: "stroke_net",
    courseCombo: "AB",
    activeCourseCombos: ["AB", "BC"],
    adminPin: "112233"
  });
  t.flights = [
    {
      id: "fl_01",
      order: 1,
      day: 1,
      flightNumber: 1,
      flightName: "Flight 01",
      pin: "4455",
      teeTime: "07:00",
      courseCombo: "AB",
      startHole: 1,
      startHoleExplicit: false,
      locked: withScores,
      adminUnlockedOverride: false,
      finishedAt: withScores ? 1700000000000 : null,
      players: [
        { id: "p1", name: "Nguyễn Văn A", vga: "12345", club: "Hải Phòng", hdc: 12, divisionId: "", teamDivision: "", excluded: false }
      ],
      scores: withScores ? { p1: { 1: 4, 2: 5 } } : {},
      updatedAt: 1700000000000
    }
  ];
  return t;
}

describe("Portal Index protection, true Clone & Recovery", () => {
  let memStorage;
  const origLocalStorage = globalThis.localStorage;
  const origWindow = globalThis.window;

  let origLoadPbAdapter;

  beforeEach(() => {
    origLoadPbAdapter = DataService._loadPocketBaseAdapter;
    memStorage = createMemoryStorage();
    globalThis.localStorage = memStorage;
    globalThis.window = {
      APP_CONFIG: {
        defaultEngine: "pocketbase",
        pocketbaseUrl: "https://api.dragonlivescore.com"
      },
      FIREBASE_CONFIG: {
        apiKey: "test-api-key-123456",
        projectId: "test-project",
        databaseURL: "https://test-project.firebaseio.com"
      },
      FIREBASE_TOURNAMENT_PATH: "dragon_livescore_tournament"
    };

    DataService.mode = "firebase";
    DataService.engine = "rtdb";
    DataService.globalEngine = "rtdb";
    DataService.rtdbPath = "dragon_livescore_tournament";
    DataService._firebaseInitialized = true;
    DataService.tournamentSlug = "";
    DataService._currentData = null;
    DataService.authStatus.isSystemAdmin = true;
    DataService.clientContext.adminUnlocked = true;
    DataService._edgeApiSupported = false;
    DataService._syncPinVaultAndClaims = vi.fn(async () => {});
    DataService._ensurePrivateVaultLoaded = vi.fn(async () => {});
  });

  afterEach(() => {
    DataService._loadPocketBaseAdapter = origLoadPbAdapter;
    globalThis.localStorage = origLocalStorage;
    globalThis.window = origWindow;
    vi.restoreAllMocks();
  });

  it("KHÔNG xóa giải cũ khi createTournamentDocument được truyền mảng rỗng [] từ UI", async () => {
    const backend = createFakePortalBackend();
    DataService._loadPocketBaseAdapter = vi.fn(async () => backend.pbAdapter);
    DataService.rtdb = backend.rtdb;

    const existingIndex = {
      initialized: true,
      updatedAt: 1700000001000,
      items: [
        { slug: "giai-cu-1", name: "Giải Cũ 1", isPublicOnPortal: false, updatedAt: 1700000001000 },
        { slug: "giai-cu-2", name: "Giải Cũ 2", isPublicOnPortal: true, updatedAt: 1700000000500 }
      ]
    };
    backend.deepSet(backend.rtdbTree, "dragon_livescore_tournament/system_config/tournaments_index", existingIndex);
    backend.setPbIndex(existingIndex.items);

    const newT = makeSampleTournament("Giải Mới 3");
    // Giả lập bug cũ: UI truyền mảng rỗng [] (hoặc danh sách thiếu giải ẩn)
    const res = await DataService.createTournamentDocument("giai-moi-3", newT, { name: "Giải Mới 3" }, []);

    const slugs = res.indexList.map((i) => i.slug).sort();
    expect(slugs).toEqual(["giai-cu-1", "giai-cu-2", "giai-moi-3"]);

    const rtdbSaved = backend.deepGet(backend.rtdbTree, "dragon_livescore_tournament/system_config/tournaments_index");
    expect(rtdbSaved.items.map((i) => i.slug).sort()).toEqual(["giai-cu-1", "giai-cu-2", "giai-moi-3"]);
  });

  it("KHÔNG xóa giải cũ khi upsertTournamentIndexEntry chạy sau F5 (currentIndexList = [])", async () => {
    const backend = createFakePortalBackend();
    DataService._loadPocketBaseAdapter = vi.fn(async () => backend.pbAdapter);
    DataService.rtdb = backend.rtdb;

    const existingIndex = {
      initialized: true,
      updatedAt: 1700000001000,
      items: [
        { slug: "giai-a", name: "Giải A", isPublicOnPortal: false, updatedAt: 1700000001000 },
        { slug: "giai-b", name: "Giải B", isPublicOnPortal: false, updatedAt: 1700000000900 }
      ]
    };
    backend.deepSet(backend.rtdbTree, "dragon_livescore_tournament/system_config/tournaments_index", existingIndex);
    backend.setPbIndex(existingIndex.items);

    // Giả lập mở thẳng /giai-a sau khi F5 rồi bấm Lưu cấu hình với state.tournamentsIndex = []
    const updated = await DataService.upsertTournamentIndexEntry("giai-a", { name: "Giải A (Đã sửa)" }, []);
    expect(updated.map((i) => i.slug).sort()).toEqual(["giai-a", "giai-b"]);
    expect(updated.find((i) => i.slug === "giai-a").name).toBe("Giải A (Đã sửa)");
  });

  it("KHÔNG ghi đè tournaments_index khi cả PocketBase và RTDB đều đọc lỗi", async () => {
    const backend = createFakePortalBackend({ failRtdbRead: true, failPbRead: true });
    DataService._loadPocketBaseAdapter = vi.fn(async () => backend.pbAdapter);
    DataService.rtdb = backend.rtdb;

    // 1. loadTournamentsIndex({ seedIctIfFirstTime: true }) KHÔNG được tự seed ghi đè
    await expect(DataService.loadTournamentsIndex({ seedIctIfFirstTime: true, forceServer: true })).rejects.toThrow();
    expect(backend.deepGet(backend.rtdbTree, "dragon_livescore_tournament/system_config/tournaments_index")).toBeNull();

    // 2. createTournamentDocument phải hủy thao tác để bảo vệ giải cũ
    await expect(
      DataService.createTournamentDocument("giai-x", makeSampleTournament("Giải X"), { name: "Giải X" }, [])
    ).rejects.toThrow(/bảo vệ các giải đấu cũ/i);
  });

  it("Fallback sang PocketBase khi RTDB bị rỗng { initialized: true } mà PocketBase vẫn còn danh sách giải", async () => {
    const backend = createFakePortalBackend();
    DataService._loadPocketBaseAdapter = vi.fn(async () => backend.pbAdapter);
    DataService.rtdb = backend.rtdb;

    backend.deepSet(backend.rtdbTree, "dragon_livescore_tournament/system_config/tournaments_index", {
      initialized: true,
      updatedAt: 1700000001000
    });
    backend.setPbIndex([
      { slug: "giai-pb-con", name: "Giải Còn Trên PocketBase", isPublicOnPortal: false, updatedAt: 1700000001000 }
    ]);

    const list = await DataService.loadTournamentsIndex({ seedIctIfFirstTime: true, forceServer: true });
    expect(list.map((i) => i.slug)).toEqual(["giai-pb-con"]);
  });

  it("cloneTournamentDocument tạo giải mới độc lập, giữ nguyên 100% giải gốc và xóa trắng điểm khi copy roster", async () => {
    const backend = createFakePortalBackend();
    DataService._loadPocketBaseAdapter = vi.fn(async () => backend.pbAdapter);
    DataService.rtdb = backend.rtdb;

    const source = makeSampleTournament("Giải Gốc 2026", { withScores: true });
    backend.deepSet(backend.rtdbTree, "dragon_livescore_tournament/tournaments/giai-goc", source);
    const initialIndex = {
      initialized: true,
      updatedAt: 1700000001000,
      items: [{ slug: "giai-goc", name: "Giải Gốc 2026", isPublicOnPortal: false, updatedAt: 1700000001000 }]
    };
    backend.deepSet(backend.rtdbTree, "dragon_livescore_tournament/system_config/tournaments_index", initialIndex);
    backend.setPbIndex(initialIndex.items);

    // Clone CÓ giữ danh sách Flight nhưng xóa trắng điểm số
    const cloned = await DataService.cloneTournamentDocument("giai-goc", "giai-ban-sao", {
      name: "Giải Bản Sao 2026",
      includeRoster: true
    });

    expect(cloned.slug).toBe("giai-ban-sao");
    expect(cloned.indexList.map((i) => i.slug).sort()).toEqual(["giai-ban-sao", "giai-goc"]);

    // Giải mới có flight nhưng sạch điểm & đã mở khóa
    expect(cloned.tournament.flights).toHaveLength(1);
    expect(cloned.tournament.flights[0].players[0].name).toBe("Nguyễn Văn A");
    expect(cloned.tournament.flights[0].scores).toEqual({});
    expect(cloned.tournament.flights[0].locked).toBe(false);
    expect(cloned.tournament.flights[0].finishedAt).toBeNull();

    // Giải gốc VẪN CÒN NGUYÊN điểm số cũ trên server
    const sourceAfter = backend.deepGet(backend.rtdbTree, "dragon_livescore_tournament/tournaments/giai-goc");
    expect(sourceAfter.settings.name).toBe("Giải Gốc 2026");
    expect(sourceAfter.flights[0].scores).toEqual({ p1: { 1: 4, 2: 5 } });
    expect(sourceAfter.flights[0].locked).toBe(true);

    // Chặn clone trùng slug giải gốc
    await expect(
      DataService.cloneTournamentDocument("giai-goc", "giai-goc", { name: "Trùng" })
    ).rejects.toThrow(/khác đường dẫn/i);
  });

  it("recoverMissingTournamentsFromServer khôi phục các giải bị ẩn từ PocketBase, cache local và slug nhập tay", async () => {
    const backend = createFakePortalBackend({ denyRtdbTournamentsRoot: true });
    DataService._loadPocketBaseAdapter = vi.fn(async () => backend.pbAdapter);
    DataService.rtdb = backend.rtdb;

    // tournaments_index hiện chỉ còn 1 giải mới do bị lỗi ghi đè trước đó
    const brokenIndex = {
      initialized: true,
      updatedAt: 1700000005000,
      items: [{ slug: "giai-moi", name: "Giải Mới", isPublicOnPortal: false, updatedAt: 1700000005000 }]
    };
    backend.deepSet(backend.rtdbTree, "dragon_livescore_tournament/system_config/tournaments_index", brokenIndex);
    backend.setPbIndex(brokenIndex.items);

    // Giải cũ 1 vẫn còn trên PocketBase (tạo trước thời điểm index bị ghi đè)
    const oldPbTournament = makeSampleTournament("Giải Cũ Trên PocketBase");
    oldPbTournament.updatedAt = 1700000001000;
    backend.pbTournaments.set("giai-cu-pocketbase", oldPbTournament);
    // Giải cũ 2 chỉ còn trên RTDB (và trình duyệt từng mở cache)
    backend.deepSet(backend.rtdbTree, "dragon_livescore_tournament/tournaments/giai-cu-cache", makeSampleTournament("Giải Cũ Trong Cache"));
    memStorage.setItem("dragon_ls_cache_giai-cu-cache", JSON.stringify(makeSampleTournament("Giải Cũ Trong Cache")));
    // Giải cũ 3 chỉ còn trên RTDB ở máy khác -> người dùng nhập slug tay
    backend.deepSet(backend.rtdbTree, "dragon_livescore_tournament/tournaments/giai-cu-nhap-tay", makeSampleTournament("Giải Cũ Nhập Tay"));

    const res = await DataService.recoverMissingTournamentsFromServer({ manualSlugs: ["giai-cu-nhap-tay"] });

    expect(res.recovered.map((r) => r.slug).sort()).toEqual([
      "giai-cu-cache",
      "giai-cu-nhap-tay",
      "giai-cu-pocketbase"
    ]);
    expect(res.indexList.map((i) => i.slug).sort()).toEqual([
      "giai-cu-cache",
      "giai-cu-nhap-tay",
      "giai-cu-pocketbase",
      "giai-moi"
    ]);
  });

  it("Làm mới Dashboard trên PocketBase giữ nguyên giải đã khôi phục còn tồn tại trên PB/RTDB và loại bỏ giải đã xóa thật", async () => {
    const backend = createFakePortalBackend();
    DataService._loadPocketBaseAdapter = vi.fn(async () => backend.pbAdapter);
    DataService.rtdb = backend.rtdb;
    DataService.engine = "pocketbase";
    DataService.globalEngine = "pocketbase";

    // PocketBase portal-index chỉ trả 1 giải công khai; RTDB tournaments_index trống (null)
    backend.setPbIndex([
      { slug: "giai-cong-khai", name: "Giải Công Khai", isPublicOnPortal: true, status: "ARCHIVED", updatedAt: 1700000005000 }
    ]);
    // Giải Peoria ẩn vẫn tồn tại trên PocketBase, giải test vẫn tồn tại trên RTDB, còn giải đã xóa không còn ở đâu
    backend.pbTournaments.set("kgav", makeSampleTournament("KGAV Peoria"));
    backend.deepSet(backend.rtdbTree, "dragon_livescore_tournament/tournaments/giai-test-rtdb", makeSampleTournament("Giải Test RTDB"));

    memStorage.setItem(
      "dragon_ls_tournaments_index_v1",
      JSON.stringify({
        initialized: true,
        items: [
          { slug: "giai-cong-khai", name: "Giải Công Khai", isPublicOnPortal: true, updatedAt: 1700000005000 },
          { slug: "kgav", name: "KGAV Peoria", isPublicOnPortal: false, updatedAt: 1700000004000 },
          { slug: "giai-test-rtdb", name: "Giải Test RTDB", isPublicOnPortal: false, updatedAt: 1700000003000 },
          { slug: "giai-da-xoa", name: "Giải Đã Xóa", isPublicOnPortal: false, updatedAt: 1700000002000 }
        ]
      })
    );

    const refreshed = await DataService.loadTournamentsIndex({ seedIctIfFirstTime: true, forceServer: true });
    expect(refreshed.map((i) => i.slug).sort()).toEqual(["giai-cong-khai", "giai-test-rtdb", "kgav"]);

    // Khi RTDB tournaments_index cũng có dữ liệu khác PB + bản ghi trùng slug có updatedAt cao hơn
    backend.deepSet(backend.rtdbTree, "dragon_livescore_tournament/system_config/tournaments_index", {
      initialized: true,
      updatedAt: 1700000009000,
      items: [
        { slug: "giai-cong-khai", name: "Bản Cũ RTDB", isPublicOnPortal: false, status: "LIVE", updatedAt: 1700000009000 },
        { slug: "giai-chi-co-rtdb-idx", name: "Giải RTDB Index", isPublicOnPortal: true, updatedAt: 1700000006000 }
      ]
    });
    const merged = await DataService.loadTournamentsIndex({ seedIctIfFirstTime: true, forceServer: true });
    expect(merged.map((i) => i.slug).sort()).toEqual([
      "giai-chi-co-rtdb-idx",
      "giai-cong-khai",
      "giai-test-rtdb",
      "kgav"
    ]);
    // PocketBase luôn thắng tuyệt đối cho slug trùng (không bị RTDB updatedAt cao hơn ghi đè)
    const pbWin = merged.find((i) => i.slug === "giai-cong-khai");
    expect(pbWin.status).toBe("ARCHIVED");
    expect(pbWin.name).toBe("Giải Công Khai");

    // Khi Admin thao tác ghi (upsertTournamentIndexEntry) -> _readAuthoritativeTournamentsIndex KHÔNG làm mất kgav & giai-test-rtdb
    const afterUpsert = await DataService.upsertTournamentIndexEntry("giai-cong-khai", { name: "Giải Công Khai v2" });
    expect(afterUpsert.map((i) => i.slug)).toContain("kgav");
    expect(afterUpsert.map((i) => i.slug)).toContain("giai-test-rtdb");

    // Khi lỗi mạng tạm thời (503) lúc kiểm chứng missing -> KHÔNG xóa oan giải trong localStorage
    const origFetchPub = backend.pbAdapter.fetchPublicTournament;
    backend.pbAdapter.fetchPublicTournament = vi.fn(async (s) => {
      if (s === "giai-loi-mang") {
        const err = new Error("Service Unavailable");
        err.status = 503;
        throw err;
      }
      return origFetchPub(s);
    });
    memStorage.setItem(
      "dragon_ls_tournaments_index_v1",
      JSON.stringify({
        initialized: true,
        items: [{ slug: "giai-loi-mang", name: "Giải Lỗi Mạng", isPublicOnPortal: false, updatedAt: 1700000001000 }]
      })
    );
    const afterNetErr = await DataService.loadTournamentsIndex({ seedIctIfFirstTime: true, forceServer: true });
    expect(afterNetErr.map((i) => i.slug)).toContain("giai-loi-mang");
    backend.pbAdapter.fetchPublicTournament = origFetchPub;

    // Khi localStorage bị hỏng JSON -> không crash, vẫn trả về danh sách từ server
    memStorage.setItem("dragon_ls_tournaments_index_v1", "{bad-json");
    const afterCorrupt = await DataService.loadTournamentsIndex({ seedIctIfFirstTime: true, forceServer: true });
    expect(afterCorrupt.map((i) => i.slug)).toContain("giai-cong-khai");

    // Khán giả công khai (!isAdminViewer) KHÔNG được rò rỉ giải ẩn từ localStorage
    DataService.authStatus.isSystemAdmin = false;
    DataService.clientContext.adminUnlocked = false;
    memStorage.setItem(
      "dragon_ls_tournaments_index_v1",
      JSON.stringify({
        initialized: true,
        items: [{ slug: "giai-an-chi-local", name: "Giải Ẩn Chỉ Local", isPublicOnPortal: false, updatedAt: 1700000004000 }]
      })
    );
    const publicList = await DataService.loadTournamentsIndex({ seedIctIfFirstTime: false, forceServer: false });
    expect(publicList.map((i) => i.slug)).not.toContain("giai-an-chi-local");
  });

  it("Nút trong trang Admin Setup mở modal nhân bản sang giải mới thay vì ghi đè giải cũ", async () => {
    const openCloneSpy = vi.fn(async () => {});
    const setFullSpy = vi.spyOn(DataService, "setFullTournament");
    const mockApp = {
      ...adminTournamentSetupMixin,
      state: {
        currentSlug: "giai-hien-tai",
        tournament: makeSampleTournament("Giải Hiện Tại", { withScores: true }),
        setupDraft: {
          name: "Giải Hiện Tại",
          subtitle: "",
          courseCombo: "AB",
          activeCourseCombos: ["AB"],
          formatType: "stroke_net",
          autoLockEnabled: true,
          autoLockDelaySeconds: 60
        }
      },
      openCloneTournamentModal: openCloneSpy,
      showToast: vi.fn()
    };

    await mockApp.createNewTournamentFromWizard();
    expect(openCloneSpy).toHaveBeenCalledTimes(1);
    expect(openCloneSpy.mock.calls[0][0]).toBe("giai-hien-tai");
    expect(setFullSpy).not.toHaveBeenCalled();

    // Kiểm tra nhãn nút viết thường tự nhiên (không còn Title Case ghi đè cũ)
    const setupSource = adminSetupMixin.renderTournamentSetupPanel.toString();
    expect(setupSource).toContain("Nhân bản thành giải mới từ cấu hình này (giữ nguyên giải cũ)");
    expect(setupSource).not.toContain("Khởi Tạo Giải Đấu Mới Tinh Theo Cấu Hình Này");
  });
});
