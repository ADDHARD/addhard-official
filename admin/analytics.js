const format=new Intl.NumberFormat('ja-JP');
const jst=()=>new Date(Date.now()+9*3600000).toISOString().slice(0,10);
const timeFormat=new Intl.DateTimeFormat('ja-JP',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Tokyo'});
const productGroups=[['shapekeys','シェイプキー'],['eyeTextures','アイテク（EYE Textures）'],['tools','ツール'],['other','その他・分類不明']];
const metrics=[['views','サイト全体のページ表示'],['notes','NOTE記事の閲覧'],['clicks','BOOTHへの遷移']];
function el(tag,text,props={}){
 const node=document.createElement(tag);
 if(text!==undefined)node.textContent=text;
 Object.assign(node,props);
 return node;
}
function table(caption,headers,rows){
 const table=el('table'), head=el('thead'), header=el('tr'), body=el('tbody');
 table.append(el('caption',caption),head,body);
 head.append(header);
 headers.forEach(name=>header.append(el('th',name,{scope:'col'})));
 for(const [label,...values] of rows){
  const row=el('tr');row.append(el('th',label,{scope:'row'}));
  for(const value of values)row.append(el('td',format.format(value),{className:'analytics-number'}));
  body.append(row);
 }
 if(!rows.length){
  const row=el('tr');row.append(el('td','該当するデータはありません。',{colSpan:headers.length}));body.append(row);
 }
 const wrapper=el('div',undefined,{className:'analytics-table'});wrapper.append(table);return wrapper;
}
export function createAnalytics(api,root){
 const period=root.querySelector('#analytics-period'), date=root.querySelector('#analytics-date'), dateLabel=root.querySelector('#analytics-date-label');
 const status=root.querySelector('#analytics-status'), result=root.querySelector('#analytics-results');
 const refresh=root.querySelector('#analytics-refresh');
 let sequence=0;
 date.value=jst();date.max=jst();date.min='2000-01-01';
 async function load(){
  const ticket=++sequence;
  const current=period.value, day=current==='all'?jst():date.value;
  result.replaceChildren();
  if(!day||day>jst()||day<date.min){refresh.disabled=false;status.textContent='計測したい日付を入力してください。未来の日付は選べません。';return}
  status.textContent='集計を読み込み中…';
  refresh.disabled=true;
  try{
   const data=await api('analytics?'+new URLSearchParams({period:current,date:day}));
   if(ticket!==sequence)return;
   const start=data.startDay, length=current==='day'?10:current==='month'?7:4;
   const beforeStart=current!=='all'&&day.slice(0,length)<start.slice(0,length);
   const tz=timeFormat.format(new Date(data.started))+'（日本時間）';
   status.textContent=(beforeStart?'この期間は計測開始前です。':'計測は '+tz+' から。記録できた件数を表示しています。');
   if(beforeStart)return;
   const cards=el('div',undefined,{className:'analytics-cards'});
   for(const [key,label] of metrics){
    const card=el('div');card.append(el('h3',label),el('strong',format.format(data.totals[key])));cards.append(card);
   }
   const timeline=new Map(data.buckets.map(row=>[row.bucket,row]));
   const buckets=[], q=data.query, zeros={views:0,notes:0,clicks:0};
   if(current==='day')buckets.push(day);
   if(current==='month'){
    const stamp=new Date(day+'T00:00:00Z'), last=new Date(Date.UTC(stamp.getUTCFullYear(),stamp.getUTCMonth()+1,0)).getUTCDate();
    for(let i=1;i<=last;i++)buckets.push(day.slice(0,8)+String(i).padStart(2,'0'));
   }
   if(current==='year')for(let i=1;i<=12;i++)buckets.push(day.slice(0,5)+String(i).padStart(2,'0'));
   if(current==='all')for(let i=Number(start.slice(0,4));i<=Number(q.today.slice(0,4));i++)buckets.push(String(i));
   const dates=buckets.filter(key=>key>=start.slice(0,key.length)&&key<=q.today.slice(0,key.length))
    .reverse().map(key=>[key,...metrics.map(([name])=>(timeline.get(key)||zeros)[name])]);
   const rowLabel=current==='year'?'月':current==='all'?'年':'日';
   result.append(cards,table('期間の内訳',[rowLabel,'ページ表示','NOTE記事','BOOTH遷移'],dates));
   const shop=el('section',undefined,{className:'analytics-shop'});
   shop.append(el('h3','BOOTH遷移：商品カテゴリ別'));
   const rankings=el('div',undefined,{className:'analytics-rankings'});
   for(const [key,name] of productGroups){
    const entries=data.products.filter(p=>(p.category||'other')===key);
    if(key==='other'&&!entries.length)continue;
    const total=entries.reduce((sum,p)=>sum+p.count,0);
    const group=table(name+' · 合計 '+format.format(total)+' 回',['商品名 / BOOTH ID','遷移数'],entries.map(p=>[p.title===p.id?'BOOTH #'+p.id:p.title+'（#'+p.id+'）',p.count]));
    group.dataset.category=key;rankings.append(group);
   }
   shop.append(rankings);
   result.append(shop,table('記事別 NOTE閲覧',['記事名','閲覧数'],data.articles.map(a=>[a.title,a.count])));
  }catch(error){
   if(ticket===sequence)status.textContent=error.status===401?'ログインが切れました。ページを開き直して、再ログインしてください。':error.message;
  }finally{if(ticket===sequence)refresh.disabled=false}
 }
 period.addEventListener('change',()=>{dateLabel.hidden=period.value==='all';void load()});
 date.addEventListener('change',load);
 refresh.addEventListener('click',load);
 return load;
}
