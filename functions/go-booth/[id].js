import {redirectBooth} from '../../lib/analytics.js';
export async function onRequest(ctx){
 try{
  const response=await ctx.env.ASSETS.fetch(new URL('/data/analytics-products.json',ctx.request.url));
  if(!response.ok)throw new Error('Product directory missing');
  return await redirectBooth(ctx,await response.json());
 }catch{
  // The generated static page retains the real merchant link if the lookup fails.
  return ctx.next();
 }
}
