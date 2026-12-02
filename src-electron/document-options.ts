export interface DocumentOptions {
  sourceLanguage: string;
  targetLanguage: string;
  mode: 'fast' | 'ultrafast' | 'precise';
  pages?: number[];
  threads?: number;
  prompt?: string;
  formulaFont?: string;
  formulaCharacters?: string;
  skipSubsetFonts?: boolean;
  ignoreCache?: boolean;
}

export function readOptions(value: unknown): DocumentOptions {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Missing translation settings');
  const data = value as Record<string, unknown>;
  const keys = ['sourceLanguage','targetLanguage','mode','pages','threads','prompt','formulaFont','formulaCharacters','skipSubsetFonts','ignoreCache'];
  if (Object.keys(data).some(key => !keys.includes(key))) throw new Error('Unknown translation setting');
  for (const key of ['sourceLanguage','targetLanguage']) {
    if (typeof data[key] !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(data[key])) throw new Error('Invalid document language');
  }
  if (data.mode !== 'fast' && data.mode !== 'ultrafast' && data.mode !== 'precise') throw new Error('Unknown translation mode');
  if (data.pages !== undefined && (!Array.isArray(data.pages) || !data.pages.length || data.pages.length > 10000 || data.pages.some(p => !Number.isSafeInteger(p) || p < 0))) throw new Error('Invalid page selection');
  if (data.threads !== undefined && (typeof data.threads !== 'number' || !Number.isInteger(data.threads) || data.threads < 1 || data.threads > 32)) throw new Error('Invalid translation concurrency');
  for (const key of ['prompt','formulaFont','formulaCharacters']) {
    if (data[key] !== undefined && (typeof data[key] !== 'string' || data[key].length > 8192)) throw new Error('Invalid advanced translation setting');
  }
  for (const key of ['skipSubsetFonts','ignoreCache']) {
    if (data[key] !== undefined && typeof data[key] !== 'boolean') throw new Error('Invalid translation setting');
  }
  return data as unknown as DocumentOptions;
}
