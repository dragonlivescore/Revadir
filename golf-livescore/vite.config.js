import { defineConfig } from "vite";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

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

export default defineConfig({
  publicDir: "public",
  plugins: [swBuildVersionPlugin()],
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
          if (normalized.includes("/node_modules/@firebase/firestore") || normalized.includes("/node_modules/firebase/firestore")) {
            return "firebase-firestore";
          }
          if (normalized.includes("/node_modules/@firebase/database") || normalized.includes("/node_modules/firebase/database")) {
            return "firebase-database";
          }
          if (normalized.includes("/node_modules/@firebase/auth") || normalized.includes("/node_modules/firebase/auth")) {
            return "firebase-auth";
          }
          if (normalized.includes("/node_modules/firebase/") || normalized.includes("/node_modules/@firebase/")) {
            return "firebase-core";
          }
        }
      }
    }
  }
});
