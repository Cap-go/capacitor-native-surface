'use strict';

/**
 * Capacitor sync hook shared by plugins built on @capgo/capacitor-native-surface.
 *
 * Apps never install or configure Native Surface themselves. A plugin calls this from its own
 * `capacitor:sync:*` and `capacitor:update:*` scripts:
 *
 * - iOS, before sync: points the plugin's Package.swift lines marked
 *   `// native-surface (configured by sync hook)` at the installed Native Surface package, or comments
 *   them out when the feature is off.
 * - Android, after sync: adds the Native Surface Gradle module to the app's generated
 *   `capacitor.settings.gradle`, so the plugin's `findProject(':capgo-capacitor-native-surface')` finds it.
 *
 * At runtime the plugin registers the NativeSurface bridge itself (see `ensureRegistered`), so the app's
 * plugin lists stay untouched.
 */

const fs = require('node:fs');
const path = require('node:path');

const MARKER = '// native-surface (configured by sync hook)';
const GRADLE_PROJECT = ':capgo-capacitor-native-surface';
/** First release with the sync hook and `ensureRegistered`, which plugins built on it call. */
const MIN_NATIVE_SURFACE = '9.1.0';
/** First Capacitor CLI that points SPM packages at `CapApp-SPM/symlinks/capacitor-ios`. */
const CLI_CAPACITOR_LINK = '9.1.1';

function readConfig(env) {
  if (!env.CAPACITOR_CONFIG) return {};
  return JSON.parse(env.CAPACITOR_CONFIG);
}

/** Whether the plugin wants Native Surface compiled in. */
function isEnabled({ always, configKey }, config) {
  if (always) return true;
  const value = config.plugins?.[configKey]?.nativeSurface;
  if (value !== undefined && typeof value !== 'boolean') {
    throw new Error(`plugins.${configKey}.nativeSurface must be a boolean.`);
  }
  return value === true;
}

function toSwiftPath(fromDir, target) {
  return path.relative(fromDir, target).split(path.sep).join('/');
}

/**
 * Directory SwiftPM resolves the plugin's relative paths from. With the CLI's SPM `symlink` option the
 * app reaches the plugin through `CapApp-SPM/symlinks/<Name>`, and SwiftPM does not follow that link.
 */
function swiftBaseDir(pluginRoot, config, env) {
  const id = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'package.json'), 'utf8')).name;
  if (!config.experimental?.ios?.spm?.packageOptions?.[id]?.symlink) return pluginRoot;
  const rootDir = fs.realpathSync(env.CAPACITOR_ROOT_DIR || process.cwd());
  return path.resolve(rootDir, config.ios?.path || 'ios', 'App', 'CapApp-SPM', 'symlinks', capacitorPluginName(id));
}

/** The Capacitor CLI's plugin name for an npm package id (its `fixName`). */
function capacitorPluginName(id) {
  const name = id
    .replace(/\//g, '_')
    .replace(/-/g, '_')
    .replace(/@/g, '')
    .replace(/_\w/g, (m) => m[1].toUpperCase());
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Compares `major.minor.patch` prefixes; prerelease tags are ignored. */
function versionAtLeast(version, minimum) {
  const parse = (v) =>
    String(v)
      .split(/[-+]/)[0]
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0);
  const a = parse(version);
  const b = parse(minimum);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

function readInstalledVersion(id, fromDir) {
  try {
    const file = require.resolve(`${id}/package.json`, { paths: [fromDir] });
    return JSON.parse(fs.readFileSync(file, 'utf8')).version;
  } catch {
    return undefined;
  }
}

/**
 * Capacitor builds the copy of Native Surface the app lists itself, not the plugin's own. An older
 * direct install lacks `ensureRegistered`, so the native build would fail far from the cause.
 */
function assertAppNativeSurface(rootDir) {
  const id = '@capgo/capacitor-native-surface';
  // Capacitor only builds the plugins the app declares, so a copy another package pulled in is not it.
  let app;
  try {
    app = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  } catch {
    return;
  }
  if (!app.dependencies?.[id] && !app.devDependencies?.[id]) return;
  const version = readInstalledVersion(id, rootDir);
  if (version && !versionAtLeast(version, MIN_NATIVE_SURFACE)) {
    throw new Error(
      `Your app installs @capgo/capacitor-native-surface ${version}, but plugins built on it need ${MIN_NATIVE_SURFACE} or later. ` +
        'Update it, or remove it from your app dependencies: the plugins bring their own copy.',
    );
  }
}

/**
 * The Capacitor package path the CLI writes into the app's SPM packages, so Native Surface uses the
 * same one: SPM rejects one identity reached through two different paths. CLI 9.1.1 and later use a
 * `capacitor-ios` link it creates during sync, after this hook runs; earlier CLIs use the installed
 * `@capacitor/ios` directly.
 */
function capacitorPackagePath(rootDir, config) {
  const cli = readInstalledVersion('@capacitor/cli', rootDir);
  if (!cli || versionAtLeast(cli, CLI_CAPACITOR_LINK)) {
    return path.resolve(rootDir, config.ios?.path || 'ios', 'App', 'CapApp-SPM', 'symlinks', 'capacitor-ios');
  }
  const resolved = path.dirname(require.resolve('@capacitor/ios/package.json', { paths: [rootDir] }));
  const real = fs.realpathSync(resolved);
  // Like the CLI, prefer the node_modules entry in the project over the resolved location.
  for (let dir = rootDir; ; dir = path.dirname(dir)) {
    const candidate = path.resolve(dir, 'node_modules', '@capacitor', 'ios');
    try {
      if (fs.realpathSync(candidate) === real) return candidate;
    } catch {
      // not installed at this level
    }
    if (path.dirname(dir) === dir) return resolved;
  }
}

function resolveNativeSurfaceRoot(pluginRoot) {
  const pkg = require.resolve('@capgo/capacitor-native-surface/package.json', { paths: [pluginRoot] });
  return fs.realpathSync(path.dirname(pkg));
}

/** Rewrites the marked Package.swift lines. Returns the new content. */
function configurePackageSwift(content, enabled, nativeSurfaceRoot) {
  let found = false;
  const lines = content.split('\n').map((line) => {
    if (!line.includes(MARKER)) return line;
    found = true;
    const indent = line.match(/^\s*/)[0];
    let body = line.slice(indent.length).replace(/^\/\/\s?/, '');
    body = body.slice(0, body.indexOf(MARKER)).trim().replace(/,$/, '');
    const surfacePath = nativeSurfaceRoot ?? '../capacitor-native-surface';
    if (body.startsWith('.package(')) {
      body = `.package(path: ${JSON.stringify(surfacePath)})`;
    } else {
      // SwiftPM names a path dependency after its last directory, so the products must use that name.
      const identity = path.posix.basename(surfacePath).toLowerCase();
      body = body.replace(/(package:\s*)"[^"]*"/, `$1${JSON.stringify(identity)}`);
    }
    return `${indent}${enabled ? '' : '// '}${body}, ${MARKER}`;
  });
  if (!found) throw new Error(`Package.swift has no "${MARKER}" lines.`);
  return lines.join('\n');
}

/**
 * Points Native Surface's own Package.swift at the app's Capacitor package, the way the Capacitor CLI
 * rewrites the plugins it discovers. Native Surface is a dependency of the plugin, not of the app, so
 * the CLI never rewrites it, and SPM would otherwise fetch a second copy of Capacitor from git.
 */
function configureNativeSurfacePackageSwift(content, capacitorPackagePath) {
  const dependency = `.package(name: "capacitor-ios", path: ${JSON.stringify(capacitorPackagePath)})`;
  return content
    .replace(/\.package\(\s*url:\s*"https:\/\/github\.com\/ionic-team\/capacitor(?:\.git)?\/?"[^)]*\)/g, dependency)
    .replace(/\.package\(\s*name:\s*"capacitor-ios",\s*path:\s*"[^"]*"\s*\)/g, dependency)
    .replace(/(package:\s*)"capacitor"/g, '$1"capacitor-ios"');
}

/** Adds the Native Surface module to capacitor.settings.gradle. Returns the new content. */
function configureSettingsGradle(content, settingsDir, nativeSurfaceRoot) {
  if (content.includes(`'${GRADLE_PROJECT}'`)) return content;
  const relative = path
    .relative(settingsDir, path.join(nativeSurfaceRoot, 'android'))
    .split(path.sep)
    .join('/')
    .replace(/[\\']/g, '\\$&');
  return `${content.replace(/\s*$/, '\n')}
// Added by @capgo/capacitor-native-surface for plugins that render through it
include '${GRADLE_PROJECT}'
project('${GRADLE_PROJECT}').projectDir = new File('${relative}')
`;
}

/**
 * @param {object} options
 * @param {string} options.pluginRoot Root of the calling plugin package.
 * @param {string} options.pluginName Name used in log lines.
 * @param {string} [options.configKey] `plugins.<configKey>.nativeSurface` turns the feature on.
 * @param {boolean} [options.always] Always compile Native Surface in (libraries built on it).
 * @param {'before' | 'after'} options.phase Hook phase.
 */
function run(options, env = process.env) {
  const platform = env.CAPACITOR_PLATFORM_NAME;
  const config = readConfig(env);
  const enabled = isEnabled(options, config);
  const log = (message) => console.log(`[${options.pluginName}] ${message}`);
  if (enabled) assertAppNativeSurface(fs.realpathSync(env.CAPACITOR_ROOT_DIR || process.cwd()));

  if (platform === 'ios' && options.phase === 'before') {
    // Paths are written relative to each Package.swift, like the Capacitor CLI does, so they stay
    // valid on every machine and SPM sees one identity for each package whatever symlinks lead there.
    const pluginRoot = fs.realpathSync(options.pluginRoot);
    const nativeSurfaceRoot = enabled ? resolveNativeSurfaceRoot(options.pluginRoot) : null;
    const file = path.join(pluginRoot, 'Package.swift');
    const current = fs.readFileSync(file, 'utf8');
    const updated = configurePackageSwift(
      current,
      enabled,
      nativeSurfaceRoot && toSwiftPath(swiftBaseDir(pluginRoot, config, env), nativeSurfaceRoot),
    );
    if (updated !== current) fs.writeFileSync(file, updated);
    if (enabled) {
      const rootDir = fs.realpathSync(env.CAPACITOR_ROOT_DIR || process.cwd());
      const capacitorPath = capacitorPackagePath(rootDir, config);
      const surfaceFile = path.join(nativeSurfaceRoot, 'Package.swift');
      const surfaceCurrent = fs.readFileSync(surfaceFile, 'utf8');
      const surfaceUpdated = configureNativeSurfacePackageSwift(
        surfaceCurrent,
        toSwiftPath(nativeSurfaceRoot, capacitorPath),
      );
      if (surfaceUpdated !== surfaceCurrent) fs.writeFileSync(surfaceFile, surfaceUpdated);
    }
    log(`Native Surface ${enabled ? 'included in' : 'left out of'} the iOS build.`);
    return;
  }

  if (platform === 'android' && options.phase === 'after' && enabled) {
    const rootDir = env.CAPACITOR_ROOT_DIR || process.cwd();
    const settingsDir = path.resolve(rootDir, config.android?.path || 'android');
    const file = path.join(settingsDir, 'capacitor.settings.gradle');
    if (!fs.existsSync(file)) return;
    const current = fs.readFileSync(file, 'utf8');
    const updated = configureSettingsGradle(current, settingsDir, resolveNativeSurfaceRoot(options.pluginRoot));
    if (updated !== current) fs.writeFileSync(file, updated);
    log('Native Surface included in the Android build.');
  }
}

/** Entry point for a plugin's hook script: `runCli({ pluginRoot, pluginName, configKey })`. */
function runCli(options) {
  try {
    run({ ...options, phase: process.argv[2] === 'after' ? 'after' : 'before' });
  } catch (error) {
    console.error(`[${options.pluginName}] ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  MARKER,
  run,
  runCli,
  isEnabled,
  versionAtLeast,
  configurePackageSwift,
  configureNativeSurfacePackageSwift,
  configureSettingsGradle,
};
