import type { NimiAppScope } from '@nimiplatform/app-shell';

const text = { slotId: 'main', contract: 'text.generate' } as const;
const layout = { slotId: 'layout', contract: 'document.layout' } as const;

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
