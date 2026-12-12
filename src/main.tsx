import {
  ensureNimiShellMounted,
  invokeShell,
  type NimiShellBootstrap,
} from '@nimiplatform/app-shell/runtime';
import { mountDocuments } from './mount.js';

declare const __NIMI_APP_SHELL_BOOTSTRAP__: NimiShellBootstrap;

// Ensure static Electron builds (file://dist/index.html) have canonical bootstrap metadata
// before <nimi-shell> connects as a sibling element of #root.
if (typeof document !== 'undefined' && !document.getElementById('nimi-shell-bootstrap')) {
  const script = document.createElement('script');
  script.type = 'application/json';
  script.id = 'nimi-shell-bootstrap';
  script.textContent = JSON.stringify(__NIMI_APP_SHELL_BOOTSTRAP__);
  document.head.appendChild(script);
}

ensureNimiShellMounted(document);

const end = mountDocuments((_scope, operation, payload) => invokeShell(operation, payload), false);
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    end();
  });
}
