import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, shell } from 'electron';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DesktopCredentialStore, type CredentialBackend } from './credential-store.ts';
import { PINNED_UNYT_RELEASE, UnytDependencyManager } from './dependency-manager.ts';
import { buildPrivacyDiagnosticReport } from './diagnostics.ts';
import { acquireInstanceLock, type InstanceLockHandle } from './instance-lock.ts';
import { DesktopLifecycleManager, type DesktopLifecycleSnapshot } from './lifecycle-manager.ts';
import {
  clearMediaCache,
  ensureDesktopDirs,
  inspectStorageUsage,
  parseDesktopCliArgs,
  resolveDesktopPaths,
  type DesktopPaths,
} from './paths.ts';
import {
  resolveAppBundles,
  resolveHolochainRuntime,
  type ResolvedAppBundles,
} from './runtime-resolver.ts';
import { startStaticUiServer, type StaticUiServer } from './static-server.ts';

const MAX_INVITE_FILE_BYTES = 256 * 1024;

function isPackagedResourcesLayout(): string | undefined {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'holohomes') : '',
    path.resolve(__dirname, '..', 'resources'),
  ].filter(Boolean);
  return candidates.find(dir => existsSync(path.join(dir, 'app-meta.json')));
}

function createElectronCredentialBackend(): CredentialBackend {
  return {
    isEncryptionAvailable: () => {
      try {
        return safeStorage.isEncryptionAvailable();
      } catch {
        return false;
      }
    },
    getBackendName: () => {
      try {
        if (process.platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function') {
          return safeStorage.getSelectedStorageBackend();
        }
        if (process.platform === 'darwin') return 'keychain';
        if (process.platform === 'win32') return 'dpapi';
        return 'unknown';
      } catch {
        return 'unknown';
      }
    },
    encryptString: plainText => safeStorage.encryptString(plainText),
    decryptString: encrypted => safeStorage.decryptString(encrypted),
  };
}

function resolveWindowIcon(packagedResourcesDir?: string): string | undefined {
  const candidates = packagedResourcesDir
    ? [
        path.join(packagedResourcesDir, 'icons', 'homesdemo-256.png'),
        path.join(packagedResourcesDir, 'icons', 'icon.svg'),
      ]
    : [
        path.resolve(__dirname, '..', 'assets', 'icon-256.png'),
        path.resolve(__dirname, '..', 'assets', 'icon.svg'),
      ];
  return candidates.find(p => existsSync(p));
}

function safeDisplayError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// Parse CLI args before configuring Chromium userData so isolated profiles get independent locks.
const cliArgs = parseDesktopCliArgs(process.argv.slice(1));
const paths: DesktopPaths = resolveDesktopPaths({
  profile: cliArgs.profile,
  explicitDataDir: cliArgs.explicitDataDir,
});
ensureDesktopDirs(paths);

// Scope Electron's own profile & single-instance lock per HomesDemo participant profile.
// Former product name, kept: the OS keychain entry that unlocks existing accounts is filed under it.
app.setName('HoloHomes');
app.setPath('userData', paths.electronUserDataDir);

if (cliArgs.softwareWebgl) {
  app.commandLine.appendSwitch('use-angle', 'swiftshader');
  app.commandLine.appendSwitch('enable-unsafe-swiftshader');
  app.commandLine.appendSwitch('ignore-gpu-blocklist');
}

const electronLockOk = app.requestSingleInstanceLock();
if (!electronLockOk) {
  app.quit();
  process.exit(0);
}

let instanceLock: InstanceLockHandle | null = null;
let mainWindow: BrowserWindow | null = null;
let uiServer: StaticUiServer | null = null;
let lifecycle: DesktopLifecycleManager | null = null;
let resolvedBundles: ResolvedAppBundles | null = null;
let shuttingDown = false;
let allowQuit = false;

function broadcastLifecycle(snapshot: DesktopLifecycleSnapshot): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('hh-desktop:lifecycle', snapshot);
  }
}

function sendMenuAction(action: 'import-invite' | 'open-settings' | 'open-diagnostics' | 'open-about'): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('hh-desktop:menu-action', action);
  }
}

function buildDesktopInfo() {
  const credStatus = lifecycle?.getSnapshot().credentials ?? null;
  const dep = lifecycle?.lastDependencyStatus ?? null;
  const rt = lifecycle?.resolvedRuntime ?? null;
  return {
    appName: 'HomesDemo',
    appVersion: resolvedBundles?.appVersion ?? app.getVersion(),
    mode: resolvedBundles?.mode ?? 'development',
    profile: paths.profile,
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    nodeVersion: process.versions.node,
    runtime: rt ? { version: rt.version, source: rt.source } : null,
    compatibility: {
      rentalsDnaVersion: resolvedBundles?.dnaVersion ?? null,
      rentalsDnaHash: resolvedBundles?.dnaIdentityHash ?? null,
      rentalsDnaExperimental: resolvedBundles?.experimental ?? true,
      mediaBundlePresent: Boolean(resolvedBundles?.mediaHappPath),
      mediaDnaHash: resolvedBundles?.mediaIdentityHash ?? null,
      unytTag: dep?.tag ?? PINNED_UNYT_RELEASE.tag,
      unytVerified: Boolean(dep?.verified),
      unytLicence: dep?.licence ?? PINNED_UNYT_RELEASE.licence,
      autoUpdatesEnabled: false,
    },
    credentials: credStatus,
    storageSummary: {
      dataRootRedacted: paths.profile === 'default' ? '~/.local/share/holohomes' : `~/.local/share/holohomes/profiles/${paths.profile}`,
      cacheRootRedacted: paths.profile === 'default' ? '~/.cache/holohomes' : `~/.cache/holohomes/profiles/${paths.profile}`,
    },
  };
}

function buildApplicationMenu(): Menu {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'File',
      submenu: [
        {
          label: 'Import community invitation…',
          accelerator: 'CmdOrCtrl+O',
          click: () => sendMenuAction('import-invite'),
        },
        {
          label: 'Settings & storage…',
          accelerator: 'CmdOrCtrl+,',
          click: () => sendMenuAction('open-settings'),
        },
        { type: 'separator' },
        { role: 'quit', label: 'Quit HomesDemo' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Connection diagnostics',
          click: () => sendMenuAction('open-diagnostics'),
        },
        {
          label: 'Export diagnostic report…',
          click: () => {
            void exportDiagnosticsViaDialog();
          },
        },
        { type: 'separator' },
        {
          label: 'About HomesDemo',
          click: () => sendMenuAction('open-about'),
        },
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

function createDiagnosticsReport() {
  const snap = lifecycle?.getSnapshot();
  return buildPrivacyDiagnosticReport({
    appVersion: resolvedBundles?.appVersion ?? app.getVersion(),
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    nodeVersion: process.versions.node,
    paths,
    storage: inspectStorageUsage(paths),
    credentials: snap?.credentials ?? {
      state: 'unavailable',
      backend: 'unknown',
      backendLabel: 'Unavailable',
      osKeyringAvailable: false,
      hasStoredPassphrase: false,
      hasExistingKeystore: false,
      reason: 'Lifecycle not initialised.',
      backupSupported: false,
      recoveryNotice: '',
    },
    runtime: lifecycle?.resolvedRuntime ?? null,
    bundles: resolvedBundles,
    unytDependency: lifecycle?.lastDependencyStatus ?? null,
    launcherStatus: lifecycle?.cachedLauncherStatus ?? null,
    lifecyclePhase: snap?.phase ?? 'starting_app',
    lifecycleMessage: snap?.message ?? '',
  });
}

async function exportDiagnosticsViaDialog(): Promise<{ saved: boolean; filePath?: string; cancelled?: boolean }> {
  const report = createDiagnosticsReport();
  const stamp = new Date().toISOString().slice(0, 10);
  const dialogOptions: Electron.SaveDialogOptions = {
    title: 'Export Privacy-Redacted Diagnostic Report',
    defaultPath: `homesdemo-diagnostics-${stamp}.json`,
    filters: [{ name: 'JSON report', extensions: ['json'] }],
  };
  const result = mainWindow
    ? await dialog.showSaveDialog(mainWindow, dialogOptions)
    : await dialog.showSaveDialog(dialogOptions);

  if (result.canceled || !result.filePath) {
    return { saved: false, cancelled: true };
  }
  writeFileSync(result.filePath, JSON.stringify(report, null, 2), { mode: 0o600 });
  return { saved: true, filePath: path.basename(result.filePath) };
}

function registerIpcHandlers(): void {
  // ── StandaloneLauncherBridge IPC ───────────────────────────────────────────────
  ipcMain.handle('hh-launcher:get-status', async () => {
    const ctrl = lifecycle!.requireController();
    return lifecycle!.updateCachedStatus(ctrl.getStatus());
  });
  ipcMain.handle('hh-launcher:set-identity', async (_evt, input: { handle?: string; displayName?: string }) => {
    const ctrl = lifecycle!.requireController();
    const status = await ctrl.setIdentity({ handle: input?.handle ?? '', displayName: input?.displayName });
    return lifecycle!.updateCachedStatus(status);
  });
  ipcMain.handle('hh-launcher:validate-invite', async (_evt, rawInvite: string) => {
    const ctrl = lifecycle!.requireController();
    return ctrl.validateInvite(typeof rawInvite === 'string' ? rawInvite : '');
  });
  ipcMain.handle(
    'hh-launcher:provision',
    async (_evt, input: { rawInvite?: string; handle?: string; displayName?: string }) => {
      const ctrl = lifecycle!.requireController();
      const status = await ctrl.provision({
        rawInvite: input?.rawInvite ?? '',
        handle: input?.handle,
        displayName: input?.displayName,
      });
      return lifecycle!.updateCachedStatus(status);
    },
  );
  ipcMain.handle('hh-launcher:issue-runtime-session', async () => {
    const ctrl = lifecycle!.requireController();
    return ctrl.issueRuntimeSession();
  });
  ipcMain.handle('hh-launcher:run-credit-check', async () => {
    const ctrl = lifecycle!.requireController();
    return ctrl.runCreditCheck();
  });
  ipcMain.handle('hh-launcher:reconnect', async () => {
    const ctrl = lifecycle!.requireController();
    const status = await ctrl.reconnect();
    return lifecycle!.updateCachedStatus(status);
  });
  // Alpha 1.2 network phases (joining, discovering peers, synchronising, degraded, operational):
  // read-only and outside the controller's operation queue, like /__hh_launcher/network.
  ipcMain.handle('hh-launcher:get-network-health', async (_evt, websocketConnected: unknown) => {
    const ctrl = lifecycle!.requireController();
    return ctrl.getNetworkHealth(websocketConnected === true);
  });
  ipcMain.handle('hh-launcher:list-services', async () => {
    const ctrl = lifecycle!.requireController();
    return ctrl.listServices();
  });
  ipcMain.handle('hh-launcher:refresh-services', async () => {
    const ctrl = lifecycle!.requireController();
    return ctrl.refreshServices();
  });
  ipcMain.handle('hh-launcher:connect-service', async (_evt, serviceId: string) => {
    const ctrl = lifecycle!.requireController();
    return ctrl.getServiceConnection(typeof serviceId === 'string' ? serviceId : '');
  });

  // ── Desktop Shell IPC ──────────────────────────────────────────────────────────
  ipcMain.handle('hh-desktop:get-info', async () => buildDesktopInfo());
  ipcMain.handle('hh-desktop:get-lifecycle', async () => lifecycle!.getSnapshot());
  ipcMain.handle('hh-desktop:retry-startup', async () => lifecycle!.start());
  ipcMain.handle('hh-desktop:restart-local-service', async () => lifecycle!.restartLocalService());
  ipcMain.handle('hh-desktop:unlock-manual-passphrase', async (_evt, passphrase: string) => {
    return lifecycle!.unlockWithManualPassphrase(typeof passphrase === 'string' ? passphrase : '');
  });
  ipcMain.handle('hh-desktop:pick-invite-file', async () => {
    const opts: Electron.OpenDialogOptions = {
      title: 'Select HomesDemo Community Invitation',
      properties: ['openFile'],
      filters: [{ name: 'Community invitation (JSON)', extensions: ['json'] }],
    };
    const res = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) {
      return { selected: false };
    }
    const picked = res.filePaths[0];
    const stat = statSync(picked);
    if (!stat.isFile()) {
      throw new Error('Selected item is not a regular file.');
    }
    if (stat.size > MAX_INVITE_FILE_BYTES) {
      throw new Error('Invitation file is too large (maximum 256 KB).');
    }
    // Pure UTF-8 text read only; contents are never executed and are validated by the bridge controller.
    const rawContent = readFileSync(picked, 'utf8');
    return { selected: true, fileName: path.basename(picked), rawContent };
  });
  ipcMain.handle('hh-desktop:get-storage-usage', async () => inspectStorageUsage(paths));
  ipcMain.handle('hh-desktop:clear-media-cache', async () => {
    const result = clearMediaCache(paths);
    return { ...result, usage: inspectStorageUsage(paths) };
  });
  ipcMain.handle('hh-desktop:preview-diagnostics', async () => createDiagnosticsReport());
  ipcMain.handle('hh-desktop:export-diagnostics', async () => exportDiagnosticsViaDialog());
}

async function performShutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  allowQuit = true;
  try {
    if (uiServer) {
      await uiServer.close().catch(() => {});
      uiServer = null;
    }
    if (lifecycle) {
      await lifecycle.shutdown();
    }
  } finally {
    if (instanceLock) {
      instanceLock.release();
      instanceLock = null;
    }
  }
}

const windowTitle = cliArgs.windowLabel ? `HomesDemo — ${cliArgs.windowLabel}` : 'HomesDemo';

async function createMainWindow(origin: string, packagedResourcesDir?: string): Promise<BrowserWindow> {
  const preloadPath = path.join(__dirname, 'preload.cjs');
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 960,
    minHeight: 680,
    backgroundColor: '#FAF9F6',
    title: windowTitle,
    icon: resolveWindowIcon(packagedResourcesDir),
    autoHideMenuBar: false,
    webPreferences: {
      preload: preloadPath,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });

  // Restrict navigation to the loopback UI origin; open vetted https:// links externally.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (!targetUrl.startsWith(origin)) {
      event.preventDefault();
      if (targetUrl.startsWith('https://')) {
        void shell.openExternal(targetUrl);
      }
    }
  });

  if (cliArgs.windowLabel) {
    // Keep the profile label visible instead of the page's own <title>.
    win.on('page-title-updated', event => event.preventDefault());
  }

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  await win.loadURL(origin);
  return win;
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.on('before-quit', event => {
  if (!allowQuit) {
    event.preventDefault();
    void performShutdown().finally(() => {
      app.exit(0);
    });
  }
});

app.on('window-all-closed', () => {
  void performShutdown().finally(() => {
    app.exit(0);
  });
});

process.on('SIGINT', () => {
  void performShutdown().finally(() => app.exit(0));
});
process.on('SIGTERM', () => {
  void performShutdown().finally(() => app.exit(0));
});

async function boot(): Promise<void> {
  await app.whenReady();

  try {
    instanceLock = acquireInstanceLock(paths.lockFile, paths.profile);
  } catch (err) {
    dialog.showErrorBox('HomesDemo is already running', safeDisplayError(err));
    allowQuit = true;
    app.quit();
    return;
  }

  const packagedResourcesDir = isPackagedResourcesLayout();
  const repoRoot = packagedResourcesDir ? undefined : path.resolve(__dirname, '..', '..');

  try {
    resolvedBundles = resolveAppBundles({
      packagedResourcesDir,
      repoRoot,
      noMedia: cliArgs.noMedia,
    });
  } catch (err) {
    dialog.showErrorBox('HomesDemo could not start', safeDisplayError(err));
    await performShutdown();
    app.exit(1);
    return;
  }

  const credentialStore = new DesktopCredentialStore({
    credentialsDir: paths.credentialsDir,
    keystoreDir: paths.keystoreDir,
    backend: createElectronCredentialBackend(),
  });

  const dependencyManager = new UnytDependencyManager({
    bundlesDir: paths.bundlesDir,
    downloadsDir: paths.downloadsDir,
    downloadUrl: cliArgs.unytDownloadUrl,
    explicitLocalPath: process.env.HOMESDEMO_UNYT_HAPP,
  });

  lifecycle = new DesktopLifecycleManager({
    paths,
    bundles: resolvedBundles,
    resolveRuntime: () =>
      resolveHolochainRuntime({
        packagedResourcesDir,
        userBundlesDir: paths.bundlesDir,
        repoRoot,
      }),
    dependencyManager,
    credentialStore,
    invitePath: cliArgs.invitePath,
    noMedia: cliArgs.noMedia,
    onSnapshot: broadcastLifecycle,
  });

  Menu.setApplicationMenu(buildApplicationMenu());
  registerIpcHandlers();

  uiServer = await startStaticUiServer(resolvedBundles.uiDistDir, {
    portFile: path.join(paths.configRoot, 'ui-port.json'),
  });
  mainWindow = await createMainWindow(uiServer.origin, packagedResourcesDir);

  // Kick off managed runtime startup asynchronously so the branded startup screen renders immediately.
  void lifecycle.start();
}

boot().catch(async err => {
  dialog.showErrorBox('HomesDemo startup failed', safeDisplayError(err));
  await performShutdown();
  app.exit(1);
});
