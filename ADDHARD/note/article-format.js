// Shared by the reader, authenticated preview, and article validation.
export function articleFormat(){
 const categories=Object.freeze(['導入ガイド','改変のコツ','制作ノート','商品レビュー','Unity','Blender','その他']);
 const idPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
 const isId=id=>typeof id==='string'&&idPattern.test(id);
 const isHeading=b=>b.type==='h2'||b.type==='h3';
 const E=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
 const safeUrl=v=>{try{const u=new URL(v);return ['https:','http:'].includes(u.protocol)?u.href:''}catch{return ''}};
 // UTF-16 offsets match textarea selectionStart/End. Bit 1 is bold, bit 2 is underline.
 const isColor=v=>typeof v==='string'&&/^#[a-fA-F0-9]{6}$/.test(v);
 function validRuns(marks,length,value){
  if(!Array.isArray(marks)||marks.length>length)return false;
  let last=0;
  for(const run of marks){
   if(!Array.isArray(run)||run.length!==3)return false;
   const [s,e,mask]=run;
   if(!Number.isInteger(s)||!Number.isInteger(e)||s<last||e<=s||e>length||!value(mask))return false;
   last=e;
  }
  return true;
 }
 const validMarks=(m,l)=>validRuns(m,l,n=>[1,2,3].includes(n));
 const validColors=(c,l)=>validRuns(c,l,isColor);
 function masks(marks,length){
  const result=new Uint8Array(length);
  if(validMarks(marks,length))for(const [s,e,mask] of marks)result.fill(mask,s,e);
  return result;
 }
 function runs(flags){
  const out=[];
  for(let i=0;i<flags.length;){
   const s=i,mask=flags[i++];
   while(i<flags.length&&flags[i]===mask)i++;
   if(mask)out.push([s,i,mask]);
  }
  return out;
 }
 const fullyMarked=(marks,s,e,bit)=>s<e&&marks.reduce((n,[a,b,m])=>n+((m&bit)?Math.max(0,Math.min(e,b)-Math.max(s,a)):0),0)===e-s;
 function toggle(marks,length,s,e,bit){
  const flags=masks(marks,length), remove=fullyMarked(marks||[],s,e,bit);
  for(let i=s;i<e;i++)flags[i]=remove?flags[i]&~bit:flags[i]|bit;
  return runs(flags);
 }
 function editBounds(before,after,selection){
  let s=0,end=before.length,stop=after.length;
  const newEnd=selection&&after.length-(before.length-selection[1]);
  if(selection&&newEnd>=selection[0]&&before.slice(0,selection[0])===after.slice(0,selection[0])&&before.slice(selection[1])===after.slice(newEnd)){
   [s,end]=selection;stop=newEnd;
  }else{
   while(s<end&&s<stop&&before[s]===after[s])s++;
   while(end>s&&stop>s&&before[end-1]===after[stop-1]){end--;stop--}
  }
  return [s,end,stop];
 }
 function changeText(marks,before,after,selection){
  if(!marks?.length||before===after)return marks||[];
  const [s,end,stop]=editBounds(before,after,selection);
  const prev=masks(marks,before.length), next=new Uint8Array(after.length);
  next.set(prev.subarray(0,s));next.set(prev.subarray(end),stop);
  // Insertions inside a formatted span inherit only styles present on both sides.
  if(stop>s){let inherited=s===end?(prev[s-1]||0)&(prev[s]||0):(prev[s]||0);for(let i=s+1;i<end;i++)inherited&=prev[i];next.fill(inherited,s,stop)}
  return runs(next);
 }
 function colorArray(colors,length){
  const result=Array(length).fill('');
  if(validColors(colors,length))for(const [s,e,c] of colors)result.fill(c.toLowerCase(),s,e);
  return result;
 }
 function colorRange(colors,length,s,e,color){
  return runs(colorArray(colors,length).fill(isColor(color)?color.toLowerCase():'',s,e));
 }
 function remapColors(colors,before,after,selection){
  if(!colors?.length||before===after)return colors||[];
  const prev=colorArray(colors,before.length), [s,end,stop]=editBounds(before,after,selection);
  let fill=prev[s]||'';
  if(s===end&&prev[s-1]!==fill)fill='';
  for(let i=s+1;i<end&&fill;i++)if(prev[i]!==fill)fill='';
  return runs([...prev.slice(0,s),...Array(stop-s).fill(fill),...prev.slice(end)]);
 }
 function readableInk(hex){
  const rgb=hex.slice(1).match(/../g).map(c=>{const x=parseInt(c,16)/255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4});
  return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722>.179?'#000000':'#ffffff';
 }
 function paint(root){
  for(const el of root.querySelectorAll('[data-note-background]')){
   const color=el.dataset.noteBackground;
   if(isColor(color)){el.style.backgroundColor=color;el.style.color=readableInk(color)}
  }
  for(const el of root.querySelectorAll('[data-note-color]'))if(isColor(el.dataset.noteColor))el.style.color=el.dataset.noteColor;
 }
 function rich(b,links=true,list=false){
  const t=String(b.text??''), m=validMarks(b.marks,t.length)?b.marks:[];
  const colors=validColors(b.colors,t.length)?b.colors:[];
  function colored(s,e){
   let pos=s,html='';
   for(const [a,z,c] of colors){
    if(z<=pos)continue;
    if(a>=e)break;
    const x=Math.max(pos,a),y=Math.min(e,z);
    html+=E(t.slice(pos,x))+'<span data-note-color="'+c+'">'+E(t.slice(x,y))+'</span>';pos=y;
   }
   return html+E(t.slice(pos,e));
  }
  function renderSpan(s,e){
   let pos=s, html='';
   for(const [a,z,flag] of m){
    if(z<=pos)continue;
    if(a>=e)break;
    const x=Math.max(pos,a), y=Math.min(z,e);
    html+=colored(pos,x);
    let v=colored(x,y);
    if(flag&2)v='<u>'+v+'</u>';
    if(flag&1)v='<strong>'+v+'</strong>';
    html+=v;pos=y;
   }
   return html+colored(pos,e);
  }
  function line(s,e){
   if(!links)return renderSpan(s,e);
   let pos=s, html='';
   for(const x of t.slice(s,e).matchAll(/\[([^\]\n]+)\]\(([^)\n]+)\)/g)){
    const at=s+x.index, end=at+x[0].length, href=safeUrl(x[2]);
    html+=renderSpan(pos,at)+(href?'<a href="'+E(href)+'" target="_blank" rel="noopener noreferrer">'+renderSpan(at+1,at+1+x[1].length)+'</a>':renderSpan(at,end));pos=end;
   }
   return html+renderSpan(pos,e);
  }
  if(!list){
   if(b.type!=='p'&&b.type!=='callout')return line(0,t.length);
   let pos=0;
   return t.split('\n').map(row=>{
    const start=pos,end=start+row.length;
    pos=end+1;
    // Align manually typed step markers without changing the stored text or decimals.
    const digits=/^([0-9]{1,4})[.\uff0e](?![0-9\uff10-\uff19.\uff0e])(?=[ \t\u3000]*\S)/.exec(row)?.[1];
    if(!digits)return line(start,end);
    const stop=start+digits.length;
    return '<span class="note-step-digits">'+renderSpan(start,stop)+'</span>'+line(stop,end);
   }).join('\n');
  }
  const numbered=b.listStyle==='numbered';
  let pos=0,html='',number=0;
  for(const row of t.split('\n')){
   if(row.trim()){
    const content=line(pos,pos+row.length);
    html+=numbered?'<li><span class="note-list-number" aria-hidden="true"><span class="note-step-digits">'+(++number)+'</span><span>.</span></span><span class="note-list-text">'+content+'</span></li>':'<li>'+content+'</li>';
   }
   pos+=row.length+1;
  }
  return html?(numbered?'<ol class="note-numbered-list" role="list">'+html+'</ol>':'<ul>'+html+'</ul>'):'';
 }
 const headings=blocks=>blocks.filter(b=>isHeading(b)&&isId(b.id)&&b.text?.trim());
 const anchor=id=>'heading-'+id;
 function toc(blocks,targets,route){
  const selected=new Set(targets), groups=[];
  let group=null;
  for(const b of headings(blocks)){
   if(b.type==='h2'){group={parent:selected.has(b.id)?b:null,children:[]};groups.push(group)}
   else if(selected.has(b.id)){if(!group){group={parent:null,children:[]};groups.push(group)}group.children.push(b)}
  }
  const link=b=>'<a href="'+E(route+'/'+anchor(b.id))+'" data-note-jump="'+E(anchor(b.id))+'">'+E(b.text)+'</a>';
  const entries=groups.flatMap(({parent,children})=>parent?['<li>'+link(parent)+(children.length?'<ul>'+children.map(b=>'<li>'+link(b)+'</li>').join('')+'</ul>':'')+'</li>']:children.map(b=>'<li class="toc-sub">'+link(b)+'</li>')).join('');
  return entries?'<nav class="note-toc" aria-label="目次"><p class="toc-title">目次</p><ul>'+entries+'</ul></nav>':'';
 }
 function boothProduct(raw){
  if(typeof raw!=='string'||raw.length>2000)return null;
  try{
   const u=new URL(raw.trim()), id=u.pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?items\/([1-9]\d{0,11})\/?$/)?.[1];
   if(u.protocol!=='https:'||u.username||u.password||u.port||!id||!(/^(?:[a-z0-9-]+\.)?booth\.pm$/).test(u.hostname))return null;
   return {id,href:u.origin+u.pathname.replace(/\/$/,''),host:u.hostname};
  }catch{return null}
 }
 function boothImage(raw,id){
  if(typeof raw!=='string'||raw.length>1600)return '';
  try{
   const u=new URL(raw);
   return u.origin==='https://booth.pximg.net'&&!u.username&&!u.password&&u.pathname.includes('/i/'+id+'/')?u.origin+u.pathname:'';
  }catch{return ''}
 }
 function boothMetadata(data,id){
  const trim=(v,n)=>typeof v==='string'?v.replace(/\s+/g,' ').trim().slice(0,n):'';
  return {title:trim(data?.title,180),description:trim(data?.description,180),shop:trim(data?.shop,80),image:boothImage(data?.image,id)};
 }
 function cardUrl(raw,max,httpsOnly=false){
  if(typeof raw!=='string'||raw.trim().length>max)return null;
  try{const u=new URL(raw.trim());return (u.protocol==='https:'||!httpsOnly&&u.protocol==='http:')&&!u.username&&!u.password?u:null}catch{return null}
 }
 function linkCardTarget(raw){
  const product=boothProduct(raw);if(product)return product;
  const u=cardUrl(raw,2000);return u?{href:u.href,host:u.host}:null;
 }
 function linkCardMetadata(data,target){
  const result=boothMetadata(data,target.id);
  if(!target.id)result.image=cardUrl(data?.image,1600,true)?.href||'';
  return result;
 }
 function boothCard(b){
  const product=linkCardTarget(b.href);if(!product)return '';
  const {title,shop,description,image}=linkCardMetadata(b.card,product);
  return '<a class="note-booth" href="'+E(product.href)+'" target="_blank" rel="noopener noreferrer"><div class="note-booth-copy"><strong>'+E(title||(product.id?'BOOTH\u306e\u5546\u54c1\u3092\u898b\u308b':product.host))+'</strong>'+(description?'<small class="note-booth-desc">'+E(description)+'</small>':'')+'<small>'+E(shop?shop+' \u00b7 '+product.host:product.host)+'</small></div>'+(image?'<img alt="" loading="lazy" referrerpolicy="no-referrer" src="'+E(image)+'">':'')+'</a>';
 }
 const calloutTones={dark:'#0b171e',green:'#15372e',blue:'#1c3152',gold:'#42351a',rose:'#48262f'};
 const calloutColor=b=>isColor(b.background)?b.background.toLowerCase():Object.hasOwn(calloutTones,b.tone)?calloutTones[b.tone]:calloutTones.dark;
 function renderBlock(b,blocks,route,figure){
  switch(b.type){
   case 'divider':return '<hr class="note-divider">';
   case 'callout':return b.text?.trim()?'<div class="note-callout" data-tone="'+(Object.hasOwn(calloutTones,b.tone)?b.tone:'dark')+'"'+(isColor(b.background)?' data-note-background="'+calloutColor(b)+'"':'')+'>'+rich(b)+'</div>':'';
   case 'p':return '<p>'+rich(b)+'</p>';
   case 'list':return rich(b,true,true);
   case 'h2':case 'h3':return '<'+b.type+(isId(b.id)?' class="note-heading" id="'+anchor(b.id)+'" tabindex="-1"':'')+'>'+rich(b,false)+'</'+b.type+'>';
   case 'toc':return toc(blocks,b.targets,route);
   case 'booth':return boothCard(b);
   case 'link':{const href=safeUrl(b.href);return href?'<p><a href="'+E(href)+'" target="_blank" rel="noopener noreferrer">'+E(b.text||b.href)+'</a></p>':''}
   default:return figure(b);
  }
 }
 function jump(main,id){
  if(!id||!/^heading-[a-f0-9-]{36}$/.test(id))return false;
  const el=main.querySelector('#'+id);
  if(!el)return false;
  el.focus({preventScroll:true});el.scrollIntoView({block:'start'});
  return true;
 }
 function handleJump(event,main){
  const link=event.target.closest('[data-note-jump]');
  if(!link||event.defaultPrevented||event.button||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
  if(!jump(main,link.dataset.noteJump))return;
  event.preventDefault();
  const next=link.getAttribute('href');
  if(location.hash!==next)history.pushState(null,'',next);
 }
 return {categories,boothProduct,boothMetadata,linkCardTarget,linkCardMetadata,calloutTones,calloutColor,readableInk,isId,isHeading,validMarks,validColors,isColor,colorRange,remapColors,paint,fullyMarked,toggle,changeText,rich,headings,renderBlock,jump,handleJump};
}
