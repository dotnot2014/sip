#!/usr/bin/env node
/**
 * [INPUT]: 离线读取 Cargo 依赖的平台范围、nsh.json 与各端应用图标 PNG。scans src/components/** and src/components/SettingsView.tsx on disk
 * [OUTPUT]: 核对导读分句依赖不受平台限制、跨平台应用图标按平台分离且留白符合 HIG/桌面规范。exits 0 when all Sip design & engineering invariants pass, or exits 1 with exact file:line violations
 * [POS]: Automated CI/pre-release guard script inspired by makecindy/cindy's engineering-guards & check-settings-search
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMPONENTS_DIR = path.join(ROOT, "src", "components");
const SETTINGS_VIEW_PATH = path.join(COMPONENTS_DIR, "SettingsView.tsx");

const errors = [];

function walkTsx(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsx(full));
    } else if (entry.isFile() && /\.(tsx|ts)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function rel(file) {
  return path.relative(ROOT, file);
}

// 1. Settings Search Index coverage: every NAV_ITEMS section must be indexed in SETTINGS_SEARCH_INDEX
{
  const src = fs.readFileSync(SETTINGS_VIEW_PATH, "utf8");
  const navBlock = src.match(/const NAV_ITEMS[\s\S]*?\n\];/)?.[0] ?? "";
  const searchBlock = src.match(/const SETTINGS_SEARCH_INDEX[\s\S]*?\n\];/)?.[0] ?? "";

  const navIds = [...navBlock.matchAll(/id:\s*"([a-z0-9_-]+)"/g)].map((m) => m[1]);
  const indexedSections = new Set(
    [...searchBlock.matchAll(/section:\s*"([a-z0-9_-]+)"/g)].map((m) => m[1]),
  );

  for (const id of navIds) {
    if (!indexedSections.has(id)) {
      errors.push(
        `[settings-search] ${rel(SETTINGS_VIEW_PATH)}: NAV_ITEMS section "${id}" is missing from SETTINGS_SEARCH_INDEX`,
      );
    }
  }
}

// 2. Scan src/components for design & UX regressions
for (const file of walkTsx(COMPONENTS_DIR)) {
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  const r = rel(file);

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;

    // Rule A: No AI cliché Sparkles icons
    const trimmed = line.trim();
    const isComment = trimmed.startsWith("*") || trimmed.startsWith("//") || trimmed.startsWith("{/*");
    if (/\b(?:Sparkles|WandSparkles)\b|✨/.test(line) && !isComment) {
      errors.push(`[no-sparkles] ${r}:${lineNo}: forbidden AI sparkles icon/emoji`);
    }

    // Rule B: No left vertical accent bars (border-l-2 / border-l-4 / borderLeftWidth: 2..6)
    if (/\bborder-l-[2348]\b|borderLeftWidth:\s*[2-9]/.test(line)) {
      errors.push(`[no-left-bar] ${r}:${lineNo}: forbidden left vertical accent bar`);
    }

    // Rule C: No raw browser alert/confirm/prompt
    if (/(?:^|[^.\w])(?:window\.)?(?:alert|confirm|prompt)\s*\(/.test(line) && !line.trim().startsWith("//")) {
      errors.push(`[no-native-dialog] ${r}:${lineNo}: use SipDialog/notify instead of native alert/confirm/prompt`);
    }

    // Rule D: No microscopic text (< 9px)
    if (/\btext-\[[1-8](?:\.\d+)?px\]/.test(line)) {
      errors.push(`[min-font-size] ${r}:${lineNo}: font size below 9px is unreadable texture`);
    }

    // Rule E: No mixing font-mono and tabular-nums in the same class string
    if (/class(?:Name)?="[^"]*\bfont-mono\b[^"]*\btabular-nums\b/.test(line) ||
        /class(?:Name)?="[^"]*\btabular-nums\b[^"]*\bfont-mono\b/.test(line)) {
      errors.push(`[mono-numeral] ${r}:${lineNo}: do not combine font-mono with tabular-nums`);
    }
  });
}

// 3. Rust SipSettings <-> TypeScript SipSettings field drift guard
{
  const rustPath = path.join(ROOT, "ext", "sip-native", "src", "rss_db.rs");
  const tsPath = path.join(ROOT, "src", "types.ts");
  const rustSrc = fs.readFileSync(rustPath, "utf8");
  const tsSrc = fs.readFileSync(tsPath, "utf8");

  const rustBlock = rustSrc.match(/pub struct SipSettings\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const tsBlock = tsSrc.match(/export interface SipSettings\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";

  const snakeToCamel = (s) => s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
  const rustFields = new Set(
    [...rustBlock.matchAll(/^\s*pub\s+([a-z0-9_]+)\s*:/gm)].map((m) => snakeToCamel(m[1])),
  );
  const tsFields = new Set(
    [...tsBlock.matchAll(/^\s*([a-zA-Z0-9_]+)\??\s*:/gm)].map((m) => m[1]),
  );

  for (const field of tsFields) {
    if (!rustFields.has(field)) {
      errors.push(`[settings-drift] ${rel(tsPath)}: SipSettings.${field} is missing in Rust rss_db::SipSettings`);
    }
  }
  for (const field of rustFields) {
    if (!tsFields.has(field)) {
      errors.push(`[settings-drift] ${rel(rustPath)}: SipSettings.${field} is missing in TS src/types.ts SipSettings`);
    }
  }
}

// 4. 在 Mac 上也能发现错放在系统专属配置里的导读依赖。只读清单，不拉取依赖。
{
  const manifest = path.join(ROOT, "ext/sip-native/Cargo.toml");
  const metadata = JSON.parse(execFileSync("cargo", [
    "metadata", "--no-deps", "--offline", "--locked", "--format-version", "1", "--manifest-path", manifest,
  ], { encoding: "utf8" }));
  const native = metadata.packages.find((pkg) => pkg.name === "sip-native");
  for (const name of ["markdown", "unicode-segmentation"]) {
    const shared = native?.dependencies.some((d) =>
      d.name === name && d.kind === null && d.target === null && !d.optional);
    if (!shared) errors.push("[passages] " + rel(manifest) + " 的 " + name + " 须列在三平台共用的 [dependencies] 中");
  }
}

// 5. Cross-platform app icon sizing guard (PM-006)
{
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };
  const inspectRgbaPng = (filePath) => {
    const buf = fs.readFileSync(filePath);
    if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) {
      throw new Error("invalid PNG signature");
    }
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    let interlace = 0;
    const idats = [];
    let offset = 8;
    while (offset + 8 <= buf.length) {
      const len = buf.readUInt32BE(offset);
      const type = buf.toString("ascii", offset + 4, offset + 8);
      const start = offset + 8;
      const end = start + len;
      if (end + 4 > buf.length) throw new Error("truncated PNG chunk");
      if (type === "IHDR") {
        width = buf.readUInt32BE(start);
        height = buf.readUInt32BE(start + 4);
        bitDepth = buf[start + 8];
        colorType = buf[start + 9];
        interlace = buf[start + 12];
      } else if (type === "IDAT") {
        idats.push(buf.subarray(start, end));
      } else if (type === "IEND") {
        break;
      }
      offset = end + 4;
    }
    if (bitDepth !== 8 || colorType !== 6 || interlace !== 0) {
      throw new Error(`expected 8-bit non-interlaced RGBA PNG, got bitDepth=${bitDepth} colorType=${colorType} interlace=${interlace}`);
    }
    const bpp = 4;
    const stride = width * bpp;
    const inflated = zlib.inflateSync(Buffer.concat(idats));
    if (inflated.length < height * (stride + 1)) {
      throw new Error("truncated PNG image data");
    }
    const pixels = Buffer.alloc(height * stride);
    for (let y = 0; y < height; y++) {
      const filter = inflated[y * (stride + 1)];
      const srcOff = y * (stride + 1) + 1;
      const dstOff = y * stride;
      const prevOff = (y - 1) * stride;
      for (let x = 0; x < stride; x++) {
        const raw = inflated[srcOff + x];
        const left = x >= bpp ? pixels[dstOff + x - bpp] : 0;
        const up = y > 0 ? pixels[prevOff + x] : 0;
        const upLeft = y > 0 && x >= bpp ? pixels[prevOff + x - bpp] : 0;
        let val;
        if (filter === 0) val = raw;
        else if (filter === 1) val = (raw + left) & 0xff;
        else if (filter === 2) val = (raw + up) & 0xff;
        else if (filter === 3) val = (raw + ((left + up) >> 1)) & 0xff;
        else if (filter === 4) val = (raw + paeth(left, up, upLeft)) & 0xff;
        else throw new Error(`unsupported PNG filter ${filter}`);
        pixels[dstOff + x] = val;
      }
    }
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
      const row = y * stride;
      for (let x = 0; x < width; x++) {
        if (pixels[row + x * bpp + 3] > 200) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    const cornerAlpha = pixels[3];
    const wRatio = maxX >= minX ? (maxX - minX + 1) / width : 0;
    const hRatio = maxY >= minY ? (maxY - minY + 1) / height : 0;
    return { width, height, cornerAlpha, wRatio, hRatio, minX, minY, maxX, maxY };
  };

  const nshPath = path.join(ROOT, "nsh.json");
  const nsh = JSON.parse(fs.readFileSync(nshPath, "utf8"));
  const icon = nsh.icon;
  if (!icon || typeof icon !== "object" || Array.isArray(icon)) {
    errors.push(`[app-icon] ${rel(nshPath)}: icon must be a per-platform object with macos/windows/linux keys (see PM-006)`);
  } else {
    for (const plat of ["macos", "windows", "linux"]) {
      if (typeof icon[plat] !== "string" || !icon[plat]) {
        errors.push(`[app-icon] ${rel(nshPath)}: missing string path for icon.${plat}`);
      }
    }
    if (typeof icon.macos === "string" && icon.windows === icon.macos) {
      errors.push(`[app-icon] ${rel(nshPath)}: icon.windows must not reuse macOS padded icon (${icon.macos})`);
    }
    if (typeof icon.macos === "string" && icon.linux === icon.macos) {
      errors.push(`[app-icon] ${rel(nshPath)}: icon.linux must not reuse macOS padded icon (${icon.macos})`);
    }
    for (const plat of ["macos", "windows", "linux"]) {
      const iconRel = icon[plat];
      if (typeof iconRel !== "string" || !iconRel) continue;
      const iconAbs = path.join(ROOT, iconRel);
      if (!fs.existsSync(iconAbs)) {
        errors.push(`[app-icon] ${rel(nshPath)}: icon.${plat} file not found: ${iconRel}`);
        continue;
      }
      try {
        const info = inspectRgbaPng(iconAbs);
        if (info.width !== 1024 || info.height !== 1024) {
          errors.push(`[app-icon] ${iconRel} (icon.${plat}): expected 1024x1024 PNG, got ${info.width}x${info.height}`);
          continue;
        }
        const pct = `${(info.wRatio * 100).toFixed(1)}%x${(info.hRatio * 100).toFixed(1)}%`;
        if (plat === "macos") {
          if (info.wRatio < 0.78 || info.wRatio > 0.84 || info.hRatio < 0.78 || info.hRatio > 0.84) {
            errors.push(`[app-icon] ${iconRel} (icon.macos): expected 824/1024 HIG padded bounds (78%-84%), got ${pct}`);
          }
        } else {
          if (info.wRatio < 0.95 || info.hRatio < 0.95) {
            errors.push(`[app-icon] ${iconRel} (icon.${plat}): expected full-bleed bounds (>=95%), got ${pct}`);
          }
          if (info.cornerAlpha !== 0) {
            errors.push(`[app-icon] ${iconRel} (icon.${plat}): expected transparent outer corner (0,0) for squircle silhouette, got alpha=${info.cornerAlpha}`);
          }
        }
      } catch (err) {
        errors.push(`[app-icon] ${iconRel} (icon.${plat}): ${err.message}`);
      }
    }
  }
}

if (errors.length > 0) {
  console.error(`Sip engineering guard failed with ${errors.length} violation(s):`);
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

console.log(`✓ Sip engineering guards passed (${walkTsx(COMPONENTS_DIR).length} component files + SettingsView search index + SipSettings Rust/TS parity + shared passage dependencies + cross-platform app icons verified)`);
