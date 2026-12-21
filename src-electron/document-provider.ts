import type { NimiLocalAppIntegrationClient } from '@nimiplatform/sdk/app';
import type { Workspace } from './document-workspace.js';

export const integrationId = 'io.github.nimiplatform.pdfmathtranslate.documents';
const id = { type: 'string', minLength: 36, maxLength: 36 };
const offset = { type: 'integer', minimum: 0 };
const obj = (properties: object, required: string[]) => ({ type: 'object', properties, required, additionalProperties: false });
const responseId = obj({ id }, ['id']);
const op = (name: string, description: string, input: object, output: object, effect: 'read'|'write') => ({
  name, displayName: description, description, inputSchemaJson: JSON.stringify(input), outputSchemaJson: JSON.stringify(output),
  effect, supportsCancel: false, retryPolicy: 'none',
} as const);
const settings = (modes: string[]) => obj({
  sourceLanguage: {type:'string'}, targetLanguage:{type:'string'}, mode:{type:'string',enum:modes},
  pages:{type:'array',items:offset}, threads:{type:'integer',minimum:1,maximum:32}, prompt:{type:'string'}, formulaFont:{type:'string'},
  formulaCharacters:{type:'string'}, skipSubsetFonts:{type:'boolean'}, ignoreCache:{type:'boolean'},
}, ['sourceLanguage','targetLanguage','mode']);
export const operations = [
  op('document.list','List your imported documents and translations',obj({},[]),obj({ documents:{type:'array',items:{type:'object'}} },['documents']),'read'),
  op('document.import','Create a document upload',obj({name:{type:'string',maxLength:240},size:{type:'integer',minimum:1,maximum:268435456}},['name','size']),responseId,'write'),
  op('document.append','Upload the next part of a document',obj({id,offset,base64:{type:'string',maxLength:131072}},['id','offset','base64']),obj({size:offset},['size']),'write'),
  op('document.translate','Translate an uploaded document',obj({id,options:settings(['fast','ultrafast'])},['id','options']),responseId,'write'),
  op('document.translate-precise','Translate an uploaded document with precise typesetting',obj({id,options:settings(['precise'])},['id','options']),responseId,'write'),
  op('document.cancel','Stop a document translation or upload',responseId,responseId,'write'),
  op('document.read','Download a translated or bilingual PDF',obj({id,offset,edition:{type:'string',enum:['mono','dual']}},['id','offset','edition']),obj({base64:{type:'string'},done:{type:'boolean'}},['base64','done']),'read'),
];

export async function serveDocuments(integration: NimiLocalAppIntegrationClient, signal: AbortSignal, workspace: Workspace) {
  const { targetRef } = await integration.registerProvider({
    integrationId, displayName: 'PDFMathTranslate on this PC',
    skill: 'Send a text PDF with {}. The recipient selects a local model and confirms processing in PDFMathTranslate. Keep the returned requestId for status and bilingual download. Stop in PDFMathTranslate. Document library actions use separate permissions.',
    operations: [...operations, ...workspace.requests.operations],
  });
  try {
    while (!signal.aborted) {
      const { calls } = await integration.pollProvider({ waitMs: 25000 });
      for (const call of calls) {
        if (signal.aborted) return;
        let replied = false;
        const complete: typeof integration.completeProvider = reply => {
          signal.throwIfAborted();
          replied = true;
          return integration.completeProvider(reply).then(response => {
            if (reply.receiveInputs && response.accepted) replied = false;
            return response;
          });
        };
        try {
          if (!call.consumerRef) throw new Error('Missing document owner');
          if (workspace.requests.operations.some(op => op.name === call.operation)) {
            await workspace.requests.handle(call, complete);
          } else {
            if (!operations.some(op => op.name === call.operation)) throw Error('Unknown operation');
            const input = JSON.parse(call.inputJson);
            if ((call.operation === 'document.translate' && input.options?.mode === 'precise') ||
                (call.operation === 'document.translate-precise' && input.options?.mode !== 'precise')) {
              throw Error('Use the operation granted for this translation mode.');
            }
            const result = await workspace.document(call.consumerRef, call.operation, input);
            await complete({ callId: call.callId, resultJson: JSON.stringify(result), errorCode: '' });
          }
        } catch {
          // A lost completion can mean the asset is already committed. Never reply twice.
          if (!signal.aborted && !replied) {
            await complete({ callId: call.callId, resultJson: '', errorCode: 'DOCUMENT_OPERATION_FAILED' }).catch(() => { signal.throwIfAborted(); });
          } else if (!signal.aborted) {
            process.stderr.write('Document delivery unconfirmed. Check the original request.\n');
          }
        }
      }
    }
  } finally { await integration.unregisterProvider({ targetRef }).catch(() => undefined); }
}
