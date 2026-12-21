// Real existing Qwen3-TTS 1.7B weight acceptance on an isolated service/DB.
// Run only when the current Mac can safely accommodate an additional model.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import { once } from 'node:events';
import { startGateway } from '../src/gateway.mjs';

const hardware = JSON.parse(execFileSync('/opt/homebrew/bin/macmon', ['pipe','-s','1','-i','500'], {encoding:'utf8'}));
if (hardware.memory.pressure_level !== 0) {
  console.log(`Deferred: current memory pressure level ${hardware.memory.pressure_level}; existing work may be affected by loading weights.`);
  process.exit(3);
}
const {default:EmbeddedPostgres}=await import('embedded-postgres');
const ttsPort = 17566;
process.env.MONITOR_TTS_PORT = String(ttsPort);
const { startCollector } = await import('../src/collector.mjs');
const directory = await mkdtemp(join(tmpdir(),'monitor-tts-load-'));
const password = randomUUID();
const database = new EmbeddedPostgres({databaseDir:join(directory,'db'),user:'monitor',password,port:17564,persistent:true,onLog:()=>{},onError:()=>{}});
const config = {connectionString:`postgresql://monitor:${password}@127.0.0.1:17564/postgres`,port:17565};
const base = 'http://127.0.0.1:17565';
const tts = `http://127.0.0.1:${ttsPort}`;
const model = 'mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit';
const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
async function until(predicate,timeout=30000) {
  const start=performance.now();
  while(performance.now()-start<timeout) {
    if(cancelled)throw Error('memory pressure watchdog');
    try { if(await predicate())return performance.now()-start; } catch{}
    await wait(250);
  }
  throw Error('timed out');
}
async function overview() {return (await fetch(base+'/api/v1/overview')).json();}
async function status(loaded) {
  const data=(await overview()).snapshots.find(s=>s.id==='tts')?.payload;
  return data?.running===true && data.loaded===loaded;
}
const occupied=await new Promise(resolve=>{
  const socket=createConnection({host:'127.0.0.1',port:ttsPort});
  socket.once('connect',()=>{socket.destroy();resolve(true);});
  socket.once('error',()=>resolve(false));
});
assert.equal(occupied,false,'Test API port is occupied');
let gateway,collector,service,watchdog;
let cancelled=false;
const cancel=new AbortController();
async function pressureSafe() {
  const data=await overview();
  return data.snapshots.find(s=>s.id==='mac')?.payload?.pressureLevel===0;
}
function stopForPressure() {
  if(cancelled)return;
  cancelled=true;cancel.abort();
  if(service&&service.exitCode===null&&service.signalCode===null)service.kill();
}
try {
  await database.initialise();await database.start();gateway=await startGateway(config);
  collector=startCollector({base,directory});
  service=spawn(resolve('../qwen3-tts-local/tts'),['api',String(ttsPort)],{stdio:'ignore'});
  await until(async()=>{const response=await fetch(tts+'/v1/models',{signal:AbortSignal.timeout(500)});return response.ok;});
  await until(()=>status(false));
  await until(async()=>Boolean((await overview()).snapshots.find(s=>s.id==='mac')?.payload));
  if(!await pressureSafe()) {stopForPressure();throw Error('memory pressure rose during setup');}
  watchdog=setInterval(async()=>{
    try{if(!await pressureSafe())stopForPressure();}catch{}
  },1000);
  const response=await fetch(tts+'/v1/audio/speech',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({model,input:'こんにちは。',lang_code:'Japanese',voice:'Ono_Anna',max_tokens:120,temperature:0.9,response_format:'wav'}),signal:AbortSignal.any([AbortSignal.timeout(180000),cancel.signal])});
  assert.equal(response.status,200);
  const audio=Buffer.from(await response.arrayBuffer());assert.equal(audio.subarray(0,4).toString(),'RIFF');
  const load=await until(()=>status(true),10000);console.log('real weight loaded display ms after speech response:',Math.round(load));
  const remove=await fetch(tts+'/v1/models?model_name='+encodeURIComponent(model),{method:'DELETE',signal:AbortSignal.timeout(30000)});assert.ok(remove.ok);
  const unload=await until(()=>status(false),10000);console.log('real weight unloaded display ms:',Math.round(unload));
  const events=(await overview()).events.filter(e=>e.entity_id==='tts');assert.ok(events.some(e=>e.payload.loaded===true));assert.ok(events.some(e=>e.payload.loaded===false));
} catch(error) {
  if(!cancelled)throw error;
  console.log('Deferred: memory pressure changed during the isolated test; only the test service was stopped.');
  process.exitCode=3;
} finally {
  clearInterval(watchdog);
  if(service&&service.exitCode===null&&service.signalCode===null) {const done=once(service,'exit');service.kill();await done;}
  await collector?.stop();await gateway?.close();await database.stop();
}
