(() => {
 if(!/^https?:$/.test(location.protocol) || window.top!==window)return;
 const own=(href)=> {
  try {
   const url=new URL(href);
   return url.protocol==='https:'&&!url.port&&!url.username&&!url.password&&!url.search&&!url.hash&&!/[?#]/.test(url.href)&&
    /^(?:[a-z0-9-]+\.)?booth\.pm$/.test(url.hostname)?url.pathname.match(/^\/(?:[a-z]{2}\/)?items\/([1-9]\d{0,11})\/?$/i)?.[1]:null;
  }catch{return null}
 };
 const known=new Set(/* @ANALYTICS_IDS */[]);
 let current='',counted=false;
 function submit(){
  if(!current||counted||document.visibilityState!=='visible'||document.prerendering)return;
  counted=true;
  void fetch('/api/analytics/event',{method:'POST',body:current,credentials:'omit',keepalive:true,cache:'no-store'}).catch(()=>{});
 }
 function view(key) {
  if(current!==key){current=key;counted=false}
  submit();
 }
 function linkify(root){
  for(const anchor of root.querySelectorAll('a[href]')){
   const id=own(anchor.href);
   if(known.has(id))anchor.href='/go-booth/'+id+'/';
  }
 }
 document.addEventListener('visibilitychange',submit);
 document.addEventListener('prerenderingchange',submit);
 window.addEventListener('pageshow',event=>{if(event.persisted){counted=false;submit()}});
 window.AddhardAnalytics={view,linkify};
 const page=document.currentScript?.dataset.page;
 if(page)view('page:'+page);
})();
