'use strict';
const assert=require('node:assert/strict'),W=require('../workout-session'),M=require('../routine-model');
const now='2026-12-28T16:01:00.000Z',later='2026-12-28T16:02:00.000Z';
const makeSet=(id,kg,reps,seconds=null)=>({id,type:'working',kg,reps,repsMax:null,seconds});
const plan=M.normalize({id:'plan',title:'Test',revision:'rev',items:[
 {id:'a',exerciseId:'exercise-a',nameSnapshot:'A',note:'note',restSeconds:90,mode:'reps',sets:[makeSet('s1',20,8),makeSet('s2',25,5)]},
 {id:'b',exerciseId:'exercise-b',nameSnapshot:'B',note:'',restSeconds:0,mode:'time',sets:[makeSet('s1',null,null,30)]}
]},{strict:true});
let r=W.apply(null,{type:'start',sessionId:'session'},{plan,now}),s=r.session;
assert.equal(s.status,'active');assert.equal(W.steps(s.plan).length,3);
assert.equal(W.apply(s,{type:'start',sessionId:'session'},{plan,now}).changed,false);
assert.throws(()=>W.apply(s,{type:'start',sessionId:'another'},{plan,now}),/已有/);
const complete={type:'complete',sessionId:'session',index:0,actual:{kg:23.5,count:7,rpe:8}};
r=W.apply(s,complete,{now});s=r.session;
assert.deepEqual(r.record,{id:'rt-session-0',date:'2026-12-29',time:'00:01',createdAt:now,content:'23.5 kg × 7 下 × 1 組',workout:{side:'normal',unit:'reps',blocks:[{weightKg:23.5,reps:7,sets:1}]},rpe:8});
assert.equal(W.restUntil(s),Date.parse(now)+90000);
assert.equal(W.apply(s,complete,{now:later}).changed,false);
assert.throws(()=>W.apply(s,{...complete,actual:{kg:50,count:7,rpe:8}},{now}),/未覆蓋/);
assert.throws(()=>W.apply(s,{...complete,index:2},{now}),/進度/);
assert.throws(()=>W.apply(s,{type:'finish',sessionId:'session',expectedCount:0},{now}),/進度/);
assert.throws(()=>W.apply(s,{...complete,sessionId:'other'},{now}),/其他裝置/);
assert.throws(()=>W.actual({kg:-1,count:8,rpe:5},W.steps(plan)[0]),/重量/);
assert.throws(()=>W.actual({kg:null,count:0,rpe:5},W.steps(plan)[0]),/正整數/);
assert.throws(()=>W.actual({kg:null,count:8,rpe:11},W.steps(plan)[0]),/RPE/);
let skipped=W.apply(s,{type:'skip',sessionId:'session',index:1},{now:later});s=skipped.session;
assert.equal(skipped.record,undefined);assert.equal(W.restUntil(s),0);
r=W.apply(s,{type:'complete',sessionId:'session',index:2,actual:{kg:null,count:42,rpe:null}},{now:later});s=r.session;
assert.equal(s.status,'finished');assert.equal(r.record.workout.unit,'seconds');assert.equal(r.record.content,'42 秒 × 1 組');assert(!('rpe' in r.record));assert.equal(plan.items[0].sets[0].kg,20);
assert.deepEqual(W.read(JSON.parse(JSON.stringify(s))),s);
assert.throws(()=>W.read({...s,version:2}),/格式異常/);
const old={id:'legacy',date:'2025-10-01',content:'old',unknown:{safe:true}},history=[old];
assert.deepEqual(W.append(history,r.record),[old,r.record]);assert.equal(history.length,1);
assert.throws(()=>W.append([r.record],r.record),/未覆蓋/);
assert.throws(()=>W.append([old,old],r.record),/異常/);
const next=W.apply(s,{type:'start',sessionId:'new'},{plan,now:later}).session;
assert.equal(W.apply(next,{type:'finish',sessionId:'new',expectedCount:0},{now:later}).session.status,'finished');
console.log('Session model: actual values, RPE, Taiwan date, timed sets, rest, skip/finish, idempotency, validation, immutable plans and history passed.');
