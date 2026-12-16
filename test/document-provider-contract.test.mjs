import { createTranslationSession } from '../src-electron/translate-document.ts';
import { missingTranslationModel, watchTranslationModels } from '../src/translation-requirements.ts';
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

test('slot events recheck the current mode only and ignore retired reads', async () => {
  const shell = new EventTarget();
  const reads = [];
  const scope = {
    signal: new AbortController().signal,
    client: { aiConfig: { get: ({slotId}) => new Promise(resolve => reads.push({slotId, resolve})) } },
  };
  const updates = [];
  const stop = watchTranslationModels(shell, scope, 'fast', issue => updates.push(issue?.slotId ?? null), assert.fail);
  const change = slotId => shell.dispatchEvent(new CustomEvent('nimi:slot-change', { detail: {slotId} }));
  change('ocr');
  assert.equal(reads.length, 0);
  change('main');
  change('main');
  reads[1].resolve({effectiveSelections: [{capabilityContract:'text.generate', state:'ready'}]});
  await Promise.resolve();
  assert.equal(reads[2].slotId, 'layout');
  reads[2].resolve({effectiveSelections: []});
  reads[0].resolve({effectiveSelections: []});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(updates, ['layout']);
  change('layout');
  reads[3].resolve({effectiveSelections: [{capabilityContract:'text.generate', state:'ready'}]});
  await Promise.resolve();
  reads[4].resolve({effectiveSelections: [{capabilityContract:'document.layout', state:'ready'}]});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(updates, ['layout', null]);
  stop();
  change('main');
  assert.equal(reads.length, 5);
});

function documentServices() {
  const reads = [], submissions = [], canceled = [];
  const contracts = { main: 'text.generate', layout: 'document.layout', ocr: 'document.ocr' };
  const revisions = { main: '1', layout: '2', ocr: '3' };
  const services = {
    aiConfig: { async get({slotId}) {
      reads.push(slotId);
      return { revision: revisions[slotId], effectiveSelections: revisions[slotId] ? [{
        capabilityContract: contracts[slotId], state: 'ready', localLoadoutRevision: '4',
        resource: {oneofKind: 'local', local: {loadoutRef: slotId + '-local'}},
      }] : [] };
    } },
    ai: {
      artifacts: { uploadStream: async () => ({artifactId: 'page'}) },
      scenarioJobs: {
        submit: async (_spec, {selection}) => {
          submissions.push(selection);
          if (selection.expectedRevision !== revisions[selection.slotId]) {
            throw Object.assign(new Error('changed'), {reasonCode: 'ai-config-invalid'});
          }
          return {job:{jobId: selection.slotId + '-job'}};
        },
        get: async id => ({
          job:{status:'completed'}, [id === 'ocr-job' ? 'documentOcr' : 'documentLayout']: {imageArtifactId:'page'},
        }),
        cancel: async id => canceled.push(id),
      },
    },
  };
  return {services, reads, submissions, canceled, revisions};
}
const page = {png: 'YWJj', language: 'en'};

test('layout and scanned text use separate pinned selections and do not silently switch mid-document', async () => {
  const {services, reads, submissions, revisions} = documentServices();
  const session = await createTranslationSession(services, new AbortController().signal);
  assert.deepEqual(reads, ['main']);
  await session.answer({...page, operation:'page.layout'});
  assert.deepEqual(reads, ['main','layout']);
  await session.answer({...page, operation:'page.ocr'});
  assert.deepEqual(submissions.map(row => row.slotId), ['layout','ocr']);
  assert.deepEqual(submissions[1], {slotId:'ocr', expectedRevision:'3', expectedLocalLoadoutRef:'ocr-local', expectedLocalLoadoutRevision:'4'});
  revisions.layout = '5';
  await assert.rejects(session.answer({...page, operation:'page.layout'}), {slotId:'layout'});
  revisions.main = '6';
  await assert.rejects(session.checkText(), {slotId:'main'});
});

test('OCR is checked only for an OCR request and cancellation stops the submitted job by ID', async () => {
  const {services, revisions, canceled} = documentServices();
  const controller = new AbortController();
  revisions.ocr = null;
  const session = await createTranslationSession(services, controller.signal);
  await session.answer({...page, operation:'page.layout'});
  await assert.rejects(session.answer({...page, operation:'page.ocr'}), {slotId:'ocr'});
  services.ai.scenarioJobs.get = async () => { controller.abort(); return {job:{status:'running'}}; };
  await assert.rejects(session.answer({...page, operation:'page.layout'}), {name:'AbortError'});
  assert.deepEqual(canceled, ['layout-job']);
});

test('browser list-only grants cannot upload, start, cancel or read a document', async () => {
  const { webDocumentAccess } = await import('../src/translation-requirements.ts');
  const list = ['document.list'];
  const upload = [...list, 'document.import', 'document.append'];
  assert.deepEqual(webDocumentAccess(list), { translate: false, precise: false, cancel: false, download: false });
  assert.equal(webDocumentAccess([...list, 'document.translate']).translate, false);
  assert.deepEqual(webDocumentAccess([...upload, 'document.translate', 'document.read']), {
    translate: true, precise: false, cancel: false, download: true,
  });
  assert.deepEqual(webDocumentAccess([...upload, 'document.translate-precise', 'document.cancel']), {
    translate: false, precise: true, cancel: true, download: false,
  });
});
