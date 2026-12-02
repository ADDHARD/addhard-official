import test from 'node:test';
import assert from 'node:assert/strict';
import {articleFormat} from '../ADDHARD/note/article-format.js';
import {articleFormatSource} from '../lib/note-format-source.js';
import {noteStudioPage} from '../lib/note-studio-page.js';
const fmt=articleFormat();
test('formatting combines and toggles styles without altering article text or older links',()=>{
 const text='abc [hello](https://example.com) <字>';
 let marks=fmt.toggle([],text.length,0,3,1);
 marks=fmt.toggle(marks,text.length,1,3,2);
 marks=fmt.toggle(marks,text.length,5,10,1);
 assert.equal(fmt.rich({text,marks}),'<strong>a</strong><strong><u>bc</u></strong> <a href="https://example.com/" target="_blank" rel="noopener noreferrer"><strong>hello</strong></a> &lt;字&gt;');
 assert.deepEqual(fmt.toggle(marks,text.length,0,3,1),[[1,3,2],[5,10,1]]);
 assert.deepEqual(fmt.changeText([[1,3,2]],'aaaa','aaaaa',[0,0]),[[2,4,2]]);
 assert.deepEqual(fmt.changeText([[1,3,2]],'abcd','abXcd',[2,2]),[[1,4,2]]);
 assert.equal(fmt.rich({text:'[legacy](https://example.org)'}),'<a href="https://example.org/" target="_blank" rel="noopener noreferrer">legacy</a>');
 assert.equal(fmt.rich({text:'a\nb',marks:[[2,3,2]]},true,true),'<ul><li>a</li><li><u>b</u></li></ul>');
});
test('contents use current heading names, hierarchy, and stable IDs',()=>{
 const h={id:crypto.randomUUID(),type:'h2',text:'導入'};
 const s={id:crypto.randomUUID(),type:'h3',text:'小見出し <テスト>'};
 const other={id:crypto.randomUUID(),type:'h2',text:'載せない'};
 const toc={type:'toc',targets:[s.id,h.id]};
 const out=fmt.renderBlock(toc,[toc,h,s,other],'#article/demo');
 assert.ok(out.includes('導入</a><ul><li>'));
 assert.ok(out.includes('href="#article/demo/heading-'+s.id+'"'));
 assert.ok(out.includes('小見出し &lt;テスト&gt;'));
 assert.ok(!out.includes('載せない'));
 assert.equal(fmt.renderBlock(toc,[toc,other],'#article/demo'),'');
 assert.ok(fmt.renderBlock(s,[],'').includes('id="heading-'+s.id+'"'));
});
test('authenticated studio embeds a valid script containing the shared formatter',()=>{
 assert.equal(articleFormatSource,articleFormat.toString());
 const body=noteStudioPage.split('<script nonce="__CSP_NONCE__">')[1].split('</script>')[0];
 assert.doesNotThrow(()=>new Function(body));
 assert.ok(!body.includes('__NOTE_FORMAT_FACTORY__'));
});

test('text colors combine with emphasis, survive edits, and can be removed by selection',()=>{
 const text='abcdef';
 const colors=fmt.colorRange([[0,6,'#009900']],6,1,4,'#FF0000');
 assert.deepEqual(colors,[[0,1,'#009900'],[1,4,'#ff0000'],[4,6,'#009900']]);
 assert.equal(fmt.rich({text,colors,marks:[[1,4,3]]}),'<span data-note-color="#009900">a</span><strong><u><span data-note-color="#ff0000">bcd</span></u></strong><span data-note-color="#009900">ef</span>');
 assert.deepEqual(fmt.colorRange(colors,6,2,5,''),[[0,1,'#009900'],[1,2,'#ff0000'],[5,6,'#009900']]);
 assert.deepEqual(fmt.remapColors(colors,text,'abXcdef',[2,2]),[[0,1,'#009900'],[1,5,'#ff0000'],[5,7,'#009900']]);
 assert.equal(fmt.rich({text,colors:[[0,1,'not-a-color']]}),text);
 assert.ok(!fmt.validColors([[2,5,'#000000'],[4,6,'#ffffff']],6));
});

test('callout renders readable, escaped text with a safe background preset',()=>{
 const fmt=articleFormat();
 const b={type:'callout',text:'Line 1\n<b>X</b>',tone:'rose',marks:[[0,6,1]]};
 const noFigure=()=>assert.fail('text blocks do not render as media');
 assert.equal(fmt.renderBlock(b,[],'',noFigure),'<div class="note-callout" data-tone="rose"><strong>Line 1</strong>\n&lt;b&gt;X&lt;/b&gt;</div>');
 assert.match(fmt.renderBlock({...b,tone:'" injected="'},[],'',noFigure),/data-tone="dark"/);
 assert.equal(fmt.renderBlock({...b,text:' '},[],'',noFigure),'');
});

test('BOOTH cards escape text, constrain thumbnail origins, and fall back to a simple product link',()=>{
 const fmt=articleFormat();
 const b={type:'booth',href:'https://sample.booth.pm/items/123?tracking=x',card:{title:'<em>Title</em>',image:'https://booth.pximg.net.evil.test/i/123/x.png'}};
 const out=fmt.renderBlock(b,[],'',()=>assert.fail('not a figure'));
 assert.match(out,/href="https:\/\/sample\.booth\.pm\/items\/123"/);
 assert.match(out,/&lt;em&gt;Title&lt;\/em&gt;/);
 assert.doesNotMatch(out,/<img|tracking=/);
 assert.match(fmt.renderBlock({...b,card:null},[],'',()=>''),/BOOTHの商品を見る/);
 assert.equal(fmt.renderBlock({...b,href:'https://sample.booth.pm.evil.test/items/123'},[],'',()=>''),'');
});

test('divider renders a semantic horizontal rule without user-defined markup',()=>{
 const fmt=articleFormat();
 assert.equal(fmt.renderBlock({type:'divider',text:'ignored'},[],'',()=>assert.fail('not a figure')),'<hr class="note-divider">');
});

test('callout colors preserve legacy presets, accept HEX and keep default text readable',()=>{
 const fmt=articleFormat(), b={type:'callout',text:'Example',tone:'rose'};
 assert.equal(fmt.calloutColor(b),'#48262f');
 assert.equal(fmt.calloutColor({...b,background:'#FFEABB'}),'#ffeabb');
 assert.match(fmt.renderBlock({...b,background:'#FFEABB'},[],'',()=>''),/data-note-background="#ffeabb"/);
 assert.doesNotMatch(fmt.renderBlock({...b,background:'red; color:blue'},[],'',()=>''),/data-note-background/);
 assert.equal(fmt.readableInk('#ffffff'),'#000000');
 assert.equal(fmt.readableInk('#0b171e'),'#ffffff');
});
