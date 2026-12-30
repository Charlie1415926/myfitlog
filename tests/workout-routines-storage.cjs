/* Tests the actual cloud adapter block with transaction doubles; never uses live Firebase. */
'use strict';
const vm=require('node:vm'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const M=require('../routine-model.js');
const source=fs.readFileSync(path.resolve(__dirname,'../cloud-sync-fedb-v1.js'),'utf8');
const adapter=source.slice(source.indexOf("const routineDocId='workout-routines-v1';"),source.indexOf('const validListId=',source.indexOf("const routineDocId='workout-routines-v1';")));
assert(adapter.includes('async function mutateRoutines'));
let user={uid:'account-A'},generation=1,admin=false,ready=true,owner=false,thumbnails=true;
const cloud=new Map(),guest=new Map(),written=[];
const ctx=vm.createContext({
 window:{CFitRoutineModel:M,StrengthApp:{refreshRoutines(){}}},
 get user(){return user},get generation(){return generation},get thumbnailReady(){return thumbnails},
 same:(a,b)=>JSON.stringify(a)===JSON.stringify(b),
 ownerWorkspace:()=>owner,canManagePublic:()=>admin,isReady:()=>ready,TextEncoder,
 accountMode:()=>admin?'admin':owner?'vvip':user?'member':'guest',
 sdk:{db:{},doc:(_db,...parts)=>parts.join('/')},
 privateSettingTransaction:async(ref,setting,operation)=>{
  const map=ref?cloud:guest,k=ref||setting;
  let pending=null;
  const result=await operation({get:async()=>({data:()=>map.get(k)}),set:(target,value)=>{assert.equal(target,ref);pending=structuredClone(value);}});
  if(pending){map.set(k,pending);written.push(k);}
  return result;
 }
});
vm.runInContext(adapter+';globalThis.adapter={mutateRoutines,routinesReady,decodeRoutines,applyRoutineState,getPlans:()=>routinePlans};',ctx);
const A=ctx.adapter;
const plan=(id,title)=>({id,title,items:[{id:'item',exerciseId:'original-123',nameSnapshot:'Exercise',note:'',restSeconds:60,mode:'reps',sets:[{id:'s',type:'working',kg:20,reps:10,repsMax:null,seconds:null}]}]});
const operation=(id,title,rev)=>({type:'save',id,expectedRevision:null,revision:rev,plan:plan(id,title)});
(async()=>{
 await A.mutateRoutines(operation('a','A','r1'));
 assert.equal(cloud.get('users/account-A/settings/workout-routines-v1').plans[0].title,'A');
 assert.equal(A.getPlans().length,1);
 user={uid:'account-B'};generation++;A.applyRoutineState(A.decodeRoutines(null));
 assert.equal(A.getPlans().length,0);
 await A.mutateRoutines(operation('b','B','r2'));
 assert.equal(cloud.get('users/account-A/settings/workout-routines-v1').plans[0].title,'A');
 assert.equal(cloud.get('users/account-B/settings/workout-routines-v1').plans[0].title,'B');
 user=null;generation++;A.applyRoutineState(A.decodeRoutines(null));
 await A.mutateRoutines(operation('g','Guest','r3'));
 assert.equal(guest.get('workout-routines-v1').plans[0].title,'Guest');
 admin=true;await assert.rejects(A.mutateRoutines(operation('x','Admin','rx')),/私人課表/);admin=false;
 ready=false;await assert.rejects(A.mutateRoutines(operation('x','Not ready','rx')),/私人課表/);ready=true;
 guest.set('workout-routines-v1',{version:999,plans:[]});
 A.applyRoutineState(A.decodeRoutines(guest.get('workout-routines-v1')));
 await assert.rejects(A.mutateRoutines(operation('x','Bad schema','rx')),/停止寫入/);
 assert.deepEqual(written,['users/account-A/settings/workout-routines-v1','users/account-B/settings/workout-routines-v1','workout-routines-v1']);
 console.log('Storage adapter: member A/B, guest, admin rejection, not-ready rejection, corrupt data protection and scoped settings writes passed.');
})().catch(err=>{console.error(err);process.exitCode=1;});
