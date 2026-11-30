import {articleFormat} from '../ADDHARD/note/article-format.js';
const {headings,validMarks,validColors}=articleFormat();
const ID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const NOTE_PART_SIZE=8*1024*1024;
const LIMIT=8_000_000_000;
const MAX_VIDEO=500_000_000, MAX_IMAGE=10_000_000;
const statuses=new Set(['save','private','unpublish','publish']);
const cats=new Set(['導入ガイド','改変のコツ','制作ノート']);
const texts=new Set(['p','h2','h3','list','link']);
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
  if(!b||!ID.test(b.id)||ids.has(b.id)||!['image','video','toc',...texts].includes(b.type))throw new Error('本文ブロックを確認してください。');
  ids.add(b.id);
  if(b.type==='toc'){
   if(!Array.isArray(b.targets??[])||(b.targets?.length??0)>120)throw new Error('目次の項目を確認してください。');
   return {id:b.id,type:b.type,targets:b.targets??[]};
  }
  if(texts.has(b.type)){
   if(!str(b.text,15000))throw new Error('本文が長すぎます。');
   if(b.type==='link'&&b.href&&!pathUrl(b.href))throw new Error('http:// または https:// のリンクを入力してください。');
   if(b.type!=='link'&&b.marks!==undefined&&!validMarks(b.marks,b.text.length))throw new Error('文字の装飾を確認してください。');
   if(b.type!=='link'&&b.colors!==undefined&&!validColors(b.colors,b.text.length))throw new Error('文字色を確認してください。');
   return {id:b.id,type:b.type,text:b.text,...(b.type==='link'?{href:clean(b.href,2000)}:{...(b.marks?.length?{marks:b.marks}:{}),...(b.colors?.length?{colors:b.colors.map(([s,e,c])=>[s,e,c.toLowerCase()])}:{})})};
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
 const old=await stmt(db,'SELECT * FROM note_articles WHERE id=?',id).first();
 if((old?.revision||0)!==revision)return fail('別の画面で更新されています。再読み込みしてください。',409);
 const draft=cleanDraft(id,raw);
 const stamp=new Date().toISOString();
 let live=old?.live_json||null, published=old?.published_at||null;
 if(action==='publish'){
  if(!draft.title.trim()||!draft.blocks.some(b=>b.mediaId||(b.type==='link'?b.href&&b.text.trim():b.text?.trim())))return fail('公開前にタイトルと本文を入力してください。');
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
export async function noteApi(req,{db,bucket},signedIn){
 const path=new URL(req.url).pathname, method=req.method;
 const m=path.match(/^\/api\/note\/media\/([a-f0-9-]+)(?:\/(part\/(\d+)|complete|abort))?$/);
 const publicRead=method==='GET'&&path==='/api/note/public'||m&&!m[2]&&['GET','HEAD'].includes(method);
 if(!signedIn&&!publicRead)return fail('ログインしてください。',401);
 if(!db)return fail('NOTEの保存先が未設定です。',503);
 await initNote(db);
 if(method==='GET'&&path==='/api/note/public'){
  const rows=(await db.prepare('SELECT live_json FROM note_articles WHERE live_json IS NOT NULL ORDER BY published_at DESC,id DESC LIMIT 250').all()).results;
  return send({articles:rows.map(r=>JSON.parse(r.live_json)),featuredId:await getFeatured(db)});
 }
 if(method==='GET'&&path==='/api/note/admin'){
  const rows=(await db.prepare('SELECT * FROM note_articles ORDER BY updated DESC LIMIT 250').all()).results;
  return send({rows:rows.map(pack),featuredId:await getFeatured(db),mediaEnabled:!!bucket});
 }
 const article=path.match(/^\/api\/note\/articles\/([a-f0-9-]+)$/);
 if(method==='PUT'&&article&&ID.test(article[1]))return await setArticle(req,db,article[1]);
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