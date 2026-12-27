import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  cdp,
  lifecycle,
  notifyCore,
  i18nSync,
  PLUGIN_ROOT_DIR,
  resolveNotifyDir,
  updateConfigSetting,
  injectOnce,
} from './shared.mjs';
import { remoteLocaleManifestCache } from './sync-apis.mjs';
import { LATEST_RELEASE_WEB_URL, inspectGitRepoStateAsyncCached, clearUpdateCheckCache } from './updater.mjs';
import {
  detectOfficialHostLocaleViaCdp,
  normalizeDetectedOfficialLocale,
  clearOfficialHostLocaleCache,
  detectNativeContextRingEnabledViaCdp,
} from './cdp-bridge.mjs';

const LAUNCHER_CACHE_TTL_MS = 30000;
let launcherDiagCache = { at: 0, value: null };
let officialI18nAutoDisableHandled = false;
let officialI18nAutoDisabledLocale = '';
let studioGenerationGuard = null;

function getStudioGenerationGuard() {
  if (!studioGenerationGuard && typeof cdp.createBackendGenerationGuard === 'function') {
    studioGenerationGuard = cdp.createBackendGenerationGuard({ rootDir: PLUGIN_ROOT_DIR });
  }
  return studioGenerationGuard;
}

function resetOfficialI18nStartupState() {
  officialI18nAutoDisableHandled = false;
  officialI18nAutoDisabledLocale = '';
  clearOfficialHostLocaleCache();
}

async function getLauncherDiagnosticsCached() {
  const now = Date.now();
  if (launcherDiagCache.value && now - launcherDiagCache.at < LAUNCHER_CACHE_TTL_MS) {
    return launcherDiagCache.value;
  }
  let res = null;
  try {
    res = await lifecycle.ensureDesktopRemoteDebuggingLaunchers({ enabled: true });
  } catch (err) {
    res = { checked: true, configured: false, updated: false, reason: err?.message || 'error' };
  }
  const normalized = {
    checked: Boolean(res?.checked),
    configured: Boolean(res?.configured),
    updated: Boolean(res?.updated),
    updatedCount: Array.isArray(res?.updatedPaths) ? res.updatedPaths.length : 0,
    configuredCount: Array.isArray(res?.configuredPaths) ? res.configuredPaths.length : 0,
    reason: String(res?.reason || ''),
  };
  launcherDiagCache = { at: now, value: normalized };
  return normalized;
}

function detectUsageMonitorInstalled(pluginDirs) {
  const roots = Array.isArray(pluginDirs) && pluginDirs.length > 0
    ? pluginDirs
    : [
        resolve(PLUGIN_ROOT_DIR, '..'),
        join(homedir(), '.gemini', 'config', 'plugins'),
        join(homedir(), '.gemini', 'antigravity', 'plugins'),
      ];
  const seen = new Set();
  for (const rawRoot of roots) {
    if (!rawRoot) continue;
    const root = resolve(String(rawRoot));
    const key = process.platform === 'win32' ? root.toLowerCase() : root;
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      if (!existsSync(root)) continue;
      for (const directName of ['usage-monitor', 'antigravity-usage-monitor']) {
        const directManifest = join(root, directName, 'plugin.json');
        if (existsSync(directManifest)) return true;
      }
      const entries = readdirSync(root, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const manifestPath = join(root, entry.name, 'plugin.json');
        if (!existsSync(manifestPath)) continue;
        try {
          const parsed = cdp.parseJsonText(readFileSync(manifestPath, 'utf8'));
          const name = String(parsed?.name || '').toLowerCase();
          if (name === 'usage-monitor' || name === 'antigravity-usage-monitor' || /usage-monitor/.test(name)) {
            return true;
          }
        } catch {}
      }
    } catch {}
  }
  return false;
}

function getLightweightUpgradeStatus(upgradeState) {
  const hostInfo = lifecycle.resolveDesktopHostExecutable();
  const canRelaunch = Boolean(hostInfo.found || process.platform === 'win32' || process.platform === 'darwin');
  const runningVersion = upgradeState?.runningVersion || cdp.PLUGIN_VERSION;
  const installedVersion = upgradeState?.installedVersion || runningVersion;
  return {
    ok: true,
    version: runningVersion,
    installedVersion,
    upgradeState,
    officialHostLocale: '',
    officialI18nAutoDisabled: false,
    watcher: {
      alive: false,
      pid: null,
    },
    update: {
      isGitRepo: false,
      gitClean: false,
      updateMode: upgradeState?.phase === 'restart_required' ? 'restart_required' : 'updating',
      canAutoUpdate: false,
      releaseUrl: LATEST_RELEASE_WEB_URL,
    },
    cdp: {
      port: null,
      candidatePorts: [],
      pageCount: 0,
      windowCount: 0,
      needsCdpRestart: false,
      canRelaunch,
      pages: [],
    },
  };
}

async function getStudioStatus({
  upgradeState = null,
  configPath = cdp.CONFIG_FILE,
  canCommit = null,
  detectOfficialHostLocaleFn = null,
  detectNativeContextRingEnabledFn = null,
  injectOnceFn = null,
  checkGenerationDriftFn = null,
} = {}) {
  if (upgradeState && (upgradeState.phase === 'restart_required' || upgradeState.phase === 'updating')) {
    return getLightweightUpgradeStatus(upgradeState);
  }
  const ports = cdp.readActivePorts();
  const watcherLock = lifecycle.readWatcherLockInfo(cdp.PID_FILE, cdp.LOCK_FILE);
  const watcherAlive = Boolean(watcherLock && watcherLock.alive);
  const watcherPid = watcherAlive ? watcherLock.pid : null;
  const usageMonitorInstalled = detectUsageMonitorInstalled();

  let activePort = null;
  let pages = [];
  let rawPages = [];
  let windowCount = 0;
  for (const port of ports) {
    try {
      const list = await cdp.listPages(port);
      activePort = port;
      rawPages = list;
      pages = list.map((p) => ({
        id: p.id,
        title: p.title || p.url || 'Antigravity',
      }));
      windowCount = list.filter((p) => cdp.isAntigravityPageTarget(p)).length || pages.length;
      if (pages.length > 0) break;
    } catch {}
  }

  let officialHostLocale = '';
  try {
    const rawDetected =
      typeof detectOfficialHostLocaleFn === 'function'
        ? await detectOfficialHostLocaleFn({ activePort, pages: rawPages })
        : activePort && rawPages.length > 0
        ? await detectOfficialHostLocaleViaCdp({ pages: rawPages })
        : '';
    officialHostLocale = normalizeDetectedOfficialLocale(rawDetected);
  } catch {
    officialHostLocale = '';
  }

  // Read config AFTER CDP awaits so concurrent /api/status or racing POST /api/config never observe stale state.
  let config = cdp.readConfig(configPath);

  const writeLocked =
    Boolean(
      upgradeState &&
        (upgradeState.phase === 'restart_required' ||
          upgradeState.phase === 'updating' ||
          upgradeState.restartRequired === true ||
          upgradeState.updating === true)
    ) ||
    (typeof canCommit === 'function' && !canCommit()) ||
    (typeof checkGenerationDriftFn === 'function'
      ? Boolean(checkGenerationDriftFn())
      : Boolean(getStudioGenerationGuard()?.checkDrift()));

  if (
    !officialI18nAutoDisableHandled &&
    officialHostLocale &&
    config.language !== 'en' &&
    config.hostUiTranslation !== false &&
    !writeLocked &&
    !cdp.isFutureConfigSchema(cdp.readRawConfigObject(configPath))
  ) {
    if (updateConfigSetting('hostUiTranslation', false, configPath)) {
      officialI18nAutoDisableHandled = true;
      officialI18nAutoDisabledLocale = officialHostLocale;
      config = cdp.readConfig(configPath);
      const canRefresh = typeof canCommit !== 'function' || canCommit();
      if (canRefresh) {
        try {
          if (typeof injectOnceFn === 'function') {
            await injectOnceFn({ log: () => {}, canCommit });
          } else if (configPath === cdp.CONFIG_FILE && !watcherAlive) {
            await injectOnce({ log: () => {}, canCommit });
          }
        } catch {}
      }
      // Re-read after async refresh in case a manual POST /api/config raced during injectOnce.
      config = cdp.readConfig(configPath);
    }
  }

  const officialI18nAutoDisabled = Boolean(
    officialI18nAutoDisabledLocale &&
      officialHostLocale &&
      config.language !== 'en' &&
      config.hostUiTranslation === false
  );

  const launcher = !activePort
    ? await getLauncherDiagnosticsCached()
    : { checked: false, configured: true, updated: false, updatedCount: 0, configuredCount: 0, reason: '' };
  const hostInfo = !activePort ? lifecycle.resolveDesktopHostExecutable() : { found: false };
  const canRelaunch = Boolean(hostInfo.found || process.platform === 'win32' || process.platform === 'darwin');

  const remoteManifest = remoteLocaleManifestCache.read();
  const compatInfo = cdp.readI18nCompatData();
  const updateState = await inspectGitRepoStateAsyncCached(PLUGIN_ROOT_DIR);
  const hasPluginManifest = existsSync(join(PLUGIN_ROOT_DIR, 'plugin.json'));
  const updateMode = updateState.isGitRepo
    ? updateState.gitClean
      ? 'git'
      : 'dirty_git'
    : hasPluginManifest
    ? 'archive'
    : 'manual';

  let nativeContextRingEnabled = null;
  if (activePort || typeof detectNativeContextRingEnabledFn === 'function') {
    try {
      const probeRes = typeof detectNativeContextRingEnabledFn === 'function'
        ? await detectNativeContextRingEnabledFn({ ports: activePort ? [activePort] : ports })
        : await detectNativeContextRingEnabledViaCdp({ ports: [activePort] });
      if (typeof probeRes === 'boolean') nativeContextRingEnabled = probeRes;
    } catch {}
  }

  return {
    ok: true,
    version: cdp.PLUGIN_VERSION,
    installedVersion: upgradeState?.installedVersion || cdp.PLUGIN_VERSION,
    ...(upgradeState ? { upgradeState } : {}),
    officialHostLocale,
    officialI18nAutoDisabled,
    nativeContextRingEnabled,
    config,
    defaults: cdp.DEFAULT_CONFIG,
    watcher: {
      alive: watcherAlive,
      pid: watcherAlive ? watcherPid : null,
    },
    integrations: {
      usageMonitorInstalled,
    },
    i18nCompat: {
      version: compatInfo.version,
      updatedAt: compatInfo.updatedAt,
      hasRemote: compatInfo.hasRemote,
      pluginCount: compatInfo.plugins.length,
      selectorCount: compatInfo.selectors.length,
    },
    i18nPack: {
      ...i18nSync.getLocalePackStatus(config.language, cdp.PLUGIN_DATA_DIR || cdp.STATE_DIR, {
        remoteManifest: remoteManifest.value,
      }),
      stale: remoteManifest.stale,
    },
    notify: notifyCore.getNotifyStatusSummary(resolveNotifyDir()),
    update: {
      isGitRepo: updateState.isGitRepo,
      gitClean: updateState.gitClean,
      updateMode,
      canAutoUpdate: updateMode === 'git' || updateMode === 'archive',
      releaseUrl: LATEST_RELEASE_WEB_URL,
    },
    launcher,
    cdp: {
      port: activePort,
      candidatePorts: ports,
      pageCount: pages.length,
      windowCount,
      needsCdpRestart: !activePort,
      canRelaunch,
      pages,
    },
  };
}

async function relaunchDesktopHost({ canLaunch = null } = {}) {
  if (typeof canLaunch === 'function' && !canLaunch()) {
    return { ok: false, error: 'update_in_progress', reason: 'update_in_progress', status: 409 };
  }
  await lifecycle.ensureDesktopRemoteDebuggingLaunchers({ enabled: true }).catch(() => null);
  if (typeof canLaunch === 'function' && !canLaunch()) {
    return { ok: false, error: 'update_in_progress', reason: 'update_in_progress', status: 409 };
  }
  launcherDiagCache = { at: 0, value: null };
  return lifecycle.triggerDesktopHostRelaunch({
    stalePortFiles: cdp.resolvePortCandidates(),
    tempDir: cdp.STATE_DIR,
  });
}

async function applyConfigUpdate(data, { canCommit = null, getGuardError = null, configPath = cdp.CONFIG_FILE } = {}) {
  const preGuard = typeof getGuardError === 'function' ? getGuardError() : null;
  if (preGuard) return preGuard;
  if (typeof canCommit === 'function' && !canCommit()) {
    return { ok: false, error: 'restart_required', reason: 'restart_required', applied: [], rejected: [] };
  }
  const updates = data && typeof data.updates === 'object' && data.updates !== null
    ? data.updates
    : data && typeof data.key === 'string'
    ? { [data.key]: data.value }
    : {};

  const rawExisting = cdp.readRawConfigObject(configPath);
  if (cdp.isFutureConfigSchema(rawExisting)) {
    return {
      ok: false,
      error: 'future_config_schema',
      reason: 'future_config_schema',
      applied: [],
      rejected: Object.keys(updates),
    };
  }

  const applied = [];
  const rejected = [];
  for (const [k, v] of Object.entries(updates)) {
    if (typeof canCommit === 'function' && !canCommit()) {
      return { ok: false, error: 'restart_required', reason: 'restart_required', applied, rejected };
    }
    if (updateConfigSetting(k, v, configPath)) {
      applied.push(k);
    } else {
      rejected.push(k);
    }
  }

  const watcherLock = lifecycle.readWatcherLockInfo(cdp.PID_FILE, cdp.LOCK_FILE);
  const watcherAlive = Boolean(watcherLock && watcherLock.alive);
  if (applied.includes('hostUiTranslation')) {
    officialI18nAutoDisableHandled = true;
    officialI18nAutoDisabledLocale = '';
  }
  if (applied.includes('receivePrerelease')) {
    clearUpdateCheckCache();
  }
  if (applied.length > 0 && !watcherAlive && (typeof canCommit !== 'function' || canCommit())) {
    try {
      await injectOnce({ log: () => {}, canCommit });
    } catch {}
  }

  return {
    ok: rejected.length === 0,
    applied,
    rejected,
    config: cdp.readConfig(configPath),
  };
}

async function resetStudioConfig({ canCommit = null, getGuardError = null, configPath = cdp.CONFIG_FILE } = {}) {
  const preGuard = typeof getGuardError === 'function' ? getGuardError() : null;
  if (preGuard) return preGuard;
  if (typeof canCommit === 'function' && !canCommit()) {
    return { ok: false, error: 'restart_required', reason: 'restart_required' };
  }
  // Reset only the settings document. Scripts, credentials and operation state share this directory.
  const resetRes = cdp.resetConfigFile(configPath);
  if (!resetRes.ok) {
    return { ok: false, error: resetRes.reason || 'future_config_schema', reason: resetRes.reason || 'future_config_schema' };
  }
  clearUpdateCheckCache();
  officialI18nAutoDisableHandled = false;
  officialI18nAutoDisabledLocale = '';
  const watcherLock = lifecycle.readWatcherLockInfo(cdp.PID_FILE, cdp.LOCK_FILE);
  if ((!watcherLock || !watcherLock.alive) && (typeof canCommit !== 'function' || canCommit())) {
    try {
      await injectOnce({ log: () => {}, canCommit });
    } catch {}
  }
  return { ok: true, config: resetRes.config };
}

export {
  detectUsageMonitorInstalled,
  getStudioStatus,
  relaunchDesktopHost,
  applyConfigUpdate,
  resetStudioConfig,
  resetOfficialI18nStartupState,
};
