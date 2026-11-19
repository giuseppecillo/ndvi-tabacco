import {createRequire} from "node:module";
import {targetClient,verifyTargetTls,assertTarget} from "./target";
import {safeFailure} from "../inventory/guard";
// @ts-ignore Standalone, offline-tested operational modules.
import {connectionConfig,verifyPrimaryIdentity} from "../backup/source-guard.mjs";
// @ts-ignore Standalone, offline-tested operational module.
import {planAccountReconciliation,readAccountSnapshot,sameAccountSnapshot,insertMissingAccounts} from "./reconcile-accounts.mjs";

async function main(){
  const apply=process.argv[2]==="--apply-approved-account-reconciliation";
  if(process.argv.length!==3||(!apply&&process.argv[2]!=="--inspect-account-reconciliation"))
    throw Error("EXPLICIT_RECONCILIATION_MODE_REQUIRED");
  const raw=process.env.REPLIT_PROD_BACKUP_URL;
  if(!raw)throw Error("SOURCE_SECRET_MISSING");
  const {Client}=createRequire(new URL("../../package.json",import.meta.url))("pg");
  const source=new Client(connectionConfig(raw,new URL(raw).hostname));
  const target=targetClient();
  let sourceTx=false,targetTx=false,committed=false;
  let stage="connect";
  try{
    await source.connect();await verifyPrimaryIdentity(source);
    await target.connect();verifyTargetTls(target);
    await source.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");sourceTx=true;
    await target.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");targetTx=true;
    await assertTarget(target);
    const sourceSnapshot=await readAccountSnapshot(source,true);
    const before=await readAccountSnapshot(target,true);
    const preview=planAccountReconciliation(sourceSnapshot,before);
    await target.query("ROLLBACK");targetTx=false;
    if(!apply){console.log(JSON.stringify({status:"prepared",summary:preview.summary}));return;}
    stage="target_transaction";
    await target.query("BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE");targetTx=true;
    await target.query("SET LOCAL lock_timeout='1000ms'");
    await target.query("SET LOCAL statement_timeout='8000ms'");
    await target.query("LOCK TABLE public.app_users,public.app_plan_state,public.security_events IN SHARE ROW EXCLUSIVE MODE");
    const locked=await readAccountSnapshot(target,false);
    const plan=planAccountReconciliation(sourceSnapshot,locked);
    stage="insert_missing";
    const inserted=await insertMissingAccounts(target,plan);
    stage="verify";
    const after=await readAccountSnapshot(target,false);
    const remaining=planAccountReconciliation(sourceSnapshot,after);
    if(remaining.summary.some((row:{add:number})=>row.add!==0))throw Error("VERIFICATION_FAILED");
    // Take a fresh source snapshot, not another read of the same RR snapshot.
    await source.query("ROLLBACK");sourceTx=false;
    await source.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");sourceTx=true;
    const fresh=await readAccountSnapshot(source,true);
    if(!sameAccountSnapshot(sourceSnapshot,fresh))throw Error("SOURCE_CHANGED_RETRY_REVIEW");
    stage="commit";
    await target.query("COMMIT");targetTx=false;committed=true;
    console.log(JSON.stringify({status:"reconciled",inserted,summary:remaining.summary,
      existingRowsPreserved:true,observationsPreserved:true,sourceReadOnly:true,
      sourceStillWritableByPublishedApp:true,manualRepublishRequired:true}));
  }catch(error){
    console.log(JSON.stringify({...safeFailure(error),stage,committed,
      reconciliationStopped:true}));
    process.exitCode=1;
  }finally{
    if(sourceTx)await source.query("ROLLBACK");
    if(targetTx)await target.query("ROLLBACK");
    await Promise.all([source.end(),target.end()]);
  }
}
void main().catch(error=>{console.log(JSON.stringify(safeFailure(error)));process.exitCode=1;});
