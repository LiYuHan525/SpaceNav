import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { pinyin } from 'pinyin-pro';
import * as pure from '../.test-build/pinyinIndex.js';
const load=(file,dependencies)=>{
 const output=ts.transpileModule(readFileSync(new URL(`../src/${file}`,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const module={exports:{}};new Function('require','module','exports',output)(name=>{assert.ok(name in dependencies,name);const value=dependencies[name];return typeof value==='function'?value():value;},module,module.exports);return module.exports;
};
test('lazy dictionary import is absent until requested and shared within a page',async()=>{
 let imports=0,conversions=0;
 const gen=load('pinyinGenerator.ts',{'./pinyinIndex.js':pure,'pinyin-pro':()=>{imports++;return{pinyin:(...args)=>{conversions++;return pinyin(...args);}};}});
 assert.equal(imports,0);
 gen.indexBookmarkName('Docs 2026');assert.equal(imports,0);
 const a=gen.loadPinyinModule(),b=gen.loadPinyinModule();assert.strictEqual(a,b);await Promise.all([a,b]);
 await gen.loadPinyinModule();assert.equal(imports,1);
 gen.indexBookmarkName('楚雄平台');assert.equal(conversions,1);
});
test('failed dynamic import can be retried on a later explicit maintenance request',async()=>{
 let attempts=0;
 const gen=load('pinyinGenerator.ts',{'./pinyinIndex.js':pure,'pinyin-pro':()=>{if(++attempts===1)throw Error('offline');return{pinyin};}});
 await assert.rejects(gen.loadPinyinModule(),/offline/);
 await gen.loadPinyinModule();assert.equal(attempts,2);assert.equal(gen.indexBookmarkName('楚雄').initials,'cx');
});
test('search with missing or stale index uses raw text/URL/Tag and performs no generation or I/O',()=>{
 const search=load('search.ts',{'./pinyinIndex.js':pure}).searchBookmarks;
 const item={id:'b',spaceId:'s',folderId:null,name:'北京项目',externalUrl:'https://unit.test/route',tagId:'t'};
 const options={scope:'space',spaceId:'s',folderId:null,tags:[{id:'t',spaceId:'s',name:'项目标签'}]};
 for(const query of ['北京','route','标签'])assert.equal(search([item],{...options,query}).length,1);
 const stale=new Map([[pure.bookmarkSearchKey(item),{sourceName:'楚雄平台',fullPinyin:'chuxiongpingtai',initials:'cxpt',syllableOffsets:[0,3,8,12]}]]);
 assert.equal(search([item],{...options,query:'cx',index:stale}).length,0);
});
test('partial dictionary failure still persists English entries and leaves Nav data untouched',async t=>{
 const original=Object.getOwnPropertyDescriptor(globalThis,'chrome');t.after(()=>{if(original)Object.defineProperty(globalThis,'chrome',original);else delete globalThis.chrome;});
 const nav={bookmarks:[{id:'a',spaceId:'s',name:'楚雄'},{id:'b',spaceId:'s',name:'Docs'}]},before=JSON.stringify(nav);let cache;
 Object.defineProperty(globalThis,'chrome',{configurable:true,value:{storage:{local:{get:async key=>({[key]:cache}),set:async values=>{cache=values['spacenav:pinyin-index'];}}}}});
 const gen=load('pinyinGenerator.ts',{'./pinyinIndex.js':pure,'pinyin-pro':()=>{throw Error('offline');}});
 const store=load('pinyinIndexStorage.ts',{'./pinyinIndex.js':pure,'./pinyinGenerator.js':gen,'./storage.js':{isExtension:()=>true,withNavigationSnapshot:fn=>fn(nav)}});
 const available=[];await assert.rejects(store.refreshPinyinIndex(nav.bookmarks,index=>available.push(index)),/offline/);
 assert.equal(JSON.stringify(nav),before);assert.equal(Object.keys(cache.entries).length,1);
 assert.equal([...available.at(-1).values()][0].fullPinyin,'docs');
});
test('actual App clears positional selection when asynchronous search result identity changes',()=>{
 const source=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('App.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let callback;
 const visit=node=>{if(ts.isCallExpression(node)&&node.expression.getText(ast)==='useEffect'&&node.arguments[1]?.getText(ast)==='[resultIdentity]')callback=node.arguments[0].getText(ast);ts.forEachChild(node,visit);};visit(ast);assert.ok(callback);
 let selected=3,explicit=true;new Function('setSelectedIndex','setHasExplicitSelection',`return (${callback})();`)(value=>selected=value,value=>explicit=value);
 assert.equal(selected,-1);assert.equal(explicit,false);
});
