import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { createWriteStream } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const excluded = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0',8], ['10.0.0.0',8], ['100.64.0.0',10], ['127.0.0.0',8],
  ['169.254.0.0',16], ['172.16.0.0',12], ['192.0.0.0',24], ['192.0.2.0',24],
  ['192.168.0.0',16], ['198.18.0.0',15], ['198.51.100.0',24], ['203.0.113.0',24],
  ['224.0.0.0',4], ['240.0.0.0',4],
] as const) excluded.addSubnet(network, prefix, 'ipv4');
const globalIPv6 = new BlockList();
globalIPv6.addSubnet('2000::', 3, 'ipv6');
excluded.addSubnet('2001:db8::',32,'ipv6');
excluded.addSubnet('2002::',16,'ipv6');
excluded.addSubnet('2001::',32,'ipv6');

function isPublic(address: string) {
  const family = isIP(address) === 6 ? 'ipv6' : 'ipv4';
  return (family !== 'ipv6' || globalIPv6.check(address, family)) && !excluded.check(address, family);
}

/** A native user's public PDF link. Resolve and pin each redirect's address before connecting. */
export async function importPdfLink(raw: string, destination: string, limit: number, signal: AbortSignal) {
  let url = new URL(raw);
  for (let redirects=0; redirects<=5; redirects++) {
    signal.throwIfAborted();
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) throw new Error('Use a public HTTPS PDF link.');
    const hostname = url.hostname.replace(/^\[|\]$/g,'');
    const addresses = await lookup(hostname, { all: true });
    if (!addresses.length || addresses.some(row=>!isPublic(row.address))) throw new Error('The link must point to a public document server.');
    const address=addresses[0];
    const response=await new Promise<import('node:http').IncomingMessage>((resolve,reject)=>{
      const request=get(url, { signal, agent:false, family:address.family, headers:{Accept:'application/pdf'},
        lookup: (_name,_options,done) => done(null,address.address,address.family),
      },resolve);
      request.setTimeout(30000,()=>request.destroy(new Error('Document download timed out')));
      request.on('error',reject);
    });
    const status=response.statusCode ?? 0;
    if ([301,302,303,307,308].includes(status) && response.headers.location) {
      response.destroy(); url = new URL(response.headers.location,url); continue;
    }
    if (status!==200) { response.destroy(); throw new Error('Document server returned HTTP '+status); }
    let size=0;
    const header: Buffer[]=[]; let headerBytes=0;
    const measure=new Transform({transform(chunk:Buffer,_encoding,callback){
      size+=chunk.length;
      if(size>limit){callback(new Error('PDF exceeds the import size limit'));return;}
      if(headerBytes<1024){const part=chunk.subarray(0,1024-headerBytes);header.push(part);headerBytes+=part.length;}
      callback(null,chunk);
    }});
    await pipeline(response,measure,createWriteStream(destination,{flags:'wx',mode:0o600}),{signal});
    if(!Buffer.concat(header).includes(Buffer.from('%PDF-'))) throw new Error('The link did not return a PDF document.');
    const leaf=decodeURIComponent(url.pathname.split('/').at(-1)||'document').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').slice(0,225);
    return { name:/\.pdf$/i.test(leaf)?leaf:(leaf||'document')+'.pdf', size };
  }
  throw new Error('The document link redirected too many times.');
}
