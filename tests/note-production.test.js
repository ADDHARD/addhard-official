import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {handleApi} from '../lib/api.js';
import {NOTE_PART_SIZE} from '../lib/note-api.js';
function sqlite(){
 const base=new DatabaseSync(':memory:');
 const prepared=(sql,args=[])=>({bind:(...next)=>prepared(sql,next),first:async()=>base.prepare(sql).get(...args)??null,all:async()=>({results:base.prepare(sql).all(...args)}),run:async()=>base.prepare(sql).run(...args)});
 return {prepare:prepared,batch:async stmts=>{base.exec('BEGIN');try{for(const s of stmts)await s.run();base.exec('COMMIT')}catch(e){base.exec('ROLLBACK');throw e}}};
}
function mockR2(){
 const objects=new Map(),parts=new Map();
 return {
  createMultipartUpload:async key=>{parts.set(key,new Map());return {uploadId:key}},
  resumeMultipartUpload:key=>({
   uploadPart:async (part,data)=>{parts.get(key).set(part,new Uint8Array(data));return {partNumber:part,etag:'mock-'+part}},
   complete:async info=>{
    const list=info.map(x=>parts.get(key).get(x.partNumber));
    const body=new Blob(list);objects.set(key,body);parts.delete(key);return {size:body.size};
   },
   abort:async()=>{parts.delete(key)}
  }),
  head:async key=>{const b=objects.get(key);return b?{size:b.size}:null},
  get:async (key,{range}={})=>{const b=objects.get(key);return b?{body:(range?b.slice(range.offset,range.offset+range.length):b).stream()}:null;}
 };
}
const base='https://addhard-official.test';
const testEnvironment=()=>({ADMIN_PASSWORD:'test-pass-only',SESSION_SECRET:'unit-test-only-32-character-secret',DB:sqlite(),NOTE_MEDIA:mockR2()});
async function client(env){
 const send=(path,{method='GET',body,headers={}}={})=>handleApi(new Request(base+path,{method,headers:{origin:base,...headers},...(body!==undefined?{body}:{} )}),env,{attempt:async()=>true},{});
 const login=await send('/api/login',{method:'POST',body:JSON.stringify({password:env.ADMIN_PASSWORD})});
 assert.equal(login.status,200);
 const cookie=login.headers.get('set-cookie').split(';')[0];
 return {guest:send,admin:(path,method='GET',value)=>send('/api/note/'+path,{method,body:value===undefined?undefined:JSON.stringify(value),headers:{cookie}}),part:(id,n,bytes)=>send('/api/note/media/'+id+'/part/'+n,{method:'PUT',body:bytes,headers:{cookie,'content-length':String(bytes.length)}})};
}
const draft=(id,blocks)=>({id,title:'記事',author:'ADDHARD',cat:'導入ガイド',excerpt:'',blocks});
const text=()=>({id:crypto.randomUUID(),type:'p',text:'draft body'});
test('server-side saves require Admin, public feed contains published snapshots only',async()=>{
 const c=await client(testEnvironment()), id=crypto.randomUUID();
 const a=draft(id,[text()]);
 assert.equal((await c.guest('/api/note/admin')).status,401);
 assert.equal((await c.guest('/api/note/articles/'+id,{method:'PUT',body:JSON.stringify({action:'publish',draft:a,revision:0})})).status,401);
 let result=await c.admin('articles/'+id,'PUT',{action:'private',draft:a,revision:0});assert.equal(result.status,200);
 assert.equal((await (await c.guest('/api/note/public')).json()).articles.length,0);
 result=await c.admin('articles/'+id,'PUT',{action:'publish',draft:a,revision:1});assert.equal(result.status,200);
 assert.equal((await c.admin('featured','PUT',{id,enabled:true})).status,200);
 a.blocks[0].text='unpublished edit'; await c.admin('articles/'+id,'PUT',{action:'save',draft:a,revision:2});
 const live=await (await c.guest('/api/note/public')).json();
 assert.equal(live.featuredId,id);assert.equal(live.articles[0].blocks[0].text,'draft body');
 assert.equal((await c.admin('articles/'+id,'PUT',{action:'unpublish',draft:a,revision:2})).status,409);
 assert.equal((await c.admin('articles/'+id,'PUT',{action:'unpublish',draft:a,revision:3})).status,200);
 const end=await (await c.guest('/api/note/public')).json();assert.equal(end.featuredId,null);assert.deepEqual(end.articles,[]);
 assert.equal((await (await c.admin('admin')).json()).rows[0].draft.blocks[0].text,'unpublished edit');
});
test('private multipart media is only streamable after publication, and closes again when hidden',async()=>{
 const c=await client(testEnvironment()),articleId=crypto.randomUUID();
 const first=new Uint8Array(NOTE_PART_SIZE);first.set([0,0,0,24,102,116,121,112]);
 const tail=Uint8Array.from([88,89,90,91,92,93,94,95]);
 const m=await (await c.admin('media/init','POST',{mime:'video/mp4',size:first.length+tail.length})).json();
 assert.equal((await c.part(m.id,1,new Uint8Array(NOTE_PART_SIZE))).status,400);
 assert.equal((await c.part(m.id,1,first)).status,200);
 assert.equal((await c.admin('media/'+m.id+'/complete','POST')).status,409);
 assert.equal((await c.part(m.id,2,tail)).status,200);
 assert.equal((await c.admin('media/'+m.id+'/complete','POST')).status,200);
 const path='/api/note/media/'+m.id;
 assert.equal((await c.guest(path)).status,404);
 const a=draft(articleId,[{id:crypto.randomUUID(),type:'video',mediaId:m.id}]);
 assert.equal((await c.admin('articles/'+articleId,'PUT',{action:'publish',draft:a,revision:0})).status,200);
 const file=await c.guest(path,{headers:{range:'bytes=-8'}});
 assert.equal(file.status,206);assert.deepEqual(new Uint8Array(await file.arrayBuffer()),tail);
 assert.equal((await c.guest(path,{headers:{range:'bytes=999999999-'}})).status,416);
 assert.equal((await c.admin('articles/'+articleId,'PUT',{action:'unpublish',draft:a,revision:1})).status,200);
 assert.equal((await c.guest(path)).status,404);
});
test('TOC and inline format persist in drafts and live snapshots',async()=>{
 const c=await client(testEnvironment()), id=crypto.randomUUID();
 const h={id:crypto.randomUUID(),type:'h2',text:'見出し'};
 const sub={id:crypto.randomUUID(),type:'h3',text:'小見出し'};
 const p={...text(),text:'太字と下線',marks:[[0,2,1],[3,5,2]],colors:[[0,2,'#CC0011']]};
 const toc={id:crypto.randomUUID(),type:'toc',targets:[sub.id,h.id,h.id,p.id,crypto.randomUUID()]};
 const a=draft(id,[toc,h,sub,p]);
 const route='articles/'+id;
 let res=await c.admin(route,'PUT',{action:'private',draft:a,revision:0});
 assert.equal(res.status,200);
 const row=(await res.json()).row;
 assert.deepEqual(row.draft.blocks[0].targets,[h.id,sub.id]);
 assert.deepEqual(row.draft.blocks[3].marks,p.marks);
 assert.deepEqual(row.draft.blocks[3].colors,[[0,2,'#cc0011']]);
 assert.deepEqual((await (await c.guest('/api/note/public')).json()).articles,[]);
 res=await c.admin(route,'PUT',{action:'publish',draft:row.draft,revision:1});
 assert.equal(res.status,200);
 assert.deepEqual((await (await c.guest('/api/note/public')).json()).articles[0].blocks,row.draft.blocks);
 const invalid={...a,blocks:[{...p,marks:[[0,9,3]]}]};
 assert.equal((await c.admin(route,'PUT',{action:'save',draft:invalid,revision:2})).status,400);
});

test('all seven NOTE categories can be saved and published without changing legacy category names',async()=>{
 const c=await client(testEnvironment());
 const expected=['導入ガイド','改変のコツ','制作ノート','商品レビュー','Unity','Blender','その他'];
 for(const cat of expected){
  const id=crypto.randomUUID(), a={...draft(id,[text()]),cat};
  for(const [action,revision] of [['private',0],['publish',1]]){
   const r=await c.admin('articles/'+id,'PUT',{action,draft:a,revision});
   assert.equal(r.status,200);
   assert.equal((await r.json()).row.draft.cat,cat);
  }
 }
 const response=await c.guest('/api/note/public');
 const feed=await response.json();
 assert.deepEqual(feed.articles.map(a=>a.cat).sort(),expected.sort());
});
