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
