import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import EmbeddedPostgres from 'embedded-postgres';
import {startGateway} from '../src/gateway.mjs';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const dir=await mkdtemp(join(tmpdir(),'monitor-collector-'));
process.env.MONITOR_OLLAMA_PORT='17539';
const {startCollector}=await import('../src/collector.mjs');
const password=randomUUID();
const database=new EmbeddedPostgres({databaseDir:join(dir,'db'),user:'monitor',password,port:17542,persistent:true,onLog:()=>{},onError:()=>{}});
const config={connectionString:`postgresql://monitor:${password}@127.0.0.1:17542/postgres`,port:17543};
const base='http://127.0.0.1:17543';
let gateway,collector,ollama;
async function overview(){return (await fetch(base+'/api/v1/overview')).json();}
async function until(predicate,timeout=12000){const start=performance.now();while(performance.now()-start<timeout){try{if(await predicate())return performance.now()-start;}catch{}await sleep(100);}throw Error('timed out');}
const isRunning=async value=>(await overview()).snapshots.find(x=>x.id==='ollama')?.payload?.running===value;
const health=async()=>{try{return (await fetch('http://127.0.0.1:17539/api/version',{signal:AbortSignal.timeout(250)})).ok;}catch{return false;}};
try{
 await database.initialise();await database.start();gateway=await startGateway(config);
 collector=startCollector({base,directory:dir});await until(()=>isRunning(false));
 await until(async()=>Boolean((await overview()).snapshots.find(x=>x.id==='mac')?.payload));
 assert.equal(await health(),false);
 const modelDir=await mkdtemp(join(dir,'models-'));
 ollama=spawn(resolve('../mac-workstation-local/llm-qwen35-9b/runtime/ollama'),['serve'],{env:{...process.env,OLLAMA_HOST:'127.0.0.1:17539',OLLAMA_MODELS:modelDir,OLLAMA_NO_CLOUD:'1'},stdio:'ignore'});
 await until(health);const on=await until(()=>isRunning(true),3000);console.log('real Ollama discovery after health ms:',Math.round(on));assert.ok(on<2000);
 await gateway.close();gateway=undefined;
 ollama.kill();await new Promise(r=>ollama.once('exit',r));ollama=undefined;
 await until(async()=> (await readFile(join(dir,'events.jsonl'),'utf8')).includes('"running":false'));
 console.log('gateway absent: service stop persisted locally');
 gateway=await startGateway(config);await until(()=>isRunning(false));await until(async()=> (await overview()).events.filter(x=>x.entity_id==='ollama').length>=2);
 const result=await overview();assert.equal(result.events.filter(x=>x.entity_id==='ollama'&&x.payload.running===false).length,1);console.log('reconnect: stop event delivered exactly once');
 await collector.stop();collector=undefined;await sleep(12500);const aged=(await overview()).snapshots.find(x=>x.id==='mac');assert.ok(Date.now()-new Date(aged.observed_at)>12000);console.log('collector stopped: last sample exceeds stale threshold');
}finally{ollama?.kill();await collector?.stop();await gateway?.close();await database.stop();}
