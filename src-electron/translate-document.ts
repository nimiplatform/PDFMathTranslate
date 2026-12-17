import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { access } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import type { NimiAppAIConfigSelection } from '@nimiplatform/sdk/ai';
import type { NimiElectronAppBusinessServices } from '@nimiplatform/kit/shell/electron/main';
import { setTimeout as sleep } from 'node:timers/promises';
import type { DocumentOptions } from './document-options.js';

type Services = NimiElectronAppBusinessServices;
const languages: Record<string, string> = {
  en: 'eng', zh: 'chi_sim', 'zh-cn': 'chi_sim', 'zh-tw': 'chi_tra', ja: 'jpn', ko: 'kor',
  de: 'deu', fr: 'fra', es: 'spa', it: 'ita', pt: 'por', ru: 'rus',
};

const contracts = { main: 'text.generate', layout: 'document.layout', ocr: 'document.ocr' } as const;
type Slot = keyof typeof contracts;

export class DocumentModelError extends Error {
  readonly slotId: Slot;
  constructor(slotId: Slot, message: string) {
    super(message);
    this.slotId = slotId;
  }
}

async function captureModel(services: Services, slotId: Slot) {
  const snapshot = await services.aiConfig.get({ slotId });
  const current = snapshot.effectiveSelections.find(item => item.capabilityContract === contracts[slotId]);
  if (current?.state !== 'ready' || !current.resource) {
    throw new DocumentModelError(slotId, 'Choose an available model, then start a new translation.');
  }
  const selection: NimiAppAIConfigSelection = {
    slotId,
    expectedRevision: snapshot.revision,
    ...(current.resource.oneofKind === 'local' && current.localLoadoutRevision ? {
      expectedLocalLoadoutRef: current.resource.local.loadoutRef,
      expectedLocalLoadoutRevision: current.localLoadoutRevision,
    } : {}),
  };
  const identity = createHash('sha256').update(JSON.stringify([snapshot.revision, current.localLoadoutRevision, current.resource])).digest('hex');
  return { identity, selection, resource: current.resource };
}

// Only the display label and the opaque identity cross the approval UI boundary.
export async function translationSelection(services: Services) {
  const { identity, resource } = await captureModel(services, 'main');
  const local = resource.oneofKind === 'local';
  const label = resource.oneofKind === 'cloud' ? resource.cloud.target.target.provider + '/' + resource.cloud.target.target.modelId
    : resource.oneofKind === 'local' ? resource.local.label
    : resource.oneofKind === 'external' ? resource.external.target.displayName : '';
  return { identity, label, local };
}

// Capture each capability on first use. Every subsequent page must use the
// same selection, while in-flight jobs are always observed by their own ID.
export async function createTranslationSession(services: Services, signal: AbortSignal, approvedIdentity?: string, localOnly = false) {
  signal.throwIfAborted();
  const capture = async (slot: Slot) => {
    const model = await captureModel(services, slot);
    if (localOnly && model.resource.oneofKind !== 'local') {
      throw new DocumentModelError(slot, 'Translation from another app requires a local model on the processing PC.');
    }
    return model;
  };
  const text = await capture('main');
  if (approvedIdentity !== undefined && text.identity !== approvedIdentity) {
    throw new DocumentModelError('main', 'Model changed since approval. Review the request again.');
  }
  const selections = new Map<Slot, NimiAppAIConfigSelection>([['main', text.selection]]);
  return {
    cacheIdentity: text.identity,
    async checkText() {
      if ((await captureModel(services, 'main')).identity !== text.identity) {
        throw new DocumentModelError('main', 'The selected text model changed during translation. Start a new translation.');
      }
    },
    async answer(request: Record<string, unknown>) {
      signal.throwIfAborted();
      const slotId = request.operation === 'paragraph.translate' ? 'main'
        : request.operation === 'page.layout' ? 'layout'
        : request.operation === 'page.ocr' ? 'ocr' : null;
      if (!slotId) throw new Error('Unknown document worker operation');
      let selection = selections.get(slotId);
      if (!selection) {
        selection = (await capture(slotId)).selection;
        selections.set(slotId, selection);
      }
      signal.throwIfAborted();
      try {
        return await answer(services, signal, request, selection);
      } catch (error) {
        const code = (error as { reasonCode?: string })?.reasonCode;
        if (code === 'ai-config-invalid' || code === 'ai-model-not-found' || code === 'ai-model-not-ready') {
          throw new DocumentModelError(slotId, 'The selected model is unavailable or changed. Start a new translation.');
        }
        throw error;
      }
    },
  };
}

async function answer(services: Services, signal: AbortSignal, request: Record<string, unknown>, selection: NimiAppAIConfigSelection) {
  if (request.operation === 'paragraph.translate') {
    if (typeof request.prompt !== 'string' || !request.prompt.trim()) throw new Error('Invalid translation prompt');
    const { output } = await services.ai.scenario.execute({
      type: 'text-generate', messages: [{ role: 'user', text: request.prompt }],
    }, { signal, selection });
    if (output.type !== 'text-generate' || output.finishReason !== 'stop') throw new Error('Translation stopped before the paragraph was complete');
    const text = output.items.filter(item => item.type === 'text').map(item => item.text).join('');
    if (!text.trim()) throw new Error('Translation returned an empty paragraph');
    return text;
  }
  if (typeof request.png !== 'string' || !request.png || request.png.length > 4 * Math.ceil(32 * 1024 * 1024 / 3)) throw new Error('Invalid document page image');
  const bytes = Buffer.from(request.png, 'base64');
  if (bytes.toString('base64') !== request.png) throw new Error('Invalid page image encoding');
  const { artifactId } = await services.ai.artifacts.uploadStream({ body: bytes, mimeType: 'image/png', signal });
  signal.throwIfAborted();
  const isLayout = request.operation === 'page.layout';
  const language = request.language;
  if (!isLayout && typeof language !== 'string') throw new Error('Missing OCR language');
  const submitted = await services.ai.scenarioJobs.submit(
    isLayout
      ? { type: 'document-layout', imageArtifactId: artifactId }
      : { type: 'document-ocr', imageArtifactId: artifactId, languages: [languages[String(language)] ?? String(language)] },
    { selection },
  );
  const id = submitted.job.jobId;
  try {
    for (;;) {
      signal.throwIfAborted();
      const result = await services.ai.scenarioJobs.get(id);
      signal.throwIfAborted();
      if (result.job.status === 'completed') {
        const analysis = isLayout ? result.documentLayout : result.documentOcr;
        if (analysis?.imageArtifactId !== artifactId) throw new Error('Runtime returned analysis for a different page');
        return analysis;
      }
      if (result.job.status === 'failed') {
        throw new DocumentModelError(isLayout ? 'layout' : 'ocr', result.job.reasonDetail || result.job.reasonCode);
      }
      if (result.job.status === 'timeout' || result.job.status === 'canceled') throw new Error(result.job.reasonDetail || result.job.reasonCode);
      await sleep(200, undefined, { signal });
    }
  } finally {
    if (signal.aborted) await services.ai.scenarioJobs.cancel(id, 'Document translation stopped').catch(() => undefined);
  }
}

export async function translateDocument(services: Services, signal: AbortSignal, source: string,
  output: string, options: DocumentOptions, workspace: string, root: string, packaged: boolean,
  request?: { approvedIdentity: string; onParagraph?: () => Promise<void> }) {
  const windows = process.platform === 'win32';
  const executable = packaged
    ? path.join(process.resourcesPath, options.mode === 'precise' ? 'pdfmath-precise' : 'pdfmath-worker', (options.mode === 'precise' ? 'pdfmath-precise' : 'pdfmath-worker') + (windows ? '.exe' : ''))
    : path.join(root, '.nimi/local', options.mode === 'precise' ? 'precise-python' : 'python', windows ? 'Scripts/python.exe' : 'bin/python');
  await access(executable);
  const session = await createTranslationSession(services, signal, request?.approvedIdentity, !!request);
  const cacheIdentity = options.ignoreCache ? undefined : session.cacheIdentity;
  signal.throwIfAborted();
  const child = spawn(executable, packaged ? [] : ['-m', 'pdf2zh.nimi_worker'], {
    cwd: packaged ? output : root, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    env: {
      SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: process.env.PATH,
      TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR,
      HOME: workspace, USERPROFILE: workspace, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8',
      PYTHONNOUSERSITE: '1', GRADIO_ANALYTICS_ENABLED: 'False',
    },
  });
  const stop = () => { child.kill(); };
  const exit = new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  void exit.catch(() => undefined);
  let diagnostic = '';
  let ioError: Error | undefined;
  child.stderr.setEncoding('utf8').on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-2000); });
  child.stdin.on('error', error => { ioError = error; });
  signal.addEventListener('abort', stop, { once: true });
  const lines = createInterface({ input: child.stdout.setEncoding('utf8'), crlfDelay: Infinity });
  let completed = false;
  try {
    signal.throwIfAborted();
    const fonts = packaged ? path.join(process.resourcesPath, 'pdfmath-fonts') : path.join(root, '.nimi/local/fonts');
    const fontName = ['zh','zh-cn','zh-hans'].includes(options.targetLanguage) ? 'SourceHanSerifCN-Regular.ttf'
      : ['ja','ko','zh-tw','zh-hant'].includes(options.targetLanguage) ? undefined : 'GoNotoKurrent-Regular.ttf';
    const fontPath = fontName ? path.join(fonts, fontName) : undefined;
    const suppliedFont = fontPath && await access(fontPath).then(() => fontPath, () => undefined);
    child.stdin.write(JSON.stringify({ source, output, options, cacheIdentity, fontPath: suppliedFont, requireText: !!request?.onParagraph }) + '\n');
    for await (const line of lines) {
      signal.throwIfAborted();
      const message = JSON.parse(line);
      if (message.completed === true) { completed = true; continue; }
      const result = await session.answer(message);
      if (message.operation === 'paragraph.translate') {
        if (cacheIdentity || request) await session.checkText();
        await request?.onParagraph?.();
      }
      signal.throwIfAborted();
      child.stdin.write(JSON.stringify({ result }) + '\n');
    }
    const code = await exit;
    signal.throwIfAborted();
    if (cacheIdentity || request) await session.checkText();
    if (code !== 0 || !completed || ioError) throw new Error(diagnostic.trim().split('\n').at(-1) || 'Document worker stopped without both PDFs');
  } finally {
    signal.removeEventListener('abort', stop);
    lines.close(); child.stdin.end();
    if (child.exitCode === null) stop();
    await exit.catch(() => undefined);
  }
}
