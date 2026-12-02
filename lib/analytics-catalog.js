export function boothItem(value) {
 try {
  const url=new URL(value);
  const id=url.pathname.match(/^\/(?:[a-z]{2}\/)?items\/([1-9]\d{0,11})\/?$/i)?.[1];
  if(id && url.protocol==='https:' && /^(?:[a-z0-9-]+\.)?booth\.pm$/.test(url.hostname) &&
    !url.username && !url.password && !url.port && !url.search && !url.hash && !/[?#]/.test(url.href)) return {id,url:url.href};
 } catch {}
 return null;
}
export function analyticsProducts(data,{includeHistory=false}={}) {
 const products=new Map();
 for(const group of ['shapekeys','eyeTextures','tools','news']) {
  for(const row of data[group]||[]) {
   const visible=group==='news'||row.visible!==false;
   if(!visible&&!includeHistory)continue;
   const product=boothItem(row.url);
   if(!product)continue;
   const previous=products.get(product.id);
   const category=group==='news'?previous?.category||'other':group;
   if(!previous||(!previous.visible&&visible))products.set(product.id,{...product,category,visible,title:group==='news'&&previous?previous.title:(row.name||row.title||product.id).replace(/\s+/g,' ').trim()});
  }
 }
 return [...products.values()];
}
export function trackedBoothHref(value,products) {
 const item=boothItem(value);
 if(!item)return value;
 const product=products.get(item.id);
 // Generic BOOTH storefront URLs can refer to the same globally unique item.
 return product ? '/go-booth/'+item.id+'/' : value;
}
