import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { DataService } from "../js/services/data-service.js";
import { ExcelService } from "../js/services/excel-service.js";

const dglLibSrc = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_lib.js"), "utf8");
const dglLibModule = { exports: {} };
vm.runInNewContext(dglLibSrc, { module: dglLibModule, exports: dglLibModule.exports });
const dglLib = dglLibModule.exports;

function createFakeRtdb() {
  const store = new Map();
  const makeRef = (refPath) => ({
    path: refPath,
    set: vi.fn(async (val) => {
      store.set(refPath, JSON.parse(JSON.stringify(val)));
    }),
    update: vi.fn(async (patch) => {
      const prev = store.get(refPath) || {};
      const next = { ...prev };
      Object.entries(patch || {}).forEach(([k, v]) => {
        if (v === null) delete next[k];
        else next[k] = v;
      });
      store.set(refPath, next);
    }),
    remove: vi.fn(async () => {
      store.delete(refPath);
    }),
    get: vi.fn(async () => ({
      val: () => (store.has(refPath) ? JSON.parse(JSON.stringify(store.get(refPath))) : null)
    })),
    on: vi.fn(),
    off: vi.fn()
  });
  return {
    store,
    ref: vi.fn((p) => makeRef(p)),
    goOnline: vi.fn(),
    goOffline: vi.fn()
  };
}

describe("Wave 1 Security, Integrity & Import Fixes", () => {
  afterEach(() => {
    DataService.disconnectTournament();
    DataService.rtdb = null;
    vi.restoreAllMocks();
  });

  it("1. PocketBase dgl_lib.sanitizeSlug giữ nguyên dấu gạch dưới `_` khớp Frontend & Worker", () => {
    expect(dglLib.sanitizeSlug("cup_2026")).toBe("cup_2026");
    expect(dglLib.sanitizeSlug("/ICT_TeamCup_2026/")).toBe("ict_teamcup_2026");
  });

  it("2. PocketBase hooks & migration cứng hóa chống ghi đè mirror, thu hồi caddies JWT, chống Filter Oracle & auto-lock bypass", () => {
    const mirrorSrc = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_mirror.pb.js"), "utf8");
    expect(mirrorSrc).toContain("UPDATE tournaments SET mirroredRev = {:rev} WHERE id = {:id} AND mirroredRev < {:rev}");
    expect(mirrorSrc).toContain("UPDATE flights SET mirroredRev = {:rev} WHERE id = {:id} AND mirroredRev < {:rev}");
    expect(mirrorSrc).toContain("UPDATE matches SET mirroredRev = {:rev} WHERE id = {:id} AND mirroredRev < {:rev}");
    expect(mirrorSrc).not.toContain("txApp.save(item.rec)");
    expect(mirrorSrc).toContain("private_matches/${slug}");

    const scoresSrc = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_scores.pb.js"), "utf8");
    expect(scoresSrc).toContain('flight.set("finishedAt", nowMs)');
    expect(scoresSrc).toContain('match.set("finishedAt", nowMs)');
    expect(scoresSrc).toContain("clearedAnyHole");

    const publicSrc = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_public.pb.js"), "utf8");
    expect(publicSrc).toContain('txApp.findRecordsByFilter("caddies", "slug = {:slug}"');
    expect(publicSrc).toContain("txApp.delete(cadRec)");
    expect(publicSrc).toContain('tourn.set("hideLaterDays"');

    const hardenMig = fs.readFileSync(
      path.resolve(process.cwd(), "pocketbase/pb_migrations/1765800000_dgl_harden_rules.js"),
      "utf8"
    );
    expect(hardenMig).toContain("tournament.hideLaterDays != true");
    expect(hardenMig).toContain("tournament.slug = slug");
    expect(hardenMig).toContain("role = @request.auth.role");
  });

  it("3. database.rules.json & Worker: có private_matches admin-only, presence delete chỉ chủ phiên/system admin, finishedAt validate server now", () => {
    const rules = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "database.rules.json"), "utf8"));
    const root = rules.rules.dragon_livescore_tournament;

    expect(root.private_matches.$slug[".read"]).toContain("system_admins");
    expect(root.private_matches.$slug[".read"]).toContain("pin_claims");
    expect(root.private_matches.$slug[".write"]).toContain("role').val() === 'admin'");
    expect(root.presence.$slug.$sessionId[".write"]).toContain("data.child('uid').val() === auth.uid");
    expect(root.tournaments.$slug.flights.$flightId.finishedAt[".write"]).toContain("newData.val() <= now + 15000");
    expect(root.tournaments.$slug.matches.$matchId.finishedAt[".write"]).toContain("newData.val() <= now + 15000");

    const workerSrc = fs.readFileSync(path.resolve(process.cwd(), "public/_worker.js"), "utf8");
    expect(workerSrc).toContain("copy.startingUp = 0;");
  });

  it("4. RTDB tách riêng Day 2/3 Match Play vào `private_matches` khi !showDay2Public và ghép lại cho Admin", async () => {
    const fakeRtdb = createFakeRtdb();
    DataService.rtdb = fakeRtdb;
    DataService.mode = "firebase";
    DataService.engine = "rtdb";
    DataService.tournamentSlug = "ict-privacy-test";
    DataService.clientContext = { view: "admin", tvMode: false, adminUnlocked: true };
    DataService.authStatus = { isSystemAdmin: true, uid: "admin_1" };

    const t = DataService.normalizeTournament({
      schemaVersion: 6,
      storageLayout: "sharded_v2",
      settings: {
        name: "ICT Cup Test",
        formatType: "match_scratch",
        multiDayMatchPlay: true,
        showDay2Public: false,
        adminPin: "9999"
      },
      matches: [
        {
          id: "d1_m01",
          day: 1,
          matchNumber: 1,
          format: "SM",
          teamAPlayers: [{ name: "Day1 A", hdc: 8 }],
          teamBPlayers: [{ name: "Day1 B", hdc: 8 }],
          holes: { "1": "TIGER" }
        },
        {
          id: "d2_m01",
          day: 2,
          matchNumber: 1,
          format: "SM",
          startingUp: 1,
          teamAPlayers: [{ name: "Secret Day2 A", hdc: 10 }],
          teamBPlayers: [{ name: "Secret Day2 B", hdc: 12 }],
          holes: { "19": "LION" }
        }
      ]
    });

    await DataService._writeFullShardedTournamentRemote("ict-privacy-test", t, { requiredEngine: "rtdb" });

    const publicDoc = fakeRtdb.store.get("dragon_livescore_tournament/tournaments/ict-privacy-test");
    const privDoc = fakeRtdb.store.get("dragon_livescore_tournament/private_matches/ict-privacy-test");

    // Public node: Ngày 1 bình thường, Ngày 2 bị ẩn hoàn toàn
    expect(publicDoc.matches.d1_m01.teamAPlayers[0].name).toBe("Day1 A");
    expect(publicDoc.matches.d2_m01.hiddenByPrivacy).toBe(true);
    expect(publicDoc.matches.d2_m01.teamAPlayers).toEqual([]);
    expect(publicDoc.matches.d2_m01.holes).toEqual({});
    expect(publicDoc.matches.d2_m01.startingUp).toBe(0);

    // Private node: chứa đầy đủ Ngày 2 cho Admin
    expect(privDoc.d2_m01.teamAPlayers[0].name).toBe("Secret Day2 A");
    expect(privDoc.d2_m01.holes["19"]).toBe("LION");

    // Admin đọc lại từ engine -> ghép đúng dữ liệu Ngày 2
    const adminRead = await DataService._readEngineSnapshotRaw("rtdb", "ict-privacy-test");
    expect(adminRead.supported).toBe(true);
    const readDay2 = adminRead.data.matches.find((m) => m.id === "d2_m01");
    expect(readDay2.teamAPlayers[0].name).toBe("Secret Day2 A");
    expect(readDay2.holes["19"]).toBe("LION");
  });

  it("5. Import Excel Stroke Play với các dòng Flight xen kẽ KHÔNG bị trùng ID Golfer", () => {
    const headers = ["flight", "ho va ten", "hdc san", "pin"];
    const rows = [
      headers,
      ["Flight 01", "Golfer 1A", 10, "1111"],
      ["Flight 02", "Golfer 2A", 12, "2222"],
      ["Flight 01", "Golfer 1B", 14, "1111"],
      ["Flight 02", "Golfer 2B", 16, "2222"]
    ];
    const parsed = ExcelService._parseStrokeRosterSheet(rows, 0, headers, {
      settings: { formatType: "stroke_net", courseCombo: "AB", activeCourseCombos: ["AB"] }
    });
    expect(parsed.valid).toBe(true);
    const allIds = parsed.flights.flatMap((fl) => fl.players.map((p) => p.id));
    expect(allIds).toHaveLength(4);
    expect(new Set(allIds).size).toBe(4);
    expect(parsed.flights[0].players[1].id).toBe("p2_f1_2");
    expect(parsed.flights[1].players[1].id).toBe("p2_f2_2");
  });
});
