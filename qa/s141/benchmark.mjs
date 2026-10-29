import { performance } from 'node:perf_hooks';
import { readFileSync } from 'node:fs';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import ts from 'typescript';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const artifactDir=path.dirname(fileURLToPath(import.meta.url)).replaceAll('\\','/');
const root=path.resolve(artifactDir,'../..').replaceAll('\\','/');
const pure=await import(`file:///${root}/.test-build/pinyinIndex.js`),storage=await import(`file:///${root}/.test-build/storage.js`),model=await import(`file:///${root}/.test-build/model.js`),search=await import(`file:///${root}/.test-build/search.js`);
const importStart=performance.now(),library=await import('pinyin-pro'),libraryImportMs=performance.now()-importStart;
const compile=file=>ts.transpileModule(readFileSync(`${root}/src/${file}`,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const generatorJs=compile('pinyinGenerator.ts'),cacheJs=compile('pinyinIndexStorage.ts');
const instantiate=(js,deps)=>{const module={exports:{}};new Function('require','module','exports',js)(name=>typeof deps[name]==='function'?deps[name]():deps[name],module,module.exports);return module.exports;};
const fresh=()=>{
 const counters={imports:0,conversions:0,conversionMs:0};
 const generator=instantiate(generatorJs,{'./pinyinIndex.js':pure,'pinyin-pro':()=>{counters.imports++;counters.conversionMs=0;return{pinyin:(...args)=>{counters.conversions++;const begin=performance.now();const value=library.pinyin(...args);counters.conversionMs+=performance.now()-begin;return value;}};}});
 return{counters,cache:instantiate(cacheJs,{'./pinyinIndex.js':pure,'./pinyinGenerator.js':generator,'./storage.js':storage})};
};
const clone=value=>value===undefined?undefined:JSON.parse(JSON.stringify(value)),values={},io={gets:0,sets:0,readMs:0};
Object.defineProperty(globalThis,'chrome',{configurable:true,value:{runtime:{id:'benchmark-only'},storage:{local:{get:async keys=>{const start=performance.now();io.gets++;const result=Object.fromEntries((Array.isArray(keys)?keys:[keys]).filter(k=>k in values).map(k=>[k,clone(values[k])]));io.readMs+=performance.now()-start;return result;},set:async items=>{io.sets++;for(const [key,value]of Object.entries(items))values[key]=clone(value);}}}}});
const rows=[],names=['楚雄平台','珠海边检项目','新疆阿克苏 K8S','成都 EMQX','重庆平台','长沙平台','厦门平台','长乐平台'],queries=['c','ch','chu','chux','chuxi','chuxiong','b','bi','bian','bianj','bianjian','bj','aks','k8s','项目'];
for(const count of [100,500,1000,3000]){
 const nav=model.createInitialData();nav.bookmarks=Array.from({length:count},(_,i)=>({id:`b${i}`,spaceId:'work',folderId:null,groupId:null,name:`${names[i%8]} ${i}`,externalUrl:'https://unit.test/',icon:'S',color:'blue',order:i}));
 values[storage.STORAGE_KEY]=clone(nav);delete values['spacenav:pinyin-index'];
 let instance=fresh(),start=performance.now();await instance.cache.refreshPinyinIndex(nav.bookmarks);const migrateMs=performance.now()-start,migration={...instance.counters};
 const complete=clone(values['spacenav:pinyin-index']);
 instance=fresh();const beforeIo={...io};start=performance.now();const index=await instance.cache.refreshPinyinIndex(nav.bookmarks);const startupMs=performance.now()-start,normal={...instance.counters,reads:io.gets-beforeIo.gets,writes:io.sets-beforeIo.sets,readBoundaryMs:io.readMs-beforeIo.readMs};
 const qIo={...io},queryTimes=[];for(let i=0;i<50;i++){start=performance.now();search.searchBookmarks(nav.bookmarks,{query:'bj',scope:'space',spaceId:'work',folderId:null,index});queryTimes.push(performance.now()-start);}
 start=performance.now();for(const query of queries)search.searchBookmarks(nav.bookmarks,{query,scope:'space',spaceId:'work',folderId:null,index});const typingMs=performance.now()-start;
 const queryIo={reads:io.gets-qIo.gets,writes:io.sets-qIo.sets};
 values['spacenav:pinyin-index']=clone(complete);values['spacenav:pinyin-index'].entries[pure.bookmarkSearchKey(nav.bookmarks[0])].syllableOffsets=[-1];
 instance=fresh();start=performance.now();await instance.cache.refreshPinyinIndex(nav.bookmarks);const repairMs=performance.now()-start,repair={...instance.counters};
 const renamed=clone(nav);renamed.bookmarks[0].name='北京边检新平台';values[storage.STORAGE_KEY]=renamed;
 instance=fresh();start=performance.now();await instance.cache.refreshPinyinIndex(renamed.bookmarks);const renameMs=performance.now()-start,rename={...instance.counters};
 const added=clone(renamed);added.bookmarks.push({...added.bookmarks[0],id:'new',name:'成都新增项目'});values[storage.STORAGE_KEY]=added;
 instance=fresh();start=performance.now();await instance.cache.refreshPinyinIndex(added.bookmarks);const addMs=performance.now()-start,add={...instance.counters};
 rows.push({count,migrateMs,migration,startupMs,normal,queryMedianMs:[...queryTimes].sort((a,b)=>a-b)[25],typingMs,queryIo,repairMs,repair,renameMs,rename,addMs,add,cacheBytes:Buffer.byteLength(JSON.stringify(complete))});
}
const html=await readFile(`${root}/dist/index.html`,'utf8'),main=html.match(/src="\.\/assets\/([^\"]+\.js)"/)[1],bundles=[];
for(const file of await readdir(`${root}/dist/assets`))if(file.endsWith('.js')){const bytes=await readFile(`${root}/dist/assets/${file}`);bundles.push({file,main:file===main,bytes:bytes.length,gzip:gzipSync(bytes).length});}
const result={runtime:process.version,measurement:'real compiled maintenance/search logic; in-memory chrome API clone boundary and existing storage transaction; fresh generator instance per scenario; module import code counted, library imported outside timed cases; not native IPC or browser cold-process timing',libraryImportMs,rows,bundles};
await writeFile(`${artifactDir}/performance.json`,JSON.stringify(result,null,2));console.log(result);
