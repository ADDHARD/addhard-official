import {articleFormat} from '../ADDHARD/note/article-format.js';
const {headings,validMarks,validColors,isColor,categories,calloutTones,boothProduct,boothMetadata}=articleFormat();
const ID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const NOTE_PART_SIZE=8*1024*1024;
const LIMIT=8_000_000_000;
const MAX_VIDEO=500_000_000, MAX_IMAGE=10_000_000;
const statuses=new Set(['save','private','unpublish','publish']);
const cats=new Set(categories);
const texts=new Set(['p','h2','h3','list','link','callout']);
const types=new Set(['video/mp4','image/png','image/webp','image/jpeg']);
const send=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const fail=(error,status=400)=>send({error},status);
const stmt=(db,sql,...binds)=>db.prepare(sql).bind(...binds);
const pack=row=>({id:row.id,draft:JSON.parse(row.draft_json),live:row.live_json?JSON.parse(row.live_json):null,updated:row.updated,revision:row.revision});
const pathUrl=s=>{try{const u=new URL(s);return ['http:','https:'].includes(u.protocol)}catch{return false}};
const str=(s,max)=>typeof s==='string'&&s.length<=max;
const clean=(s,max)=>str(s,max)?s:'';
const mediaKey=id=>'note/'+id;
const cleanDraft=(id,raw)=>{
 if(!raw||raw.id!==id||!str(raw.title,120)||!str(raw.author,50)||!str(raw.excerpt,180)||!cats.has(raw.cat)||!Array.isArray(raw.blocks)||raw.blocks.length>120)throw new Error('記事の形式を確認してください。');
 if(raw.coverId&&!ID.test(raw.coverId))throw new Error('カバー画像を確認してください。');
 const ids=new Set();
 const blocks=raw.blocks.map(b=>{
  if(!b||!ID.test(b.id)||ids.has(b.id)||!['image','video','toc','booth','divider',...texts].includes(b.type))throw new Error('本文ブロックを確認してください。');
  ids.add(b.id);
  if(b.type==='divider')return {id:b.id,type:b.type};
  if(b.type==='toc'){
   if(!Array.isArray(b.targets??[])||(b.targets?.length??0)>120)throw new Error('目次の項目を確認してください。');
   return {id:b.id,type:b.type,targets:b.targets??[]};
  }
  if(b.type==='booth'){
   const product=boothProduct(b.href);
   if(!product&&b.href)throw new Error('BOOTHの商品ページURLを確認してください。');
   return {id:b.id,type:b.type,href:product?.href||'',...(product?{card:boothMetadata(b.card,product.id)}:{})};
  }
  if(texts.has(b.type)){
   if(!str(b.text,15000))throw new Error('本文が長すぎます。');
   if(b.type==='link'&&b.href&&!pathUrl(b.href))throw new Error('http:// または https:// のリンクを入力してください。');
   if(b.type!=='link'&&b.marks!==undefined&&!validMarks(b.marks,b.text.length))throw new Error('文字の装飾を確認してください。');
   if(b.type!=='link'&&b.colors!==undefined&&!validColors(b.colors,b.text.length))throw new Error('文字色を確認してください。');
   if(b.type==='callout'&&b.tone!==undefined&&!Object.hasOwn(calloutTones,b.tone))throw new Error('囲み枠の背景色を確認してください。');
   if(b.type==='callout'&&b.background!==undefined&&!isColor(b.background))throw new Error('囲み枠の背景色を確認してください。');
   return {id:b.id,type:b.type,text:b.text,...(b.type==='callout'?{tone:b.tone??'dark',...(b.background?{background:b.background.toLowerCase()}:{})}:{}),...(b.type==='link'?{href:clean(b.href,2000)}:{...(b.marks?.length?{marks:b.marks}:{}),...(b.colors?.length?{colors:b.colors.map(([s,e,c])=>[s,e,c.toLowerCase()])}:{})})};
  }
  if(b.mediaId&&!ID.test(b.mediaId))throw new Error('添付ファイルを確認してください。');
  return {id:b.id,type:b.type,mediaId:b.mediaId||null,caption:clean(b.caption,600),alt:clean(b.alt,300),filename:clean(b.filename,250)};
 });
 const headingIds=headings(blocks).map(b=>b.id);
 for(const b of blocks)if(b.type==='toc')b.targets=headingIds.filter(id=>b.targets.includes(id));
 return {id,title:raw.title,author:raw.author,cat:raw.cat,excerpt:raw.excerpt,coverId:raw.coverId||null,coverFilename:clean(raw.coverFilename,250),date:null,blocks};
};

const tables=[
 'CREATE TABLE IF NOT EXISTS note_articles (id TEXT PRIMARY KEY, draft_json TEXT NOT NULL, live_json TEXT, published_at TEXT, updated TEXT NOT NULL, revision INTEGER NOT NULL)',
 'CREATE TABLE IF NOT EXISTS note_featured (slot INTEGER PRIMARY KEY CHECK(slot=1), article_id TEXT NOT NULL)',
 'CREATE TABLE IF NOT EXISTS note_media (id TEXT PRIMARY KEY, mime TEXT NOT NULL, size INTEGER NOT NULL, state TEXT NOT NULL, upload_id TEXT, created INTEGER NOT NULL)',
 'CREATE TABLE IF NOT EXISTS note_parts (media_id TEXT NOT NULL, part INTEGER NOT NULL, etag TEXT NOT NULL, PRIMARY KEY(media_id,part))',
 'CREATE TABLE IF NOT EXISTS note_trash (article_id TEXT PRIMARY KEY, deleted_at TEXT NOT NULL)',
 'CREATE TRIGGER IF NOT EXISTS note_hide_on_trash AFTER INSERT ON note_trash BEGIN UPDATE note_articles SET live_json=NULL,published_at=NULL,draft_json=json_set(draft_json,\'$.date\',NULL),revision=revision+1 WHERE id=NEW.article_id; DELETE FROM note_featured WHERE article_id=NEW.article_id; END',
 'CREATE TRIGGER IF NOT EXISTS note_unpin_on_hide AFTER UPDATE OF live_json ON note_articles WHEN NEW.live_json IS NULL BEGIN DELETE FROM note_featured WHERE article_id=NEW.id; END'
];
const initialized=new WeakMap();
export function initNote(db){
 let migration=initialized.get(db);
 if(!migration){migration=db.batch(tables.map(sql=>db.prepare(sql))).catch(error=>{initialized.delete(db);throw error});initialized.set(db,migration);}
 return migration;
}
async function getFeatured(db){
 return (await db.prepare('SELECT n.article_id FROM note_featured n JOIN note_articles a ON a.id=n.article_id WHERE a.live_json IS NOT NULL').first())?.article_id||null;
}
async function confirmMedia(db,draft){
 const files=[...[draft.coverId].filter(Boolean).map(id=>[id,'image/']),...draft.blocks.filter(b=>b.mediaId).map(b=>[b.mediaId,b.type==='video'?'video/':'image/'])];
 for(let i=0;i<files.length;i+=50){
  const group=files.slice(i,i+50);
  const rows=(await stmt(db,'SELECT id,mime FROM note_media WHERE state=? AND id IN ('+group.map(()=>'?').join(',')+')','ready',...group.map(x=>x[0])).all()).results;
  if(group.some(([id,mime])=>!rows.some(r=>r.id===id&&r.mime.startsWith(mime))))throw new Error('アップロードが完了していない添付があります。');
 }
}
async function setArticle(req,db,id){
 const {action,draft:raw,revision}=await req.json();
 if(!statuses.has(action)||!Number.isSafeInteger(revision)||revision<0)return fail('記事の更新情報を確認してください。');
 const old=await stmt(db,'SELECT a.*,t.article_id AS trashed FROM note_articles a LEFT JOIN note_trash t ON t.article_id=a.id WHERE a.id=?',id).first();
 if(old?.trashed)return fail('この記事はゴミ箱にあります。復元してから編集してください。',409);
 if((old?.revision||0)!==revision)return fail('別の画面で更新されています。再読み込みしてください。',409);
 const draft=cleanDraft(id,raw);
 const stamp=new Date().toISOString();
 let live=old?.live_json||null, published=old?.published_at||null;
 if(action==='publish'){
  if(!draft.title.trim()||!draft.blocks.some(b=>b.mediaId||(b.type==='link'?b.href&&b.text.trim():b.type==='booth'?b.href:b.text?.trim())))return fail('公開前にタイトルと本文を入力してください。');
  await confirmMedia(db,draft);
  published=published||stamp;
  draft.date=published;
  live=JSON.stringify({...draft,stamp:published});
 }else if(['unpublish','private'].includes(action)){live=null;published=null}
 else draft.date=published;
 const saved=old
  ? await stmt(db,'UPDATE note_articles SET draft_json=?,live_json=?,published_at=?,updated=?,revision=revision+1 WHERE id=? AND revision=? RETURNING *',JSON.stringify(draft),live,published,stamp,id,revision).first()
  : await stmt(db,'INSERT INTO note_articles VALUES (?,?,?,?,?,1) ON CONFLICT(id) DO NOTHING RETURNING *',id,JSON.stringify(draft),live,published,stamp).first();
 return saved?send({row:pack(saved),featuredId:await getFeatured(db)}):fail('別の画面で更新されています。',409);
}
async function trashArticle(req,db,id){
 const {revision}=await req.json();
 if(!Number.isSafeInteger(revision)||revision<1)return fail('記事の更新番号を確認してください。');
 const now=new Date().toISOString();
 const removed=await stmt(db,'INSERT INTO note_trash SELECT id,? FROM note_articles WHERE id=? AND revision=? ON CONFLICT(article_id) DO NOTHING RETURNING article_id',now,id,revision).first();
 if(!removed)return fail('記事の状態が変わりました。再読み込みしてください。',409);
 return send({deletedAt:now,featuredId:await getFeatured(db)});
}
async function restoreArticle(db,id){
 const restored=await stmt(db,'DELETE FROM note_trash WHERE article_id=? RETURNING article_id',id).first();
 if(!restored)return fail('ゴミ箱に記事がありません。再読み込みしてください。',409);
 const row=await stmt(db,'SELECT * FROM note_articles WHERE id=?',id).first();
 const result=pack(row);result.draft.date=null;
 return send({row:result});
}
const validHeader=(mime,b)=>{
 if(mime==='video/mp4')return b.length>=12&&String.fromCharCode(...b.slice(4,8))==='ftyp';
 if(mime==='image/png')return b.length>=8&&[137,80,78,71,13,10,26,10].every((x,i)=>b[i]===x);
 if(mime==='image/jpeg')return b.length>=3&&b[0]===255&&b[1]===216&&b[2]===255;
 return b.length>=12&&String.fromCharCode(...b.slice(0,4))==='RIFF'&&String.fromCharCode(...b.slice(8,12))==='WEBP';
};
async function mediaInit(req,db,bucket){
 const {size,mime}=await req.json();
 if(!types.has(mime)||!Number.isSafeInteger(size)||size<12||size>(mime==='video/mp4'?MAX_VIDEO:MAX_IMAGE))return fail('ファイル形式またはサイズを確認してください。');
 const id=crypto.randomUUID();
 const pending=await stmt(db,"INSERT INTO note_media (id,mime,size,state,created) SELECT ?,?,?,'pending',? WHERE (SELECT COALESCE(SUM(size),0) FROM note_media)+?<=? RETURNING id",id,mime,size,Date.now(),size,LIMIT).first();
 if(!pending)return fail('NOTEのメディア保存上限に達しました。',409);
 try{
  const upload=await bucket.createMultipartUpload(mediaKey(id),{httpMetadata:{contentType:mime}});
  await stmt(db,'UPDATE note_media SET upload_id=? WHERE id=?',upload.uploadId,id).run();
  return send({id,partSize:NOTE_PART_SIZE});
 }catch(e){await stmt(db,'DELETE FROM note_media WHERE id=?',id).run();throw e;}
}
async function mediaPart(req,db,bucket,id,n){
 const m=await stmt(db,'SELECT * FROM note_media WHERE id=?',id).first();
 if(!m||m.state!=='pending'||!m.upload_id)return fail('アップロードが見つかりません。',404);
 const size=Math.min(NOTE_PART_SIZE,m.size-(n-1)*NOTE_PART_SIZE);
 if(n<1||size<1||Number(req.headers.get('content-length'))!==size)return fail('送信したデータ量が一致しません。');
 const body=await req.arrayBuffer();
 if(body.byteLength!==size||(n===1&&!validHeader(m.mime,new Uint8Array(body,0,Math.min(12,size)))))return fail('ファイルの内容と形式が一致しません。');
 const part=await bucket.resumeMultipartUpload(mediaKey(id),m.upload_id).uploadPart(n,body);
 await stmt(db,'INSERT INTO note_parts VALUES (?,?,?) ON CONFLICT(media_id,part) DO UPDATE SET etag=excluded.etag',id,n,part.etag).run();
 return send({ok:true});
}
async function mediaComplete(db,bucket,id){
 const m=await stmt(db,'SELECT * FROM note_media WHERE id=?',id).first();
 if(!m||!m.upload_id)return fail('アップロードが見つかりません。',404);
 if(m.state==='ready')return send({id});
 const parts=(await stmt(db,'SELECT part,etag FROM note_parts WHERE media_id=? ORDER BY part',id).all()).results;
 if(parts.length!==Math.ceil(m.size/NOTE_PART_SIZE)||parts.some((p,i)=>p.part!==i+1))return fail('未送信の部分があります。',409);
 // A completion whose database update was interrupted is safe to retry.
 const existing=await bucket.head(mediaKey(id));
 const object=existing||await bucket.resumeMultipartUpload(mediaKey(id),m.upload_id).complete(parts.map(p=>({partNumber:p.part,etag:p.etag})));
 if(object.size!==m.size)return fail('保存サイズを確認できませんでした。',409);
 await stmt(db,"UPDATE note_media SET state='ready' WHERE id=?",id).run();
 return send({id});
}
async function mediaAbort(db,bucket,id){
 const m=await stmt(db,'SELECT * FROM note_media WHERE id=?',id).first();
 if(!m||m.state==='ready')return send({ok:true});
 if(m.upload_id){try{await bucket.resumeMultipartUpload(mediaKey(id),m.upload_id).abort()}catch{if(await bucket.head(mediaKey(id)))return fail('保存済みのため、削除は行いません。',409);throw new Error('中断を確認できませんでした。')}}
 await db.batch([stmt(db,'DELETE FROM note_parts WHERE media_id=?',id),stmt(db,"DELETE FROM note_media WHERE id=? AND state='pending'",id)]);
 return send({ok:true});
}
function rangeFor(header,size){
 if(!header)return null;
 const x=header.match(/^bytes=(\d*)-(\d*)$/);if(!x||(!x[1]&&!x[2]))return false;
 const start=x[1]?Number(x[1]):Math.max(0,size-Number(x[2]));
 const end=x[1]&&x[2]?Math.min(size-1,Number(x[2])):size-1;
 return Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&start<=end&&end<size?{offset:start,length:end-start+1}:false;
}
async function readMedia(req,db,bucket,id,signedIn){
 const publicUse=signedIn||await stmt(db,`SELECT 1 AS found FROM note_articles WHERE live_json IS NOT NULL AND (json_extract(live_json,'$.coverId')=? OR EXISTS(SELECT 1 FROM json_each(live_json,'$.blocks') b WHERE json_extract(b.value,'$.mediaId')=?)) LIMIT 1`,id,id).first();
 if(!publicUse||!bucket)return fail('ファイルが見つかりません。',404);
 const m=await stmt(db,"SELECT mime,size FROM note_media WHERE id=? AND state='ready'",id).first();
 if(!m)return fail('ファイルが見つかりません。',404);
 const headers={'Accept-Ranges':'bytes','Content-Type':m.mime,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
 const range=rangeFor(req.headers.get('range'),m.size);
 if(range===false)return new Response(null,{status:416,headers:{...headers,'Content-Range':'bytes */'+m.size}});
 if(range)headers['Content-Range']='bytes '+range.offset+'-'+(range.offset+range.length-1)+'/'+m.size;
 headers['Content-Length']=String(range?.length??m.size);
 const object=req.method==='HEAD'?await bucket.head(mediaKey(id)):await bucket.get(mediaKey(id),range?{range}:undefined);
 return object?new Response(req.method==='HEAD'?null:object.body,{status:range?206:200,headers}):fail('ファイルが見つかりません。',404);
}
// Verified public metadata for specifically reported cards, not an alternate
// request around BOOTH's access controls.
const boothPublicSnapshots=new Map([
 ['maisondarc.booth.pm/5572679',{
  href:'https://maisondarc.booth.pm/items/5572679',
  title:'♞C1 EXPANSION BIG SILHOUETTE MA1 & HOODIE SET♞',
  shop:'MAISONDARC.',
  description:'VRChatアバター向けの大きめのMA-1ジャケットとフーディーのセット。',
  image:'https://booth.pximg.net/10381146-5d7a-447b-b65f-c08de6424a27/i/5572679/78a05d46-aa8e-47c5-ae1a-c54db2a0ed65_base_resized.jpg'
 }]
]);
function decodeBoothMeta(value=''){
 const entities={amp:'&',quot:'"',apos:"'",lt:'<',gt:'>',nbsp:' '};
 return value.replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi,(match,key)=>{
  const k=key.toLowerCase();
  if(Object.hasOwn(entities,k))return entities[k];
  const n=k.startsWith('#x')?parseInt(k.slice(2),16):Number(k.slice(1));
  return n>0&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff)?String.fromCodePoint(n):match;
 });
}
function boothOgRestricted(meta){
 const flags=[meta.robots,meta.rating,meta['og:restrictions:age'],meta['og:restrictions:adult']].join(' ');
 return /noindex|noimageindex|adult|r-?18|over 18|(?:^|\s)18\+?(?:\s|$)/i.test(flags)||meta['og:restrictions:adult']==='true';
}
export function readBoothOg(meta,product){
 const page=boothProduct(decodeBoothMeta(meta['og:url']));
 if(!page||page.id!==product.id||meta['og:type']!=='product'||boothOgRestricted(meta))return null;
 const title=decodeBoothMeta(meta['og:title']);
 const split=title.match(/^(.*?)\s+-\s+(.+?)\s+-\s+BOOTH$/i);
 const card=boothMetadata({title:split?.[1]||title,shop:split?.[2],description:decodeBoothMeta(meta['og:description']),image:decodeBoothMeta(meta['og:image'])},product.id);
 return card.title&&card.image?{href:page.href,card}:null;
}
async function fetchBoothOg(product,signal){
 const response=await fetch(product.href,{headers:{Accept:'text/html'},redirect:'manual',signal});
 if(!response.ok||!response.body||!response.headers.get('content-type')?.includes('text/html')){
  if(response.body)void response.body.cancel().catch(()=>{});
  return {status:response.status};
 }
 const meta=Object.create(null);
 const transformed=new HTMLRewriter().on('head meta',{
  element(el){
   const key=(el.getAttribute('property')||el.getAttribute('name')||'').toLowerCase();
   if((key.startsWith('og:')||key==='rating'||key==='robots')&&!Object.hasOwn(meta,key))
    meta[key]=(el.getAttribute('content')||'').slice(0,6000);
  }
 }).transform(response);
 const reader=transformed.body.getReader();
 let size=0;
 for(;;){
  const {done,value}=await reader.read();
  if(done)break;
  if((size+=value.byteLength)>1024*1024){await reader.cancel();return {status:413}}
 }
 return boothOgRestricted(meta)?{status:451}:{status:200,card:readBoothOg(meta,product)};
}
async function fetchBoothCard(req){
 const product=boothProduct(new URL(req.url).searchParams.get('url'));
 if(!product)return fail('BOOTHの商品ページURLを入力してください。');
 // Both URLs refer to the same numeric product on BOOTH. Never follow redirects.
 const canonical='https://booth.pm/ja/items/'+product.id+'.json';
 const urls=product.host==='booth.pm'?[canonical]:['https://'+product.host+'/items/'+product.id+'.json',canonical];
 const abort=new AbortController(), timer=setTimeout(()=>abort.abort(),8500);
 let reason='unavailable';
 try{
  // Prefer the public sharing tags, the same publisher-provided fields used by
  // link cards. No cookies, impersonation or redirect following.
  if(typeof HTMLRewriter==='function'){
   let og;
   try{og=await fetchBoothOg(product,abort.signal)}catch{}
   if(og?.card)return send(og.card);
   if([401,403,429,451].includes(og?.status)){
    const saved=og.status===403&&boothPublicSnapshots.get(product.host+'/'+product.id);
    if(saved)return send({href:saved.href,card:boothMetadata(saved,product.id)});
    console.warn('NOTE BOOTH OGP:',og.status);
    return fail('BOOTHから商品情報を取得できませんでした。「カードを手入力」から追加できます。',502);
   }
  }
  for(const url of urls){
   let response;
   try{response=await fetch(url,{redirect:'manual',signal:abort.signal,headers:{Accept:'application/json'}})}
   catch{reason='network';if(abort.signal.aborted)break;continue}
   if(!response.ok||!response.body||!response.headers.get('content-type')?.includes('application/json')){
    reason='upstream '+response.status;
    if(response.body)void response.body.cancel().catch(()=>{});
    if([401,403,429].includes(response.status))break;
    continue;
   }
   const reader=response.body.getReader(), decoder=new TextDecoder();
   let size=0, body='', oversized=false;
   for(;;){
    const {done,value}=await reader.read();if(done)break;
    if((size+=value.byteLength)>512*1024){await reader.cancel();oversized=true;break}
    body+=decoder.decode(value,{stream:true});
   }
   if(oversized){reason='too large';continue}
   let data;
   try{data=JSON.parse(body+decoder.decode())}catch{reason='invalid JSON';continue}
   if(data?.is_adult||data?.is_placeholder){reason='item unavailable';break}
   if(String(data?.id)!==product.id||!data.name){reason='no item metadata';continue}
   const link=boothProduct(data.url);
   const card=boothMetadata({title:data.name,description:data.description,shop:data.shop?.name,image:data.images?.[0]?.original},product.id);
   return send({href:link?.id===product.id?link.href:product.href,card});
  }
 }catch{reason=abort.signal.aborted?'timeout':'read error'}
 finally{clearTimeout(timer)}
 if(reason==='upstream 403'){
  const saved=boothPublicSnapshots.get(product.host+'/'+product.id);
  if(saved)return send({href:saved.href,card:boothMetadata(saved,product.id)});
 }
 console.warn('NOTE BOOTH lookup:',reason);
 return fail('BOOTHから商品情報を取得できませんでした。「カードを手入力」から追加できます。',502);
}
export async function noteApi(req,{db,bucket},signedIn){
 const path=new URL(req.url).pathname, method=req.method;
 const m=path.match(/^\/api\/note\/media\/([a-f0-9-]+)(?:\/(part\/(\d+)|complete|abort))?$/);
 const publicRead=method==='GET'&&path==='/api/note/public'||m&&!m[2]&&['GET','HEAD'].includes(method);
 if(!signedIn&&!publicRead)return fail('ログインしてください。',401);
 if(method==='GET'&&path==='/api/note/booth-card')return await fetchBoothCard(req);
 if(!db)return fail('NOTEの保存先が未設定です。',503);
 await initNote(db);
 if(method==='GET'&&path==='/api/note/public'){
  const rows=(await db.prepare('SELECT live_json FROM note_articles WHERE live_json IS NOT NULL ORDER BY published_at DESC,id DESC LIMIT 250').all()).results;
  return send({articles:rows.map(r=>JSON.parse(r.live_json)),featuredId:await getFeatured(db)});
 }
 if(method==='GET'&&path==='/api/note/admin'){
  const rows=(await db.prepare('SELECT * FROM note_articles a WHERE NOT EXISTS(SELECT 1 FROM note_trash t WHERE t.article_id=a.id) ORDER BY updated DESC LIMIT 250').all()).results;
  const trash=(await db.prepare("SELECT a.id,json_extract(a.draft_json,'$.title') AS title,t.deleted_at AS deletedAt FROM note_trash t JOIN note_articles a ON a.id=t.article_id ORDER BY t.deleted_at DESC").all()).results;
  return send({rows:rows.map(pack),trash,featuredId:await getFeatured(db),mediaEnabled:!!bucket});
 }
 const article=path.match(/^\/api\/note\/articles\/([a-f0-9-]+)$/);
 if(method==='PUT'&&article&&ID.test(article[1]))return await setArticle(req,db,article[1]);
 if(method==='DELETE'&&article&&ID.test(article[1]))return await trashArticle(req,db,article[1]);
 const restore=path.match(/^\/api\/note\/articles\/([a-f0-9-]+)\/restore$/);
 if(method==='POST'&&restore&&ID.test(restore[1]))return await restoreArticle(db,restore[1]);
 if(method==='PUT'&&path==='/api/note/featured'){
  const {id,enabled}=await req.json(); if(!ID.test(id)||typeof enabled!=='boolean')return fail('記事を確認してください。');
  if(enabled){const row=await stmt(db,'INSERT INTO note_featured SELECT 1,id FROM note_articles WHERE id=? AND live_json IS NOT NULL ON CONFLICT(slot) DO UPDATE SET article_id=excluded.article_id RETURNING article_id',id).first();if(!row)return fail('公開済みの記事だけを固定できます。',409)}
  else await stmt(db,'DELETE FROM note_featured WHERE article_id=?',id).run();
  return send({featuredId:await getFeatured(db)});
 }
 if(m&&ID.test(m[1])&&!m[2]&&['GET','HEAD'].includes(method))return readMedia(req,db,bucket,m[1],signedIn);
 if(!bucket)return fail('画像・動画の本番ストレージは未接続です。',503);
 if(method==='POST'&&path==='/api/note/media/init')return mediaInit(req,db,bucket);
 if(m&&ID.test(m[1])){
  if(method==='PUT'&&m[3])return mediaPart(req,db,bucket,m[1],Number(m[3]));
  if(method==='POST'&&m[2]==='complete')return mediaComplete(db,bucket,m[1]);
  if(method==='POST'&&m[2]==='abort')return mediaAbort(db,bucket,m[1]);
 }
 return fail('見つかりません。',404);
}