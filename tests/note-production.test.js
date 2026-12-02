import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {handleApi} from '../lib/api.js';
import {NOTE_PART_SIZE,readBoothOg} from '../lib/note-api.js';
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

test('saved NOTE articles go to trash, disappear from public and featured, and return as private drafts',async()=>{
 const env=testEnvironment(),c=await client(env),id=crypto.randomUUID(),other=crypto.randomUUID();
 const a=draft(id,[text()]), b=draft(other,[text()]), route='articles/'+id;
 const rev=revision=>({revision});
 const raw=(method,revision,origin=base)=>c.guest('/api/note/'+route,{method,body:JSON.stringify(rev(revision)),headers:{origin}});
 assert.equal((await c.admin(route,'PUT',{action:'publish',draft:a,revision:0})).status,200);
 assert.equal((await c.admin('articles/'+other,'PUT',{action:'publish',draft:b,revision:0})).status,200);
 assert.equal((await c.admin('featured','PUT',{id,enabled:true})).status,200);
 a.blocks[0].text='new private edit';
 assert.equal((await c.admin(route,'PUT',{action:'save',draft:a,revision:1})).status,200);
 assert.equal((await raw('DELETE',2)).status,401);
 assert.equal((await raw('DELETE',2,'https://foreign.test')).status,403);
 assert.equal((await c.admin(route,'DELETE',rev(1))).status,409);
 assert.equal((await (await c.guest('/api/note/public')).json()).featuredId,id);
 const removed=await c.admin(route,'DELETE',rev(2));
 assert.equal(removed.status,200,await removed.clone().text());
 const {deletedAt,featuredId}=await removed.json();
 assert.equal(featuredId,null);
 assert.deepEqual((await (await c.guest('/api/note/public')).json()).articles.map(x=>x.id),[other]);
 const listed=await (await c.admin('admin')).json();
 assert.deepEqual(listed.rows.map(x=>x.id),[other]);
 assert.deepEqual(listed.trash,[{id,title:a.title,deletedAt}]);
 assert.equal((await c.admin(route,'DELETE',rev(3))).status,409);
 assert.equal((await c.admin(route,'PUT',{action:'publish',draft:a,revision:3})).status,409);
 assert.equal((await c.admin('featured','PUT',{id,enabled:true})).status,409);
 assert.equal((await c.guest('/api/note/'+route+'/restore',{method:'POST'})).status,401);
 const restored=await c.admin(route+'/restore','POST');
 assert.equal(restored.status,200,await restored.clone().text());
 const {row}=await restored.json();
 assert.equal(row.live,null);assert.equal(row.draft.date,null);assert.equal(row.revision,3);
 assert.equal(row.draft.blocks[0].text,'new private edit');
 assert.deepEqual((await (await c.admin('admin')).json()).trash,[]);
 assert.equal((await c.admin(route,'PUT',{action:'publish',draft:a,revision:2})).status,409);
 assert.equal((await c.admin(route,'PUT',{action:'publish',draft:a,revision:3})).status,200);
});

test('colored callouts use approved tones and keep text styling when published',async()=>{
 const c=await client(testEnvironment()),id=crypto.randomUUID(),route='articles/'+id;
 const block={id:crypto.randomUUID(),type:'callout',text:'Summary\n<text>',marks:[[0,7,1]],colors:[[0,7,'#ABCDEF']]};
 const a=draft(id,[block]);
 assert.equal((await c.admin(route,'PUT',{action:'save',draft:{...a,blocks:[{...block,tone:'constructor'}]},revision:0})).status,400);
 const initial=await c.admin(route,'PUT',{action:'save',draft:a,revision:0});
 assert.equal(initial.status,200,await initial.clone().text());
 assert.equal((await initial.json()).row.draft.blocks[0].tone,'dark');
 block.tone='gold';
 assert.equal((await c.admin(route,'PUT',{action:'publish',draft:a,revision:1})).status,200);
 const [shown]=(await (await c.guest('/api/note/public')).json()).articles[0].blocks;
 assert.deepEqual(shown,{...block,colors:[[0,7,'#abcdef']]});
});

test('BOOTH card metadata uses only a fixed product endpoint and stores a renderable snapshot',async t=>{
 const c=await client(testEnvironment()),id=crypto.randomUUID();
 const booth='https://on-air.booth.pm/items/6957623',cdn='https://booth.pximg.net/shop/i/6957623/image.jpg';
 const lookup=url=>'booth-card?url='+encodeURIComponent(url);
 const mock=t.mock.method(globalThis,'fetch',async (url,options)=>{
  assert.equal(url,'https://on-air.booth.pm/items/6957623.json');
  assert.equal(options.redirect,'manual');assert.ok(options.signal);
  return Response.json({id:6957623,url:booth,name:'Item',description:'Line 1\nLine 2',shop:{name:'Shop'},images:[{original:cdn}]});
 });
 assert.equal((await c.guest('/api/note/'+lookup(booth))).status,401);
 for(const invalid of ['https://booth.pm.evil.test/items/6957623','http://127.0.0.1/items/6957623','https://booth.pm@evil.test/items/6957623','https://booth.pm/items/6957623.json','https://booth.pm:8080/items/6957623']){
  assert.equal((await c.admin(lookup(invalid))).status,400);
 }
 assert.equal(mock.mock.callCount(),0);
 const result=await c.admin(lookup(booth+'?tracking=discarded'));assert.equal(result.status,200);
 const {href,card}=await result.json();assert.equal(href,booth);
 assert.deepEqual(card,{title:'Item',description:'Line 1 Line 2',shop:'Shop',image:cdn});
 assert.equal(mock.mock.callCount(),1);
 const b={id:crypto.randomUUID(),type:'booth',href:booth+'#fragment',card};
 assert.equal((await c.admin('articles/'+id,'PUT',{action:'publish',draft:draft(id,[b]),revision:0})).status,200);
 assert.deepEqual((await (await c.guest('/api/note/public')).json()).articles[0].blocks,[{...b,href:booth}]);
 mock.mock.mockImplementation(async (url)=>url==='https://on-air.booth.pm/items/6957623.json'?new Response(null,{status:404}):Response.json({id:6957623,name:'Fallback',url:booth}));
 assert.equal((await (await c.admin(lookup(booth))).json()).card.title,'Fallback');
 assert.equal(mock.mock.calls.at(-1).arguments[0],'https://booth.pm/ja/items/6957623.json');
 const start=mock.mock.callCount();
 mock.mock.mockImplementation(async()=>new Response(null,{status:403}));
 assert.equal((await c.admin(lookup(booth))).status,502);
 assert.equal(mock.mock.callCount(),start+1);
 mock.mock.mockImplementation(async()=>new Response(null,{status:503}));
 assert.equal((await c.admin(lookup(booth))).status,502);
});

test('NOTE dividers survive draft and publishing in order but do not count as content by themselves',async()=>{
 const c=await client(testEnvironment()),id=crypto.randomUUID(),route='articles/'+id;
 const line={id:crypto.randomUUID(),type:'divider'};
 const a=draft(id,[{...line,text:'ignored'}]);
 assert.equal((await c.admin(route,'PUT',{action:'publish',draft:a,revision:0})).status,400);
 const blocks=[text(),line,text()];
 const saved=await c.admin(route,'PUT',{action:'save',draft:{...a,blocks:[blocks[0],{...line,text:'ignored'},blocks[2]]},revision:0});
 assert.equal(saved.status,200);assert.deepEqual((await saved.json()).row.draft.blocks,blocks);
 assert.equal((await c.admin(route,'PUT',{action:'publish',draft:{...a,blocks},revision:1})).status,200);
 assert.deepEqual((await (await c.guest('/api/note/public')).json()).articles[0].blocks,blocks);
});

test('custom callout backgrounds are validated and preserved alongside legacy tones',async()=>{
 const c=await client(testEnvironment()),id=crypto.randomUUID(),route='articles/'+id;
 const block={id:crypto.randomUUID(),type:'callout',text:'Example',tone:'rose',background:'#FFEABB'};
 const a=draft(id,[block]);
 const invalid={...a,blocks:[{...block,background:'red; color:blue'}]};
 assert.equal((await c.admin(route,'PUT',{action:'save',draft:invalid,revision:0})).status,400);
 assert.equal((await c.admin(route,'PUT',{action:'publish',draft:a,revision:0})).status,200);
 const [saved]=(await (await c.guest('/api/note/public')).json()).articles[0].blocks;
 assert.deepEqual(saved,{...block,background:'#ffeabb'});
});

test('verified BOOTH snapshot is used only for the reported product on hosting 403',async t=>{
 const c=await client(testEnvironment());
 const url='https://maisondarc.booth.pm/items/5572679';
 const route=u=>'booth-card?url='+encodeURIComponent(u);
 const upstream=t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:403}));
 assert.equal((await c.guest('/api/note/'+route(url))).status,401);
 assert.equal(upstream.mock.callCount(),0);
 const res=await c.admin(route(url+'?utm_source=test'));
 assert.equal(res.status,200);
 const body=await res.json();assert.equal(body.href,url);
 assert.match(body.card.title,/MA1 & HOODIE SET/);
 assert.ok(body.card.image.includes('/i/5572679/'));
 assert.equal((await c.admin(route('https://another.booth.pm/items/5572679'))).status,502);
 assert.equal((await c.admin(route('https://maisondarc.booth.pm/items/5572680'))).status,502);
 upstream.mock.mockImplementation(async()=>new Response(null,{status:401}));
 assert.equal((await c.admin(route(url))).status,502);
 upstream.mock.mockImplementation(async()=>Response.json({id:5572679,is_placeholder:true,name:'Unlisted'}));
 assert.equal((await c.admin(route(url))).status,502);
});

test('BOOTH public sharing tags map to a validated preview card',()=>{
 const product={id:'6774193',host:'booth.pm'};
 const image='https://booth.pximg.net/c/620x620/shop/i/6774193/cover.jpg';
 const meta={'og:type':'product','og:url':'https://booth.pm/ja/items/6774193','og:title':'Name &amp; Test - Shop - BOOTH','og:description':'Short description','og:image':image,robots:'max-image-preview:large'};
 const found=readBoothOg(meta,product);
 assert.deepEqual(found,{href:meta['og:url'],card:{title:'Name & Test',shop:'Shop',description:'Short description',image}});
 assert.equal(readBoothOg({...meta,robots:'noindex'},product),null);
 assert.equal(readBoothOg({...meta,rating:'adult'},product),null);
 assert.equal(readBoothOg({...meta,'og:url':'https://booth.pm/ja/items/3'},product),null);
 assert.equal(readBoothOg({...meta,'og:image':'https://elsewhere.test/i/6774193/cover.jpg'},product),null);
});
