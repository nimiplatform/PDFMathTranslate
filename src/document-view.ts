import type { NimiAppSessionSnapshot, NimiAppView } from '@nimiplatform/app-shell';

export function selectDocumentView(previous: NimiAppView | null, snapshot: NimiAppSessionSnapshot) {
  const { view, revoked } = snapshot;
  if (revoked || !view || view.scope?.signal.aborted) return null;
  // An offline view can keep the current file selection, but cannot open a new workspace.
  return view.scope || view.viewKey === previous?.viewKey ? view : null;
}
