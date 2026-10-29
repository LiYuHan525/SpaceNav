export const instrument=`(() => {
 window.s152={objectUrls:0,blobReads:0,writes:0,appRenders:0,commits:0,puts:0};
 const create=URL.createObjectURL;URL.createObjectURL=function(...args){window.s152.objectUrls++;return create.apply(this,args);};
 const get=IDBObjectStore.prototype.get;IDBObjectStore.prototype.get=function(...args){if(this.name==='assets')window.s152.blobReads++;return get.apply(this,args);};
 const set=Storage.prototype.setItem;Storage.prototype.setItem=function(key,...args){if(key==='spaceNavData')window.s152.writes++;return set.call(this,key,...args);};
 const fetchOriginal=window.fetch;window.fetch=function(input,options){if(options?.method==='PUT')window.s152.puts++;return fetchOriginal.apply(this,arguments);};
 window.__REACT_DEVTOOLS_GLOBAL_HOOK__={supportsFiber:true,renderers:new Map(),inject(renderer){this.renderers.set(1,renderer);return 1;},onCommitFiberRoot(id,root){window.s152.commits++;let f=root.current.child;while(f&&typeof f.type!=='function')f=f.child;if(f?.flags&1)window.s152.appRenders++;},onCommitFiberUnmount(){}};
})();`;
