import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { serveDocuments, operations } from '../dist-electron/document-provider.js';
import { translationSelection, createTranslationSession } from '../dist-electron/translate-document.js';
import { translationTasks, taskOperations } from '../dist-electron/translation-tasks.js';

async function waitWorker(workers, dir) {
  for (let i = 0; i < 100; i++) {
    if (workers.has(dir)) return;
    await sleep(5);
  }
  assert.fail('Worker did not acknowledge a checkpoint.');
}

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'translation-'));
  const assets = new Map(),
    workers = new Map(),
    running = new Map(),
    jobs = [],
    lifetime = new AbortController();
  t.after(async () => {
    lifetime.abort();
    await rm(root, { recursive: true, force: true });
  });
  const services = {
    aiConfig: {
      get: async () => ({
        revision: 'r',
        effectiveSelections: [
          {
            state: 'ready',
            capabilityContract: 'text.generate',
            resource: { oneofKind: 'local', local: { label: 'local' } },
          },
        ],
      }),
    },
    storage: {
      assets: {
        async read({ relativePath }) {
          return { body: [assets.get(relativePath)] };
        },
        async remove(relativePath) {
          assets.delete(relativePath);
        },
        async write({ relativePath, body }) {
          assets.set(relativePath, body);
          return info(body);
        },
      },
    },
  };
  const info = (bytes) => ({
    sizeBytes: bytes.length,
    sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    mediaType: 'application/pdf',
  });
  const translator = async (
    _services,
    signal,
    source,
    dir,
    _options,
    _workspace,
    _root,
    _packaged,
    { onParagraph: report },
  ) => {
    jobs.push(dir);
    await report();
    await new Promise((resolve, reject) => {
      workers.set(dir, resolve);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    await writeFile(path.join(dir, 'dual.pdf'), '%PDF-returned');
  };
  const open = (jobs) =>
    translationTasks(services, lifetime.signal, root, root, false, jobs, new Set(), translator);
  let provider = open(running);
  const list = () => provider.desktop('requests.list', {});
  const approve = async (id, override) => {
    const { model, items } = await list();
    return provider.desktop('requests.approve', {
      identity: override ?? model?.identity,
      handle: items.find((r) => r.requestId === id).handle,
      source: 'en',
      target: 'fr',
    });
  };
  async function send(action, id, { body = '%PDF-example', caller = 'one', lost = false } = {}) {
    const operation = taskOperations.find((o) => o.name.endsWith('.' + action)).name;
    const file = Buffer.from(body);
    const submit = action === 'submit';
    const call = {
      consumerRef: caller,
      callId: randomUUID(),
      operation,
      inputJson: JSON.stringify({
        requestId: id,
        ...(submit && { inputType: 'application/pdf', name: 'test.pdf' }),
      }),
      offeredAsset: submit ? info(file) : undefined,
    };
    let result;
    await provider.handle(call, async (reply) => {
      if (submit) assets.set(reply.asset.relativePath, file);
      if (lost) throw Error('receipt lost');
      result = JSON.parse(reply.resultJson);
      if (action === 'collect')
        assert.equal(assets.get(reply.asset.relativePath).toString(), '%PDF-returned');
      return { accepted: true };
    });
    assert.equal(result.requestId, id);
    assert.ok(!JSON.stringify(result).includes(root));
    return result;
  }
  async function until(id, phase) {
    for (let i = 0; i < 100; i++) {
      const result = await send('status', id);
      if (result.phase === phase) return result;
      await sleep(5);
    }
    assert.fail('timeout ' + phase);
  }
  return {
    send,
    list,
    until,
    approve,
    jobs,
    workers,
    running,
    lifetime,
    reopen: () => {
      provider = open(new Map());
    },
  };
}

test('lost reply, restart and identical submission recover one approval, conflict and foreign caller cannot access it', async (t) => {
  const { send, list, reopen, jobs, approve, until, workers } = await fixture(t);
  const id = randomUUID();
  await assert.rejects(send('submit', id, { lost: true }), /lost/);
  reopen();
  assert.equal((await send('status', id)).phase, 'pending_approval');
  assert.equal((await send('submit', id)).phase, 'pending_approval');
  assert.equal((await list()).items.length, 1);
  await assert.rejects(send('submit', id, { body: '%PDF-other' }), /conflict/);
  assert.equal((await send('stop', id, { caller: 'two' })).phase, 'missing');
  await assert.rejects(approve(id, 'stale'), /Model changed/);
  assert.equal(jobs.length, 0);
  const approvedModel = (await list()).model.identity;
  await approve(id, approvedModel);
  assert.equal((await list()).model, null);
  await assert.rejects(approve(id, approvedModel), /pending/);
  assert.equal((await send('submit', id)).phase, 'running');
  assert.equal(jobs.length, 1);
  await waitWorker(workers, jobs[0]);
  workers.get(jobs[0])();
  await until(id, 'completed');
  reopen();
  await assert.rejects(send('collect', id, { caller: 'two' }), /No bilingual/);
  assert.equal((await send('collect', id)).phase, 'completed');
  assert.equal((await send('stop', id)).phase, 'completed');
  assert.equal((await send('submit', id)).phase, 'completed');
  assert.equal(jobs.length, 1);
});
test('stopping one active translation leaves its sibling alive and does not initiate a replacement', async (t) => {
  const { send, approve, until, jobs, workers } = await fixture(t);
  const a = randomUUID(),
    b = randomUUID();
  for (const id of [a, b]) {
    await send('submit', id);
    await approve(id);
  }
  await waitWorker(workers, jobs[0]);
  await send('stop', a);
  assert.equal((await until(a, 'stopped')).progress, 1);
  assert.equal((await send('status', b)).phase, 'running');
  await waitWorker(workers, jobs[1]);
  workers.get(jobs[1])();
  await until(b, 'completed');
  assert.equal((await send('submit', a)).phase, 'stopped');
  await assert.rejects(send('collect', a));
  assert.equal(jobs.length, 2);
});
test('closed provider reports interruption and pending tasks can be stopped without inference', async (t) => {
  const { send, reopen, approve, jobs, workers } = await fixture(t);
  const a = randomUUID(),
    b = randomUUID(),
    c = randomUUID();
  await send('submit', a);
  await send('stop', a);
  await assert.rejects(approve(a));
  await send('submit', b, { body: 'bad header' });
  assert.equal((await send('status', b)).phase, 'failed');
  await send('submit', c);
  await approve(c);
  await waitWorker(workers, jobs[0]);
  reopen();
  assert.equal((await send('status', c)).progress, 1);
  assert.equal((await send('status', c)).phase, 'interrupted');
  assert.equal((await send('submit', c)).phase, 'interrupted');
  assert.equal(jobs.length, 1);
});

test('an approved task shares the host quit barrier and retains the last checkpoint', async (t) => {
  const { send, approve, jobs, workers, running, lifetime } = await fixture(t);
  const id = randomUUID();
  await send('submit', id);
  await approve(id);
  await waitWorker(workers, jobs[0]);
  const entry = running.get(jobs[0]);
  assert.ok(entry.done instanceof Promise);
  lifetime.abort();
  entry.controller.abort();
  await entry.done;
  assert.equal(running.size, 0);
  const { readFile } = await import('node:fs/promises');
  const record = JSON.parse(await readFile(path.join(jobs[0], 'request.json'), 'utf8'));
  assert.equal(record.phase, 'interrupted');
  assert.equal(record.progress, 1);
});

test('incoming approval is bound to both main revision and the local loadout revision', async () => {
  let revision = 'first';
  const services = {
    aiConfig: {
      get: async ({ slotId }) => {
        assert.equal(slotId, 'main');
        return {
          revision: 'r',
          effectiveSelections: [
            {
              state: 'ready',
              capabilityContract: 'text.generate',
              resource: { oneofKind: 'local', local: { label: 'local', loadoutRef: 'on-pc' } },
              localLoadoutRevision: revision,
            },
          ],
        };
      },
    },
  };
  const controller = new AbortController();
  const display = await translationSelection(services);
  assert.equal(display.local, true);
  assert.equal(display.label, 'local');
  const session = await createTranslationSession(services, controller.signal, display.identity);
  revision = 'second';
  await assert.rejects(session.checkText(), { slotId: 'main' });
  await assert.rejects(createTranslationSession(services, controller.signal, display.identity), {
    slotId: 'main',
  });
});

test('upgrading the previous development registration keeps tasks and prevents precise via the old grant', async () => {
  const attempts = [],
    calls = [],
    responses = [],
    taskCalls = [];
  const stop = new AbortController();
  const workspace = {
    requests: {
      operations: taskOperations,
      handle: async (call, complete) => {
        taskCalls.push(call.callId);
        await complete({ callId: call.callId, resultJson: '{}', errorCode: '' });
      },
    },
    document: async (owner, op, input) => {
      calls.push([owner, op, input.options.mode]);
      return { id: input.id };
    },
  };
  const oldGrant = 'document.translate',
    precise = 'document.translate-precise';
  const pending = [
    [oldGrant, 'precise'],
    [precise, 'ultrafast'],
    [precise, 'precise'],
    [oldGrant, 'fast'],
    [oldGrant, 'ultrafast'],
    ['documents.translation.v1.status', ''],
  ].map(([operation, mode], i) => ({
    callId: String(i),
    consumerRef: 'owner',
    operation,
    inputJson: JSON.stringify({ id: randomUUID(), options: { mode } }),
  }));
  const client = {
    async registerProvider(record) {
      attempts.push(record);
      if (attempts.length === 1)
        throw { reasonMetadata: { integration_reason: 'INTEGRATION_PROVIDER_CONTRACT_CHANGED' } };
      return { targetRef: 'original' };
    },
    async pollProvider() {
      if (pending.length) return { calls: pending.splice(0) };
      stop.abort();
      return { calls: [] };
    },
    async unregisterProvider({ targetRef }) {
      assert.equal(targetRef, 'original');
    },
    async completeProvider(reply) {
      responses.push(reply);
      return { accepted: true };
    },
  };
  await serveDocuments(client, stop.signal, workspace);
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0].integrationId, attempts[1].integrationId);
  assert.deepEqual(attempts[0].operations, [...operations, ...taskOperations]);
  const getModes = (record) =>
    JSON.parse(record.operations.find((op) => op.name === oldGrant).inputSchemaJson).properties.options
      .properties.mode.enum;
  assert.deepEqual(getModes(attempts[0]), ['fast', 'ultrafast']);
  assert.deepEqual(getModes(attempts[1]), ['fast', 'ultrafast', 'precise']);
  assert.deepEqual(
    attempts[1].operations.filter((o) => o.name !== oldGrant),
    attempts[0].operations.filter((o) => o.name !== oldGrant),
  );
  assert.deepEqual(calls, [
    ['owner', precise, 'precise'],
    ['owner', oldGrant, 'fast'],
    ['owner', oldGrant, 'ultrafast'],
  ]);
  assert.deepEqual(taskCalls, ['5']);
  assert.deepEqual(
    responses.map((r) => r.errorCode),
    ['DOCUMENT_OPERATION_FAILED', 'DOCUMENT_OPERATION_FAILED', '', '', '', ''],
  );
});

test('registration errors other than the pinned schema conflict cannot change the declared operations', async () => {
  let attempts = 0;
  const failure = Object.assign(Error('failed'), {
    reasonMetadata: { integration_reason: 'INTEGRATION_PROVIDER_ALREADY_ACTIVE' },
  });
  const client = {
    async registerProvider() {
      attempts++;
      throw failure;
    },
  };
  await assert.rejects(
    serveDocuments(client, new AbortController().signal, { requests: { operations: taskOperations } }),
    (e) => e === failure,
  );
  assert.equal(attempts, 1);
});
