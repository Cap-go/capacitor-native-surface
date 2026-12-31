import { mkdtempSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const hook = require('../scripts/capacitor-hook.cjs');

const swift = `let package = Package(
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor.git", from: "9.0.0"),
        .package(url: "https://github.com/Cap-go/capacitor-native-surface.git", from: "9.0.3") // native-surface (configured by sync hook)
    ],
    targets: [
        .target(
            name: "X",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor"),
                .product(name: "CapgoNativeSurfaceCore", package: "capacitor-native-surface") // native-surface (configured by sync hook)
            ]
        )
    ]
)`;

describe('configurePackageSwift', () => {
  it('points the package at the installed copy when enabled', () => {
    const out = hook.configurePackageSwift(swift, true, '/app/node_modules/@capgo/capacitor-native-surface');
    expect(out).toContain(
      '        .package(path: "/app/node_modules/@capgo/capacitor-native-surface"), // native-surface (configured by sync hook)',
    );
    expect(out).toContain(
      '                .product(name: "CapgoNativeSurfaceCore", package: "capacitor-native-surface"), // native-surface (configured by sync hook)',
    );
  });

  it('comments the lines out when disabled and restores them when enabled again', () => {
    const off = hook.configurePackageSwift(swift, false, null);
    expect(off).toContain('        // .package(path: "../capacitor-native-surface"), // native-surface');
    expect(off).toContain('                // .product(name: "CapgoNativeSurfaceCore"');
    expect(hook.configurePackageSwift(off, false, null)).toBe(off);
    const on = hook.configurePackageSwift(off, true, '/ns');
    expect(on).toContain('        .package(path: "/ns"), // native-surface');
    expect(on).not.toContain('// .product');
  });

  it('fails loudly when the markers are missing', () => {
    expect(() => hook.configurePackageSwift('let package = Package()', true, '/ns')).toThrow(/native-surface/);
  });
});

describe('isEnabled', () => {
  it('reads plugins.<key>.nativeSurface and rejects non booleans', () => {
    expect(hook.isEnabled({ configKey: 'CameraPreview' }, {})).toBe(false);
    expect(
      hook.isEnabled({ configKey: 'CameraPreview' }, { plugins: { CameraPreview: { nativeSurface: true } } }),
    ).toBe(true);
    expect(hook.isEnabled({ always: true }, {})).toBe(true);
    expect(() => hook.isEnabled({ configKey: 'X' }, { plugins: { X: { nativeSurface: 'yes' } } })).toThrow(/boolean/);
  });
});

describe('configureSettingsGradle', () => {
  it('adds the module once', () => {
    const once = hook.configureSettingsGradle(
      "include ':capacitor-android'\n",
      '/app/android',
      '/app/node_modules/@capgo/capacitor-native-surface',
    );
    expect(once).toContain("include ':capgo-capacitor-native-surface'");
    expect(once).toContain("new File('../node_modules/@capgo/capacitor-native-surface/android')");
    expect(hook.configureSettingsGradle(once, '/app/android', '/elsewhere')).toBe(once);
  });
});

describe('run', () => {
  function makeApp() {
    const app = realpathSync(mkdtempSync(join(tmpdir(), 'ns-hook-')));
    const scope = join(app, 'node_modules', '@capgo');
    mkdirSync(join(scope, 'capacitor-native-surface'), { recursive: true });
    writeFileSync(
      join(scope, 'capacitor-native-surface', 'package.json'),
      '{"name":"@capgo/capacitor-native-surface"}',
    );
    writeFileSync(
      join(scope, 'capacitor-native-surface', 'Package.swift'),
      '.package(url: "https://github.com/ionic-team/capacitor.git", from: "9.0.0")\n.product(name: "Capacitor", package: "capacitor")\n',
    );
    const plugin = join(scope, 'camera-preview');
    mkdirSync(plugin);
    writeFileSync(join(plugin, 'Package.swift'), swift);
    writeFileSync(join(plugin, 'package.json'), '{"name":"@capgo/camera-preview"}');
    mkdirSync(join(app, 'android'));
    writeFileSync(join(app, 'android', 'capacitor.settings.gradle'), "include ':capacitor-android'\n");
    return { app, plugin, scope };
  }

  it('wires iOS and Android when the option is on', () => {
    const { app, plugin, scope } = makeApp();
    const env = {
      CAPACITOR_ROOT_DIR: app,
      CAPACITOR_CONFIG: JSON.stringify({ plugins: { CameraPreview: { nativeSurface: true } } }),
    };
    const options = { pluginRoot: plugin, pluginName: 'CameraPreview', configKey: 'CameraPreview' };
    hook.run({ ...options, phase: 'before' }, { ...env, CAPACITOR_PLATFORM_NAME: 'ios' });
    expect(readFileSync(join(plugin, 'Package.swift'), 'utf8')).toContain(
      '.package(path: "../capacitor-native-surface"),',
    );
    expect(readFileSync(join(scope, 'capacitor-native-surface', 'Package.swift'), 'utf8')).toContain(
      '.package(name: "capacitor-ios", path: "../../../ios/App/CapApp-SPM/symlinks/capacitor-ios")',
    );
    hook.run({ ...options, phase: 'after' }, { ...env, CAPACITOR_PLATFORM_NAME: 'android' });
    expect(readFileSync(join(app, 'android', 'capacitor.settings.gradle'), 'utf8')).toContain(
      "new File('../node_modules/@capgo/capacitor-native-surface/android')",
    );
  });

  it('leaves Native Surface out when the option is off', () => {
    const { app, plugin } = makeApp();
    const env = { CAPACITOR_ROOT_DIR: app, CAPACITOR_CONFIG: '{}' };
    const options = { pluginRoot: plugin, pluginName: 'CameraPreview', configKey: 'CameraPreview' };
    hook.run({ ...options, phase: 'before' }, { ...env, CAPACITOR_PLATFORM_NAME: 'ios' });
    expect(readFileSync(join(plugin, 'Package.swift'), 'utf8')).toContain('// .package(path:');
    hook.run({ ...options, phase: 'after' }, { ...env, CAPACITOR_PLATFORM_NAME: 'android' });
    expect(readFileSync(join(app, 'android', 'capacitor.settings.gradle'), 'utf8')).not.toContain('native-surface');
  });

  it('resolves through a symlinked plugin directory', () => {
    const { app, plugin } = makeApp();
    const link = join(app, 'linked-plugin');
    symlinkSync(plugin, link);
    hook.run(
      { pluginRoot: link, pluginName: 'Lib', always: true, phase: 'before' },
      { CAPACITOR_ROOT_DIR: app, CAPACITOR_PLATFORM_NAME: 'ios' },
    );
    expect(readFileSync(join(plugin, 'Package.swift'), 'utf8')).toContain('capacitor-native-surface"),');
  });
});

describe('configureNativeSurfacePackageSwift', () => {
  const surface = `dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor.git", from: "9.0.0")
    ],
    .product(name: "Capacitor", package: "capacitor"),`;

  it('points Capacitor at the app package, and stays stable on a second sync', () => {
    const once = hook.configureNativeSurfacePackageSwift(surface, '../../ios/App/CapApp-SPM/symlinks/capacitor-ios');
    expect(once).toContain('.package(name: "capacitor-ios", path: "../../ios/App/CapApp-SPM/symlinks/capacitor-ios")');
    expect(once).toContain('.product(name: "Capacitor", package: "capacitor-ios")');
    expect(once).not.toContain('github.com/ionic-team');
    const moved = hook.configureNativeSurfacePackageSwift(once, '../other/capacitor-ios');
    expect(moved).toContain('path: "../other/capacitor-ios"');
    expect(moved).not.toContain('"capacitor-ios-ios"');
  });
});

describe('review fixes', () => {
  it('names products after the directory SwiftPM derives the identity from', () => {
    const out = hook.configurePackageSwift(swift, true, '../../work/Native-Surface');
    expect(out).toContain('.product(name: "CapgoNativeSurfaceCore", package: "native-surface"),');
  });

  it('escapes quotes in the Gradle path', () => {
    const out = hook.configureSettingsGradle('', '/app/android', "/work/Sam's-surface");
    expect(out).toContain("new File('../../work/Sam\\'s-surface/android')");
  });

  it('resolves paths from the CLI symlink when the SPM symlink option is on', () => {
    const app = realpathSync(mkdtempSync(join(tmpdir(), 'ns-hook-')));
    const scope = join(app, 'node_modules', '@capgo');
    mkdirSync(join(scope, 'capacitor-native-surface'), { recursive: true });
    writeFileSync(
      join(scope, 'capacitor-native-surface', 'package.json'),
      '{"name":"@capgo/capacitor-native-surface"}',
    );
    writeFileSync(join(scope, 'capacitor-native-surface', 'Package.swift'), '');
    const plugin = join(scope, 'camera-preview');
    mkdirSync(plugin);
    writeFileSync(join(plugin, 'Package.swift'), swift);
    writeFileSync(join(plugin, 'package.json'), '{"name":"@capgo/camera-preview"}');
    hook.run(
      { pluginRoot: plugin, pluginName: 'Lib', always: true, phase: 'before' },
      {
        CAPACITOR_ROOT_DIR: app,
        CAPACITOR_PLATFORM_NAME: 'ios',
        CAPACITOR_CONFIG: JSON.stringify({
          experimental: { ios: { spm: { packageOptions: { '@capgo/camera-preview': { symlink: true } } } } },
        }),
      },
    );
    expect(readFileSync(join(plugin, 'Package.swift'), 'utf8')).toContain(
      '.package(path: "../../../../../node_modules/@capgo/capacitor-native-surface"),',
    );
  });
});

describe('older installs', () => {
  function makeApp(packages: Record<string, string>) {
    const app = realpathSync(mkdtempSync(join(tmpdir(), 'ns-hook-')));
    for (const [id, version] of Object.entries(packages)) {
      mkdirSync(join(app, 'node_modules', id), { recursive: true });
      writeFileSync(join(app, 'node_modules', id, 'package.json'), JSON.stringify({ name: id, version }));
    }
    const surface = join(app, 'node_modules', '@capgo', 'capacitor-native-surface');
    mkdirSync(surface, { recursive: true });
    writeFileSync(
      join(surface, 'Package.swift'),
      '.package(url: "https://github.com/ionic-team/capacitor.git", from: "9.0.0")\n.product(name: "Capacitor", package: "capacitor")\n',
    );
    if (!packages['@capgo/capacitor-native-surface']) {
      writeFileSync(join(surface, 'package.json'), '{"name":"@capgo/capacitor-native-surface","version":"9.1.1"}');
    }
    const plugin = join(app, 'node_modules', '@capgo', 'camera-preview');
    mkdirSync(plugin);
    writeFileSync(join(plugin, 'Package.swift'), swift);
    writeFileSync(join(plugin, 'package.json'), '{"name":"@capgo/camera-preview"}');
    return { app, plugin, surface };
  }

  const runIos = (app: string, plugin: string) =>
    hook.run(
      { pluginRoot: plugin, pluginName: 'Lib', always: true, phase: 'before' },
      { CAPACITOR_ROOT_DIR: app, CAPACITOR_PLATFORM_NAME: 'ios' },
    );

  it('points Native Surface at the installed @capacitor/ios with a CLI before 9.1.1', () => {
    const { app, plugin, surface } = makeApp({ '@capacitor/cli': '9.0.0', '@capacitor/ios': '9.0.0' });
    runIos(app, plugin);
    expect(readFileSync(join(surface, 'Package.swift'), 'utf8')).toContain(
      '.package(name: "capacitor-ios", path: "../../@capacitor/ios")',
    );
  });

  it('uses the CLI link from 9.1.1 on', () => {
    const { app, plugin, surface } = makeApp({ '@capacitor/cli': '9.2.2-nightly-20261231', '@capacitor/ios': '9.2.1' });
    runIos(app, plugin);
    expect(readFileSync(join(surface, 'Package.swift'), 'utf8')).toContain('CapApp-SPM/symlinks/capacitor-ios"');
  });

  it('rejects an app that installs a Native Surface without ensureRegistered', () => {
    const { app, plugin } = makeApp({ '@capgo/capacitor-native-surface': '9.0.3' });
    writeFileSync(
      join(app, 'package.json'),
      JSON.stringify({ dependencies: { '@capgo/capacitor-native-surface': '9.0.3' } }),
    );
    expect(() => runIos(app, plugin)).toThrow(/9\.0\.3.*9\.1\.0 or later/);
  });

  it('ignores an older Native Surface the app does not declare', () => {
    const { app, plugin } = makeApp({ '@capgo/capacitor-native-surface': '9.0.3' });
    writeFileSync(join(app, 'package.json'), JSON.stringify({ dependencies: { '@capgo/camera-preview': '1.0.0' } }));
    expect(() => runIos(app, plugin)).not.toThrow();
  });

  it('compares versions numerically', () => {
    expect(hook.versionAtLeast('9.1.0', '9.1.0')).toBe(true);
    expect(hook.versionAtLeast('9.10.0', '9.9.0')).toBe(true);
    expect(hook.versionAtLeast('9.0.3', '9.1.0')).toBe(false);
    expect(hook.versionAtLeast('9.1.1-nightly-1', '9.1.1')).toBe(true);
  });
});
