const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const JSZip = require('../sidebar/lib/jszip.min.js');

const ROOT = path.resolve(__dirname, '..');
const BUILD_SCRIPT = path.join(ROOT, 'scripts', 'build-release.js');
const INSTALL_PS1 = path.join(ROOT, 'scripts', 'install.ps1');
const DIST_RELEASE = path.join(ROOT, 'dist', 'release');

const tempDirs = [];

after(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Release Packager and Windows Installer', () => {
  test('build-release.js produces valid Chrome/Edge and Firefox packages', async () => {
    execFileSync(process.execPath, [BUILD_SCRIPT], { cwd: ROOT, stdio: 'pipe' });

    const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
    const chromeZipPath = path.join(DIST_RELEASE, `local-ai-sidebar-chrome-edge-v${version}.zip`);
    const firefoxZipPath = path.join(DIST_RELEASE, `local-ai-sidebar-firefox-v${version}.zip`);
    const firefoxXpiPath = path.join(DIST_RELEASE, `local-ai-sidebar-firefox-v${version}.xpi`);

    assert.equal(fs.existsSync(chromeZipPath), true, 'Chrome/Edge zip should exist');
    assert.equal(fs.existsSync(firefoxZipPath), true, 'Firefox zip should exist');
    assert.equal(fs.existsSync(firefoxXpiPath), true, 'Firefox xpi should exist');

    const chromeZip = await JSZip.loadAsync(fs.readFileSync(chromeZipPath));
    const chromeManifest = JSON.parse(await chromeZip.file('manifest.json').async('string'));
    assert.equal(chromeManifest.side_panel.default_path, 'sidebar/sidebar.html');
    assert.ok(chromeZip.file('sidebar/sidebar.js'), 'Chrome zip should contain sidebar/sidebar.js');

    const firefoxXpi = await JSZip.loadAsync(fs.readFileSync(firefoxXpiPath));
    const firefoxManifest = JSON.parse(await firefoxXpi.file('manifest.json').async('string'));
    assert.equal(firefoxManifest.browser_specific_settings.gecko.id, 'local-ai-sidebar@sasanz.local');
    assert.ok(firefoxXpi.file('background/service-worker.js'), 'Firefox xpi should contain service-worker.js');
  });

  test('install.ps1 installs Chrome/Edge and Firefox files into target directory with -NoLaunch', {
    skip: process.platform !== 'win32'
  }, () => {
    const tempInstallDir = fs.mkdtempSync(path.join(os.tmpdir(), 'localaisidebar-test-'));
    tempDirs.push(tempInstallDir);

    const result = spawnSync(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', INSTALL_PS1, '-NoLaunch', '-InstallDir', tempInstallDir],
      { cwd: ROOT, encoding: 'utf8' }
    );

    assert.equal(result.status, 0, `install.ps1 failed: ${result.stderr || result.stdout}`);

    const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
    const installedChromeManifest = path.join(tempInstallDir, 'chrome-edge', 'manifest.json');
    const installedFirefoxManifest = path.join(tempInstallDir, 'firefox', 'manifest.json');
    const installedFirefoxXpi = path.join(tempInstallDir, 'firefox', `local-ai-sidebar-firefox-v${version}.xpi`);
    const installedSidebarHtml = path.join(tempInstallDir, 'chrome-edge', 'sidebar', 'sidebar.html');

    assert.equal(fs.existsSync(installedChromeManifest), true, 'Installed Chrome/Edge manifest should exist');
    assert.equal(fs.existsSync(installedFirefoxManifest), true, 'Installed Firefox manifest should exist');
    assert.equal(fs.existsSync(installedFirefoxXpi), true, 'Installed Firefox XPI should exist');
    assert.equal(fs.existsSync(installedSidebarHtml), true, 'Installed sidebar.html should exist');

    const parsedFirefox = JSON.parse(fs.readFileSync(installedFirefoxManifest, 'utf8'));
    assert.equal(parsedFirefox.browser_specific_settings.gecko.id, 'local-ai-sidebar@sasanz.local');
  });

  test('install.ps1 rejects invalid -Browser parameter', {
    skip: process.platform !== 'win32'
  }, () => {
    const result = spawnSync(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', INSTALL_PS1, '-NoLaunch', '-Browser', 'Safari'],
      { cwd: ROOT, encoding: 'utf8' }
    );

    assert.notEqual(result.status, 0, 'Invalid browser parameter should fail validation');
  });
});