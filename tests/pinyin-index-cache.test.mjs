import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { pinyin } from 'pinyin-pro';
import * as pureIndex from '../.test-build/pinyinIndex.js';

test('actual search chain never reconverts during input and only converts renamed/new names', async () => {
  let conversions = 0;
  const load = (file, dependencies) => {
    const output = ts.transpileModule(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), { compilerOptions:{ module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022 } }).outputText;
    const module = { exports:{} };
    new Function('require','module','exports',output)(name => { assert.ok(name in dependencies,name); return dependencies[name]; },module,module.exports);
    return module.exports;
  };
  const indexModule = load('pinyinGenerator.ts',{'./pinyinIndex.js':pureIndex,'pinyin-pro':{pinyin:(...args)=>{ conversions++; return pinyin(...args); }}});
  await indexModule.loadPinyinModule();
  const searchModule = load('search.ts',{'./pinyinIndex.js':pureIndex});
  const bookmarks = Array.from({length:100},(_,i)=>({id:`b${i}`,spaceId:'s',folderId:null,name:`珠海边检项目 ${i}`}));
  let index = indexModule.buildBookmarkPinyinIndex(bookmarks);
  assert.equal(conversions,100);
  for(const query of ['z','zh','zhu','zhuhai','b','bi','bian','bianj','bianjian','bj','bjxm','项目']){
    const results = searchModule.searchBookmarks(bookmarks,{query,scope:'space',spaceId:'s',folderId:null,index});
    assert.equal(results.length,100,query);
  }
  assert.equal(conversions,100,'querying built indexes performs zero conversion');
  const reordered = [...bookmarks].reverse().map(b=>({...b,externalUrl:'https://example.test/new'}));
  index = indexModule.buildBookmarkPinyinIndex(reordered,index);
  assert.equal(conversions,100,'reorder/URL edits reuse names even with new object references');
  const renamed = reordered.map((b,i)=>i===0?{...b,name:'楚雄平台'}:b);
  index = indexModule.buildBookmarkPinyinIndex(renamed,index);
  assert.equal(conversions,101,'one rename means one phrase conversion');
  assert.equal(searchModule.searchBookmarks(renamed,{query:'cx',scope:'space',spaceId:'s',folderId:null,index})[0].id,reordered[0].id);
  const deleted = renamed.slice(1);
  index = indexModule.buildBookmarkPinyinIndex(deleted,index);
  assert.equal(conversions,101);
  assert.equal(index.size,99);
  assert.equal(searchModule.searchBookmarks(deleted,{query:'cx',scope:'space',spaceId:'s',folderId:null,index}).length,0);
});
