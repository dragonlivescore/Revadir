import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Section 4 Tooling, E2E & CI Configuration", () => {
  it("exposes all required package.json verification and build scripts", () => {
    const pkg = JSON.parse(readRepoFile("package.json"));
    const requiredScripts = [
      "dev",
      "build",
      "preview",
      "test",
      "test:watch",
      "test:coverage",
      "test:e2e",
      "lint",
      "format:check",
      "budget:check",
      "artifacts:check",
      "analyze",
      "ci:verify"
    ];
    for (const key of requiredScripts) {
      expect(pkg.scripts?.[key], `Missing script: ${key}`).toBeTruthy();
    }
    expect(pkg.devDependencies).toHaveProperty("@playwright/test");
    expect(pkg.devDependencies).toHaveProperty("@vitest/coverage-v8");
    expect(pkg.devDependencies).toHaveProperty("eslint");
  });

  it("defines k6 load profiles, thresholds, and TV SSE reconnect check", () => {
    const k6Source = readRepoFile("pocketbase/scripts/k6-load-test.js");
    expect(k6Source).toContain("300_40");
    expect(k6Source).toContain("1000_100");
    expect(k6Source).toContain("smoke");
    expect(k6Source).toContain("tv_sse_reconnect");
    expect(k6Source).toContain("dgl_edge_leaderboard_ms");
    expect(k6Source).toContain("p(95)<500");
    expect(k6Source).toContain("dgl_pb_flight_hole_ms");
    expect(k6Source).toContain("p(95)<800");
    expect(k6Source).toContain("http_req_failed");
    expect(k6Source).toContain("rate<0.01");
    expect(k6Source).toContain("dgl_tv_stale_over_60s");
  });

  it("includes CI workflow gates and nightly load test workflow", () => {
    const ciYml = readRepoFile(".github/workflows/ci.yml");
    for (const cmd of [
      "npm run lint",
      "npm run format:check",
      "npm run test:coverage",
      "npm run analyze",
      "npm run artifacts:check",
      "npm run test:e2e"
    ]) {
      expect(ciYml).toContain(cmd);
    }

    const nightlyYml = readRepoFile(".github/workflows/load-test-nightly.yml");
    expect(nightlyYml).toContain("STAGING_EDGE_BASE_URL");
    expect(nightlyYml).toContain("STAGING_PB_BASE_URL");
    expect(nightlyYml).toContain("STAGING_CADDIE_PINS");
    expect(nightlyYml).toContain("sha256sum");
    expect(nightlyYml).toContain("pocketbase/scripts/k6-load-test.js");
    expect(nightlyYml).toContain("300_40");
    expect(nightlyYml).toContain("1000_100");
  });

  it("covers all 10 mandatory E2E flows in tests/e2e/smoke.spec.js", () => {
    const pwConfig = readRepoFile("playwright.config.js");
    expect(pwConfig).toContain("tests/e2e");
    expect(pwConfig).toContain("127.0.0.1:4173");

    const e2eSource = readRepoFile("tests/e2e/smoke.spec.js");
    for (let i = 1; i <= 10; i++) {
      expect(e2eSource).toMatch(new RegExp(`test\\("${i}\\.`));
    }
    expect(e2eSource).toContain("/api/portal-index");
    expect(e2eSource).toContain("/api/leaderboard");
    expect(e2eSource).toContain("/api/dgl/flight-hole");
    expect(e2eSource).toContain("/api/realtime");
    expect(e2eSource).toContain("SKIP_WAITING");
  });
});
