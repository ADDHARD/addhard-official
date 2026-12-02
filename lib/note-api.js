import {articleFormat} from '../ADDHARD/note/article-format.js';
const {headings,validMarks,validColors,isColor,categories,calloutTones,linkCardTarget,linkCardMetadata}=articleFormat();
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
class ArticleInputError extends Error {}
const articleIssue=message=>{throw new ArticleInputError(message)};
const articleText=(value,max,label)=>{
 if(typeof value!=='string')articleIssue(label+'を文字で入力してください。');
 if(value.length>max)articleIssue(label+'は'+max+'文字までです（現在'+value.length+'文字）。');
};
const conflict='別の画面で先に保存されたため、上書きしませんでした。未保存の内容をコピーしてから再読み込みしてください。';
const cleanDraft=(id,raw)=>{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))articleIssue('記事データが送られていません。未保存の内容を控えてから編集画面を開き直してください。');
 if(raw.id!==id)articleIssue('編集中の記事と保存先の記事IDが一致しません。未保存の内容を控えてから記事を開き直してください。');
 articleText(raw.title,120,'記事タイトル');
 articleText(raw.author,50,'著者名');
 articleText(raw.excerpt,180,'概要');
 if(!cats.has(raw.cat))articleIssue('カテゴリが未選択か、現在使えないカテゴリです。一覧から選び直してください。');
 if(!Array.isArray(raw.blocks))articleIssue('本文のブロック一覧が送られていません。未保存の内容を控えてから記事を開き直してください。');
 if(raw.blocks.length>120)articleIssue('本文のブロックは120個までです（現在'+raw.blocks.length+'個）。本文の枠をまとめるか、記事を分けてください。');
 if(raw.coverId&&!ID.test(raw.coverId))articleIssue('カバー画像の登録情報が無効です。画像を選び直してください。');
 const ids=new Set();
 const blocks=raw.blocks.map((b,index)=>{
  const label=(index+1)+'番目のブロック';
  const issue=message=>articleIssue(label+'：'+message);
  if(!b||!ID.test(b.id)||!['image','video','toc','booth','divider',...texts].includes(b.type))issue('種類または登録情報が無効です。内容を控えてから追加し直してください。');
  if(ids.has(b.id))issue('ほかのブロックとIDが重複しています。内容を控えてから追加し直してください。');
  ids.add(b.id);
  if(b.type==='divider')return {id:b.id,type:b.type};
  if(b.type==='toc'){
   if(!Array.isArray(b.targets??[])||(b.targets?.length??0)>120)issue('目次の見出しが無効、または120件を超えています。見出しを選び直してください。');
   return {id:b.id,type:b.type,targets:b.targets??[]};
  }
  if(b.type==='booth'){
   const product=linkCardTarget(b.href);
   if(!product&&b.href)issue('リンクカードのURLが無効です。http:// または https:// で始まる正しいURL（2000文字以下）を入力してください。');
   return {id:b.id,type:b.type,href:product?.href||'',...(product?{card:linkCardMetadata(b.card,product)}:{})};
  }
  if(texts.has(b.type)){
   articleText(b.text,15000,label+'の文字');
   if(b.type==='link'&&b.href&&(!str(b.href,2000)||!pathUrl(b.href)))issue('リンクのURLが無効です。http:// または https:// で始まるURL（2000文字以下）を入力してください。');
   if(b.type!=='link'&&b.marks!==undefined&&!validMarks(b.marks,b.text.length))issue('太字・下線の範囲が無効です。文字装飾を付け直してください。');
   if(b.type!=='link'&&b.colors!==undefined&&!validColors(b.colors,b.text.length))issue('文字色または色を付けた範囲が無効です。文字色を付け直してください。');
   if(b.type==='callout'&&b.tone!==undefined&&!Object.hasOwn(calloutTones,b.tone))issue('囲み枠の背景色が無効です。色を選び直してください。');
   if(b.type==='callout'&&b.background!==undefined&&!isColor(b.background))issue('囲み枠の背景色が無効です。色を選び直してください。');
   return {id:b.id,type:b.type,text:b.text,...(b.type==='list'&&b.listStyle==='numbered'?{listStyle:'numbered'}:{}),...(b.type==='callout'?{tone:b.tone??'dark',...(b.background?{background:b.background.toLowerCase()}:{})}:{}),...(b.type==='link'?{href:clean(b.href,2000)}:{...(b.marks?.length?{marks:b.marks}:{}),...(b.colors?.length?{colors:b.colors.map(([s,e,c])=>[s,e,c.toLowerCase()])}:{})})};
  }
  if(b.mediaId&&!ID.test(b.mediaId))issue('添付ファイルの登録情報が無効です。ファイルを選び直してください。');
  return {id:b.id,type:b.type,mediaId:b.mediaId||null,caption:clean(b.caption,600),alt:clean(b.alt,300),filename:clean(b.filename,250),...(b.type==='image'&&[25,50,100].includes(b.imageSize)?{imageSize:b.imageSize}:{})};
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
 const files=[
  ...[draft.coverId].filter(Boolean).map(id=>[id,'image/','カバー画像']),
  ...draft.blocks.flatMap((b,i)=>b.mediaId?[[b.mediaId,b.type==='video'?'video/':'image/',(i+1)+'番目のブロックの'+(b.type==='video'?'動画':'画像')]]:[])
 ];
 for(let i=0;i<files.length;i+=50){
  const group=files.slice(i,i+50);
  const rows=(await stmt(db,'SELECT id,mime FROM note_media WHERE state=? AND id IN ('+group.map(()=>'?').join(',')+')','ready',...group.map(x=>x[0])).all()).results;
  for(const [id,mime,label] of group){
   const file=rows.find(r=>r.id===id);
   if(!file)articleIssue(label+'のアップロードが完了していないか、ファイルが見つかりません。アップロードし直してください。');
   if(!file.mime.startsWith(mime))articleIssue(label+'のファイルの種類が一致しません。対応するファイルを選び直してください。');
  }
 }
}
async function setArticle(req,db,id){
 let value;
 try{value=await req.json()}catch{return fail('保存データを読み取れませんでした。画面を閉じず、通信状況を確認してからもう一度操作してください。');}
 const {action,draft:raw,revision}=value??{};
 if(!statuses.has(action))return fail('保存・公開などの操作を識別できませんでした。');
 if(!Number.isSafeInteger(revision)||revision<0)return fail('記事の保存版を確認できません。未保存の内容を控えてから記事を開き直してください。');
 const old=await stmt(db,'SELECT a.*,t.article_id AS trashed FROM note_articles a LEFT JOIN note_trash t ON t.article_id=a.id WHERE a.id=?',id).first();
 if(old?.trashed)return fail('この記事はゴミ箱にあります。復元してから編集してください。',409);
 if((old?.revision||0)!==revision)return fail(conflict,409);
 const draft=cleanDraft(id,raw);
 const stamp=new Date().toISOString();
 let live=old?.live_json||null, published=old?.published_at||null;
 if(action==='publish'){
   if(!draft.title.trim())return fail('記事タイトルが空です。タイトルを入力してから公開してください。');
   if(!draft.blocks.some(b=>b.mediaId||(b.type==='link'?b.href&&b.text.trim():b.type==='booth'?b.href:b.text?.trim())))return fail('公開できる本文がありません。文章、有効なリンク、または画像・動画を追加してください。');
  await confirmMedia(db,draft);
  published=published||stamp;
  draft.date=published;
  live=JSON.stringify({...draft,stamp:published});
 }else if(['unpublish','private'].includes(action)){live=null;published=null}
 else draft.date=published;
 const saved=old
  ? await stmt(db,'UPDATE note_articles SET draft_json=?,live_json=?,published_at=?,updated=?,revision=revision+1 WHERE id=? AND revision=? RETURNING *',JSON.stringify(draft),live,published,stamp,id,revision).first()
  : await stmt(db,'INSERT INTO note_articles VALUES (?,?,?,?,?,1) ON CONFLICT(id) DO NOTHING RETURNING *',id,JSON.stringify(draft),live,published,stamp).first();
 return saved?send({row:pack(saved),featuredId:await getFeatured(db)}):fail(conflict,409);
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
  const rows=(await db.prepare('SELECT * FROM note_articles a WHERE NOT EXISTS(SELECT 1 FROM note_trash t WHERE t.article_id=a.id) ORDER BY updated DESC LIMIT 250').all()).results;
  const trash=(await db.prepare("SELECT a.id,json_extract(a.draft_json,'$.title') AS title,t.deleted_at AS deletedAt FROM note_trash t JOIN note_articles a ON a.id=t.article_id ORDER BY t.deleted_at DESC").all()).results;
  return send({rows:rows.map(pack),trash,featuredId:await getFeatured(db),mediaEnabled:!!bucket});
 }
 const article=path.match(/^\/api\/note\/articles\/([a-f0-9-]+)$/);
 if(method==='PUT'&&article&&ID.test(article[1])){
  try{return await setArticle(req,db,article[1]);}
  catch(error){
   if(error instanceof ArticleInputError)return fail(error.message);
   return fail('記事の保存処理がサーバー側で失敗しました。画面を閉じず、時間を置いてもう一度お試しください。',500);
  }
 }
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