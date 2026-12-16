import type { NimiAppScope, NimiShellElement } from '@nimiplatform/app-shell';

const text = { slotId: 'main', contract: 'text.generate' } as const;
const layout = { slotId: 'layout', contract: 'document.layout' } as const;

export function webDocumentAccess(grants: readonly string[]) {
  const canUpload = grants.includes('document.import') && grants.includes('document.append');
  return {
    translate: canUpload && grants.includes('document.translate'),
    precise: canUpload && grants.includes('document.translate-precise'),
    cancel: grants.includes('document.cancel'),
    download: grants.includes('document.read'),
  };
}

export async function missingTranslationModel(
  scope: NimiAppScope,
  mode: 'ultrafast' | 'fast' | 'precise',
) {
  // Both layout engines inspect pages. OCR only runs for pages without embedded text.
  for (const { slotId, contract } of mode === 'ultrafast' ? [text] : [text, layout]) {
    const snapshot = await scope.client.aiConfig.get({ slotId });
    scope.signal.throwIfAborted();
    const selection = snapshot.effectiveSelections.find(item => item.capabilityContract === contract);
    if (selection?.state !== 'ready') {
      const configured = snapshot.config?.capabilities.some(item => item.capabilityContract === contract);
      return { slotId, configured };
    }
  }
  return null;
}

export type MissingModel = Awaited<ReturnType<typeof missingTranslationModel>>;

export function watchTranslationModels(
  shell: NimiShellElement,
  scope: NimiAppScope,
  mode: 'ultrafast' | 'fast' | 'precise',
  update: (missing: MissingModel) => void,
  report: (error: unknown) => void,
) {
  let revision = 0;
  const check = async (event: CustomEvent<{ slotId: string }>) => {
    const { slotId } = event.detail;
    if (slotId !== 'main' && !(slotId === 'layout' && mode !== 'ultrafast')) return;
    const request = ++revision;
    try {
      const missing = await missingTranslationModel(scope, mode);
      if (revision === request && !scope.signal.aborted) update(missing);
    } catch (error) {
      if (revision === request && !scope.signal.aborted) report(error);
    }
  };
  shell.addEventListener('nimi:slot-change', check);
  return () => {
    revision++;
    shell.removeEventListener('nimi:slot-change', check);
  };
}
