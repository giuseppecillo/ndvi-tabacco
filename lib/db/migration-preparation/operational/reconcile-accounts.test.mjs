import test from "node:test";
import assert from "node:assert/strict";
import {CHECK_TABLES,planAccountReconciliation,insertMissingAccounts,sameAccountSnapshot} from "./reconcile-accounts.mjs";
function fixture(){
 const source=Object.fromEntries(Object.keys(CHECK_TABLES).map(table=>[table,[]]));
 const target=structuredClone(source);
 const user=Object.fromEntries(CHECK_TABLES.app_users.map(column=>[column,null]));
 Object.assign(user,{id:"synthetic-user",email:"synthetic@example.test",name:"Synthetic",role:"user",status:"active"});
 source.app_users.push(user);
 source.app_plan_state.push({key:"nc_plan:synthetic-user",owner_id:user.id,value:'{"synthetic":true}'});
 source.security_events.push({id:"synthetic-event",actor_id:null,target_id:user.id,action:"user_authorized",created_at:"2026-01-01T00:00:00+00:00"});
 return {source,target};
}
test("missing users, plans and audit are copied with explicit parameterized columns only",async()=>{
 const {source,target}=fixture();const plan=planAccountReconciliation(source,target);const calls=[];
 const inserted=await insertMissingAccounts({query:async(sql,args)=>{calls.push({sql,args});return{rowCount:1};}},plan);
 assert.deepEqual(inserted,{app_users:1,app_plan_state:1,security_events:1});
 assert.ok(calls.every(c=>c.sql.startsWith("INSERT INTO public.")&&!/UPDATE|DELETE|DROP|ALTER/.test(c.sql)));
 assert.ok(calls.every(c=>!c.sql.includes("synthetic@example.test")));
 assert.ok(calls[0].args.includes("synthetic@example.test"));
 assert.ok(calls[1].sql.includes('"owner_id"'));
});
test("rerun is idempotent, target-only data is retained",()=>{
 const {source}=fixture();const target=structuredClone(source);
 target.security_events.push({...target.security_events[0],id:"target-only"});
 assert.ok(planAccountReconciliation(source,target).summary.every(row=>row.add===0));
 assert.equal(target.security_events.length,2);
});
test("changed existing accounts, plans and events stop without overwrite",()=>{
 for(const table of ["app_users","app_plan_state","security_events"]){
  const {source}=fixture(),target=structuredClone(source);
  target[table][0][table==="app_users"?"name":table==="app_plan_state"?"value":"action"]="changed";
  assert.throws(()=>planAccountReconciliation(source,target),/EXISTING_RECORD_CONFLICT/);
 }
});
test("email or Clerk identity collisions fail closed",()=>{
 for(const kind of ["email","clerk"]){
  const {source,target}=fixture();
  source.app_users[0].clerk_user_id="user_synthetic";
  target.app_users.push({...source.app_users[0],id:"other",...(kind==="clerk"?{email:"other@example.test"}:{clerk_user_id:null})});
  assert.throws(()=>planAccountReconciliation(source,target),/USER_IDENTITY_CONFLICT/);
 }
});
test("observations, privacy and bootstrap differences cannot be imported by this operation",()=>{
 for(const table of ["osservazioni","privacy_requests","security_state"]){
  const {source,target}=fixture();
  const row=Object.fromEntries(CHECK_TABLES[table].map(column=>[column,null]));
  row[table==="security_state"?"key":"id"]="synthetic";
  source[table].push(row);
  assert.throws(()=>planAccountReconciliation(source,target),/NON_ACCOUNT_DATA_DIVERGED/);
 }
});
test("source changes, missing columns and duplicate IDs are detected",()=>{
 const {source,target}=fixture();
 assert.equal(sameAccountSnapshot(source,structuredClone(source)),true);
 const changed=structuredClone(source);changed.app_users[0].name="changed";
 assert.equal(sameAccountSnapshot(source,changed),false);
 delete source.app_users[0].name;
 assert.throws(()=>planAccountReconciliation(source,target),/COLUMNS_CHANGED/);
 source.app_users.push({...source.app_users[0]});
 assert.throws(()=>planAccountReconciliation(source,target),/DUPLICATE_KEY/);
});
