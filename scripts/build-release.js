const fs = require('fs');
const path = require('path');
const JSZip = require('../sidebar/lib/jszip.min.js');

const ROOT = path.resolve(__dirname, '..');
const MANIFEST_CHROME = path.join(ROOT, 'manifest.json');
const MANIFEST_FIREFOX = path.join(ROOT, 'manifest.firefox.json');
const ASSET_DIRS = ['background', 'content', 'icons', 'options', 'sidebar'];

const DIST_CHROME = path.join(ROOT, 'dist', 'chrome-edge');
const DIST_FIREFOX = path.join(ROOT, 'dist', 'firefox');
const DIST_RELEASE = path.join(ROOT, 'dist', 'release');

function assertExists(targetPath) {
  if (!fs.existsSync(targetPath)) {
    console.error(`Missing required path: ${targetPath}`);
    process.exit(1);
  }
}

function addDirToZip(zip, baseDir, currentDir = baseDir) {
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const fullPath = path.join(currentDir, entry.name);
    const relPath = path.relative(baseDir, fullPath).split(path.sep).join('/');
    if (entry.isDirectory()) {
      addDirToZip(zip, baseDir, fullPath);
    } else if (entry.isFile()) {
      zip.file(relPath, fs.readFileSync(fullPath));
    }
  }
}

async function writeZip(sourceDir, outFile) {
  const zip = new JSZip();
  addDirToZip(zip, sourceDir);
  const buffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 }
  });
  fs.writeFileSync(outFile, buffer);
  console.log(`Created ${path.relative(ROOT, outFile)} (${buffer.length} bytes)`);
}

async function main() {
  assertExists(MANIFEST_CHROME);
  assertExists(MANIFEST_FIREFOX);
  for (const dir of ASSET_DIRS) {
    assertExists(path.join(ROOT, dir));
  }

  const { version } = JSON.parse(fs.readFileSync(MANIFEST_CHROME, 'utf8'));
  if (!version) {
    console.error('Missing version in manifest.json');
    process.exit(1);
  }

  for (const dir of [DIST_CHROME, DIST_FIREFOX, DIST_RELEASE]) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
  }

  for (const dir of ASSET_DIRS) {
    const src = path.join(ROOT, dir);
    fs.cpSync(src, path.join(DIST_CHROME, dir), { recursive: true });
    fs.cpSync(src, path.join(DIST_FIREFOX, dir), { recursive: true });
  }

  fs.copyFileSync(MANIFEST_CHROME, path.join(DIST_CHROME, 'manifest.json'));
  fs.copyFileSync(MANIFEST_FIREFOX, path.join(DIST_FIREFOX, 'manifest.json'));
  console.log(`Prepared unpacked folders: dist/chrome-edge and dist/firefox (v${version})`);

  await writeZip(DIST_CHROME, path.join(DIST_RELEASE, `local-ai-sidebar-chrome-edge-v${version}.zip`));
  await writeZip(DIST_FIREFOX, path.join(DIST_RELEASE, `local-ai-sidebar-firefox-v${version}.zip`));
  await writeZip(DIST_FIREFOX, path.join(DIST_RELEASE, `local-ai-sidebar-firefox-v${version}.xpi`));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});