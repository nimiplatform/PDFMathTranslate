import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  waitForNimiShell,
  type NimiAppScope,
  type NimiShellElement,
} from '@nimiplatform/app-shell';
import { Documents, type DocumentCall } from './documents.js';
import './styles.css';

function AppFrame({ call, web, language }: { call: DocumentCall; web: boolean; language: 'zh' | 'en' }) {
  const [shell, setShell] = useState<NimiShellElement | null>(null);
  const [scope, setScope] = useState<NimiAppScope | null>(null);
  const [signedIn, setSignedIn] = useState(false);
  const [connectionFailed, setConnectionFailed] = useState(false);
  const [viewKey, setViewKey] = useState('signed-out-0');

  useEffect(() => {
    const controller = new AbortController();
    let cleanup: (() => void) | null = null;
    let resetSeq = 0;

    void waitForNimiShell({ signal: controller.signal })
      .then((element) => {
        if (controller.signal.aborted) return;
        setShell(element);
        const sync = (nextScope: NimiAppScope | null, nextViewKey?: string | null) => {
          const snapshot = element.snapshot;
          const revoked = Boolean(snapshot?.pendingRevocation);
          const webViewKey = snapshot?.webView?.viewKey ?? null;
          const isActive = !revoked && (Boolean(nextScope) || Boolean(webViewKey));
          // Prefer stable snapshot.webView.viewKey over connection-level scope.viewKey so transient
          // same-account disconnects & reconnects never remount <Documents> or drop selected files.
          const resolved = webViewKey || nextViewKey || nextScope?.viewKey || '';
          setScope(isActive ? nextScope : null);
          setSignedIn(isActive);
          if (!isActive) {
            setViewKey((prev) => (prev.startsWith('signed-out-') ? prev : `signed-out-${++resetSeq}`));
            return;
          }
          setViewKey((prev) => resolved || (prev.startsWith('signed-out-') ? `active-${++resetSeq}` : prev));
        };
        const handleRevoked = () => {
          setScope(null);
          setSignedIn(false);
          setViewKey((prev) => (prev.startsWith('signed-out-') ? prev : `signed-out-${++resetSeq}`));
        };
        sync(element.scope, element.snapshot?.webView?.viewKey ?? element.scope?.viewKey);
        const onScopeChange = (event: CustomEvent<{ readonly scope: NimiAppScope | null; readonly viewKey: string | null }>) => {
          const nextScope = event.detail ? event.detail.scope : element.scope;
          const nextViewKey = element.snapshot?.webView?.viewKey ?? (event.detail ? event.detail.viewKey : element.scope?.viewKey);
          sync(nextScope, nextViewKey);
        };
        const onStateChange = () => {
          sync(element.scope, element.snapshot?.webView?.viewKey ?? element.scope?.viewKey);
        };
        element.addEventListener('nimi:scope-change', onScopeChange);
        element.addEventListener('nimi:state-change', onStateChange);
        element.addEventListener('nimi:revoked', handleRevoked);
        cleanup = () => {
          element.removeEventListener('nimi:scope-change', onScopeChange);
          element.removeEventListener('nimi:state-change', onStateChange);
          element.removeEventListener('nimi:revoked', handleRevoked);
        };
      })
      .catch(() => {
        if (!controller.signal.aborted) setConnectionFailed(true);
      });

    return () => {
      controller.abort();
      cleanup?.();
    };
  }, []);

  return (
    <div className="frame">
      {connectionFailed && (
        <p className="error" role="alert">
          {language === 'zh'
            ? '无法连接 Nimi。请确认电脑上已打开 Nimi Home，然后重新打开应用。'
            : 'Could not connect to Nimi. Open Nimi Home on your PC, then reopen the app.'}
        </p>
      )}
      {signedIn ? (
        <Documents
          key={viewKey}
          native={!web}
          scope={scope}
          shell={shell}
          call={call}
          language={language}
        />
      ) : null}
    </div>
  );
}

export function mountDocuments(call: DocumentCall, web = false) {
  const root = createRoot(document.getElementById('root')!);
  const query = new URLSearchParams(location.search).get('lang');
  const locale = query && /^(zh|en)([-_]|$)/i.test(query) ? query : navigator.language;
  const language = /^zh([-_]|$)/i.test(locale) ? 'zh' : 'en';
  document.documentElement.lang = language;
  root.render(<AppFrame call={call} web={web} language={language} />);
  return () => {
    root.unmount();
  };
}
