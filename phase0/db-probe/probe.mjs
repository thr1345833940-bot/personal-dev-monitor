import EmbeddedPostgres from 'embedded-postgres';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const directory = await mkdtemp(join(tmpdir(), 'dev-monitor-db-'));
const database = new EmbeddedPostgres({ databaseDir: directory, user: 'monitor', password:randomUUID(), port: 17432, persistent:true, onLog:()=>{}, onError:()=>{} });
let client, listener, server;
const streams = new Set();
async function connect() {
  client = database.getPgClient(); await client.connect();
  listener = database.getPgClient(); await listener.connect();
  listener.on('notification', () => { for (const stream of streams) stream.write('event: change\ndata: {}\n\n'); });
  await listener.query('LISTEN monitor_changed');
  server = createServer(async (req,res) => {
    try {
      if(req.url === '/stream') {
        res.writeHead(200, {'Content-Type':'text/event-stream'}); res.write(': connected\n\n');
        streams.add(res); res.on('close',()=>streams.delete(res)); return;
      }
      if(req.method === 'POST') {
        const chunks=[]; for await(const chunk of req) chunks.push(chunk);
        const item=JSON.parse(Buffer.concat(chunks));
        await client.query('BEGIN');
        await client.query('INSERT INTO samples VALUES($1,$2) ON CONFLICT(id) DO NOTHING',[item.id,item.value]);
        await client.query("SELECT pg_notify('monitor_changed','')"); await client.query('COMMIT');
      }
      const rows=(await client.query('SELECT * FROM samples ORDER BY id')).rows;
      res.end(JSON.stringify(rows));
    } catch { res.statusCode=503; res.end(); }
  });
  await new Promise(resolve=>server.listen(17433,'127.0.0.1',resolve));
}
async function disconnect(){
  for(const stream of streams) stream.end();
  await new Promise(resolve=>server.close(resolve));
  await listener.end(); await client.end();
}
const base='http://127.0.0.1:17433';
try {
  await database.initialise(); await database.start();
  const setup=database.getPgClient(); await setup.connect(); await setup.query('CREATE TABLE samples(id integer PRIMARY KEY,value integer)'); await setup.end();
  await connect();
  const sse=await fetch(base+'/stream'); const reader=sse.body.getReader(); await reader.read();
  const post=()=>fetch(base,{method:'POST',body:JSON.stringify({id:1,value:42})});
  const started=performance.now(); assert.equal((await post()).status,200);
  const notice=await reader.read(); assert.match(new TextDecoder().decode(notice.value),/event: change/);
  console.log('transaction → NOTIFY → SSE ms',Math.round(performance.now()-started));
  await reader.cancel();
  await post(); assert.equal((await (await fetch(base)).json()).length,1);
  await disconnect(); await database.stop();
  await assert.rejects(fetch(base));
  await database.start(); await connect();
  assert.deepEqual(await (await fetch(base)).json(),[{id:1,value:42}]);
  console.log('duplicate, isolated gateway/DB restart, unavailable connection, snapshot resync: PASS');
  await disconnect();
} finally { await database.stop(); console.log('isolated cluster directory:',directory); }
