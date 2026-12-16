import path from 'node:path';
import { openWorkspace, type RunningDocument, type Workspace } from './document-workspace.js';
import { operations, serveDocuments } from './document-provider.js';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, ipcMain, Menu, protocol, session, webContents } from 'electron';
import { configureNimiElectronAppHostProfile } from '@nimiplatform/kit/shell/electron/host-profile';
import type { RegisteredNimiElectronAppBridge } from '@nimiplatform/kit/shell/electron/main';

declare const __NIMI_ELECTRON_PRODUCTION__: boolean;

// Bind user data, session data and temp to the Host profile Nimi Desktop
// prepared under the selected data root, before any session or window and
// before the rest of Kit loads: a module that failed to load first would
// leave Electron on its default paths in the OS user's profile.
try {
  configureNimiElectronAppHostProfile(app);
} catch (error) {
  process.stderr.write(`[nimi-app-host-profile] ${error instanceof Error ? error.message : String(error)}\n`);
  app.exit(78);
  throw error;
}

const {
  createNimiElectronAppChromeHost,
  isAllowedElectronRendererUrl,
  registerNimiElectronAppAssetProtocolScheme,
  registerNimiElectronAppBridge,
} = await import('@nimiplatform/kit/shell/electron/main');

const APP_ID = 'io.github.nimiplatform.pdfmathtranslate';
const NATIVE_BUNDLE_IDENTIFIER = "ai.nimi.apps.io.github.nimiplatform.pdfmathtranslate";
const IS_PRODUCTION_BUNDLE = typeof __NIMI_ELECTRON_PRODUCTION__ !== 'undefined'
  && __NIMI_ELECTRON_PRODUCTION__;
const currentDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(currentDir, '..');
const appIconPath = path.join(currentDir, process.platform === 'win32' ? 'app-icon.ico' : process.platform === 'darwin' ? 'app-icon-macos.png' : 'app-icon.png');
if (IS_PRODUCTION_BUNDLE && !existsSync(appIconPath)) throw new Error('Packaged App icon is missing.');
const windowIcon = existsSync(appIconPath) ? appIconPath : undefined;
const preloadPath = path.join(currentDir, 'preload.cjs');
const productionRendererUrl = pathToFileURL(path.join(appRoot, 'dist', 'index.html')).toString();
const developmentRendererUrl = readDevelopmentRendererUrl();
const rendererUrl = developmentRendererUrl || productionRendererUrl;
const allowedRendererUrls = [rendererUrl];
const QUIT_CLEANUP_TIMEOUT_MS = 3000;
const runningDocuments = new Map<string, RunningDocument>();
const documentWrites = new Set<string>();
let bridge: RegisteredNimiElectronAppBridge | undefined;
let sessionWork: AbortController | undefined;
let workspace: Promise<Workspace> | undefined;
let providerServing: Promise<void> | undefined;
let resettingRenderer = false;
let quitting = false;
let quitCleanupStarted = false;
let quitCleanupDone = false;

app.setName("PDFMathTranslate");
if (process.platform === 'win32') {
  app.setAppUserModelId(IS_PRODUCTION_BUNDLE ? NATIVE_BUNDLE_IDENTIFIER : `ai.nimi.dev.apps.${APP_ID}`);
}
const chromeHost = createNimiElectronAppChromeHost({
  metadata: { name: "PDFMathTranslate", version: app.getVersion() },
  titleBarStyle: 'native',
  allowedRendererUrls, app,
  menu: { buildFromTemplate: template => Menu.buildFromTemplate(template as Electron.MenuItemConstructorOptions[]), setApplicationMenu: menu => Menu.setApplicationMenu(menu as Electron.Menu | null) },
});
registerNimiElectronAppAssetProtocolScheme(protocol);

void app.whenReady().then(async () => {
  if (process.platform === 'darwin' && !IS_PRODUCTION_BUNDLE && windowIcon) app.dock?.setIcon(windowIcon);
  if (quitting) return;
  bridge = registerNimiElectronAppBridge({
    chromeHost,
    appId: APP_ID,
    allowedRendererUrls,
    assetMediaPlatform: { protocol, webRequest: session.defaultSession.webRequest, webContents },
    ipcMain,
    appCommandHandlers: Object.fromEntries([
      ...operations.map(({name}) => name), 'document.export', 'document.import-link',
      'requests.list', 'requests.preview', 'requests.approve', 'requests.stop',
    ].map(name => [name, async ({ payload }) => {
      if (!workspace) throw new Error('Connect to Nimi Home before opening documents');
      const active = await workspace;
      return name.startsWith('requests.')
        ? active.requests.desktop(name, payload)
        : active.document('desktop', name, payload);
    }])),
    onSessionReady: services => {
      if (quitting) return;
      sessionWork?.abort();
      sessionWork = new AbortController();
      const signal = sessionWork.signal;
      workspace = openWorkspace(services, signal, path.join(app.getPath('appData'), 'PDFMathTranslate Workspace'), appRoot, app.isPackaged, runningDocuments, documentWrites);
      providerServing = workspace.then(run => serveDocuments(services.integration, signal, run)).catch(error => {
        if (!signal.aborted) process.stderr.write('Document integration unavailable: ' + String(error) + '\n');
      });
    },
    onSessionInvalidated: () => {
      sessionWork?.abort();
      for (const entry of runningDocuments.values()) entry.controller.abort();
      workspace = undefined;
      resetAccountScopedRenderer();
    },
  });
  await createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !resettingRenderer && BrowserWindow.getAllWindows().length === 0) app.quit();
});
app.on('before-quit', (event) => {
  if (quitCleanupDone) return;
  event.preventDefault();
  quitting = true;
  if (quitCleanupStarted) return;
  quitCleanupStarted = true;
  void (async () => {
    try {
      sessionWork?.abort();
      sessionWork = undefined;
      workspace = undefined;
      const pending: Promise<unknown>[] = [];
      for (const entry of runningDocuments.values()) {
        entry.controller.abort();
        if (entry.done) pending.push(entry.done);
      }
      if (providerServing) {
        pending.push(providerServing);
        providerServing = undefined;
      }
      const activeBridge = bridge;
      bridge = undefined;
      activeBridge?.unregister();
      if (pending.length > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          Promise.allSettled(pending),
          new Promise<void>(resolve => {
            timer = setTimeout(resolve, QUIT_CLEANUP_TIMEOUT_MS);
            timer.unref?.();
          }),
        ]).finally(() => {
          if (timer !== undefined) clearTimeout(timer);
        });
      }
    } finally {
      quitCleanupDone = true;
      app.quit();
    }
  })();
});

// A revoked/account-changed scope must not leave renderer timers or queued
// promises alive to use the rebound Host. This does not run on normal renewal.
function resetAccountScopedRenderer(): void {
  const windows = BrowserWindow.getAllWindows();
  if (quitting || windows.length === 0) return;
  resettingRenderer = true;
  try {
    for (const window of windows) window.destroy();
    void createMainWindow().catch((error: unknown) => {
      process.stderr.write(`[nimi-app-session-reset] ${error instanceof Error ? error.message : String(error)}\n`);
    });
  } finally { resettingRenderer = false; }
}

async function createMainWindow(): Promise<void> {
  const window = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 360,
    minHeight: 560,
    title: "PDFMathTranslate",
    icon: windowIcon,
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  chromeHost.bindWindow(window);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedElectronRendererUrl(url, allowedRendererUrls)) event.preventDefault();
  });
  try {
    await window.loadURL(rendererUrl);
  } catch (error) {
    if (!window.isDestroyed()) throw error;
  }
}

function readDevelopmentRendererUrl(): string {
  const flag = '--nimi-dev-renderer-url';
  const prefix = '--nimi-dev-renderer-url=';
  const hasDevelopmentRendererArgument = process.argv.some((value) => value === flag || value.startsWith(prefix));
  if (IS_PRODUCTION_BUNDLE && hasDevelopmentRendererArgument) {
    throw new Error('The production Electron bundle rejects --nimi-dev-renderer-url.');
  }
  if (process.argv.includes(flag)) throw new Error('Nimi development renderer URL is missing.');
  const values = process.argv.filter((value) => value.startsWith(prefix));
  if (values.length === 0) return '';
  if (values.length !== 1) throw new Error('Nimi development renderer URL must be singular.');
  const selected = values[0];
  if (!selected) throw new Error('Nimi development renderer URL is missing.');
  const raw = selected.slice(prefix.length);
  const parsed = new URL(raw);
  if (
    parsed.protocol !== 'http:'
    || !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(parsed.hostname.toLowerCase())
    || !parsed.port
    || parsed.username
    || parsed.password
    || (parsed.pathname !== '/' && parsed.pathname !== '')
    || parsed.search
    || parsed.hash
  ) {
    throw new Error('Nimi development renderer URL must be exact loopback.');
  }
  return parsed.origin;
}
