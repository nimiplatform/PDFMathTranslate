import type { NimiAppScope } from '@nimiplatform/app-shell';
import { webDocumentAccess } from './translation-requirements.js';
import { mountDocuments } from './mount.js';

const targets = new WeakMap<NimiAppScope, { targetRef: string; permittedOperations: readonly string[] }>();

async function invoke(scope: NimiAppScope, operation: string, payload: Record<string, unknown>) {
  let target = targets.get(scope);
  if (!target || operation === 'document.list') {
    const candidates = (await scope.client.integration.listCatalog()).filter((row) =>
      row.integrationId === 'io.github.nimiplatform.pdfmathtranslate.documents',
    );
    const zh = document.documentElement.lang === 'zh';
    if (!candidates.some((row) => row.available)) {
      throw new Error(
        zh
          ? '请在连接的电脑上打开 PDFMathTranslate，然后刷新文档列表。'
          : 'Open PDFMathTranslate on the connected PC, then refresh the document list.',
      );
    }
    const rows = candidates.filter((row) => row.available && row.permittedOperations.includes(operation));
    if (rows.length !== 1) {
      throw new Error(
        rows.length
          ? (zh ? '请在 Nimi Home 中选定一个文档处理服务。' : 'Select one document provider in Nimi Home.')
          : (zh ? '请在 Nimi Home 的集成页面允许此操作，然后刷新文档列表。' : 'Allow this document operation in Nimi Home, then refresh the document list.'),
      );
    }
    target = rows[0];
    targets.set(scope, target);
  }
  scope.signal.throwIfAborted();
  const api = scope.client.integration;
  let result = await api.invoke({ targetRef: target.targetRef, operation, inputJson: JSON.stringify(payload) });
  while (result.status === 'accepted') {
    await new Promise((resolve) => setTimeout(resolve, 180));
    scope.signal.throwIfAborted();
    result = await api.getCall({ callId: result.callId });
  }
  scope.signal.throwIfAborted();
  if (result.status !== 'completed' || result.errorCode || !result.resultJson) throw new Error(result.errorCode || result.status);
  const data = JSON.parse(result.resultJson);
  return operation === 'document.list'
    ? { ...data, access: webDocumentAccess(target.permittedOperations) }
    : data;
}

const end = mountDocuments(invoke, true);
if (import.meta.hot) import.meta.hot.dispose(end);
