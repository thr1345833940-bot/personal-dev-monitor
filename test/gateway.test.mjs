import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import EmbeddedPostgres from 'embedded-postgres';
import { startGateway } from '../src/gateway.mjs';
import { EventSpool } from '../src/collector.mjs';

const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
test('real PostgreSQL transactions, event idempotency, stale snapshots, SSE/restart',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'monitor-acceptance-'));
  const password=randomUUID();
  const database=new EmbeddedPostgres({databaseDir:dir,user:'monitor',password,port:17532,persistent:true,onLog:()=>{},onError:()=>{}});
  await database.initialise();await database.start();
  let gateway;
  const config={connectionString:`postgresql://monitor:${password}@127.0.0.1:17532/postgres`,port:17533};
  const base='http://127.0.0.1:17533';
  const overview=async()=>{const r=await fetch(base+'/api/v1/overview');assert.equal(r.status,200);return r.json();};
  const post=(item,path='snapshots')=>fetch(base+'/api/v1/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(item)});
  try {
    gateway=await startGateway(config);
    const stream=await fetch(base+'/api/v1/stream');const reader=stream.body.getReader();await reader.read();
    const fresh={entity:'ollama',observedAt:new Date().toISOString(),payload:{running:true,loaded:false},eventId:randomUUID()};
    const start=performance.now();assert.equal((await post(fresh,'events')).status,204);
    const message=await Promise.race([reader.read(),delay(2000).then(()=>{throw Error('SSE timeout');})]);assert.match(new TextDecoder().decode(message.value),/event: change/);
    console.log('event → SSE ms:',Math.round(performance.now()-start));await reader.cancel();
    assert.equal((await post(fresh,'events')).status,204);
    const old={...fresh,eventId:randomUUID(),observedAt:new Date(Date.now()-60000).toISOString(),payload:{running:false}};
    assert.equal((await post(old,'events')).status,204);
    assert.equal((await post({...old,eventId:undefined})).status,204);
    let result=await overview();assert.equal(result.events.length,2);assert.equal(result.snapshots.find(x=>x.id==='ollama').payload.running,true);
    assert.equal((await post({...fresh,payload:{running:true,command:'secret'}})).status,400);
    const hardware={entity:'mac',observedAt:new Date().toISOString(),payload:{cpu:30,ramTotal:16,ramUsed:10,pressure:40,pressureLevel:0,compressed:3,swapUsed:2,swapTotal:4}};
    assert.equal((await post(hardware)).status,204);assert.equal((await post(hardware)).status,204);
    const client=database.getPgClient();await client.connect();assert.equal((await client.query('select count(*) from metric_samples')).rows[0].count,'1');await client.end();
    const noPressure={...hardware,observedAt:new Date(Date.now()+1).toISOString(),payload:{...hardware.payload,pressure:null,pressureLevel:null}};
    assert.equal((await post(noPressure)).status,204);
    assert.equal((await overview()).snapshots.find(x=>x.id==='mac').payload.pressure,null);
    await database.stop();assert.equal((await fetch(base+'/api/v1/overview')).status,503);
    await database.start();
    for(let attempt=0;attempt<20;attempt++){try{result=await overview();break;}catch{await delay(250);}}
    assert.equal(result.events.length,2);
    await gateway.close();gateway=undefined;await assert.rejects(fetch(base));
    gateway=await startGateway(config);assert.equal((await overview()).events.length,2);
    const reconnected=await fetch(base+'/api/v1/stream');const restored=reconnected.body.getReader();assert.match(new TextDecoder().decode((await restored.read()).value),/event: change/);await restored.cancel();
  } finally {await gateway?.close();await database.stop();}
});
test('durable local event queue survives restart and acknowledged items are removed',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'monitor-spool-'));const a=new EventSpool(dir);a.append({eventId:'one'});a.append({eventId:'two'});const b=new EventSpool(dir);assert.equal(b.items.length,2);b.acknowledge();assert.deepEqual(new EventSpool(dir).items,[{eventId:'two'}]);
});
