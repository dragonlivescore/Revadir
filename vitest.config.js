import { defineConfig } from "vitest/config";

const isCoverageRun = process.argv.some(
  (arg) => arg === "--coverage" || arg.startsWith("--coverage.")
);

export default defineConfig({
  test: {
    include: ["tests/**/*.test.js"],
    exclude: ["tests/e2e/**", "node_modules/**", "dist/**"],
    env: {
      VITEST_COVERAGE: isCoverageRun ? "1" : ""
    },
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "json-summary"],
      reportsDirectory: "coverage",
      include: ["js/**/*.js"],
      exclude: ["js/ui/admin-templates.js"],
      thresholds: {
        statements: 55,
        branches: 50,
        functions: 55,
        lines: 55
      }
    }
  }
});
