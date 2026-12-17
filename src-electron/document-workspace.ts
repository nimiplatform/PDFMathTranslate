import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { app, dialog } from 'electron';
import { asNimiError } from '@nimiplatform/sdk';
import type { NimiElectronAppBusinessServices } from '@nimiplatform/kit/shell/electron/main';
import { importPdfLink } from './import-pdf-link.js';
import { readOptions } from './document-options.js';
import { translationTasks } from './translation-tasks.js';
import { DocumentModelError, translateDocument, translationSelection } from './translate-document.js';

const CHUNK = 96 * 1024;
const MAX_BYTES = 256 * 1024 * 1024;
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
type State = 'uploading' | 'translating' | 'completed' | 'canceled' | 'failed';
type RecordData = { id: string; name: string; size: number; state: State; createdAt: string; error?: string; modelSlot?: DocumentModelError['slotId'] };

async function save(directory: string, data: RecordData) {
  const temp = path.join(directory, randomUUID() + '.tmp');
  try {
    await writeFile(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
    await rename(temp, path.join(directory, 'document.json'));
  } finally {
    await rm(temp, { force: true });
  }
}

export type RunningDocument = { readonly controller: AbortController; done?: Promise<void> };

export async function openWorkspace(services: NimiElectronAppBusinessServices, signal: AbortSignal,
  dataRoot: string, projectRoot: string, packaged: boolean,
  running: Map<string, RunningDocument>, busy: Set<string>) {
  let ref = await services.storage.readJson('documents/workspace.json').then(r => r.value).catch(error => {
    if (['not-found','NOT_FOUND','APP_STORAGE_ENTRY_NOT_FOUND'].includes(asNimiError(error).reasonCode)) return null;
    throw error;
  });
  signal.throwIfAborted();
  if (ref === null) {
    ref = { id: randomUUID() };
    await services.storage.writeJson('documents/workspace.json', ref);
  }
  const workspaceId = (ref as {id?: string})?.id;
  if (typeof workspaceId !== 'string' || !UUID.test(workspaceId)) throw new Error('Invalid workspace reference');
  const root = path.join(dataRoot, workspaceId);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const stop = () => { for (const entry of running.values()) entry.controller.abort(); };
  signal.addEventListener('abort', stop, { once: true });

  const requests = translationTasks(services, signal, root, projectRoot, packaged, running, busy);
  const document = async (owner: string, operation: string, input: Record<string, unknown>) => {
    signal.throwIfAborted();
    const folder = path.join(root, createHash('sha256').update(owner).digest('hex'));
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const record = async (dir: string): Promise<RecordData> => {
      const result = JSON.parse(await readFile(path.join(dir, 'document.json'), 'utf8')) as RecordData;
      if (result.state === 'translating' && !running.has(dir)) {
        return { ...result, state: 'failed', error: 'The previous translation was interrupted.' };
      }
      return result;
    };
    if (operation === 'document.list') {
      const entries = await readdir(folder, { withFileTypes: true });
      const documents: RecordData[] = [];
      for (const entry of entries) {
        if (!entry.isDirectory() || !UUID.test(entry.name)) continue;
        try { documents.push(await record(path.join(folder, entry.name))); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      }
      return { documents: documents.sort((a,b) => b.createdAt.localeCompare(a.createdAt)) };
    }
    if (operation === 'document.import-link') {
      if (owner !== 'desktop' || typeof input.url !== 'string' || input.url.length > 8192) throw new Error('Invalid PDF link');
      const id = randomUUID(), dir = path.join(folder,id), source = path.join(dir,'source.pdf');
      await mkdir(dir,{mode:0o700});
      try {
        const downloaded = await importPdfLink(input.url, source, MAX_BYTES, signal);
        signal.throwIfAborted();
        await save(dir,{ id, ...downloaded, state:'uploading', createdAt:new Date().toISOString() });
        return {id};
      } catch (error) {
        await rm(dir, { recursive: true, force: true });
        throw error;
      }
    }
    if (operation === 'document.import') {
      const name = input.name, size = input.size;
      if (typeof name !== 'string' || !/\.(pdf|docx?)$/i.test(name) || name.length > 240 ||
          typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0 || size > MAX_BYTES) throw new Error('Choose a PDF or Word document up to 256 MiB');
      const id = randomUUID(), dir = path.join(folder, id);
      await mkdir(dir, { mode: 0o700 });
      try {
        await writeFile(path.join(dir, 'source' + path.extname(name).toLowerCase()), '', { flag: 'wx', mode: 0o600 });
        await save(dir, { id, name, size, state: 'uploading', createdAt: new Date().toISOString() });
        return { id };
      } catch (error) {
        await rm(dir, { recursive: true, force: true });
        throw error;
      }
    }
    if (typeof input.id !== 'string' || !UUID.test(input.id)) throw new Error('Invalid document identifier');
    const dir = path.join(folder, input.id);
    if (busy.has(dir)) throw new Error('The document is being updated');
    busy.add(dir);
    try {
      const doc = await record(dir), source = path.join(dir, 'source' + path.extname(doc.name).toLowerCase());
      signal.throwIfAborted();
      if (operation === 'document.append') {
        if (doc.state !== 'uploading' || typeof input.base64 !== 'string' || input.base64.length > 4 * Math.ceil(CHUNK/3)) throw new Error('Invalid document upload');
        const bytes = Buffer.from(input.base64, 'base64');
        if (!bytes.length || bytes.toString('base64') !== input.base64) throw new Error('Invalid document chunk');
        const file = await open(source, 'r+');
        try {
          const { size } = await file.stat();
          if (input.offset !== size || size + bytes.length > doc.size) throw new Error('Invalid document offset');
          let written = 0;
          while (written < bytes.length) written += (await file.write(bytes, written, bytes.length-written, size+written)).bytesWritten;
          return { size: size + written };
        } finally { await file.close(); }
      }
      if (operation === 'document.translate' || operation === 'document.translate-precise') {
        if (running.has(dir) || doc.state === 'completed' || (await stat(source)).size !== doc.size) throw new Error('Document is incomplete or already translated');
        const options = readOptions(input.options), controller = new AbortController();
        const remote = owner === 'desktop' ? undefined : await translationSelection(services);
        if (remote && !remote.local) throw new DocumentModelError('main', 'Select a local translation model on this PC.');
        const jobSignal = AbortSignal.any([controller.signal, signal]);
        const entry: RunningDocument = { controller };
        running.set(dir, entry);
        try { await save(dir, { ...doc, state: 'translating', error: undefined, modelSlot: undefined }); }
        catch (error) { running.delete(dir); throw error; }
        entry.done = (async () => {
          try {
            await translateDocument(services, jobSignal, source, dir, options, root, projectRoot, packaged,
              remote && { approvedIdentity: remote.identity });
            jobSignal.throwIfAborted();
            await save(dir, { ...doc, state: 'completed', error: undefined, modelSlot: undefined });
          } catch (error) {
            await save(dir, { ...doc, state: jobSignal.aborted ? 'canceled' : 'failed',
              modelSlot: !jobSignal.aborted && error instanceof DocumentModelError ? error.slotId : undefined,
              error: jobSignal.aborted ? undefined : String(error instanceof Error ? error.message : error).slice(0,1000) });
          } finally { running.delete(dir); }
        })().catch(error => { process.stderr.write('Could not persist document status: ' + String(error) + '\n'); });
        return { id: doc.id };
      }
      if (operation === 'document.cancel') {
        running.get(dir)?.controller.abort();
        if (doc.state === 'uploading') await save(dir, { ...doc, state: 'canceled' });
        return { id: doc.id };
      }
      if (operation === 'document.export') {
        if (owner !== 'desktop' || doc.state !== 'completed' || !['mono','dual'].includes(String(input.edition))) throw new Error('Invalid PDF export');
        const filename = path.basename(doc.name, path.extname(doc.name)) + '-' + input.edition + '.pdf';
        const result = await dialog.showSaveDialog({ defaultPath: path.join(app.getPath('downloads'), filename), filters: [{ name: 'PDF', extensions: ['pdf'] }] });
        if (result.canceled || !result.filePath) return { saved: false };
        signal.throwIfAborted();
        await copyFile(path.join(dir, input.edition + '.pdf'), result.filePath);
        return { saved: true };
      }
      if (operation === 'document.read') {
        if (doc.state !== 'completed' || !['mono','dual'].includes(String(input.edition)) ||
          typeof input.offset !== 'number' || !Number.isSafeInteger(input.offset) || input.offset < 0) throw new Error('Invalid PDF export');
        const file = await open(path.join(dir, input.edition + '.pdf'), 'r');
        try {
          const { size } = await file.stat();
          if (!size || input.offset >= size) throw new Error('Invalid export offset');
          const buffer = Buffer.alloc(Math.min(CHUNK, size-input.offset));
          const { bytesRead } = await file.read(buffer, 0, buffer.length, input.offset);
          if (!bytesRead) throw new Error('Incomplete PDF export');
          return { base64: buffer.subarray(0,bytesRead).toString('base64'), done: input.offset+bytesRead===size };
        } finally { await file.close(); }
      }
      throw new Error('Unknown document operation');
    } finally { busy.delete(dir); }
  };
  return { document, requests };
}
export type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
