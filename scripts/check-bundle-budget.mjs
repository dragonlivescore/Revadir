import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const DIST_DIR = path.resolve(process.cwd(), "dist");
const INDEX_HTML = path.join(DIST_DIR, "index.html");
const ASSETS_DIR = path.join(DIST_DIR, "assets");

const BUDGET_INITIAL_JS_GZIP_BYTES = 200 * 1024;
const BUDGET_INITIAL_CSS_GZIP_BYTES = 30 * 1024;
const BUDGET_MAIN_CHUNK_RAW_BYTES = 500 * 1024;

const FORBIDDEN_INITIAL_PREFIXES = [
  "firebase-",
  "pocketbase-",
  "admin-",
  "caddie-",
  "tv-mode-",
  "excel-",
  "official-export-"
];

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(2)} KB`;
}

function measureFile(relHref) {
  const cleanRel = String(relHref || "").replace(/^\/+/, "");
  const fullPath = path.join(DIST_DIR, cleanRel);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Missing built asset referenced in dist/index.html: ${relHref}`);
  }
  const buf = fs.readFileSync(fullPath);
  const gz = zlib.gzipSync(buf, { level: 9 });
  return {
    href: relHref,
    name: path.basename(cleanRel),
    rawBytes: buf.length,
    gzipBytes: gz.length
  };
}

if (!fs.existsSync(INDEX_HTML)) {
  console.error(`ERROR: ${INDEX_HTML} does not exist. Run "npm run build" first.`);
  process.exit(1);
}

const html = fs.readFileSync(INDEX_HTML, "utf8");

const scriptSrcs = [];
for (const m of html.matchAll(/<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)) {
  scriptSrcs.push(m[1]);
}

const preloadHrefs = [];
for (const m of html.matchAll(/<link\b[^>]*\brel=["']modulepreload["'][^>]*\bhref=["']([^"']+)["'][^>]*>/gi)) {
  preloadHrefs.push(m[1]);
}

const cssHrefs = [];
for (const m of html.matchAll(/<link\b[^>]*\brel=["']stylesheet["'][^>]*\bhref=["']([^"']+)["'][^>]*>/gi)) {
  if (m[1].startsWith("/") || m[1].startsWith("assets/")) {
    cssHrefs.push(m[1]);
  }
}

const initialJsFiles = Array.from(new Set([...scriptSrcs, ...preloadHrefs])).map(measureFile);
const initialCssFiles = Array.from(new Set(cssHrefs)).map(measureFile);

const maxInitialChunkRawBytes = Math.max(0, ...initialJsFiles.map((f) => f.rawBytes));
const totalInitialJsGzip = initialJsFiles.reduce((sum, f) => sum + f.gzipBytes, 0);
const totalInitialCssGzip = initialCssFiles.reduce((sum, f) => sum + f.gzipBytes, 0);

const allAssetFiles = fs.existsSync(ASSETS_DIR)
  ? fs
      .readdirSync(ASSETS_DIR)
      .filter((f) => f.endsWith(".js") || f.endsWith(".css"))
      .sort()
      .map((f) => measureFile(`/assets/${f}`))
  : [];

console.log("=== Initial Entry & Modulepreload JS ===");
for (const f of initialJsFiles) {
  console.log(`  - ${f.name.padEnd(40)} raw: ${formatKb(f.rawBytes).padStart(10)} | gzip: ${formatKb(f.gzipBytes).padStart(10)}`);
}
console.log(`  => Total Initial JS Gzip: ${formatKb(totalInitialJsGzip)} (budget < ${formatKb(BUDGET_INITIAL_JS_GZIP_BYTES)})`);
console.log(`  => Max Initial JS Chunk : ${formatKb(maxInitialChunkRawBytes)} (budget < ${formatKb(BUDGET_MAIN_CHUNK_RAW_BYTES)})`);

console.log("\n=== Initial CSS ===");
for (const f of initialCssFiles) {
  console.log(`  - ${f.name.padEnd(40)} raw: ${formatKb(f.rawBytes).padStart(10)} | gzip: ${formatKb(f.gzipBytes).padStart(10)}`);
}
console.log(`  => Total Initial CSS Gzip: ${formatKb(totalInitialCssGzip)} (budget < ${formatKb(BUDGET_INITIAL_CSS_GZIP_BYTES)})`);

const initialNamesSet = new Set(initialJsFiles.map((f) => f.name));
const lazyAssets = allAssetFiles.filter((f) => f.name.endsWith(".js") && !initialNamesSet.has(f.name));
console.log("\n=== Lazy JS Chunks (NOT preloaded on initial load) ===");
for (const f of lazyAssets) {
  console.log(`  - ${f.name.padEnd(40)} raw: ${formatKb(f.rawBytes).padStart(10)} | gzip: ${formatKb(f.gzipBytes).padStart(10)}`);
}

const failures = [];
if (initialJsFiles.length === 0) {
  failures.push("No initial JS entry found in dist/index.html");
}
if (totalInitialJsGzip >= BUDGET_INITIAL_JS_GZIP_BYTES) {
  failures.push(
    `Initial JS gzip (${formatKb(totalInitialJsGzip)}) exceeds budget (${formatKb(BUDGET_INITIAL_JS_GZIP_BYTES)})`
  );
}
if (totalInitialCssGzip >= BUDGET_INITIAL_CSS_GZIP_BYTES) {
  failures.push(
    `Initial CSS gzip (${formatKb(totalInitialCssGzip)}) exceeds budget (${formatKb(BUDGET_INITIAL_CSS_GZIP_BYTES)})`
  );
}
if (maxInitialChunkRawBytes >= BUDGET_MAIN_CHUNK_RAW_BYTES) {
  failures.push(
    `Max initial JS chunk minified (${formatKb(maxInitialChunkRawBytes)}) exceeds budget (${formatKb(BUDGET_MAIN_CHUNK_RAW_BYTES)})`
  );
}

for (const f of initialJsFiles) {
  for (const prefix of FORBIDDEN_INITIAL_PREFIXES) {
    if (f.name.startsWith(prefix)) {
      failures.push(`Lazy chunk "${f.name}" leaked into initial script/modulepreload tags of dist/index.html`);
    }
  }
}

if (failures.length > 0) {
  console.error("\nBUNDLE BUDGET CHECK FAILED:");
  for (const msg of failures) {
    console.error(`  x ${msg}`);
  }
  process.exit(1);
}

console.log("\nBUNDLE BUDGET CHECK PASSED.");
