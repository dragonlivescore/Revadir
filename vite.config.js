import { defineConfig } from "vite";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";

function swBuildVersionPlugin() {
  return {
    name: "dgl-sw-build-version",
    closeBundle() {
      const swPath = path.resolve(process.cwd(), "dist", "sw.js");
      if (!fs.existsSync(swPath)) return;
      const content = fs.readFileSync(swPath, "utf8");
      if (!content.includes("__BUILD_VERSION__")) return;

      const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
      const rand = crypto.randomBytes(3).toString("hex");
      const buildVersion = `${stamp}-${rand}`;
      const updated = content.replace(/__BUILD_VERSION__/g, buildVersion);
      fs.writeFileSync(swPath, updated, "utf8");
      console.log(`[sw-version] dist/sw.js -> dragon-livescore-shell-${buildVersion}`);
    }
  };
}

function bundleAnalyzePlugin() {
  return {
    name: "dgl-bundle-analyze",
    writeBundle(outputOptions, bundle) {
      const outDir = outputOptions?.dir || path.resolve(process.cwd(), "dist");
      const chunks = [];
      let totalJsRaw = 0;
      let totalJsGzip = 0;
      let totalCssRaw = 0;
      let totalCssGzip = 0;

      for (const [fileName, item] of Object.entries(bundle || {})) {
        const content = item.type === "chunk" ? item.code : item.source;
        const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content || ""), "utf8");
        const rawBytes = buf.length;
        const gzipBytes = zlib.gzipSync(buf, { level: 9 }).length;

        if (item.type === "chunk") {
          totalJsRaw += rawBytes;
          totalJsGzip += gzipBytes;
          const rootPrefix = `${process.cwd().replace(/\\/g, "/")}/`;
          const moduleEntries = Object.entries(item.modules || {})
            .map(([modId, modInfo]) => {
              const norm = modId.replace(/\\/g, "/");
              return {
                id: norm.startsWith(rootPrefix) ? norm.slice(rootPrefix.length) : norm,
                renderedLength: Number(modInfo?.renderedLength) || 0
              };
            })
            .sort((a, b) => b.renderedLength - a.renderedLength);
          chunks.push({
            name: item.name,
            fileName,
            isEntry: Boolean(item.isEntry),
            isDynamicEntry: Boolean(item.isDynamicEntry),
            rawBytes,
            gzipBytes,
            moduleCount: moduleEntries.length,
            topModules: moduleEntries.slice(0, 8)
          });
        } else if (fileName.endsWith(".css")) {
          totalCssRaw += rawBytes;
          totalCssGzip += gzipBytes;
        }
      }

      chunks.sort((a, b) => b.rawBytes - a.rawBytes);
      const report = {
        generatedAt: new Date().toISOString(),
        mode: "analyze",
        totals: { totalJsRaw, totalJsGzip, totalCssRaw, totalCssGzip },
        chunks
      };
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, "bundle-report.json"), JSON.stringify(report, null, 2), "utf8");
      console.log(
        `[analyze] dist/bundle-report.json (${chunks.length} JS chunks | total ${(totalJsRaw / 1024).toFixed(1)} KB raw / ${(totalJsGzip / 1024).toFixed(1)} KB gzip)`
      );
    }
  };
}

export default defineConfig(({ mode }) => ({
  publicDir: "public",
  plugins: mode === "analyze" ? [swBuildVersionPlugin(), bundleAnalyzePlugin()] : [swBuildVersionPlugin()],
  server: {
    host: true,
    port: 5173,
    watch: {
      ignored: ["**/node-v*/**", "**/*.zip"]
    }
  },
  preview: {
    host: true,
    port: 4173
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, "/");
          if (
            normalized.includes("/node_modules/@firebase/") ||
            normalized.includes("/node_modules/firebase/") ||
            normalized.includes("/js/services/firebase-adapter.js")
          ) {
            return "firebase";
          }
          if (
            normalized.includes("/node_modules/pocketbase") ||
            normalized.includes("/js/services/pocketbase-adapter.js") ||
            normalized.includes("/js/services/pocketbase-admin-sync.js")
          ) {
            return "pocketbase";
          }
          if (
            normalized.includes("/js/ui/admin") ||
            normalized.includes("/js/services/ops-monitor.js") ||
            normalized.includes("/js/services/preflight-service.js") ||
            normalized.includes("/js/utils/sequential-pin.js")
          ) {
            return "admin-ui";
          }
          if (normalized.includes("/js/services/data/portal-index-admin.js")) {
            return "admin-actions";
          }
          if (
            normalized.includes("/js/services/data-service.js") ||
            normalized.includes("/js/services/data/") ||
            normalized.includes("/js/services/domain/") ||
            normalized.includes("/js/services/engine-telemetry.js") ||
            normalized.includes("/js/services/lifecycle-scheduler.js") ||
            normalized.includes("/js/services/firebase-lazy.js") ||
            normalized.includes("/js/utils/")
          ) {
            return "data-core";
          }
          if (normalized.includes("/js/services/excel")) {
            return "excel";
          }
          if (
            normalized.includes("/js/services/export/") ||
            normalized.includes("/js/services/official-export-service.js")
          ) {
            return "official-export";
          }
          if (
            normalized.includes("/js/app/admin") ||
            normalized.includes("/js/app/backup-tools.js") ||
            normalized.includes("/js/app/dashboard-actions.js") ||
            normalized.includes("/js/app/branding-helpers.js")
          ) {
            return "admin-actions";
          }
          if (
            normalized.includes("/js/ui/caddie") ||
            normalized.includes("/js/app/caddie-actions.js")
          ) {
            return "caddie";
          }
          if (normalized.includes("/js/app/dialog-helpers.js")) {
            return "dialog-helpers";
          }
          if (normalized.includes("/js/app/tv-mode.js")) {
            return "tv-mode";
          }
          if (
            normalized.includes("/js/ui/leaderboard") ||
            normalized.includes("/js/ui/matchplay-templates.js")
          ) {
            return "leaderboard";
          }
          if (
            normalized.includes("/js/engines/") ||
            normalized.includes("/js/config/courses.js") ||
            normalized.includes("/js/services/evaluation-cache.js") ||
            normalized.includes("/js/services/audit-service.js")
          ) {
            return "engines";
          }
          if (
            normalized.includes("/js/main.js") ||
            normalized.includes("/js/app/") ||
            normalized.includes("/js/services/")
          ) {
            return "core-shell";
          }
        }
      }
    }
  }
}));
