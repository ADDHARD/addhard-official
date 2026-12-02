import {initNote} from './note-api.js';

const ID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const PAGE=new Set(['home','news','note']);
const schema=[
 'CREATE TABLE IF NOT EXISTS analytics_daily (day TEXT NOT NULL, kind TEXT NOT NULL, subject TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY(day,kind,subject)) WITHOUT ROWID',
 'CREATE TABLE IF NOT EXISTS analytics_meta (slot INTEGER PRIMARY KEY CHECK(slot=1), started TEXT NOT NULL)'
];
const ready=new WeakMap();
const set=(db,sql,...args)=>db.prepare(sql).bind(...args);
const increment=' ON CONFLICT(day,kind,subject) DO UPDATE SET count=count+1';
export const jstDay=(date=new Date())=>new Date(date.getTime()+9*60*60*1000).toISOString().slice(0,10);
export function initAnalytics(db) {
 if(!ready.has(db)){
  const task=db.batch([...schema.map(sql=>db.prepare(sql)),
   set(db,'INSERT INTO analytics_meta SELECT 1,? WHERE NOT EXISTS (SELECT 1 FROM analytics_meta WHERE slot=1)',new Date().toISOString())])
   .catch(error=>{ready.delete(db);throw error});
  ready.set(db,task);
 }
 return ready.get(db);
}
export function isAutomated(request) {
 const purpose=['purpose','sec-purpose','x-purpose','x-moz'].map(key=>request.headers.get(key)||'').join(' ');
 const ua=request.headers.get('user-agent')||'';
 return Boolean(request.cf?.botManagement?.verifiedBot)||/prefetch|prerender|preview/i.test(purpose)||
  !ua||/bot|crawler|spider|headlesschrome|curl\/|wget\/|python-requests|facebookexternalhit|discord|slack|preview/i.test(ua);
}
export async function countAnalytics(db,kind,subject,day=jstDay()) {
 await initAnalytics(db);
 if(kind==='note'){
  // The public reader supplies only article IDs. Unpublished or fake IDs cannot create counters.
  await set(db,"INSERT INTO analytics_daily SELECT ?,'note',id,1 FROM note_articles WHERE id=? AND live_json IS NOT NULL"+increment,day,subject).run();
 }else{
  await set(db,'INSERT INTO analytics_daily VALUES (?,?,?,1)'+increment,day,kind,subject).run();
 }
}
export async function collectAnalytics(request,db) {
 const response=status=>new Response(null,{status,headers:{'Cache-Control':'no-store'}});
 if(request.method!=='POST')return response(405);
 const origin=new URL(request.url).origin;
 const site=request.headers.get('sec-fetch-site');
 if(request.headers.get('origin')!==origin || (site && site!=='same-origin'))return response(403);
 if(isAutomated(request))return response(204);
 if(!db)return response(503);
 if(Number(request.headers.get('content-length'))>160 || !/^text\/plain(?:\s*;|$)/i.test(request.headers.get('content-type')||''))return response(415);
 const raw=request.body?.getReader();
 if(!raw)return response(400);
 let text='',size=0;
 const decoder=new TextDecoder();
 for(;;){
  const {done,value}=await raw.read();
  if(done)break;
  size+=value.byteLength;
  if(size>160){try{await raw.cancel()}catch{}return response(413)}
  text+=decoder.decode(value,{stream:true});
 }
 text+=decoder.decode();
 const [kind,id,...extra]=text.split(':');
 if(extra.length||!((kind==='page'&&PAGE.has(id))||(kind==='note'&&ID.test(id))))return response(400);
 try{
  await countAnalytics(db,kind,id);
  return response(204);
 }catch(error){
  console.warn('analytics write unavailable',error?.name);
  return response(503);
 }
}
export function analyticsPeriod(url, now=new Date()) {
 const today=jstDay(now);
 const mode=url.searchParams.get('period')||'day';
 const value=url.searchParams.get('date')||today;
 if(!['day','month','year','all'].includes(mode) || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value<'2000-01-01' || value>today)return null;
 const check=new Date(value+'T00:00:00Z');
 if(Number.isNaN(check.getTime())||check.toISOString().slice(0,10)!==value)return null;
 const prefix=mode==='day'?value:mode==='month'?value.slice(0,7):mode==='year'?value.slice(0,4):'';
 return {mode,value,today,start:prefix,end:prefix+'Z',width:mode==='year'?7:mode==='all'?4:10};
}
const totals=rows=>rows.reduce((out,{kind,count})=>{
 if(kind==='click')out.clicks+=count;
 if(kind==='note')out.notes+=count;
 if(kind==='page'||kind==='note')out.views+=count;
 return out;
},{views:0,notes:0,clicks:0});
export async function analyticsReport(db,query,products) {
 await initAnalytics(db);
 await initNote(db);
 const [meta,counts,timeline,articles]=await Promise.all([
  db.prepare('SELECT started FROM analytics_meta WHERE slot=1').first(),
  set(db,'SELECT kind,subject,SUM(count) AS count FROM analytics_daily WHERE day>=? AND day<? GROUP BY kind,subject',query.start,query.end).all(),
  set(db,'SELECT substr(day,1,?) AS bucket,kind,SUM(count) AS count FROM analytics_daily WHERE day>=? AND day<? GROUP BY bucket,kind ORDER BY bucket',query.width,query.start,query.end).all(),
  db.prepare("SELECT id,json_extract(COALESCE(live_json,draft_json),'$.title') AS title,live_json IS NOT NULL AS live FROM note_articles").all()
 ]);
 const byBucket=new Map(), selected=counts.results;
 for(const row of timeline.results){
  if(!byBucket.has(row.bucket))byBucket.set(row.bucket,[]);
  byBucket.get(row.bucket).push(row);
 }
 const titles=(rows,kind,include)=> {
  const labels=new Map(rows.map(x=>[x.id,x]));
  const entry=(id,count)=>({id,title:labels.get(id)?.title||id,count,...(kind==='click'?{category:labels.get(id)?.category||'other'}:{})});
  const map=new Map(rows.filter(include).map(x=>[x.id,entry(x.id,0)]));
  for(const row of selected)if(row.kind===kind){
   const id=row.subject;
   map.set(id,entry(id,row.count));
  }
  return [...map.values()].sort((a,b)=>b.count-a.count||a.title.localeCompare(b.title,'ja')||a.id.localeCompare(b.id));
 };
 return {query,started:meta.started,startDay:jstDay(new Date(meta.started)),totals:totals(selected),
  products:titles(products,'click',p=>p.visible!==false),articles:titles(articles.results,'note',a=>a.live),
  buckets:[...byBucket].map(([bucket,rows])=>({bucket,...totals(rows)}))};
}
export async function redirectBooth(ctx,products) {
 const {request,env,params}=ctx;
 const supplied=Array.isArray(params.id)?params.id.join('/'):String(params.id||'');
 const item=products.find(x=>x.id===supplied);
 const headers={'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow'};
 if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers:{...headers,Allow:'GET, HEAD'}});
 if(!item)return new Response('BOOTH item not found',{status:404,headers});
 const site=request.headers.get('sec-fetch-site');
 const mode=request.headers.get('sec-fetch-mode');
 const dest=request.headers.get('sec-fetch-dest');
 const user=request.headers.get('sec-fetch-user');
 const source=request.headers.get('referer');
 let localReferrer=false;
 try{localReferrer=new URL(source).origin===new URL(request.url).origin}catch{}
 // Chromium and Firefox disclose same-origin navigation even with noreferrer.
 // Older browsers can use the same-origin referrer; copied URLs are not clicks.
 if(request.method==='GET' && env.DB && (site==='same-origin'||(!site&&localReferrer)) &&
    (!mode||mode==='navigate') && (!dest||dest==='document') && (!user||user==='?1') && !isAutomated(request)){
  ctx.waitUntil(countAnalytics(env.DB,'click',item.id).catch(error=>console.warn('analytics BOOTH write unavailable',error?.name)));
 }
 return new Response(null,{status:302,headers:{...headers,Location:item.url}});
}
