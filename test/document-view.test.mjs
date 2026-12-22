import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectDocumentView } from '../src/document-view.ts';

test('retain selected files only through a temporary disconnect of the same workspace', () => {
  const controller = new AbortController();
  const connected = { viewKey: 'document-A', scope: { signal: controller.signal, viewKey: 'conn-1' } };
  const offline = { viewKey: 'document-A', scope: null };
  assert.equal(selectDocumentView(null, { revoked: false, view: offline }), null);
  assert.equal(selectDocumentView(null, { revoked: false, view: connected }), connected);
  assert.equal(selectDocumentView(connected, { revoked: false, view: offline }), offline);
  assert.equal(selectDocumentView(offline, { revoked: false, view: { ...offline, viewKey: 'document-B' } }), null);
  assert.equal(selectDocumentView(connected, { revoked: true, view: connected }), null);
  assert.equal(selectDocumentView(connected, { revoked: false, view: null }), null);
  controller.abort();
  assert.equal(selectDocumentView(offline, { revoked: false, view: connected }), null);
});
