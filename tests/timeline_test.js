'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {schedule,pendingPredecessors}=require('../server/timeline');

const task=(k,dur,options={})=>({k,dur,delay:0,after:[],status:'wait',...options});

test('child expands the parent span and shifts its successor regardless of row order',()=>{
  const tasks=[task('parent',2,{after:['prep']}),task('next',2,{after:['parent']}),task('child',5,{parent:'parent'}),task('prep',3)];
  const graph=schedule(tasks,0);
  assert.deepEqual(graph.parent,{s:3,e:8,crit:true});
  assert.deepEqual(graph.child,{s:3,e:8,crit:true});
  assert.equal(graph.next.s,8);
  assert.equal(graph._end,10);
  assert.deepEqual(pendingPredecessors(tasks,tasks[2]).map(t=>t.k),['prep']);
});

test('delay shifts a branch and captures only its critical path',()=>{
  const tasks=[task('long',5,{delay:2}),task('short',1),task('finish',2,{after:['long','short']})];
  const graph=schedule(tasks,-2);
  assert.equal(graph.long.s,0);
  assert.equal(graph.finish.s,5);
  assert.equal(graph._end,7);
  assert.equal(graph.short.crit,false);
});

test('rejects a child dependency on a successor of its own parent',()=>{
  const tasks=[task('parent',2),task('next',2,{after:['parent']}),task('child',1,{parent:'parent',after:['next']})];
  assert.throws(()=>schedule(tasks,0),/Циклическая/);
});
