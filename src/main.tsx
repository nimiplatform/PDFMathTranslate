import {
  ensureNimiShellMounted,
  invokeShell,
  listenShell,
  type NimiShellBootstrap,
} from '@nimiplatform/app-shell/runtime';
import { mountDocuments } from './mount.js';

declare const __PDFMATHTRANSLATE_DESKTOP_BOOTSTRAP__: NimiShellBootstrap;

// Ensure static Electron builds (file://dist/index.html) have canonical bootstrap metadata
// before <nimi-shell> connects as a sibling element of #root.
if (typeof document !== 'undefined' && !document.getElementById('nimi-shell-bootstrap')) {
  const script = document.createElement('script');
  script.type = 'application/json';
  script.id = 'nimi-shell-bootstrap';
  script.textContent = JSON.stringify(__PDFMATHTRANSLATE_DESKTOP_BOOTSTRAP__);
  document.head.appendChild(script);
}

const shell = ensureNimiShellMounted(document);
const unlistenMenu = listenShell('nimi.chrome.command', (event) => {
  const payload = event?.payload as { commandId?: string } | undefined;
  if (payload?.commandId === 'app.nimi-account' && shell?.session?.account?.kind === 'home-managed') {
    void shell.session.account.openAccountOwner();
  }
});

const end = mountDocuments((_scope, operation, payload) => invokeShell(operation, payload), false);
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    void unlistenMenu.then((unlisten) => unlisten()).catch(() => undefined);
    end();
  });
}
