import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { access } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import type { NimiElectronAppBusinessServices } from '@nimiplatform/kit/shell/electron/main';
import { setTimeout as sleep } from 'node:timers/promises';
import type { DocumentOptions } from './document-options.js';

type Services = NimiElectronAppBusinessServices;
const languages: Record<string, string> = {
  en: 'eng', zh: 'chi_sim', 'zh-cn': 'chi_sim', 'zh-tw': 'chi_tra', ja: 'jpn', ko: 'kor',
  de: 'deu', fr: 'fra', es: 'spa', it: 'ita', pt: 'por', ru: 'rus',
};

async function translationIdentity(services: Services) {
  const snapshot = await services.aiConfig.get({ slotId: 'main' });
  const text = snapshot.effectiveSelections.find(item => item.capabilityContract === 'text.generate');
  if (text?.state !== 'ready' || !text.resource) return undefined;
  return createHash('sha256').update(JSON.stringify([snapshot.revision, text.localLoadoutRevision, text.resource])).digest('hex');
}

async function answer(services: Services, signal: AbortSignal, request: Record<string, unknown>) {
  if (request.operation === 'paragraph.translate') {
    if (typeof request.prompt !== 'string' || !request.prompt.trim()) throw new Error('Invalid translation prompt');
    const { output } = await services.ai.scenario.execute({
      type: 'text-generate', messages: [{ role: 'user', text: request.prompt }],
    }, { signal, selection: { slotId: 'main' } });
    if (output.type !== 'text-generate' || output.finishReason !== 'stop') throw new Error('Translation stopped before the paragraph was complete');
    const text = output.items.filter(item => item.type === 'text').map(item => item.text).join('');
    if (!text.trim()) throw new Error('Translation returned an empty paragraph');
    return text;
  }
  if (request.operation !== 'page.ocr' && request.operation !== 'page.layout') throw new Error('Unknown document worker operation');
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
    { selection: { slotId: isLayout ? 'layout' : 'ocr' } },
  );
  const id = submitted.job.jobId;
  try {
    for (;;) {
      signal.throwIfAborted();
      const result = await services.ai.scenarioJobs.get(id);
      if (result.job.status === 'completed') {
        const analysis = isLayout ? result.documentLayout : result.documentOcr;
        if (analysis?.imageArtifactId !== artifactId) throw new Error('Runtime returned analysis for a different page');
        return analysis;
      }
      if (['failed', 'timeout', 'canceled'].includes(result.job.status)) throw new Error(result.job.reasonDetail || result.job.reasonCode);
      await sleep(200, undefined, { signal });
    }
  } finally {
    if (signal.aborted) await services.ai.scenarioJobs.cancel(id, 'Document translation stopped').catch(() => undefined);
  }
}

export async function translateDocument(services: Services, signal: AbortSignal, source: string,
  output: string, options: DocumentOptions, workspace: string, root: string, packaged: boolean) {
  const windows = process.platform === 'win32';
  const executable = packaged
    ? path.join(process.resourcesPath, options.mode === 'precise' ? 'pdfmath-precise' : 'pdfmath-worker', (options.mode === 'precise' ? 'pdfmath-precise' : 'pdfmath-worker') + (windows ? '.exe' : ''))
    : path.join(root, '.nimi/local', options.mode === 'precise' ? 'precise-python' : 'python', windows ? 'Scripts/python.exe' : 'bin/python');
  await access(executable);
  const cacheIdentity = options.ignoreCache ? undefined : await translationIdentity(services);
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
    child.stdin.write(JSON.stringify({ source, output, options, cacheIdentity, fontPath: suppliedFont }) + '\n');
    for await (const line of lines) {
      signal.throwIfAborted();
      const message = JSON.parse(line);
      if (message.completed === true) { completed = true; continue; }
      const result = await answer(services, signal, message);
      if (cacheIdentity && message.operation === 'paragraph.translate' && await translationIdentity(services) !== cacheIdentity) throw new Error('The selected text model changed during translation. Start a new translation.');
      signal.throwIfAborted();
      child.stdin.write(JSON.stringify({ result }) + '\n');
    }
    const code = await exit;
    signal.throwIfAborted();
    if (cacheIdentity && await translationIdentity(services) !== cacheIdentity) throw new Error('The selected text model changed during translation. Start a new translation.');
    if (code !== 0 || !completed || ioError) throw new Error(diagnostic.trim().split('\n').at(-1) || 'Document worker stopped without both PDFs');
  } finally {
    signal.removeEventListener('abort', stop);
    lines.close(); child.stdin.end();
    if (child.exitCode === null) stop();
    await exit.catch(() => undefined);
  }
}
