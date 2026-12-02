import { createRoot } from 'react-dom/client';
import { NimiThemeProvider, TooltipProvider } from '@nimiplatform/kit/ui';
import { NimiAppChrome } from '@nimiplatform/kit/ui/app-chrome';
import { NimiAppSessionProvider, NimiAppAccessGate, NimiConnectionDock, type NimiAppSession } from '@nimiplatform/kit/auth/app';
import { Documents, type DocumentCall } from './documents.js';
import identity from '../package.json';
import './styles.css';

export function mountDocuments(session: NimiAppSession, call: DocumentCall, web = false) {
  const root = createRoot(document.getElementById('root')!);
  const language = navigator.language.startsWith('zh') ? 'zh' : 'en';
  root.render(<NimiThemeProvider accentPack="nimi-accent"><TooltipProvider><NimiAppSessionProvider session={session}>
    <div className="frame">
      {!web && <NimiAppChrome metadata={{ name: 'PDFMathTranslate', version: identity.version, license: identity.license }} locale={language} />}
      {web ? <NimiAppAccessGate title="PDFMathTranslate" language={language} retainWebView webApp={{}}>
        {view => <Documents key={view.viewKey} scope={view.scope} call={call} language={language} />}
      </NimiAppAccessGate> : <NimiAppAccessGate title="PDFMathTranslate" language={language}>
        {scope => <Documents native key={scope.viewKey} scope={scope} call={call} language={language} />}
      </NimiAppAccessGate>}
      {web && <NimiConnectionDock language={language} />}
    </div>
  </NimiAppSessionProvider></TooltipProvider></NimiThemeProvider>);
  void session.start();
  return () => { session.dispose(); root.unmount(); };
}
