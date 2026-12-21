import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const root = path.resolve(import.meta.dirname);
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const VERSION = pkg.version || '1.0.1';
const distChrome = path.join(root, 'dist/chrome');
const distFirefox = path.join(root, 'dist/firefox');

/**
 * Generates a crisp, valid RGBA PNG icon (indigo rounded-square folder glyph)
 * without requiring native image libraries.
 */
function generateIconPng(size) {
  const width = size;
  const height = size;
  const raw = Buffer.alloc((width * 4 + 1) * height);

  const corner = Math.max(2, Math.floor(size * 0.22));
  const inRoundedRect = (x, y) => {
    const dx = Math.max(corner - x, 0, x - (width - 1 - corner));
    const dy = Math.max(corner - y, 0, y - (height - 1 - corner));
    return dx * dx + dy * dy <= corner * corner;
  };

  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // filter type None
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 4;
      if (!inRoundedRect(x, y)) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      const nx = x / width;
      const ny = y / height;

      // Gradient indigo -> violet background
      const t = (nx + ny) / 2;
      let r = Math.round(99 + (139 - 99) * t);
      let g = Math.round(102 + (92 - 102) * t);
      let b = Math.round(241 + (246 - 241) * t);

      // Folder glyph in white
      const inFolderTab = nx >= 0.22 && nx <= 0.48 && ny >= 0.25 && ny <= 0.35;
      const inFolderBody = nx >= 0.22 && nx <= 0.78 && ny >= 0.33 && ny <= 0.75;
      const inLine1 = nx >= 0.32 && nx <= 0.68 && ny >= 0.46 && ny <= 0.52;
      const inLine2 = nx >= 0.32 && nx <= 0.57 && ny >= 0.58 && ny <= 0.64;

      if ((inFolderTab || inFolderBody) && !inLine1 && !inLine2) {
        r = 255;
        g = 255;
        b = 255;
      }

      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = 255;
    }
  }

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

function baseManifest() {
  return {
    manifest_version: 3,
    name: 'TabVault — Research Workspace & Full-Text Tab Archive',
    short_name: 'TabVault',
    version: VERSION,
    description:
      'Archive browser tab groups with full-text page snapshots & sync via self-hosted SQLite server, GitHub repo, or WebDAV.',
    permissions: ['tabs', 'tabGroups', 'storage', 'scripting', 'contextMenus', 'alarms'],
    host_permissions: ['<all_urls>'],
    action: {
      default_title: 'TabVault',
      default_popup: 'popup.html',
      default_icon: {
        16: 'icons/icon16.png',
        48: 'icons/icon48.png',
        128: 'icons/icon128.png',
      },
    },
    icons: {
      16: 'icons/icon16.png',
      48: 'icons/icon48.png',
      128: 'icons/icon128.png',
    },
    commands: {
      _execute_action: {
        suggested_key: {
          default: 'Alt+Shift+S',
        },
        description: 'Open TabVault quick archive popup',
      },
    },
  };
}

async function buildTarget(outDir, target) {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, 'icons'), { recursive: true });

  await esbuild.build({
    entryPoints: [path.join(root, 'src/background.ts')],
    outdir: outDir,
    bundle: true,
    format: target === 'chrome' ? 'esm' : 'iife',
    platform: 'browser',
    target: ['chrome114', 'firefox121'],
    sourcemap: false,
    minify: false,
  });

  await esbuild.build({
    entryPoints: [path.join(root, 'src/popup.ts')],
    outdir: outDir,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome114', 'firefox121'],
    sourcemap: false,
    minify: false,
  });

  fs.copyFileSync(path.join(root, 'src/popup.html'), path.join(outDir, 'popup.html'));
  fs.copyFileSync(path.join(root, 'src/popup.css'), path.join(outDir, 'popup.css'));

  for (const size of [16, 48, 128]) {
    fs.writeFileSync(path.join(outDir, `icons/icon${size}.png`), generateIconPng(size));
  }

  const manifest = baseManifest();
  if (target === 'chrome') {
    manifest.background = {
      service_worker: 'background.js',
      type: 'module',
    };
  } else {
    // Firefox MV3 compatibility
    manifest.permissions = manifest.permissions.filter((p) => p !== 'tabGroups');
    manifest.background = {
      scripts: ['background.js'],
    };
    manifest.browser_specific_settings = {
      gecko: {
        id: 'tabvault@kene220.github.io',
        strict_min_version: '121.0',
      },
    };
  }

  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

await buildTarget(distChrome, 'chrome');
await buildTarget(distFirefox, 'firefox');
await esbuild.build({
  entryPoints: [path.join(root, 'src/sync.ts')],
  outfile: path.join(root, 'dist/sync.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: ['node22'],
});
console.log('[TabVault] Built Chrome/Edge MV3 -> packages/extension/dist/chrome');
console.log('[TabVault] Built Firefox MV3     -> packages/extension/dist/firefox');
