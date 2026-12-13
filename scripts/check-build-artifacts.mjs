import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT_DIR = process.cwd();
const DIST_DIR = path.join(ROOT_DIR, "dist");

const REQUIRED_DIST_FILES = [
  "index.html",
  "sw.js",
  "_worker.js",
  "manifest.webmanifest",
  "firebase-config.js",
  "logo-dragon.jpg"
];

function walkDir(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkDir(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

const failures = [];

for (const rel of REQUIRED_DIST_FILES) {
  const full = path.join(DIST_DIR, rel);
  if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
    failures.push(`Missing or empty required build artifact: dist/${rel}`);
  }
}

const swPath = path.join(DIST_DIR, "sw.js");
if (fs.existsSync(swPath)) {
  const swContent = fs.readFileSync(swPath, "utf8");
  if (swContent.includes("__BUILD_VERSION__")) {
    failures.push("dist/sw.js still contains unreplaced __BUILD_VERSION__ placeholder");
  }
  if (!swContent.includes("dragon-livescore-shell-")) {
    failures.push("dist/sw.js is missing dragon-livescore-shell- cache version stamp");
  }
}

const indexPath = path.join(DIST_DIR, "index.html");
if (fs.existsSync(indexPath)) {
  const html = fs.readFileSync(indexPath, "utf8");
  const assetRefs = new Set();
  for (const m of html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)=["']([^"']+)["'][^>]*>/gi)) {
    const ref = String(m[1] || "").trim();
    if (ref.startsWith("/assets/") || ref.startsWith("assets/")) {
      assetRefs.add(ref.replace(/^\/+/, ""));
    }
  }
  if (assetRefs.size === 0) {
    failures.push("dist/index.html references no /assets/ script or stylesheet files");
  }
  for (const rel of assetRefs) {
    const full = path.join(DIST_DIR, rel);
    if (!fs.existsSync(full)) {
      failures.push(`Missing built asset referenced in dist/index.html: ${rel}`);
    }
  }
}

const allDistFiles = walkDir(DIST_DIR);
for (const filePath of allDistFiles) {
  if (filePath.endsWith(".map")) {
    failures.push(`Unexpected sourcemap leaked into dist/: ${path.relative(DIST_DIR, filePath)}`);
  }
}

if (failures.length > 0) {
  console.error("BUILD ARTIFACTS CHECK FAILED:");
  for (const msg of failures) {
    console.error(`  x ${msg}`);
  }
  process.exit(1);
}

console.log(`BUILD ARTIFACTS CHECK PASSED (${allDistFiles.length} files in dist/, 0 sourcemaps, sw stamped).`);

const budgetRes = spawnSync(process.execPath, [path.join(ROOT_DIR, "scripts", "check-bundle-budget.mjs")], {
  cwd: ROOT_DIR,
  stdio: "inherit"
});

if (budgetRes.status !== 0) {
  process.exit(budgetRes.status || 1);
}
