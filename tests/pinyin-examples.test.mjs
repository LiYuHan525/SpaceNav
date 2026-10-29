import test from 'node:test';
import assert from 'node:assert/strict';
import { searchBookmarks } from '../.test-build/search.js';
import { buildBookmarkPinyinIndex, loadPinyinModule } from '../.test-build/pinyinGenerator.js';
await loadPinyinModule();

const examples = [
  ['楚雄平台', ['楚雄','chuxiong','chu','chux','cx','cxpt','pingtai','pt']],
  ['珠海边检项目', ['珠海','zhuhai','zh','边检','bianjian','bj','珠海边检','zhuhaibianjian','zhbj','边检项目','bianjianxiangmu','bjxm','项目','xiangmu','xm','bianj']],
  ['新疆阿克苏 K8S', ['新疆','xinjiang','xj','阿克苏','akesu','aks','k8s','K8S']],
  ['成都 EMQX', ['成都','chengdu','cd','EMQX','emqx','cdemqx']],
  ['重庆平台', ['chongqing','cq']],
  ['长沙平台', ['changsha','cs']],
  ['厦门平台', ['xiamen','xm']],
  ['长乐平台', ['changle','cl']],
  ['成都-EMQX 2', ['cd-emqx 2','CDEMQX2','chengduemqx2','emqx','2']],
  ['GitHub Docs 2026', ['github','GITHUB','docs','2026','githubdocs2026']],
];
for(const [name,queries] of examples){
  test(`S14 required examples: ${name}`,()=>{
    const bookmarks=[{id:'example',spaceId:'s',folderId:null,name,externalUrl:'https://unit.test/'}];
    const index=buildBookmarkPinyinIndex(bookmarks);
    for(const query of queries)assert.deepEqual(searchBookmarks(bookmarks,{query,scope:'space',spaceId:'s',folderId:null,index}).map(b=>b.id),['example'],query);
  });
}

test('all eleven ranking tiers integrate in the existing search without mutating manual order',()=>{
  const pairs=[['tag','标签入口'],['url','网址入口'],['initial-middle','内部楚雄'],['initial-prefix','楚雄平台'],['initial-exact','楚雄'],['full-middle','内部 c-x 工具'],['full-prefix','c-x 服务'],['full-exact','c-x'],['raw-middle','my cx panel'],['raw-prefix','cx panel'],['raw-exact','cx']];
  const bookmarks=pairs.map(([id,name],order)=>({id,name,spaceId:'s',folderId:null,order,externalUrl:id==='url'?'https://unit.test/cx':'https://unit.test/',tagId:id==='tag'?'cx-tag':undefined}));
  const before=JSON.stringify(bookmarks);
  const index=buildBookmarkPinyinIndex(bookmarks);
  const tags=[{id:'cx-tag',spaceId:'s',name:'cx',color:'purple'}];
  const results=searchBookmarks(bookmarks,{query:'cx',scope:'space',spaceId:'s',folderId:null,index,tags});
  assert.deepEqual(results.map(b=>b.id),pairs.map(([id])=>id).reverse());
  assert.equal(JSON.stringify(bookmarks),before);
});

test('forbidden interior-syllable and skipping-initial searches do not match',()=>{
  const bookmarks=[{id:'b',spaceId:'s',folderId:null,name:'珠海边检项目'}];
  const index=buildBookmarkPinyinIndex(bookmarks);
  for(const query of ['ianjian','iangmu','zjxm'])assert.deepEqual(searchBookmarks(bookmarks,{query,scope:'space',spaceId:'s',folderId:null,index}),[],query);
});
