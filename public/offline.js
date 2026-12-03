'use strict';

function makeForemanOffline(){
  let database;
  const urls = new Map();

  function open(){
    if(!database)database=new Promise((resolve,reject)=>{
      const request=indexedDB.open('remkontekst-foreman',1);
      request.onupgradeneeded=()=>{
        request.result.createObjectStore('session');
        request.result.createObjectStore('queue',{keyPath:'sequence',autoIncrement:true}).createIndex('owner','owner');
      };
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
    }).catch(error=>{database=null;throw error});
    return database;
  }

  async function access(store, mode, run){
    const db=await open();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(store,mode);
      const request=run(tx.objectStore(store));
      tx.oncomplete=()=>resolve(request.result);
      tx.onabort=()=>reject(tx.error||request.error);
    });
  }

  const list=owner=>access('queue','readonly',store=>store.index('owner').getAll(owner));
  const add=entry=>access('queue','readwrite',store=>store.add(entry));
  const update=entry=>access('queue','readwrite',store=>store.put(entry));
  const remove=sequence=>access('queue','readwrite',store=>store.delete(sequence));
  const forget=()=>access('session','readwrite',store=>store.delete('active'));

  function snapshotOf(state){
    const {today,version,offline,me,items,ST}=state;
    const objs=state.objs.map(({id,addr,type,lat,lng,locationSource,start,due,handed,alarm,tasks})=>({
      id,addr,type,lat,lng,locationSource,start,due,handed,alarm,tasks:tasks.map(({k,n,dur,after,status,phase,parent,delay,as,ae,cl})=>({k,n,dur,after,status,phase,parent,delay,as,ae,cl})),
    }));
    return {today,version,offline,me,items,ST:{central:{},obj:ST.obj,transit:{}},
      objs,tx:[],notes:[],cart:[],po:[],suppliers:{}};
  }

  function remember(state){
    return access('session','readwrite',store=>store.put(snapshotOf(state),'active'));
  }

  async function acknowledge(state, sequence){
    const snapshot=snapshotOf(state);
    const db=await open();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(['session','queue'],'readwrite');
      tx.objectStore('session').put(snapshot,'active');
      tx.objectStore('queue').delete(sequence);
      tx.oncomplete=()=>resolve();
      tx.onabort=()=>reject(tx.error);
    });
  }

  async function restore(){
    const saved=await access('session','readonly',store=>store.get('active'));
    if(saved?.offline?.expiresAt>Date.now())return saved;
    if(saved)await forget();
    return null;
  }

  function project(state, entries){
    const next=structuredClone(state);
    const used=new Set();
    for(const entry of entries){
      if(entry.error||entry.offline.epoch!==state.offline.epoch)break;
      const {property,k,i,item,all,done}=entry.args;
      const obj=next.objs.find(o=>o.id===property);
      if(!obj)continue;
      if(entry.name==='stock.writeoff'){
        const balance=next.ST.obj[property];
        if(balance&&Object.hasOwn(balance,item))balance[item]=all?0:Math.max(0,balance[item]-1);
        continue;
      }
      const task=obj.tasks.find(t=>t.k===k);
      if(!task||task.status==='done')continue;
      if(entry.name==='task.complete'){
        task.status='done';
        continue;
      }
      const check=task.cl[i];
      if(!check)continue;
      task.status='work';
      if(entry.name==='checklist.photo'){
        let url=urls.get(entry.offline.id);
        if(!url){
          url=URL.createObjectURL(entry.photo);
          urls.set(entry.offline.id,url);
        }
        used.add(entry.offline.id);
        check.photo=true;
        check.pendingPhoto=url;
      }else{
        check.done=done;
      }
    }
    for(const [id,url] of urls){
      if(used.has(id))continue;
      URL.revokeObjectURL(url);
      urls.delete(id);
    }
    return next;
  }

  return {list,add,update,remove,forget,remember,restore,project,acknowledge};
}

window.ForemanOffline = window.isSecureContext && window.indexedDB && typeof crypto.randomUUID === 'function'
  ? makeForemanOffline() : null;
