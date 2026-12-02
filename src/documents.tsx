import { useEffect, useState } from 'react';
import { AppModelConfigSurface } from '@nimiplatform/kit/features/model-config/ui';
import type { NimiAppScope } from '@nimiplatform/kit/core/app-session';

export type DocumentCall = (scope: NimiAppScope, operation: string, payload: Record<string, unknown>) => Promise<unknown>;
type Entry = { id: string; name: string; state: string; error?: string };
function errorText(problem: unknown): string {
  if (problem instanceof Error) return problem.message;
  if (typeof problem === 'string') return problem;
  if (problem && typeof problem === 'object') {
    for (const key of ['message', 'reasonDetail', 'reasonCode']) {
      const value = (problem as Record<string, unknown>)[key];
      if (typeof value === 'string' && value.trim()) return value;
    }
  }
  return 'Document operation failed';
}

const CHUNK = 96 * 1024;
const languages = [['en','English'],['zh','简体中文'],['zh-tw','繁體中文'],['ja','日本語'],['ko','한국어'],['fr','Français'],['de','Deutsch'],['es','Español'],['pt','Português'],['it','Italiano'],['ru','Русский']];
const capabilityContracts = ['text.generate','document.layout','document.ocr'];

function pagesFrom(text: string) {
  if (!text.trim()) return undefined;
  const pages = new Set<number>();
  for (const part of text.split(',')) {
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part.trim());
    if (!match) throw new Error('Use page numbers or ranges such as 1, 3-5.');
    const start = Number(match[1]), end = Number(match[2] ?? match[1]);
    if (start < 1 || end < start || end > 10000) throw new Error('Invalid page range.');
    for (let page=start; page<=end; page++) pages.add(page-1);
  }
  return [...pages].sort((a,b)=>a-b);
}

export function Documents({ scope, call, language, native = false }: {native?: boolean; scope: NimiAppScope|null; call: DocumentCall; language: 'zh'|'en'}) {
  const t = (en: string, zh: string) => language === 'zh' ? zh : en;
  const [file,setFile] = useState<File|null>(null), [source,setSource] = useState('en'), [target,setTarget] = useState('zh');
  const [link,setLink] = useState(''), [inputType,setInputType] = useState<'file'|'link'>('file');
  const [skipSubsetFonts,setSkipFonts] = useState(false), [ignoreCache,setIgnoreCache] = useState(false);
  const [preview,setPreview] = useState<string|null>(null);
  useEffect(()=>{
    if (!file || !/\.pdf$/i.test(file.name)) { setPreview(null); return; }
    const url=URL.createObjectURL(file);
    setPreview(url);
    return ()=>URL.revokeObjectURL(url);
  },[file]);
  const [pages,setPages] = useState(''), [mode,setMode] = useState('fast'), [prompt,setPrompt] = useState('');
  const [vfont,setFont] = useState(''), [vchar,setChar] = useState(''), [threads,setThreads] = useState(4);
  const [settings,setSettings] = useState(false), [entries,setEntries] = useState<Entry[]>([]);
  const [error,setError] = useState(''), [progress,setProgress] = useState<number|null>(null), [revision,refresh] = useState(0);
  const active = entries.some(e => e.state === 'translating');

  useEffect(() => {
    if (!scope) return;
    let live = true, timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const { documents } = await call(scope!, 'document.list', {}) as {documents: Entry[]};
        if (live && !scope!.signal.aborted) setEntries(documents);
      } catch (e) { if (live && !scope!.signal.aborted) setError(errorText(e)); }
      if (live && active) timer=setTimeout(read, 1000);
    }
    void read();
    return () => { live=false; clearTimeout(timer); };
  }, [scope, call, active, revision]);

  async function submit() {
    if (!scope || (inputType === 'file' ? !file : !link.trim())) return;
    setError(''); setProgress(0);
    let uploadId: string|undefined;
    try {
      const options = {sourceLanguage: source, targetLanguage: target, mode, pages: pagesFrom(pages), threads,
        prompt: prompt.trim() || undefined, formulaFont:vfont, formulaCharacters:vchar, skipSubsetFonts, ignoreCache};
      if (inputType === 'link') {
        const { id } = await call(scope,'document.import-link',{url:link.trim()}) as {id:string};
        uploadId=id;
        await call(scope,'document.translate',{id,options});
        uploadId=undefined; refresh(n=>n+1); return;
      }
      if (!file) return;
      const {id} = await call(scope,'document.import',{name:file.name,size:file.size}) as {id:string};
      uploadId=id;
      for (let offset=0;offset<file.size;offset+=CHUNK) {
        scope.signal.throwIfAborted();
        const bytes=new Uint8Array(await file.slice(offset,offset+CHUNK).arrayBuffer());
        let binary=''; for (const byte of bytes) binary+=String.fromCharCode(byte);
        await call(scope,'document.append',{id,offset,base64:btoa(binary)});
        setProgress(Math.round(100*(offset+bytes.length)/file.size));
      }
      await call(scope,'document.translate',{id,options});
      uploadId=undefined; refresh(n=>n+1);
    } catch(e) {
      if (!scope.signal.aborted) { setError(errorText(e)); if(uploadId) await call(scope,'document.cancel',{id:uploadId}).catch(()=>undefined); }
    } finally { setProgress(null); }
  }
  async function download(entry:Entry, edition:'mono'|'dual') {
    if(!scope) return;
    try {
      if (native) { await call(scope, 'document.export', { id: entry.id, edition }); return; }
      const chunks: ArrayBuffer[]=[]; let offset=0;
      for (;;) {
        scope.signal.throwIfAborted();
        const result=await call(scope,'document.read',{id:entry.id,edition,offset}) as {base64:string;done:boolean};
        const bytes=Uint8Array.from(atob(result.base64), c=>c.charCodeAt(0)); chunks.push(bytes.buffer); offset+=bytes.length;
        if(result.done) break;
      }
      scope.signal.throwIfAborted();
      const url=URL.createObjectURL(new Blob(chunks,{type:'application/pdf'}));
      const link=document.createElement('a'); link.href=url; link.download=entry.name.replace(/\.[^.]+$/,'')+'-'+edition+'.pdf'; link.click(); setTimeout(()=>URL.revokeObjectURL(url),1500);
    } catch(e) { if(!scope.signal.aborted) setError(errorText(e)); }
  }
  const stateLabels: Record<string,string>={uploading:t('Uploading','正在上传'),translating:t('Translating','正在翻译'),completed:t('Ready','已完成'),failed:t('Failed','失败'),canceled:t('Stopped','已停止')};
  return <main className="papers"><header><p className="brand">PDFMathTranslate</p>
    <button onClick={()=>setSettings(!settings)}>{t(settings?'Close models':'Models', settings?'关闭模型设置':'模型设置')}</button></header>
    {settings && scope && <section className="card"><AppModelConfigSurface scope={scope} appId="io.github.nimiplatform.pdfmathtranslate" capabilityContracts={capabilityContracts} language={language}/></section>}
    <h1>{t('Translate a paper','翻译论文')}</h1>
    <p>{t('Keep formulas and figures in place. Export a translated PDF or compare it page by page with the original.','保留公式和图表，导出单语译文，或逐页对照原文与译文。')}</p>
    <section className="card">{native && <div className="source-choice" role="group" aria-label={t('Document source','文档来源')}>
      <button aria-pressed={inputType==='file'} onClick={()=>setInputType('file')}>{t('File','本地文件')}</button>
      <button aria-pressed={inputType==='link'} onClick={()=>setInputType('link')}>{t('PDF link','PDF 链接')}</button></div>}
      {inputType==='link' ? <label>{t('Public PDF link','公开 PDF 链接')}<input type="url" value={link} placeholder="https://" onChange={e=>setLink(e.target.value)}/></label> : <label className="file">{t('Source document','原始文档')}<input type="file" accept=".pdf,.doc,.docx" onChange={e=>setFile(e.target.files?.[0]??null)} /></label>}
      {preview && inputType==='file' && <details><summary>{t('Preview original PDF','预览原文')}</summary><iframe title={t('Original PDF','原始 PDF')} src={preview} className="pdf-preview"/></details>}
      <div className="fields">{[[t('From','原文语言'),source,setSource],[t('To','译文语言'),target,setTarget]].map(([label,value,update])=><label key={String(label)}>{String(label)}<select value={String(value)} onChange={e=>(update as typeof setSource)(e.target.value)}>{languages.map(([code,name])=><option key={code} value={code}>{name}</option>)}</select></label>)}
      <label>{t('Pages','页码')}<input value={pages} onChange={e=>setPages(e.target.value)} placeholder={t('All pages','全部页面')} /></label></div>
      <details><summary>{t('Translation settings','翻译选项')}</summary>
        <div className="fields"><label>{t('Layout','版面处理')}<select value={mode} onChange={e=>setMode(e.target.value)}><option value="fast">{t('Detect layout and scanned text','检测版面和扫描文字')}</option><option value="ultrafast">{t('Use embedded PDF text','使用 PDF 已有文字')}</option><option value="precise">{t('Precise typesetting (experimental)','精细排版（实验性）')}</option></select></label>
        <label>{t('Translation threads','翻译线程')}<input type="number" min={1} max={32} value={threads} onChange={e=>setThreads(Number(e.target.value))}/></label></div>
        <label>{t('Custom prompt','自定义提示词')}<textarea value={prompt} onChange={e=>setPrompt(e.target.value)} placeholder={t('Use $text for the paragraph and $lang_out for the target language.','用 $text 表示段落，$lang_out 表示目标语言。')}/></label>
        <div className="fields"><label>{t('Formula font pattern','公式字体正则')}<input value={vfont} onChange={e=>setFont(e.target.value)}/></label><label>{t('Formula character pattern','公式字符正则')}<input value={vchar} onChange={e=>setChar(e.target.value)}/></label></div>
        <label className="check-option"><input type="checkbox" checked={skipSubsetFonts} onChange={e=>setSkipFonts(e.target.checked)}/>{t('Keep full fonts in the output','输出文件保留完整字体')}</label>
        <label className="check-option"><input type="checkbox" checked={ignoreCache} onChange={e=>setIgnoreCache(e.target.checked)}/>{t('Translate again without cached paragraphs','重新翻译，不读取段落缓存')}</label>
      </details>
      <button className="primary" disabled={!scope || (inputType === 'file' ? !file : !link.trim()) || progress!==null} onClick={()=>void submit()}>{progress===null?t('Translate document','开始翻译'):t('Uploading','正在上传')+' '+progress+'%'}</button></section>
    {error && <p className="error" role="alert">{error}</p>}
    <h2>{t('Your documents','我的文档')}</h2>
    {entries.length===0 && <p>{t('Imported documents and their translations appear here.','导入的文档和生成的译文会显示在这里。')}</p>}
    {entries.map(entry=><article className="entry" key={entry.id}><div><strong>{entry.name}</strong><small>{stateLabels[entry.state]} {entry.error}</small></div>
      {entry.state==='completed' && <div><button onClick={()=>void download(entry,'mono')}>{t('Translated PDF','单语 PDF')}</button><button onClick={()=>void download(entry,'dual')}>{t('Bilingual PDF','双语 PDF')}</button></div>}
      {entry.state==='translating' && scope && <button onClick={()=>void call(scope,'document.cancel',{id:entry.id}).then(()=>refresh(n=>n+1)).catch(e=>setError(errorText(e)))}>{t('Stop','停止')}</button>}
    </article>)}
  </main>;
}
