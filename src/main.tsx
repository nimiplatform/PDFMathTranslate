import { createDesktopNimiAppSession } from '@nimiplatform/kit/auth/app/desktop';
import { installNimiShellRuntimeBridge, invokeShell } from '@nimiplatform/kit/shell/renderer/bridge';
import { mountDocuments } from './mount.js';

installNimiShellRuntimeBridge();
const end = mountDocuments(createDesktopNimiAppSession(), (_scope, operation, payload) => invokeShell(operation, payload));
if (import.meta.hot) import.meta.hot.dispose(end);
