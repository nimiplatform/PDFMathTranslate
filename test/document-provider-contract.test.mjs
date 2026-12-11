import { missingTranslationModel } from '../src/translation-requirements.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { operations } from '../src-electron/document-provider.ts';

test('the original document provider can reopen with its six existing permissions', () => {
  // Runtime compares these exact stored JSON strings when an established provider registers again.
  const originalNames = ['document.list', 'document.import', 'document.append', 'document.translate', 'document.cancel', 'document.read'];
  const offers = originalNames.map(name => {
    const operation = operations.find(item => item.name === name);
    assert.ok(operation, name);
    return [name, operation.inputSchemaJson, operation.outputSchemaJson, operation.effect, operation.supportsCancel, operation.retryPolicy];
  });
  const fingerprint = createHash('sha256').update(JSON.stringify(offers)).digest('hex');
  assert.equal(fingerprint, 'd2162577270b2ea5163f3efb9a4e9ab416248bbcb512445f823dde04b88a1de8');
});

test('precise typesetting requires its own explicitly granted operation', () => {
  const precise = operations.find(item => item.name === 'document.translate-precise');
  assert.ok(precise);
  const schema = JSON.parse(precise.inputSchemaJson);
  assert.deepEqual(schema.properties.options.properties.mode.enum, ['precise']);
  assert.equal(precise.effect, 'write');
});

test('precise layout checks the layout slot before importing the document', async () => {
  const queried = [];
  const scope = {
    signal: new AbortController().signal,
    client: { aiConfig: { get: async ({ slotId }) => {
      queried.push(slotId);
      return slotId === 'main'
        ? { effectiveSelections: [{ capabilityContract: 'text.generate', state: 'ready' }] }
        : { effectiveSelections: [], config: { capabilities: [{ capabilityContract: 'document.layout' }] } };
    } } },
  };
  assert.equal(await missingTranslationModel(scope, 'ultrafast'), null);
  assert.deepEqual(queried, ['main']);
  for (const mode of ['fast', 'precise']) {
    queried.length = 0;
    assert.deepEqual(await missingTranslationModel(scope, mode), { slotId: 'layout', configured: true });
    assert.deepEqual(queried, ['main', 'layout']);
  }
});
