/**
 * インチキ解体業者 / WRECK WORKS
 * Automatic PWA Version & Asset Precache Generator
 *
 * Scans index.html, manifest.webmanifest, assets/, game-art/, and story/
 * to compute a deterministic content hash, write pwa-version.json, and update
 * the precache manifest embedded inside sw.js.
 *
 * Run via: npm run build  (or: npm run pwa:sync)
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");

const APP_ID = "wreck-works";
const CACHE_PREFIX = "wreck-works-pwa-cache-";
const START_MARKER = "// === AUTO-GENERATED PWA CONFIG START ===";
const END_MARKER = "// === AUTO-GENERATED PWA CONFIG END ===";

const IGNORED_NAMES = new Set([".DS_Store", "Thumbs.db"]);
const IGNORED_EXTS = new Set([".map", ".tmp", ".bak"]);

function walkRelativeFiles(dirRel) {
  const dirAbs = path.join(ROOT, dirRel);
  if (!fs.existsSync(dirAbs)) return [];
  const results = [];

  function visit(currentAbs, currentRel) {
    const entries = fs.readdirSync(currentAbs, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".") || IGNORED_NAMES.has(entry.name)) continue;
      const abs = path.join(currentAbs, entry.name);
      const rel = `${currentRel}/${entry.name}`;
      if (entry.isDirectory()) {
        visit(abs, rel);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (IGNORED_EXTS.has(ext)) continue;
        results.push(`./${rel}`);
      }
    }
  }

  visit(dirAbs, dirRel);
  return results;
}

function readPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    return typeof pkg.version === "string" && pkg.version.trim() ? pkg.version.trim() : "1.0.0";
  } catch {
    return "1.0.0";
  }
}

function collectAssets() {
  const coreAssets = ["./", "./index.html", "./manifest.webmanifest"];
  for (const rel of walkRelativeFiles("assets")) {
    coreAssets.push(rel);
  }
  const mediaAssets = [
    ...walkRelativeFiles("game-art"),
    ...walkRelativeFiles("story"),
  ];
  return { coreAssets, mediaAssets };
}

function computeContentHash(pkgVersion, fileList) {
  const hash = crypto.createHash("sha256");
  hash.update(`app:${APP_ID}\n`);
  hash.update(`pkg:${pkgVersion}\n`);

  const uniqueFiles = [...new Set(fileList.filter((p) => p !== "./"))].sort();
  for (const rel of uniqueFiles) {
    const abs = path.join(ROOT, rel.slice(2));
    if (!fs.existsSync(abs)) continue;
    hash.update(`file:${rel}\n`);
    hash.update(fs.readFileSync(abs));
    hash.update("\n");
  }
  return hash.digest("hex").slice(0, 10);
}

function formatSwConfigBlock(version, coreAssets, mediaAssets) {
  const lines = [
    START_MARKER,
    `const APP_ID = ${JSON.stringify(APP_ID)};`,
    `const APP_VERSION = ${JSON.stringify(version)};`,
    `const CACHE_PREFIX = ${JSON.stringify(CACHE_PREFIX)};`,
    `const CORE_ASSETS = ${JSON.stringify(coreAssets, null, 2)};`,
    `const MEDIA_ASSETS = ${JSON.stringify(mediaAssets, null, 2)};`,
    END_MARKER,
  ];
  return lines.join("\n");
}

function main() {
  const pkgVersion = readPackageVersion();
  const { coreAssets, mediaAssets } = collectAssets();
  const contentHash = computeContentHash(pkgVersion, [...coreAssets, ...mediaAssets]);
  const version = `${pkgVersion}-${contentHash}`;

  const totalBytes = [...coreAssets, ...mediaAssets]
    .filter((p) => p !== "./")
    .reduce((sum, rel) => {
      const abs = path.join(ROOT, rel.slice(2));
      return sum + (fs.existsSync(abs) ? fs.statSync(abs).size : 0);
    }, 0);

  const versionJsonPath = path.join(ROOT, "pwa-version.json");
  const versionData = {
    appId: APP_ID,
    version,
    cacheName: `${CACHE_PREFIX}v${version}`,
    coreCount: coreAssets.length,
    mediaCount: mediaAssets.length,
    totalBytes,
    coreAssets,
    mediaAssets,
  };
  fs.writeFileSync(versionJsonPath, JSON.stringify(versionData, null, 2) + "\n", "utf8");

  const swPath = path.join(ROOT, "sw.js");
  if (!fs.existsSync(swPath)) {
    throw new Error("sw.js not found at project root.");
  }
  const swSrc = fs.readFileSync(swPath, "utf8");
  const startIdx = swSrc.indexOf(START_MARKER);
  const endIdx = swSrc.indexOf(END_MARKER);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error("sw.js is missing AUTO-GENERATED PWA CONFIG markers.");
  }
  const block = formatSwConfigBlock(version, coreAssets, mediaAssets);
  const nextSw = swSrc.slice(0, startIdx) + block + swSrc.slice(endIdx + END_MARKER.length);
  fs.writeFileSync(swPath, nextSw, "utf8");

  const mb = (totalBytes / (1024 * 1024)).toFixed(2);
  console.log(
    `[PWA] Synced version ${version} (${coreAssets.length} core + ${mediaAssets.length} media assets, ${mb} MB)`
  );
}

main();
