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

test('manually entered BOOTH cards persist without an external lookup',async t=>{
 const c=await client(testEnvironment()),id=crypto.randomUUID(),route='articles/'+id;
 const href='https://on-air.booth.pm/items/6957623',image='https://booth.pximg.net/shop/i/6957623/image.jpg';
 const mock=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected outbound request')});
 const b={id:crypto.randomUUID(),type:'booth',href:href+'#fragment',card:{title:'Manual item',description:'Line 1\nLine 2',shop:'Shop',image}};
 const a=draft(id,[b]);
 const saved=await c.admin(route,'PUT',{action:'save',draft:a,revision:0});
 assert.equal(saved.status,200);
 const {row}=await saved.json();
 const expected={...b,href,card:{...b.card,description:'Line 1 Line 2'}};
 assert.deepEqual(row.draft.blocks,[expected]);
 assert.equal((await c.admin(route,'PUT',{action:'publish',draft:row.draft,revision:row.revision})).status,200);
 assert.deepEqual((await (await c.guest('/api/note/public')).json()).articles[0].blocks,[expected]);
 assert.equal((await c.admin('booth-card?url='+encodeURIComponent(href))).status,404);
 assert.equal(mock.mock.callCount(),0);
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

test('numbered lists survive draft/publication without changing legacy bullets',async()=>{
 const c=await client(testEnvironment()),id=crypto.randomUUID(),route='articles/'+id;
 const standard={id:crypto.randomUUID(),type:'list',text:'Old bullet'};
 const numbered={id:crypto.randomUUID(),type:'list',text:'First\n\nSecond\nThird',listStyle:'numbered',marks:[[0,5,1]]};
 const saved=await c.admin(route,'PUT',{action:'save',draft:draft(id,[standard,numbered]),revision:0});
 assert.equal(saved.status,200);const {row}=await saved.json();
 assert.deepEqual(row.draft.blocks,[standard,numbered]);
 assert.equal((await c.admin(route,'PUT',{action:'publish',draft:row.draft,revision:row.revision})).status,200);
 assert.deepEqual((await (await c.guest('/api/note/public')).json()).articles[0].blocks,[standard,numbered]);
 const {articleFormat}=await import('../ADDHARD/note/article-format.js'),fmt=articleFormat();
 assert.equal(fmt.renderBlock(standard,[],'',()=>''),'<ul><li>Old bullet</li></ul>');
 assert.equal(fmt.renderBlock(numbered,[],'',()=>''),'<ol class="note-numbered-list" role="list"><li><span class="note-list-number" aria-hidden="true"><span class="note-step-digits">1</span><span>.</span></span><span class="note-list-text"><strong>First</strong></span></li><li><span class="note-list-number" aria-hidden="true"><span class="note-step-digits">2</span><span>.</span></span><span class="note-list-text">Second</span></li><li><span class="note-list-number" aria-hidden="true"><span class="note-step-digits">3</span><span>.</span></span><span class="note-list-text">Third</span></li></ol>');
});

test('general links use the same card block without metadata requests',async t=>{
 const c=await client(testEnvironment()),id=crypto.randomUUID(),route='articles/'+id;
 const href='https://cpetry.github.io/NormalMap-Online/?mode=example#demo',image='https://example.com/cover.png';
 const request=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected metadata fetch')});
 const card={id:crypto.randomUUID(),type:'booth',href,card:{title:'NormalMap-Online',description:'Normal map tool',shop:'',image}};
 const saved=await c.admin(route,'PUT',{action:'publish',draft:draft(id,[card]),revision:0});
 assert.equal(saved.status,200);
 assert.deepEqual((await (await c.guest('/api/note/public')).json()).articles[0].blocks,[card]);
 const {articleFormat}=await import('../ADDHARD/note/article-format.js'),fmt=articleFormat();
 const render=b=>fmt.renderBlock(b,[],'',()=> '');
 assert.match(render(card),/NormalMap-Online<\/strong>/);
 assert.match(render({...card,card:null}),/cpetry\.github\.io<\/strong>/);
 assert.doesNotMatch(render({...card,card:{...card.card,image:'http://example.com/img.png'}}),/<img/);
 assert.equal(render({...card,href:'https://user:pass@example.com/'}),'');
 assert.equal(request.mock.callCount(),0);
});


test('typed step numbers in article text align without changing formatting or decimals',async()=>{
 const {articleFormat}=await import('../ADDHARD/note/article-format.js'),fmt=articleFormat();
 const text='1\uff0eHierarchy\n2.Inspector\n3.14\n\n4. [Link](https://example.com)';
 const html=fmt.renderBlock({type:'p',text,marks:[[0,5,1]]},[],'',()=> '');
 assert.match(html,/<span class="note-step-digits"><strong>1<\/strong><\/span><strong>\uff0eHie<\/strong>rarchy/);
 assert.match(html,/<span class="note-step-digits">2<\/span>\.Inspector\n3\.14\n\n/);
 assert.match(html,/<span class="note-step-digits">4<\/span>\. <a href="https:\/\/example\.com/);
});

test('article save errors name the field, block, limit and next step',async()=>{
 const c=await client(testEnvironment()),id=crypto.randomUUID(),route='articles/'+id;
 const a=draft(id,[text()]);
 const save=(d,action='save',revision=0)=>c.admin(route,'PUT',{action,draft:d,revision});
 async function fails(result,reason,status=400){
  const r=await result; assert.equal(r.status,status);assert.match((await r.json()).error,reason);
 }
 await fails(save({...a,title:'x'.repeat(121)}),/\u8a18\u4e8b\u30bf\u30a4\u30c8\u30eb.*120.*121/);
 await fails(save({...a,author:'x'.repeat(51)}),/\u8457\u8005\u540d.*50.*51/);
 await fails(save({...a,excerpt:'x'.repeat(181)},'private'),/\u6982\u8981.*180.*181/);
 await fails(save({...a,cat:'unused'}),/\u30ab\u30c6\u30b4\u30ea/);
 await fails(save({...a,blocks:Array.from({length:121},text)}),/\u30d6\u30ed\u30c3\u30af.*120.*121/);
 await fails(save({...a,blocks:[text(),{...text(),text:'x'.repeat(15001)}]}),/2\u756a\u76ee.*15000.*15001/);
 await fails(save({...a,blocks:[text(),{...text(),marks:[[0,99,1]]}]}),/2\u756a\u76ee.*\u592a\u5b57/);
 await fails(save({...a,blocks:[text(),{...text(),type:'booth',href:'invalid'}]}),/2\u756a\u76ee.*URL/);
 await fails(save({...a,coverId:crypto.randomUUID()},'publish'),/\u30ab\u30d0\u30fc\u753b\u50cf.*\u30a2\u30c3\u30d7\u30ed\u30fc\u30c9/);
 await fails(save({...a,blocks:[text(),{id:crypto.randomUUID(),type:'image',mediaId:crypto.randomUUID()}]},'publish'),/2\u756a\u76ee.*\u753b\u50cf.*\u30a2\u30c3\u30d7\u30ed\u30fc\u30c9/);
 assert.deepEqual((await (await c.admin('admin')).json()).rows,[]);
 assert.equal((await save(a)).status,200);
 await fails(save(a),/\u4e0a\u66f8\u304d\u3057\u307e\u305b\u3093.*\u672a\u4fdd\u5b58/,409);
});
