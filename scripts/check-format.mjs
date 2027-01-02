import fs from "node:fs";
import path from "node:path";

const ROOT_DIR = process.cwd();
const SCAN_DIRS = [
  "js",
  "public",
  "scripts",
  "tests",
  ".github",
  "pocketbase/scripts",
  "pocketbase/pb_hooks",
  "pocketbase/pb_migrations"
];
const ROOT_FILES = [
  "package.json",
  "vite.config.js",
  "vitest.config.js",
  "playwright.config.js",
  "eslint.config.mjs",
  "database.rules.json",
  "index.html",
  "style.css"
];

const TEXT_EXTENSIONS = new Set([".js", ".mjs", ".json", ".webmanifest", ".html", ".css", ".yml", ".yaml"]);
const JSON_EXTENSIONS = new Set([".json", ".webmanifest"]);
const NO_BOM_EXTENSIONS = new Set([".js", ".mjs"]);

function collectFiles(dirPath, out = []) {
  if (!fs.existsSync(dirPath)) return out;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (["node_modules", "dist", "coverage", ".git", "playwright-report", "test-results"].includes(entry.name)) {
        continue;
      }
      collectFiles(full, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (TEXT_EXTENSIONS.has(ext)) {
        out.push(full);
      }
    }
  }
  return out;
}

const files = [];
for (const dir of SCAN_DIRS) {
  collectFiles(path.join(ROOT_DIR, dir), files);
}
for (const rf of ROOT_FILES) {
  const full = path.join(ROOT_DIR, rf);
  if (fs.existsSync(full) && fs.statSync(full).isFile()) {
    files.push(full);
  }
}

const errors = [];
const conflictRegex = /^(?:<<<<<<< |=======\r?$|>>>>>>> )/m;

for (const filePath of files) {
  const rel = path.relative(ROOT_DIR, filePath).replace(/\\/g, "/");
  const buf = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase();

  if (buf.includes(0)) {
    errors.push(`${rel}: contains NUL byte (invalid UTF-8 text)`);
    continue;
  }

  if (NO_BOM_EXTENSIONS.has(ext) && buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    errors.push(`${rel}: contains unexpected UTF-8 BOM in JS/MJS file`);
  }

  const text = buf.toString("utf8");
  if (conflictRegex.test(text)) {
    errors.push(`${rel}: contains unresolved git merge conflict markers`);
  }

  if (JSON_EXTENSIONS.has(ext)) {
    try {
      JSON.parse(text);
    } catch (err) {
      errors.push(`${rel}: invalid JSON (${err.message})`);
    }
  }
}

if (errors.length > 0) {
  console.error(`FORMAT / HYGIENE CHECK FAILED (${errors.length} issue(s)):`);
  for (const e of errors) {
    console.error(`  x ${e}`);
  }
  process.exit(1);
}

console.log(`FORMAT / HYGIENE CHECK PASSED (${files.length} files verified).`);
