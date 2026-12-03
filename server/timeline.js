'use strict';

(function(root){
function schedule(tasks,startOff){
  const indices=new Map(tasks.map((t,index)=>[t.k,index*2]));
  const edges=Array.from({length:tasks.length*2},()=>[]);
  const incoming=new Array(edges.length).fill(0);
  const early=new Array(edges.length).fill(-Infinity);
  const start=Number(startOff)||0;
  const edge=(from,to,days)=>{
    if(!Number.isInteger(from)||!Number.isInteger(to))throw new Error('В графике нет связанного этапа');
    edges[from].push({to,days});
    incoming[to]++;
  };
  for(const t of tasks){
    const s=indices.get(t.k),delay=t.delay||0;
    early[s]=start+delay;
    edge(s,s+1,t.dur);
    for(const before of t.after)edge(indices.get(before)+1,s,delay);
    if(t.parent){
      const p=indices.get(t.parent);
      edge(p,s,delay);
      edge(s+1,p+1,0);
    }
  }
  const order=incoming.flatMap((degree,index)=>degree===0?[index]:[]);
  for(let i=0;i<order.length;i++){
    const from=order[i];
    for(const {to,days} of edges[from]){
      early[to]=Math.max(early[to],early[from]+days);
      if(--incoming[to]===0)order.push(to);
    }
  }
  if(order.length!==edges.length)throw new Error('Циклическая зависимость в графике');
  const end=tasks.reduce((latest,t)=>Math.max(latest,early[indices.get(t.k)+1]),start);
  const late=new Array(edges.length).fill(end);
  for(let i=order.length-1;i>=0;i--){
    const from=order[i];
    for(const {to,days} of edges[from])late[from]=Math.min(late[from],late[to]-days);
  }
  const result=Object.create(null);
  for(const [k,s] of indices)result[k]={s:early[s],e:early[s+1],crit:late[s]===early[s]&&late[s+1]===early[s+1]};
  result._end=end;
  return result;
}

function pendingPredecessors(tasks,task){
  const indexed=new Map(tasks.map(t=>[t.k,t]));
  const pending=new Map();
  for(let t=task;t;t=indexed.get(t.parent)){
    for(const key of t.after){
      const before=indexed.get(key);
      if(before&&before.status!=='done')pending.set(key,before);
    }
  }
  return [...pending.values()];
}

function hierarchy(tasks){
  const groups=new Map();
  for(const t of tasks){
    const key=t.parent||null;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(t);
  }
  const rows=[];
  const append=(key,depth)=>{
    for(const task of groups.get(key)||[]){
      rows.push({task,depth});
      append(task.k,depth+1);
    }
  };
  append(null,0);
  return rows;
}

const Timeline={schedule,pendingPredecessors,hierarchy};
if(typeof module==='object')module.exports=Timeline;
else root.Timeline=Timeline;
})(globalThis);
