import {seriesFor} from '../admin/analytics.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {handleApi} from '../lib/api.js';
import {initNote} from '../lib/note-api.js';
import {analyticsPeriod,analyticsReport,countAnalytics,jstDay,redirectBooth} from '../lib/analytics.js';
import {analyticsProducts,boothItem,trackedBoothHref} from '../lib/analytics-catalog.js';

const origin='https://addhard.test';
const ID='4640a1fc-856f-419b-a578-5f404dcb34ba';
const hiddenId='7c7e5609-bc6c-4900-9ae1-19d54c46d52c';
const data={shapekeys:[{name:'Example',url:'https://addhard.booth.pm/items/123'}],tools:[{name:'hidden',url:'https://addhard.booth.pm/items/987',visible:false}],news:[{title:'Announcement',url:'https://booth.pm/ja/items/123'}]};
const products=analyticsProducts(data);
const prepareDb=()=>{
 const base=new DatabaseSync(':memory:');
 const prepare=(sql,args=[])=>({bind:(...next)=>prepare(sql,next),first:async()=>base.prepare(sql).get(...args)??null,all:async()=>({results:base.prepare(sql).all(...args)}),run:async()=>base.prepare(sql).run(...args)});
 return {close:()=>base.close(),prepare,batch:async changes=>{base.exec('BEGIN');try{for(const x of changes)await x.run();base.exec('COMMIT')}catch(e){base.exec('ROLLBACK');throw e}}};
};
test('BOOTH canonical mapping deduplicates catalog + NEWS and never accepts an arbitrary target',()=>{
 assert.deepEqual(products,[{id:'123',title:'Example',url:'https://addhard.booth.pm/items/123',category:'shapekeys',visible:true}]);
 const map=new Map(products.map(p=>[p.id,p]));
 assert.equal(trackedBoothHref('https://booth.pm/ja/items/123',map),'/go-booth/123/');
 assert.equal(trackedBoothHref('https://booth.pm/items/999',map),'https://booth.pm/items/999');
 for(const invalid of ['https://booth.pm.evil.test/items/123','https://user@booth.pm/items/123','https://booth.pm/items/123?q=kept','https://booth.pm/items/123#anchor','https://booth.pm:8443/items/123','https://booth.pm/items/123/?']) assert.equal(boothItem(invalid),null);
});

test('JST periods validate calendar dates and respect midnight',()=>{
 const before=new Date('2027-01-01T14:59:59Z'), after=new Date('2027-01-01T15:00:00Z');
 assert.equal(jstDay(before),'2027-01-01');
 assert.equal(jstDay(after),'2027-01-02');
 assert.deepEqual(analyticsPeriod(new URL(origin+'/?period=month&date=2027-01-02'),after),{mode:'month',value:'2027-01-02',today:'2027-01-02',start:'2027-01',end:'2027-01Z',width:10});
 for(const query of ['period=week','date=2026-02-29','date=2027-01-03'])assert.equal(analyticsPeriod(new URL(origin+'/?'+query),after),null);
});

test('public page and published NOTE count once per event, guests cannot read analytics or inject arbitrary product rows',async t=>{
 const db=prepareDb();t.after(db.close);await initNote(db);
 const draft=JSON.stringify({title:'Test article'});
 const insert="INSERT INTO note_articles VALUES (?,?,?,NULL,'',1)";
 await db.prepare(insert).bind(ID,draft,draft).run();
 await db.prepare(insert).bind(hiddenId,draft,null).run();
 const env={DB:db,ADMIN_PASSWORD:'test-only',SESSION_SECRET:'b'.repeat(40)};
 const assets={data:async()=>data};
 const send=(path,opts={})=>handleApi(new Request(origin+path,opts),env,{attempt:async()=>true},assets);
 const event=(body,headers={})=>send('/api/analytics/event',{method:'POST',headers:{origin,'Sec-Fetch-Site':'same-origin','User-Agent':'Mozilla/5.0',...headers},body});
 assert.equal((await send('/api/analytics')).status,401);
 assert.equal((await event('page:home')).status,204);
 assert.equal((await event('page:news')).status,204);
 assert.equal((await event('note:'+ID)).status,204);
 assert.equal((await event('note:'+hiddenId)).status,204);
 assert.equal((await event('page:admin')).status,400);
 assert.equal((await event('click:123')).status,400);
 assert.equal((await event('page:note',{origin:'https://elsewhere.test'})).status,403);
 assert.equal((await event('page:note',{'Sec-Fetch-Site':'cross-site'})).status,403);
 assert.equal((await event('page:note',{'User-Agent':'Discordbot'})).status,204);
 assert.equal((await event('page:note',{'Sec-Purpose':'prefetch;prerender'})).status,204);
 assert.equal((await event('x'.repeat(161))).status,413);
 const login=await send('/api/login',{method:'POST',headers:{origin},body:JSON.stringify({password:env.ADMIN_PASSWORD})});
 const cookie=login.headers.get('set-cookie').split(';')[0];
 const response=await send('/api/analytics?period=all',{headers:{cookie}});
 assert.equal(response.status,200);
 assert.equal(response.headers.get('cache-control'),'no-store');
 const report=await response.json();
 assert.deepEqual(report.totals,{views:3,notes:1,clicks:0});
 assert.deepEqual(report.articles,[{id:ID,title:'Test article',count:1}]);
 assert.equal(report.products[0].count,0);
 assert.equal(report.startDay,jstDay());
});

test('redirect counts eligible same-origin navigations only and continues if storage is unavailable',async t=>{
 const DB=prepareDb();t.after(DB.close);
 const jobs=[];
 const navigate=(method='GET',overrides={},id='123',env={DB})=>redirectBooth({
  request:new Request(origin+'/go-booth/'+id+'/?url=https://elsewhere.test',{method,headers:{'User-Agent':'Mozilla/5.0','Sec-Fetch-Site':'same-origin','Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document','Sec-Fetch-User':'?1',...overrides}}),
  env,params:{id},waitUntil:p=>jobs.push(p)
 },products);
 const res=await navigate();
 assert.equal(res.status,302);assert.equal(res.headers.get('Location'),products[0].url);
 for(const headers of [{'Sec-Fetch-Site':'none'},{'Sec-Fetch-Mode':'cors'},{'Sec-Fetch-Dest':'iframe'},{'Sec-Purpose':'prefetch'},{'User-Agent':'Googlebot'}])assert.equal((await navigate('GET',headers)).status,302);
 assert.equal((await navigate('HEAD')).status,302);
 assert.equal((await navigate('POST')).status,405);
 assert.equal((await navigate('GET',{},'999')).status,404);
 assert.equal((await navigate('GET',{},'123',{})).status,302);
 assert.equal(jobs.length,1);
 await Promise.all(jobs);
 const report=await analyticsReport(DB,analyticsPeriod(new URL(origin+'/?period=all')),products);
 assert.deepEqual(report.totals,{views:0,notes:0,clicks:1});
 assert.equal(report.products[0].count,1);
});

test('day/month/year/lifetime aggregate same stored counts without losing product history',async t=>{
 const db=prepareDb();t.after(db.close);await initNote(db);
 await countAnalytics(db,'page','home','2025-12-31');
 await countAnalytics(db,'click','123','2025-12-31');
 await countAnalytics(db,'click','123','2026-01-01');
 await countAnalytics(db,'click','123','2026-01-01');
 await countAnalytics(db,'click','555','2026-01-02');
 await countAnalytics(db,'page','note','2026-03-01');
 const load=(mode,date)=>analyticsReport(db,analyticsPeriod(new URL(origin+'/?period='+mode+'&date='+date),new Date('2027-01-01')),products);
 assert.deepEqual((await load('day','2026-01-01')).totals,{views:0,notes:0,clicks:2});
 const jan=await load('month','2026-01-01');
 assert.equal(jan.totals.clicks,3);assert.equal(jan.buckets.length,2);
 assert.deepEqual(jan.products.map(p=>[p.id,p.count]),[['123',2],['555',1]]);
 const year=await load('year','2026-01-02');
 assert.deepEqual(year.buckets.map(x=>x.bucket),['2026-01','2026-03']);
 assert.deepEqual((await load('all','2026-01-02')).totals,{views:2,notes:0,clicks:4});
});

test('category breakdown preserves existing counts and does not duplicate NEWS entries',async t=>{
 const db=prepareDb();t.after(db.close);await initNote(db);
 const url=id=>'https://addhard.booth.pm/items/'+id;
 const catalog={shapekeys:[{url:url(101),name:'shape'},{url:url(104),name:'hidden',visible:false},{url:url(106),name:'unclicked hidden',visible:false}],eyeTextures:[{url:url(102),name:'eye'}],tools:[{url:url(103),name:'tool'}],news:[{url:url(101),title:'duplicate'},{url:url(105),title:'NEWS-only'}]};
 assert.equal(analyticsProducts(catalog).length,4);
 for(const id of [101,101,102,103,104,105,107])await countAnalytics(db,'click',String(id));
 const report=await analyticsReport(db,analyticsPeriod(new URL(origin+'/?period=all')),analyticsProducts(catalog,{includeHistory:true}));
 assert.deepEqual(report.products.map(p=>[p.id,p.category,p.count]).sort(),[
  ['101','shapekeys',2],['102','eyeTextures',1],['103','tools',1],['104','shapekeys',1],['105','other',1],['107','other',1]
 ]);
 assert.equal(report.totals.clicks,7);
});

test('hourly JST collections preserve legacy daily counts and use current product categories',async t=>{
 const db=prepareDb();t.after(db.close);await initNote(db);
 const article=JSON.stringify({title:'Fixture'});
 await db.prepare("INSERT INTO note_articles VALUES (?,?,?,NULL,'',1)").bind(ID,article,article).run();
 await db.prepare("INSERT INTO note_articles VALUES (?,?,?,NULL,'',1)").bind(hiddenId,article,null).run();
 const first=new Date('2026-12-10T14:59:00Z'), next=new Date('2026-12-10T15:05:00Z');
 await countAnalytics(db,'click','123','2026-12-10');
 await countAnalytics(db,'click','123',first);await countAnalytics(db,'click','124',first);
 await countAnalytics(db,'click','900',first);await countAnalytics(db,'note',ID,first);
 await countAnalytics(db,'note',hiddenId,first);await countAnalytics(db,'note',ID,next);
 const allProducts=[...products,{id:'124',title:'Eye',category:'eyeTextures'}];
 const load=(mode,date)=>analyticsReport(db,analyticsPeriod(new URL(origin+'/?period='+mode+'&date='+date),next),allProducts);
 const old=await load('day','2026-12-10'), nextDay=await load('day','2026-12-11');
 assert.equal(old.totals.clicks,4);
 assert.deepEqual(old.hourly,[{bucket:'2026-12-10T23',views:1,notes:1,clicks:3,categories:{shapekeys:1,eyeTextures:1,tools:0,other:1}}]);
 assert.equal(nextDay.hourly[0].bucket,'2026-12-11T00');assert.equal(nextDay.hourly[0].notes,1);
 assert.equal((await load('month','2026-12-11')).buckets[0].categories.shapekeys,2);
 assert.equal((await load('year','2026-12-11')).buckets[0].notes,2);
});
test('chart yields 24 hourly slots, distinguishes unknown from zero, and respects short months',()=>{
 const chart={query:{mode:'day',value:'2026-12-10',today:'2026-12-10'},startDay:'2026-12-10',hourlyStart:'2026-12-10T02',currentHour:'2026-12-10T16',hourly:[{bucket:'2026-12-10T02',notes:7,categories:{tools:2}}],buckets:[]};
 const points=seriesFor(chart,'note');assert.equal(points.length,24);
 assert.deepEqual([points[0].value,points[2].value,points[3].value,points[17].value],[null,7,0,null]);
 assert.equal(seriesFor(chart,'tools')[2].value,2);
 const forFebruary=(year)=>seriesFor({...chart,startDay:year+'-02-01',query:{mode:'month',value:year+'-02-15',today:year+'-02-28'}},'note');
 assert.deepEqual([forFebruary('2026').length,forFebruary('2028').length],[28,29]);
});
