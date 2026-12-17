import { useEffect, useState } from 'react';
import type { NimiAppScope, NimiShellElement } from '@nimiplatform/app-shell';
import type { DocumentCall } from './documents.js';

type Inbox = {
  items: Array<{
    handle: string;
    sender?: string;
    requestId: string;
    name: string;
    size: number;
    phase: string;
    error?: string;
    languages?: string;
    progress: number;
  }>;
  model: { identity: string; label: string; local: boolean } | null;
};
export function Incoming({
  scope,
  shell,
  call,
  language,
  languages,
}: {
  scope: NimiAppScope;
  shell: NimiShellElement;
  call: DocumentCall;
  language: string;
  languages: string[][];
}) {
  const t = (en: string, zh: string) => (language === 'zh' ? zh : en);
  const [list, set] = useState<Inbox>({ items: [], model: null });
  const [loadError, reportLoadError] = useState('');
  const [error, warn] = useState(''),
    [busy, wait] = useState(false),
    [revision, refresh] = useState(0);
  const [choices, choose] = useState<Record<string, [string, string]>>({});
  const pair = (key: string): [string, string] => choices[key] ?? ['en', 'zh'];
  const [preview, view] = useState<{ handle: string; url: string }>();
  useEffect(() => {
    let live = true,
      timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result = (await call(scope, 'requests.list', {})) as Inbox;
        if (live && !scope.signal.aborted) {
          set(result);
          reportLoadError('');
        }
      } catch (e) {
        if (live && !scope.signal.aborted) {
          set((previous) => ({ ...previous, model: null }));
          reportLoadError(String(e));
        }
      }
      if (live && !scope.signal.aborted) timer = setTimeout(load, 3000);
    }
    const onModel = (event: CustomEvent<{ slotId: string }>) => {
      if (event.detail.slotId === 'main') refresh((n) => n + 1);
    };
    shell.addEventListener('nimi:slot-change', onModel);
    void load();
    return () => {
      shell.removeEventListener('nimi:slot-change', onModel);
      live = false;
      clearTimeout(timer);
    };
  }, [scope, shell, call, revision]);
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview.url);
    },
    [preview],
  );
  async function act(handle: string, action: string) {
    if (busy) return;
    wait(true);
    warn('');
    try {
      const [source, target] = pair(handle);
      const result = await call(scope, 'requests.' + action, {
        handle,
        source,
        target,
        identity: list.model?.identity,
      });
      scope.signal.throwIfAborted();
      if (action === 'preview') {
        const bytes = Uint8Array.from(atob((result as { base64: string }).base64), (c) => c.charCodeAt(0));
        view({ handle, url: URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })) });
      } else view(undefined);
    } catch (e) {
      if (!scope.signal.aborted) warn(String(e));
    } finally {
      wait(false);
      refresh((n) => n + 1);
    }
  }
  const labels: Record<string, string> = {
    receiving: t('Receiving', '接收中'),
    missing: t('File receipt unconfirmed. No translation started.', '未确认文件送达，未发起翻译。'),
    pending_approval: t('Needs approval', '等待确认'),
    running: t('Translating', '翻译中'),
    completed: t('Ready to collect', '可取回'),
    stopped: t('Stopped', '已停止'),
    failed: t('Failed', '失败'),
    interrupted: t('Interrupted. No automatic restart.', '中断，未自动重做'),
  };
  if (!list.items.length && !error && !loadError) return null;
  const current = list.items.filter((r) => ['pending_approval', 'running', 'receiving'].includes(r.phase));
  const history = list.items.filter((r) => !current.includes(r));
  function card(r: Inbox['items'][number]) {
    const [source, target] = pair(r.handle);
    return (
      <article key={r.handle} className="card">
        <strong>{r.name}</strong> · {Math.ceil(r.size / 1024)} KiB · #{r.requestId.slice(-8)}
        <p>{t('Requested by', '请求方')} · <bdi>{r.sender || t('Unknown. Verify the request number before approving.', '来源未知，请先核对请求编号。')}</bdi></p>
        <p>
          {labels[r.phase]} {r.languages} · {r.progress} {t('new paragraph responses', '段新译文')}
        </p>
        {r.error && (
          <p role="alert" className="error">
            {r.error}
          </p>
        )}
        {r.phase === 'pending_approval' && (
          <>
            <button
              disabled={busy}
              onClick={() => (preview?.handle === r.handle ? view(undefined) : void act(r.handle, 'preview'))}
            >
              {preview?.handle === r.handle ? t('Close preview', '关闭预览') : t('Review PDF', '预览原文')}
            </button>
            {preview?.handle === r.handle && (
              <iframe className="pdf-preview" title={r.name} src={preview.url} />
            )}
            <div className="fields">
              {[source, target].map((v, i) => (
                <label key={i}>
                  {i ? t('To', '译文语言') : t('From', '原文语言')}
                  <select
                    value={v}
                    onChange={(e) => {
                      const value = e.target.value;
                      choose((previous) => ({
                        ...previous,
                        [r.handle]: i ? [source, value] : [value, target],
                      }));
                    }}
                  >
                    {languages.map(([code, label]) => (
                      <option key={code} value={code}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            <p>
              {t(
                'All pages, digital text only. The requester can retrieve both the original and translation.',
                '翻译全部页面，仅支持文字版 PDF。请求方可取回含原文和译文的双语文件。',
              )}
            </p>
            <p>
              {list.model ? (
                <>
                  <strong>{list.model.label}</strong> ·{' '}
                  {list.model.local
                    ? t('Local processing', '本机处理')
                    : t(
                        'Incoming translations require a local model. Switch models to continue.',
                        '外部请求仅支持本机模型，请切换后再确认。',
                      )}
                </>
              ) : (
                t('Choose a translation model to approve.', '请先选择翻译模型，再确认翻译。')
              )}
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => shell.openCenter({ section: 'models', slotId: 'main' })}
            >
              {t('Translation model', '翻译模型')}
            </button>{' '}
            <button
              className="primary"
              disabled={busy || !list.model?.local || source === target}
              onClick={() => void act(r.handle, 'approve')}
            >
              {t('Approve and translate', '确认并翻译')}
            </button>{' '}
          </>
        )}
        {['pending_approval', 'running'].includes(r.phase) && (
          <button disabled={busy} onClick={() => void act(r.handle, 'stop')}>
            {t('Stop request', '停止请求')}
          </button>
        )}
      </article>
    );
  }
  return (
    <section className="inbox" aria-label={t('Requests', '外部请求')}>
      {(loadError || error) && (
        <p role="alert" className="error">
          {loadError || error}
        </p>
      )}
      {!!current.length && <h2>{t('Requests from other apps', '其他应用的翻译请求')}</h2>}
      {current.map(card)}
      {!!history.length && (
        <details className="past-requests">
          <summary>
            {t('Translation request history', '外部翻译记录')} · {history.length} · {t('Latest', '最近')}{' '}
            {history[0].name} · {labels[history[0].phase]}
          </summary>
          {history.map(card)}
        </details>
      )}
    </section>
  );
}
