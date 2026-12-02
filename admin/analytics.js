const format=new Intl.NumberFormat('ja-JP');
const jst=()=>new Date(Date.now()+9*3600000).toISOString().slice(0,10);
const timeFormat=new Intl.DateTimeFormat('ja-JP',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Tokyo'});
const metrics=[['views','サイト全体のページ表示'],['notes','NOTE記事の閲覧'],['clicks','BOOTHへの遷移']];
const groups=[['shapekeys','シェイプキー'],['eyeTextures','アイテク'],['tools','Tool'],['note','Note'],['other','その他']];
const units={day:'時間別',month:'日ごと',year:'月ごと',all:'年ごと'};
const pad=n=>String(n).padStart(2,'0');
function el(tag,text,props={}){
 const node=document.createElement(tag);
 if(text!==undefined)node.textContent=text;
 Object.assign(node,props);
 return node;
}
function table(caption,headers,rows){
 const node=el('table'), head=el('thead'), header=el('tr'), body=el('tbody');
 node.append(el('caption',caption),head,body);
 head.append(header);
 headers.forEach(name=>header.append(el('th',name,{scope:'col'})));
 for(const [label,...values] of rows){
  const row=el('tr');row.append(el('th',label,{scope:'row'}));
  for(const value of values)row.append(el('td',value===null?'—':format.format(value),{className:'analytics-number'}));
  body.append(row);
 }
 if(!rows.length){
  const row=el('tr');row.append(el('td','該当するデータはありません。',{colSpan:headers.length}));body.append(row);
 }
 const wrapper=el('div',undefined,{className:'analytics-table'});wrapper.append(node);return wrapper;
}
export function seriesFor(data,key){
 const {mode,value,today}=data.query;
 const buckets=[], hourly=mode==='day';
 if(hourly)for(let i=0;i<24;i++)buckets.push(value+'T'+pad(i));
 if(mode==='month'){
  const stamp=new Date(value+'T00:00:00Z'), last=new Date(Date.UTC(stamp.getUTCFullYear(),stamp.getUTCMonth()+1,0)).getUTCDate();
  for(let i=1;i<=last;i++)buckets.push(value.slice(0,8)+pad(i));
 }
 if(mode==='year')for(let i=1;i<=12;i++)buckets.push(value.slice(0,5)+pad(i));
 if(mode==='all')for(let i=Number(data.startDay.slice(0,4));i<=Number(today.slice(0,4));i++)buckets.push(String(i));
 const counts=new Map((hourly?(data.hourly||[]):data.buckets).map(row=>[row.bucket,key==='note'?row.notes:row.categories?.[key]]));
 return buckets.map(bucket=>{
  const after=bucket>(hourly?data.currentHour:today.slice(0,bucket.length));
  const before=bucket<(hourly?data.hourlyStart:data.startDay.slice(0,bucket.length));
  const label=hourly?bucket.slice(-2)+':00':mode==='month'?Number(bucket.slice(-2))+'日':mode==='year'?Number(bucket.slice(-2))+'月':bucket+'年';
  return {bucket,label,value:before||after?null:counts.get(bucket)||0};
 });
}
const svgns='http://www.w3.org/2000/svg';
function svg(tag,attrs={},text){
 const node=document.createElementNS(svgns,tag);
 for(const [key,val] of Object.entries(attrs))node.setAttribute(key,val);
 if(text!==undefined)node.textContent=text;
 return node;
}
function chart(data,key,name){
 const series=seriesFor(data,key), mode=data.query.mode;
 const unit=key==='note'?'閲覧':'BOOTH遷移';
 const panel=el('section',undefined,{className:'analytics-chart'});
 panel.dataset.chart=key;
 panel.append(el('h3',name+'の'+unit+'推移'),el('p',units[mode]+' · 日本時間', {className:'hint analytics-chart-unit'}));
 const w=520, top=18, bottom=190, right=502;
 const max=Math.max(1,...series.map(x=>x.value||0));
 const raw=Math.max(1,max/4), power=10**Math.floor(Math.log10(raw));
 const step=([1,2,5,10].find(n=>n*power>=raw)||10)*power, ceiling=Math.ceil(max/step)*step;
 const left=Math.max(45,format.format(ceiling).length*8+12), stride=(right-left)/Math.max(1,series.length);
 const y=value=>bottom-(value/ceiling)*(bottom-top);
 const graphic=svg('svg',{viewBox:'0 0 '+w+' 218',role:'img','aria-label':name+'の'+unit+'推移。値は下の「全件の数値を見る」から確認できます。'});
 for(let value=0;value<=ceiling;value+=step){
  const pos=y(value);
  graphic.append(svg('line',{x1:left,y1:pos,x2:right,y2:pos,class:'chart-grid'}),svg('text',{x:left-8,y:pos+4,'text-anchor':'end',class:'chart-label'},format.format(value)));
 }
 const labelEvery=series.length>24?5:series.length>12?4:series.length>6?2:1;
 series.forEach((point,i)=>{
  const x=left+(i+.5)*stride;
  const glyph=point.value===null
   ?svg('line',{x1:x-stride*.2,y1:bottom-3,x2:x+stride*.2,y2:bottom-3,class:'chart-unavailable'})
   :point.value===0?svg('circle',{cx:x,cy:bottom-2,r:2,class:'chart-bar'})
   :svg('rect',{x:x-Math.min(16,stride*.31),y:y(point.value),width:Math.min(32,stride*.62),height:bottom-y(point.value),rx:2,class:'chart-bar'});
  glyph.setAttribute('data-count',point.value===null?'unavailable':String(point.value));
  glyph.append(svg('title',{},point.label+'：'+(point.value===null?'未計測／未来':format.format(point.value)+' 回')));
  graphic.append(glyph);
  if(i===series.length-1||i%labelEvery===0&&series.length-1-i>=Math.max(1,labelEvery-1))graphic.append(svg('text',{x,y:210,'text-anchor':'middle',class:'chart-label'},point.label));
 });
 panel.append(graphic);
 if(mode==='day')panel.append(el('p','時間別の記録は '+timeFormat.format(new Date(data.hourlyStarted))+' から。開始時刻を含む時間帯は、開始後の分だけを表示します。',{className:'hint chart-coverage'}));
 if(series.some(row=>row.value===null))panel.append(el('p','「—」は計測前または未来の枠です。0件とは区別しています。',{className:'hint chart-coverage'}));
 const details=el('details',undefined,{className:'analytics-detail'});
 details.append(el('summary','全件の数値を見る'),table(units[mode]+'の記録',['時間・日付',unit+'数'],series.map(p=>[p.label,p.value])));
 panel.append(details);return panel;
}
function tabs(data,selected,storeSelection){
 const section=el('section',undefined,{className:'analytics-shop'});
 section.append(el('h3','商品・記事の推移'));
 const strip=el('div',undefined,{className:'analytics-tabs'});
 strip.setAttribute('role','tablist');strip.setAttribute('aria-label','表示するカテゴリ');
 const body=el('div',undefined,{id:'analytics-category-view',className:'analytics-category-view'});
 body.setAttribute('role','tabpanel');body.tabIndex=0;
 const options=groups.filter(([key])=>key!=='other'||data.products.some(p=>(p.category||'other')==='other'));
 const buttons=options.map(([key,name])=>{
  const button=el('button',name,{type:'button',id:'analytics-group-'+key});
  button.dataset.category=key;button.setAttribute('role','tab');button.setAttribute('aria-controls',body.id);
  strip.append(button);return button;
 });
 function select(i){
  const [key,name]=options[i];storeSelection(key);
  buttons.forEach((button,index)=>{button.setAttribute('aria-selected',String(index===i));button.tabIndex=index===i?0:-1});
  body.setAttribute('aria-labelledby',buttons[i].id);
  const note=key==='note', entries=note?data.articles:data.products.filter(p=>(p.category||'other')===key);
  const total=entries.reduce((sum,p)=>sum+p.count,0);
  const list=table(name+' · 合計 '+format.format(total)+' 回',note?['記事名','閲覧数']:['商品名 / BOOTH ID','遷移数'],
   entries.map(p=>[note?p.title:p.title===p.id?'BOOTH #'+p.id:p.title+'（#'+p.id+'）',p.count]));
  body.replaceChildren(list,chart(data,key,name));
 }
 buttons.forEach((button,i)=>{
  button.addEventListener('click',()=>select(i));
  button.addEventListener('keydown',event=>{
   const next={ArrowRight:(i+1)%buttons.length,ArrowLeft:(i-1+buttons.length)%buttons.length,Home:0,End:buttons.length-1}[event.key];
   if(next!==undefined){event.preventDefault();select(next);buttons[next].focus()}
  });
 });
 select(Math.max(0,options.findIndex(([key])=>key===selected)));
 section.append(strip,body);return section;
}
export function createAnalytics(api,root){
 const period=root.querySelector('#analytics-period'), date=root.querySelector('#analytics-date'), dateLabel=root.querySelector('#analytics-date-label');
 const status=root.querySelector('#analytics-status'), result=root.querySelector('#analytics-results');
 const refresh=root.querySelector('#analytics-refresh');
 let sequence=0, selected='shapekeys';
 date.value=jst();date.max=jst();date.min='2000-01-01';
 async function load(){
  const ticket=++sequence;
  const current=period.value, day=current==='all'?jst():date.value;
  result.replaceChildren();
  if(!day||day>jst()||day<date.min){refresh.disabled=false;status.textContent='集計したい日付を入力してください。未来の日付は選べません。';return}
  status.textContent='集計を読み込み中…';
  refresh.disabled=true;
  try{
   const data=await api('analytics?'+new URLSearchParams({period:current,date:day}));
   if(ticket!==sequence)return;
   const length=current==='day'?10:current==='month'?7:4;
   const before=current!=='all'&&day.slice(0,length)<data.startDay.slice(0,length);
   const tz=timeFormat.format(new Date(data.started))+'（日本時間）';
   status.textContent=before?'この期間は計測開始前です。':'計測は '+tz+' から。記録できた件数を表示しています。';
   if(before)return;
   const cards=el('div',undefined,{className:'analytics-cards'});
   for(const [key,label] of metrics){
    const card=el('div');card.append(el('h3',label),el('strong',format.format(data.totals[key])));cards.append(card);
   }
   const summary=el('details',undefined,{className:'analytics-detail analytics-overall'});
   summary.append(el('summary','サイト全体の期間内訳を見る'),
    table('期間の内訳',['日付','ページ表示','NOTE記事','BOOTH遷移'],
     [...data.buckets].reverse().map(row=>[row.bucket,row.views,row.notes,row.clicks])));
   result.append(cards,tabs(data,selected,key=>{selected=key}),summary);
  }catch(error){
   if(ticket===sequence)status.textContent=error.status===401?'ログインが切れました。ページを開き直して、再ログインしてください。':error.message;
  }finally{if(ticket===sequence)refresh.disabled=false}
 }
 period.addEventListener('change',()=>{dateLabel.hidden=period.value==='all';void load()});
 date.addEventListener('change',load);
 refresh.addEventListener('click',load);
 return load;
}
