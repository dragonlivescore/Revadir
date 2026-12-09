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

function createFakePortalBackend({ failRtdbRead = false, failFsRead = false, denyRtdbTournamentsRoot = false } = {}) {
  const rtdbTree = {};
  const fsDocs = new Map();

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

  const makeDocRef = (docPath) => ({
    path: docPath,
    id: docPath.split("/").pop(),
    get: vi.fn(async () => {
      if (failFsRead) throw new Error("FIRESTORE_READ_FAILED");
      const exists = fsDocs.has(docPath);
      return {
        id: docPath.split("/").pop(),
        exists,
        data: () => (exists ? JSON.parse(JSON.stringify(fsDocs.get(docPath))) : undefined)
      };
    }),
    set: vi.fn(async (data) => {
      fsDocs.set(docPath, JSON.parse(JSON.stringify(data)));
    }),
    delete: vi.fn(async () => {
      fsDocs.delete(docPath);
    }),
    collection: (sub) => makeColRef(`${docPath}/${sub}`)
  });

  const makeColRef = (colPath) => ({
    path: colPath,
    doc: (id) => makeDocRef(`${colPath}/${id}`),
    where: () => ({ limit: () => ({ get: async () => ({ size: 0, forEach: () => {} }) }) }),
    get: vi.fn(async () => {
      if (failFsRead) throw new Error("FIRESTORE_READ_FAILED");
      const prefix = `${colPath}/`;
      const matches = [];
      for (const [k, v] of fsDocs.entries()) {
        if (k.startsWith(prefix) && !k.slice(prefix.length).includes("/")) {
          const id = k.slice(prefix.length);
          matches.push({
            id,
            ref: makeDocRef(k),
            data: () => JSON.parse(JSON.stringify(v))
          });
        }
      }
      return {
        size: matches.length,
        forEach: (cb) => matches.forEach(cb)
      };
    })
  });

  const db = {
    collection: (name) => makeColRef(name),
    batch: () => {
      const ops = [];
      return {
        set: (ref, data) => ops.push(() => ref.set(data)),
        update: (ref, data) => ops.push(() => ref.set(data)),
        delete: (ref) => ops.push(() => ref.delete()),
        commit: async () => {
          for (const fn of ops) await fn();
        }
      };
    }
  };

  const rtdb = {
    ref: (path) => makeRtdbRef(path)
  };

  return { rtdbTree, fsDocs, db, rtdb, deepSet, deepGet };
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

  beforeEach(() => {
    memStorage = createMemoryStorage();
    globalThis.localStorage = memStorage;
    globalThis.window = {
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
    globalThis.localStorage = origLocalStorage;
    globalThis.window = origWindow;
    vi.restoreAllMocks();
  });

  it("KHÔNG xóa giải cũ khi createTournamentDocument được truyền mảng rỗng [] từ UI", async () => {
    const backend = createFakePortalBackend();
    DataService.db = backend.db;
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
    backend.fsDocs.set("system_config/tournaments_index", existingIndex);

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
    DataService.db = backend.db;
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
    backend.fsDocs.set("system_config/tournaments_index", existingIndex);

    // Giả lập mở thẳng /giai-a sau khi F5 rồi bấm Lưu cấu hình với state.tournamentsIndex = []
    const updated = await DataService.upsertTournamentIndexEntry("giai-a", { name: "Giải A (Đã sửa)" }, []);
    expect(updated.map((i) => i.slug).sort()).toEqual(["giai-a", "giai-b"]);
    expect(updated.find((i) => i.slug === "giai-a").name).toBe("Giải A (Đã sửa)");
  });

  it("KHÔNG ghi đè tournaments_index khi cả RTDB và Firestore đều đọc lỗi", async () => {
    const backend = createFakePortalBackend({ failRtdbRead: true, failFsRead: true });
    DataService.db = backend.db;
    DataService.rtdb = backend.rtdb;

    // 1. loadTournamentsIndex({ seedIctIfFirstTime: true }) KHÔNG được tự seed ghi đè
    await expect(DataService.loadTournamentsIndex({ seedIctIfFirstTime: true, forceServer: true })).rejects.toThrow();
    expect(backend.deepGet(backend.rtdbTree, "dragon_livescore_tournament/system_config/tournaments_index")).toBeNull();

    // 2. createTournamentDocument phải hủy thao tác để bảo vệ giải cũ
    await expect(
      DataService.createTournamentDocument("giai-x", makeSampleTournament("Giải X"), { name: "Giải X" }, [])
    ).rejects.toThrow(/bảo vệ các giải đấu cũ/i);
  });

  it("Fallback sang Firestore khi RTDB bị rỗng { initialized: true } mà Firestore vẫn còn danh sách giải", async () => {
    const backend = createFakePortalBackend();
    DataService.db = backend.db;
    DataService.rtdb = backend.rtdb;

    backend.deepSet(backend.rtdbTree, "dragon_livescore_tournament/system_config/tournaments_index", {
      initialized: true,
      updatedAt: 1700000001000
    });
    backend.fsDocs.set("system_config/tournaments_index", {
      initialized: true,
      updatedAt: 1700000001000,
      items: [{ slug: "giai-fs-con", name: "Giải Còn Trên Firestore", isPublicOnPortal: false, updatedAt: 1700000001000 }]
    });

    const list = await DataService.loadTournamentsIndex({ seedIctIfFirstTime: true, forceServer: true });
    expect(list.map((i) => i.slug)).toEqual(["giai-fs-con"]);
  });

  it("cloneTournamentDocument tạo giải mới độc lập, giữ nguyên 100% giải gốc và xóa trắng điểm khi copy roster", async () => {
    const backend = createFakePortalBackend();
    DataService.db = backend.db;
    DataService.rtdb = backend.rtdb;

    const source = makeSampleTournament("Giải Gốc 2026", { withScores: true });
    backend.deepSet(backend.rtdbTree, "dragon_livescore_tournament/tournaments/giai-goc", source);
    const initialIndex = {
      initialized: true,
      updatedAt: 1700000001000,
      items: [{ slug: "giai-goc", name: "Giải Gốc 2026", isPublicOnPortal: false, updatedAt: 1700000001000 }]
    };
    backend.deepSet(backend.rtdbTree, "dragon_livescore_tournament/system_config/tournaments_index", initialIndex);
    backend.fsDocs.set("system_config/tournaments_index", initialIndex);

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

  it("recoverMissingTournamentsFromServer khôi phục các giải bị ẩn từ Firestore, cache local và slug nhập tay", async () => {
    const backend = createFakePortalBackend({ denyRtdbTournamentsRoot: true });
    DataService.db = backend.db;
    DataService.rtdb = backend.rtdb;

    // tournaments_index hiện chỉ còn 1 giải mới do bị lỗi ghi đè trước đó
    const brokenIndex = {
      initialized: true,
      updatedAt: 1700000005000,
      items: [{ slug: "giai-moi", name: "Giải Mới", isPublicOnPortal: false, updatedAt: 1700000005000 }]
    };
    backend.deepSet(backend.rtdbTree, "dragon_livescore_tournament/system_config/tournaments_index", brokenIndex);
    backend.fsDocs.set("system_config/tournaments_index", brokenIndex);

    // Giải cũ 1 vẫn còn trên Firestore
    backend.fsDocs.set("tournaments/giai-cu-firestore", makeSampleTournament("Giải Cũ Trên Firestore"));
    // Giải cũ 2 chỉ còn trên RTDB (và trình duyệt từng mở cache)
    backend.deepSet(backend.rtdbTree, "dragon_livescore_tournament/tournaments/giai-cu-cache", makeSampleTournament("Giải Cũ Trong Cache"));
    memStorage.setItem("dragon_ls_cache_giai-cu-cache", JSON.stringify(makeSampleTournament("Giải Cũ Trong Cache")));
    // Giải cũ 3 chỉ còn trên RTDB ở máy khác -> người dùng nhập slug tay
    backend.deepSet(backend.rtdbTree, "dragon_livescore_tournament/tournaments/giai-cu-nhap-tay", makeSampleTournament("Giải Cũ Nhập Tay"));

    const res = await DataService.recoverMissingTournamentsFromServer({ manualSlugs: ["giai-cu-nhap-tay"] });

    expect(res.recovered.map((r) => r.slug).sort()).toEqual([
      "giai-cu-cache",
      "giai-cu-firestore",
      "giai-cu-nhap-tay"
    ]);
    expect(res.indexList.map((i) => i.slug).sort()).toEqual([
      "giai-cu-cache",
      "giai-cu-firestore",
      "giai-cu-nhap-tay",
      "giai-moi"
    ]);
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
