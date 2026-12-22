import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  waitForNimiShell,
  type NimiAppView,
  type NimiShellElement,
} from '@nimiplatform/app-shell';
import { selectDocumentView } from './document-view.js';
import { Documents, type DocumentCall } from './documents.js';
import './styles.css';

function AppFrame({ call, web, language }: { call: DocumentCall; web: boolean; language: 'zh' | 'en' }) {
  const [shell, setShell] = useState<NimiShellElement | null>(null);
  const [view, setView] = useState<NimiAppView | null>(null);
  const [connectionFailed, setConnectionFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let cleanup: (() => void) | null = null;

    void waitForNimiShell({ signal: controller.signal })
      .then((element) => {
        if (controller.signal.aborted) return;
        setShell(element);
        const sync = () => {
          const snapshot = element.snapshot;
          setView(previous => selectDocumentView(previous, snapshot));
        };
        sync();
        element.addEventListener('nimi:scope-change', sync);
        element.addEventListener('nimi:state-change', sync);
        element.addEventListener('nimi:revoked', sync);
        cleanup = () => {
          element.removeEventListener('nimi:scope-change', sync);
          element.removeEventListener('nimi:state-change', sync);
          element.removeEventListener('nimi:revoked', sync);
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
      {view ? (
        <Documents
          key={view.viewKey}
          native={!web}
          scope={view.scope}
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
