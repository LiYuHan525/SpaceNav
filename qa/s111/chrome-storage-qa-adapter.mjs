export const prefix='__spacenav_s111_20261027__';
export function adapter(fixture){return `if(location.protocol==='chrome-extension:'){
const prefix=${JSON.stringify(prefix)},local=chrome.storage.local,events=chrome.storage.onChanged;
const nativeGet=local.get.bind(local),nativeSet=local.set.bind(local),nativeRemove=local.remove.bind(local);
let closed=false;const init=nativeGet(prefix+'spaceNavData').then(r=>r[prefix+'spaceNavData']?undefined:nativeSet({[prefix+'spaceNavData']:${JSON.stringify(fixture)}}));
local.get=async keys=>{if(closed)throw Error('QA closed');await init;const list=typeof keys==='string'?[keys]:Array.isArray(keys)?keys:null;if(!list)throw Error('Explicit QA keys required');const r=await nativeGet(list.map(k=>prefix+k));return Object.fromEntries(Object.entries(r).map(([k,v])=>[k.slice(prefix.length),v]));};
local.set=async items=>{if(closed)throw Error('QA closed');await init;return nativeSet(Object.fromEntries(Object.entries(items).map(([k,v])=>[prefix+k,v])));};local.remove=async keys=>nativeRemove((typeof keys==='string'?[keys]:keys).map(k=>prefix+k));local.clear=()=>{throw Error('QA clear forbidden');};
const add=events.addListener.bind(events),remove=events.removeListener.bind(events),listeners=new Map();events.addListener=fn=>{const wrapped=(changes,area)=>{const scoped=Object.fromEntries(Object.entries(changes).filter(([k])=>k.startsWith(prefix)).map(([k,v])=>[k.slice(prefix.length),v]));if(Object.keys(scoped).length)fn(scoped,area)};listeners.set(fn,wrapped);add(wrapped);};events.removeListener=fn=>{remove(listeners.get(fn)||fn);listeners.delete(fn);};
const get=Storage.prototype.getItem,set=Storage.prototype.setItem;Storage.prototype.getItem=function(k){return get.call(this,k==='spacenav_theme'?prefix+k:k)};Storage.prototype.setItem=function(k,v){return set.call(this,k==='spacenav_theme'?prefix+k:k,v)};
window.__s111StorageNamespace=prefix;window.__s111Cleanup=async()=>{closed=true;for(const wrapped of listeners.values())remove(wrapped);listeners.clear();await nativeRemove(['spaceNavData','spaceNavWebDavConfig','spaceNavSyncStatus','spaceNavLastSyncTime'].map(k=>prefix+k));localStorage.removeItem(prefix+'spacenav_theme');};
}`;}
