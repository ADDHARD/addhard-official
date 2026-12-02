import {cp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {renderPage,validate} from '../lib/content.js';
import {analyticsProducts,trackedBoothHref} from '../lib/analytics-catalog.js';
const data=validate(JSON.parse(await readFile('data/content.json','utf8')));
await rm('dist',{recursive:true,force:true}); await mkdir('dist',{recursive:true});
await cp('ADDHARD','dist',{recursive:true});
await cp('admin','dist/admin',{recursive:true});
for(const file of ['news.html','robots.txt','sitemap.xml','google183c793b1275e4e6.html']) await cp(file,`dist/${file}`);
await mkdir('dist/data',{recursive:true}); await cp('data/content.json','dist/data/content.json');
const products=analyticsProducts(data), productMap=new Map(products.map(p=>[p.id,p]));
const tracked=(html,page)=>html.replace(/\bhref="(https:\/\/[^"<>]+)"/g,(_,url)=>{const href=trackedBoothHref(url,productMap);return 'href="'+href+'"'+(href===url?'':' data-analytics-booth="'+url+'"')}).replace('</head>', '<script src="/JS/public-analytics.js?v=1" data-page="'+page+'"></script>\n</head>');
await writeFile('dist/data/analytics-products.json',JSON.stringify(products.map(({id,url})=>({id,url}))));
const analyticsScript=await readFile('dist/JS/public-analytics.js','utf8');
await writeFile('dist/JS/public-analytics.js',analyticsScript.replace('/* @ANALYTICS_IDS */[]',JSON.stringify([...productMap.keys()])));
const note=await readFile('dist/note/index.html','utf8');
await writeFile('dist/note/index.html',note.replace('<script type="module">','<script src="/JS/public-analytics.js?v=1"></script>\n<script type="module">'));
for(const item of products){
 const dir='dist/go-booth/'+item.id;
 await mkdir(dir,{recursive:true});
 const safe=item.url.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;');
 await writeFile(dir+'/index.html','<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="robots" content="noindex,nofollow"><meta http-equiv="refresh" content="0;url='+safe+'"><title>BOOTH</title><p><a href="'+safe+'">BOOTHで商品を見る</a></p></html>');
}
for(const [file,archive,home] of [['HTML/index.html',false,''],['HTML/news.html',true,'./index.html'],['CSS/news.html',true,'../HTML/index.html'],['CSS/news',true,'../HTML/index.html'],['news.html',true,'./HTML/index.html']]) {
 // Legacy CSS/news routes contain only a JavaScript placeholder. Generate them
 // from the full archive template before disabling that old JS renderer.
 const legacyArchive=file.startsWith('CSS/news');
 let source=await readFile(legacyArchive?'news.html':`dist/${file}`,'utf8');
 if(legacyArchive) source=source.replaceAll('./HTML/index.html','../HTML/index.html').replaceAll('./CSS/','../CSS/').replaceAll('./JS/','../JS/').replaceAll('./IMG/','../IMG/');
 await writeFile(`dist/${file}`,tracked(renderPage(source,data,archive,home),archive?'news':'home'));
}
let main=await readFile('dist/JS/main.js','utf8');
main=main.replace('renderNewsArchivePage();','/* Archive HTML is generated from data/content.json. */');
await writeFile('dist/JS/main.js',main);
const index=await readFile('dist/HTML/index.html','utf8');
await writeFile('dist/index.html',index.replaceAll('../CSS/','/CSS/').replaceAll('../JS/','/JS/').replaceAll('../IMG/','/IMG/'));
await writeFile('dist/_routes.json',JSON.stringify({version:1,include:['/api/*','/go-booth/*'],exclude:[]}));
await writeFile('dist/_headers','/admin/*\n  Cache-Control: no-store\n  X-Robots-Tag: noindex, nofollow\n  X-Frame-Options: DENY\n  Content-Security-Policy: default-src \'self\'; script-src \'self\'; style-src \'self\'; img-src \'self\' https: blob:; frame-src \'self\'; base-uri \'self\'; form-action \'self\'\n/CSS/news\n  Content-Type: text/html; charset=utf-8\n');
console.log('Built dist: site + admin');
