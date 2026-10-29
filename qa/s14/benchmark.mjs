import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const artifactDir=path.dirname(fileURLToPath(import.meta.url)).replaceAll('\\','/');
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
const project=path.resolve(artifactDir,'../..').replaceAll('\\','/');
const {searchBookmarks}=await import(`file:///${project}/.test-build/search.js`);
const {buildBookmarkPinyinIndex,loadPinyinModule}=await import(`file:///${project}/.test-build/pinyinGenerator.js`);
await loadPinyinModule();
const names=['楚雄平台','珠海边检项目','新疆阿克苏 K8S','成都 EMQX','重庆平台','长沙平台','厦门平台','长乐平台'];
const queries=['c','ch','chu','chux','chuxi','chuxiong','b','bi','bian','bianj','bianjian','bj','aks','K8S','项目'];
const rows=[];
for(const count of [100,500,1000,3000]){
 const bookmarks=Array.from({length:count},(_,i)=>({id:`perf-${i}`,spaceId:'perf',folderId:null,groupId:null,name:`${names[i%names.length]} ${i}`,externalUrl:`https://example.test/${i}`,icon:'S',color:'blue',order:i}));
 let start=performance.now();const index=buildBookmarkPinyinIndex(bookmarks);const buildMs=performance.now()-start;
 const options={query:'bj',scope:'space',spaceId:'perf',folderId:null,index};
 const queryTimes=[];for(let i=0;i<50;i++){start=performance.now();searchBookmarks(bookmarks,options);queryTimes.push(performance.now()-start);}
 start=performance.now();for(const query of queries)searchBookmarks(bookmarks,{...options,query});const typingMs=performance.now()-start;
 const renamed=bookmarks.map((b,i)=>i===Math.floor(count/2)?{...b,name:'北京边检新平台'}:b);
 start=performance.now();const updated=buildBookmarkPinyinIndex(renamed,index);const updateMs=performance.now()-start;
 const reused=[...updated].filter(([key,value])=>index.get(key)===value).length;
 start=performance.now();const repeat=buildBookmarkPinyinIndex(renamed,updated);const noChangeMs=performance.now()-start;
 const sortTimes=[];let sortItems=0;
 const nativeSort=Array.prototype.sort;
 try{
   // Isolated benchmark process: time the actual searchBookmarks sorting call.
   Array.prototype.sort=function(...args){const begin=performance.now();const result=nativeSort.apply(this,args);sortTimes.push(performance.now()-begin);sortItems=this.length;return result;};
   for(let i=0;i<50;i++)searchBookmarks(bookmarks,{...options,query:'平台'});
 }finally{Array.prototype.sort=nativeSort;}
 const median=a=>[...a].sort((x,y)=>x-y)[Math.floor(a.length/2)];
 rows.push({count,buildMs,queryMedianMs:median(queryTimes),queryMaxMs:Math.max(...queryTimes),typingQueries:queries.length,typingMs,updateMs,reused,unchangedUpdateMs:noChangeMs,unchangedEntries:[...repeat].filter(([key,value])=>updated.get(key)===value).length,sortMedianMs:median(sortTimes),sortItems});
}
const dist=[];for(const file of await readdir(`${project}/dist/assets`))if(file.endsWith('.js')){const bytes=await readFile(`${project}/dist/assets/${file}`);dist.push({file,bytes:bytes.length,gzip:gzipSync(bytes).length});}
const baseline=JSON.parse(await readFile(`${artifactDir}/baseline.json`,'utf8'));
const result={runtime:process.version,measurement:'Node single process, first build per scale; 50 warm query samples; 50 real search sorting calls timed via temporary Array.sort instrumentation in isolated Node process, not browser/UI',queries,rows,baseline,dist};
await writeFile(`${artifactDir}/performance.json`,JSON.stringify(result,null,2));
console.log(result);
