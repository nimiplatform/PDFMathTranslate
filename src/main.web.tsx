import { createWebNimiAppSession, type NimiRemoteAppConfig } from '@nimiplatform/kit/auth/app/web';
import type { NimiAppScope } from '@nimiplatform/kit/core/app-session';
import { mountDocuments } from './mount.js';

declare const __NIMI_APP_WEB_CONFIG__: NimiRemoteAppConfig;
const targets = new WeakMap<NimiAppScope, string>();
async function invoke(scope: NimiAppScope, operation: string, payload: Record<string, unknown>) {
  let targetRef = targets.get(scope);
  if (!targetRef) {
    const rows = (await scope.client.integration.listCatalog()).filter(row =>
      row.integrationId === 'io.github.nimiplatform.pdfmathtranslate.documents' && row.available && row.permittedOperations.includes(operation));
    if (rows.length !== 1) throw new Error(rows.length ? 'Select a single PDFMathTranslate provider in Home.' : 'Open PDFMathTranslate on your PC and allow its document operations in Home.');
    targetRef = rows[0].targetRef; targets.set(scope, targetRef);
  }
  scope.signal.throwIfAborted();
  const api = scope.client.integration;
  let result = await api.invoke({ targetRef, operation, inputJson: JSON.stringify(payload) });
  while (result.status === 'accepted') {
    await new Promise(resolve => setTimeout(resolve, 180));
    scope.signal.throwIfAborted();
    result = await api.getCall({ callId: result.callId });
  }
  scope.signal.throwIfAborted();
  if (result.status !== 'completed') throw new Error(result.errorCode || result.status);
  return JSON.parse(result.resultJson);
}
const end = mountDocuments(createWebNimiAppSession(__NIMI_APP_WEB_CONFIG__), invoke, true);
if (import.meta.hot) import.meta.hot.dispose(end);
