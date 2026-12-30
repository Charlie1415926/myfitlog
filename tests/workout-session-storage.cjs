'use strict';
const vm=require('node:vm'),assert=require('node:assert/strict'),fs=require('node:fs'),W=require('../workout-session'),M=require('../routine-model');
const source=fs.readFileSync(require('node:path').resolve(__dirname,'../cloud-sync-fedb-v1.js'),'utf8');
const block=source.slice(source.indexOf("const workoutSessionDocId="),source.indexOf('function normalizeLists(data)'));
const sessionKey='active-workout-routine-v1',planKey='workout-routines-v1',clone=structuredClone;
const plan={id:'plan',title:'Test',revision:'rev',items:[{id:'i',exerciseId:'ex',nameSnapshot:'Exercise',note:'',restSeconds:60,mode:'reps',sets:[{id:'s1',type:'working',kg:20,reps:8,repsMax:null,seconds:null},{id:'s2',type:'working',kg:20,reps:8,repsMax:null,seconds:null}]}]};
const plans={version:1,plans:[plan]},old={id:'old',content:'existing',rpe:5,unknown:'preserve'};
const remote=new Map(),writes=[];
let guest={settings:{[planKey]:clone(plans)},records:{ex:[clone(old)]},definitions:{}},uid='A',generation=1,admin=false,ready=true,fail=false,switchDuringRead=false,removed=false;
const seed=id=>{remote.set('users/'+id+'/settings/'+planKey,clone(plans));remote.set('users/'+id+'/records/ex',{history:[clone(old)],other:'preserve'});};
seed('A');seed('B');
const context=vm.createContext({window:{CFitWorkoutSession:W,CFitRoutineModel:M,StrengthApp:{refreshRoutines(){}}},routineDocId:planKey,
 get user(){return uid?{uid}:null},get generation(){return generation},canManagePublic:()=>admin,routinesReady:()=>ready,
 modeSwitching:false,repairingPublic:false,writing:false,pendingShared:new Map(),pendingPersonal:new Map(),pendingRecords:new Map(),
 records:new Map(),localKey:()=>uid||'guest',readLocal:()=>clone(guest),storeLocal:v=>{guest=clone(v)},localData:null,
 currentCatalog:()=>new Map(removed?[]:[['ex',{}]]),refresh(){},same:(a,b)=>JSON.stringify(a)===JSON.stringify(b),copy:v=>JSON.parse(JSON.stringify(v)),TextEncoder,Date,
 clearTimeout,setTimeout,flush:async()=>true,
 sdk:{db:{},doc:(_, ...p)=>p.join('/'),runTransaction:async(_,fn)=>{
  const pending=new Map(),tx={get:async ref=>{if(switchDuringRead){uid='B';generation++;switchDuringRead=false;}return {data:()=>clone(remote.get(ref)),exists:()=>remote.has(ref)};},set:(ref,val,opts)=>pending.set(ref,opts?.merge?{...remote.get(ref),...clone(val)}:clone(val))};
  const result=await fn(tx);if(fail)throw Error('simulated transaction failure');
  for(const [k,v] of pending){remote.set(k,v);writes.push(k);}return result;
 }}
});
vm.runInContext(block+';globalThis.A={mutateWorkoutSession,applyWorkoutState,decodeWorkout,getSession:()=>workoutSession};',context);
const A=context.A,start=id=>({type:'start',sessionId:id,planId:'plan',revision:'rev'}),complete=(id,index=0)=>({type:'complete',sessionId:id,index,actual:{kg:21,count:9,rpe:7}});
(async()=>{
 await A.mutateWorkoutSession(start('a'));
 assert.equal(remote.get('users/A/settings/'+sessionKey).status,'active');
 fail=true;await assert.rejects(A.mutateWorkoutSession(complete('a')),/simulated/);fail=false;
 assert.equal(remote.get('users/A/records/ex').history.length,1);assert.equal(remote.get('users/A/settings/'+sessionKey).results.length,0);
 await A.mutateWorkoutSession(complete('a'));await A.mutateWorkoutSession(complete('a'));
 assert.equal(remote.get('users/A/records/ex').history.length,2);assert.deepEqual(remote.get('users/A/records/ex').history[0],old);assert.equal(remote.get('users/A/records/ex').other,'preserve');
 removed=true;await assert.rejects(A.mutateWorkoutSession(complete('a',1)),/不在/);removed=false;
 assert.equal(remote.get('users/A/settings/'+sessionKey).results.length,1);
 switchDuringRead=true;await assert.rejects(A.mutateWorkoutSession(complete('a',1)),/帳號/);context.writing=false;
 A.applyWorkoutState(A.decodeWorkout(null));await A.mutateWorkoutSession(start('b'));await A.mutateWorkoutSession(complete('b'));
 assert.equal(remote.get('users/A/records/ex').history.length,2);assert.equal(remote.get('users/B/records/ex').history.length,2);
 uid=null;generation++;A.applyWorkoutState(A.decodeWorkout(null));await A.mutateWorkoutSession(start('g'));await A.mutateWorkoutSession(complete('g'));await A.mutateWorkoutSession(complete('g'));
 assert.equal(guest.records.ex.length,2);assert.equal(guest.settings[sessionKey].results.length,1);
 admin=true;await assert.rejects(A.mutateWorkoutSession(complete('g',1)),/帳號|同步/);admin=false;
 assert(writes.every(k=>/^users\/[AB]\/(settings\/active-workout-routine-v1|records\/ex)$/.test(k)));
 console.log('Storage: atomic failure, retry, record preservation, account switch, guest, missing exercise and write scope passed.');
})().catch(err=>{console.error(err);process.exitCode=1});

// Stale session with an empty plan snapshot must not block starting routines
{
  const W = require('../workout-session.js');
  const base = { version: 1, id: 's1', startedAt: '2026-12-30T00:00:00.000Z', updatedAt: '2026-12-30T00:00:00.000Z', status: 'active', finishedAt: null, results: [] };
  assert.equal(W.read({ ...base, plan: { id: 'p1', title: 'TEST', items: [], revision: 'r1' } }), null);
  assert.throws(() => W.read({ ...base, plan: { id: 'p1', title: 'TEST', items: 'bad', revision: 'r1' } }));
}
