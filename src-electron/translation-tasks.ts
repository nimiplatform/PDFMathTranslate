import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { locks } from 'node:worker_threads';
import type { NimiElectronAppBusinessServices } from '@nimiplatform/kit/shell/electron/main';
import { DocumentModelError, translateDocument, translationSelection } from './translate-document.js';
import type { RunningDocument } from './document-workspace.js';
import { readOptions } from './document-options.js';

type Services = NimiElectronAppBusinessServices;
type Provider = Services['integration'];
type Call = Awaited<ReturnType<Provider['pollProvider']>>['calls'][number];
type Reply = Parameters<Provider['completeProvider']>[0];
type Phase =
  | 'receiving'
  | 'pending_approval'
  | 'running'
  | 'completed'
  | 'stopped'
  | 'failed'
  | 'interrupted'
  | 'missing';
type RecordData = {
  sender?: string;
  requestId: string;
  name: string;
  size: number;
  sha256: string;
  createdAt: string;
  phase: Phase;
  path?: string;
  progress: number;
  error?: string;
  languages?: string;
};

const requestId = { type: 'string', minLength: 36, maxLength: 36 };
const object = (properties: object) =>
  JSON.stringify({
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  });
const details: Record<Phase, string> = {
  receiving: 'Awaiting file receipt',
  pending_approval: 'Review the PDF and model in the receiving app',
  running: 'Translating',
  completed: 'Bilingual PDF ready',
  stopped: 'Stopped. Previous usage may still be charged.',
  failed: 'Translation failed. Check the receiving app.',
  interrupted: 'Provider interrupted. The translation was not restarted.',
  missing: 'No receipt found. No automatic retry.',
};
const outputSchemaJson = object({
  requestId,
  phase: { type: 'string', enum: Object.keys(details) },
  progress: { type: 'integer', minimum: 0 },
  summary: { type: 'string' },
});
const submit = 'document.requestTranslation';
const collect = 'document.bilingualResult';
const baseOperation = { outputSchemaJson, supportsCancel: false, retryPolicy: 'none' } as const;
export const taskOperations = [
  {
    ...baseOperation,
    name: submit,
    displayName: 'Send a PDF for translation',
    effect: 'write',
    description:
      'One text PDF. Optionally include a file name and unique UUID for recovery. The recipient must approve languages and a local model before processing.',
    inputSchemaJson: JSON.stringify({
      type: 'object',
      properties: { requestId, name: { type: 'string', minLength: 1, maxLength: 240 } },
      additionalProperties: false,
    }),
    files: { minInputs: 1, maxInputs: 1, inputMediaType: 'application/pdf', outputMediaType: '' },
  },
  {
    ...baseOperation,
    name: 'document.translationStatus',
    displayName: 'Check translation status',
    effect: 'read',
    description: 'Read the processed paragraph count of a request from this app. No translation starts.',
    inputSchemaJson: object({ requestId: { ...requestId, 'x-receipt-from': submit } }),
  },
  {
    ...baseOperation,
    name: collect,
    displayName: 'Receive the bilingual PDF',
    effect: 'write',
    description: 'Copy the completed bilingual PDF for your original request.',
    inputSchemaJson: object({ requestId: { ...requestId, 'x-receipt-from': submit } }),
    files: { minInputs: 0, maxInputs: 0, inputMediaType: '', outputMediaType: 'application/pdf' },
  },
];
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const max = 32 * 1024 * 1024;
const isPdf = (bytes: Buffer) => bytes.subarray(0, 5).toString() === '%PDF-';

async function save(dir: string, record: RecordData) {
  const temp = path.join(dir, randomUUID() + '.tmp');
  const file = path.join(dir, 'request.json');
  try {
    await writeFile(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
    // Windows cannot replace a checkpoint while a status reader has it open.
    await locks.request(file, () => rename(temp, file));
  } finally {
    await rm(temp, { force: true });
  }
}

export function translationTasks(
  services: Services,
  signal: AbortSignal,
  root: string,
  projectRoot: string,
  packaged: boolean,
  running: Map<string, RunningDocument>,
  busy: Set<string>,
  translate = translateDocument
) {
  const base = path.join(root, 'requests');
  const assets = services.storage.assets;
  async function locked<T>(dir: string, work: () => Promise<T>) {
    signal.throwIfAborted();
    if (busy.has(dir)) throw Error('Request currently changing. Check status again.');
    busy.add(dir);
    try {
      return await work();
    } finally {
      busy.delete(dir);
    }
  }
  async function read(dir: string) {
    const file = path.join(dir, 'request.json');
    let rec: RecordData;
    try {
      rec = JSON.parse(await locks.request(file, () => readFile(file, 'utf8')));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw e;
    }
    if (rec.phase === 'running') {
      if (!running.has(dir)) rec.phase = 'interrupted';
    }
    return rec;
  }

  // A lost input acknowledgement can be reconciled from this exact managed file.
  async function receive(dir: string, rec: RecordData) {
    if (rec.phase !== 'receiving' || !rec.path) return rec;
    const relativePath = rec.path;
    let file;
    try {
      file = await assets.read({ relativePath });
    } catch (e) {
      if (
        ['APP_STORAGE_ENTRY_NOT_FOUND', 'APP_STORAGE_ASSET_NOT_FOUND', 'not-found', 'NOT_FOUND'].includes(
          (e as { reasonCode?: string }).reasonCode ?? ''
        )
      )
        return { ...rec, phase: 'missing' as const };
      throw e;
    }
    const data = Buffer.alloc(rec.size);
    let offset = 0;
    for await (const chunk of file.body) {
      signal.throwIfAborted();
      data.set(chunk, offset);
      offset += chunk.length;
    }
    if (offset !== rec.size || 'sha256:' + hash(data) !== rec.sha256 || !isPdf(data)) {
      rec.phase = 'failed';
      rec.error = 'Invalid PDF or transfer digest.';
    } else {
      await writeFile(path.join(dir, 'source.pdf'), data, { mode: 0o600 });
      rec.phase = 'pending_approval';
    }
    delete rec.path;
    await save(dir, rec);
    await assets.remove(relativePath).catch(() => {});
    return rec;
  }
  async function stop(dir: string, rec: RecordData) {
    if (rec.phase === 'pending_approval' || rec.phase === 'receiving') {
      rec.phase = 'stopped';
      await save(dir, rec);
      if (rec.path) await assets.remove(rec.path).catch(() => {});
    } else if (rec.phase === 'running') {
      running.get(dir)?.controller.abort();
      // Only the worker can acknowledge termination or completion.
    }
    return rec;
  }

  async function desktop(operation: string, input: Record<string, unknown>) {
    signal.throwIfAborted();
    if (operation === 'requests.list') {
      await mkdir(base, { recursive: true, mode: 0o700 });
      const items = [];
      for (const handle of await readdir(base)) {
        if (!/^[a-f0-9]{64}$/.test(handle)) continue;
        const dir = path.join(base, handle);
        const rec = await read(dir);
        if (!rec) continue;
        if (rec.phase === 'receiving' && !busy.has(dir)) {
          await locked(dir, async () => {
            const current = await read(dir);
            if (current) Object.assign(rec, await receive(dir, current));
          });
        }
        const { path: _staging, ...item } = rec;
        items.push({ ...item, handle });
      }
      const model = items.some((r) => r.phase === 'pending_approval')
        ? await translationSelection(services).catch((error) => {
            if (error instanceof DocumentModelError) return null;
            throw error;
          })
        : null;
      return { items: items.sort((a, b) => b.createdAt.localeCompare(a.createdAt)), model };
    }
    if (typeof input.handle !== 'string' || !/^[a-f0-9]{64}$/.test(input.handle))
      throw Error('Invalid request.');
    const dir = path.join(base, input.handle);
    return locked(dir, async () => {
      const rec = await read(dir);
      if (!rec) throw Error('Unknown request.');
      if (operation === 'requests.stop') {
        await stop(dir, rec);
        return {};
      }
      if (rec.phase !== 'pending_approval') throw Error('Request is no longer pending.');
      const source = path.join(dir, 'source.pdf');
      const bytes = await readFile(source);
      if ('sha256:' + hash(bytes) !== rec.sha256) throw Error('Document changed.');
      if (operation === 'requests.preview') return { base64: bytes.toString('base64') };
      if (operation !== 'requests.approve' || running.has(dir)) throw Error('Not allowed.');
      const model = await translationSelection(services);
      if (!model.local) throw new DocumentModelError('main', 'Choose a local model for incoming translations.');
      if (input.identity !== model.identity) throw Error('Model changed. Review the request again.');
      const options = readOptions({
        sourceLanguage: input.source,
        targetLanguage: input.target,
        mode: 'ultrafast',
        threads: 1,
      });
      if (options.sourceLanguage === options.targetLanguage) throw Error('Choose a different target language.');
      const controller = new AbortController(),
        job = AbortSignal.any([signal, controller.signal]);
      const active: RecordData = {
        ...rec,
        phase: 'running',
        languages: options.sourceLanguage + ' → ' + options.targetLanguage,
      };
      job.throwIfAborted();
      const entry: RunningDocument = { controller };
      running.set(dir, entry);
      try {
        await save(dir, active);
      } catch (e) {
        running.delete(dir);
        throw e;
      }
      entry.done = (async () => {
        try {
          await translate(services, job, source, dir, options, root, projectRoot, packaged, {
            approvedIdentity: model.identity,
            async onParagraph() {
              // Persist before asking the worker for another paragraph.
              active.progress++;
              await save(dir, active);
            },
          });
          const result = await readFile(path.join(dir, 'dual.pdf'));
          if (!isPdf(result) || result.length > max)
            throw Error('Bilingual PDF missing or larger than 32 MiB.');
          job.throwIfAborted();
          active.phase = 'completed';
        } catch (e) {
          active.phase = signal.aborted ? 'interrupted' : job.aborted ? 'stopped' : 'failed';
          if (active.phase === 'failed')
            active.error = String(e instanceof Error ? e.message : e).slice(0, 350);
        }
        try {
          await save(dir, active);
        } finally {
          running.delete(dir);
        }
      })().catch(() => {
        process.stderr.write('Could not persist translation outcome.\n');
      });
      return {};
    });
  }

  async function handle(call: Call, complete: Provider['completeProvider']) {
    const { callId, consumerRef, inputAssets, operation } = call;
    const { requestId = operation === submit ? randomUUID() : undefined, name = 'Document.pdf' } = JSON.parse(
      call.inputJson
    );
    if (
      !consumerRef ||
      typeof requestId !== 'string' ||
      !uuid.test(requestId) ||
      !taskOperations.some((o) => o.name === operation)
    )
      throw Error('Invalid request.');
    const dir = path.join(base, hash(JSON.stringify([consumerRef, requestId])));
    return locked(dir, async () => {
      let rec = await read(dir);
      let temporary: string | undefined, output: Reply['output'];
      if (rec?.phase === 'receiving') rec = await receive(dir, rec);
      if (operation === submit) {
        const [offeredAsset] = inputAssets;
        if (
          typeof name !== 'string' ||
          !name ||
          name.length > 240 ||
          /[/\\\x00-\x1f]/.test(name) ||
          !offeredAsset ||
          inputAssets.length !== 1 ||
          offeredAsset.mediaType !== 'application/pdf' ||
          offeredAsset.sizeBytes > max ||
          !offeredAsset.sizeBytes
        )
          throw Error('Expected PDF.');
        const { sizeBytes: size, sha256 } = offeredAsset;
        if (rec && (rec.name !== name || rec.sha256 !== sha256 || rec.size !== size))
          throw Error('Request ID conflict.');
        const relativePath = 'documents/inbox/' + randomUUID() + '.pdf';
        if (!rec || rec.phase === 'receiving' || rec.phase === 'missing') {
          await mkdir(dir, { recursive: true, mode: 0o700 });
          rec = {
            requestId,
            sender: rec?.sender ?? call.consumerDisplayName,
            name,
            size,
            sha256,
            createdAt: rec?.createdAt ?? new Date().toISOString(),
            phase: 'receiving',
            progress: 0,
            path: relativePath,
          };
          await save(dir, rec);
        } else temporary = relativePath;
        const receipt = await complete({
          callId,
          errorCode: '',
          resultJson: '',
          receiveInputs: { destinations: [relativePath] },
        });
        if (!receipt.accepted) return;
        if (rec.phase === 'receiving') rec = await receive(dir, rec);
      } else if (operation === collect) {
        if (rec?.phase !== 'completed') throw Error('No bilingual PDF.');
        const body = await readFile(path.join(dir, 'dual.pdf'));
        const relativePath = 'documents/outbox/' + randomUUID() + '.pdf',
          mediaType = 'application/pdf';
        const { sha256, sizeBytes } = await assets.write({ relativePath, body, mediaType, overwrite: false });
        temporary = relativePath;
        output = { relativePath, source: { sha256, sizeBytes, mediaType } };
      }
      const phase = rec?.phase ?? 'missing';
      const result = { requestId, phase, progress: rec?.progress ?? 0, summary: details[phase] };
      signal.throwIfAborted();
      try {
        await complete({
          callId,
          errorCode: '',
          resultJson: JSON.stringify(result),
          ...(output && { output }),
        });
      } finally {
        if (temporary && !signal.aborted) await assets.remove(temporary).catch(() => {});
      }
    });
  }
  return { desktop, handle, operations: taskOperations };
}
