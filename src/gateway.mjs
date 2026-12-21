import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { validateAgent, writeAgentEvent } from './agent.mjs';

export const entities = {
  mac: ['本机硬件','hardware'],
  ollama: ['Ollama / Qwen3.5','service'],
  tts: ['Qwen3-TTS API','service'],
  ttsweb: ['Qwen3-TTS Web','service'],
  voice: ['Qwen Voice Studio','service'],
  llamacpp: ['llama.cpp 进程','service'],
};
const hardwareKeys = ['cpu','ramTotal','ramUsed','pressure','pressureLevel','compressed','swapUsed','swapTotal'];
function validate(item) {
  if (!item || !Object.hasOwn(entities,item.entity) || typeof item.observedAt !== 'string') throw new Error('invalid entity/time');
  const timestamp = Date.parse(item.observedAt);
  if (!Number.isFinite(timestamp) || timestamp > Date.now()+60000) throw new Error('invalid time');
  const payload = item.payload;
  if (!payload || typeof payload !== 'object') throw new Error('invalid payload');
  if (item.entity === 'mac') {
    if (Object.keys(payload).some(key=>!hardwareKeys.includes(key)) || hardwareKeys.some(key=>payload[key]===null&&['pressure','pressureLevel'].includes(key)?false:typeof payload[key] !== 'number'||!Number.isFinite(payload[key])||payload[key]<0)) throw new Error('invalid hardware');
    if (item.eventId) throw new Error('invalid event');
  } else if (Object.keys(payload).some(key=>!['running','loaded'].includes(key)) || typeof payload.running!=='boolean' || (payload.loaded!==undefined && typeof payload.loaded!=='boolean')) throw new Error('invalid service');
  if (item.eventId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(item.eventId)) throw new Error('invalid event');
  return item;
}
export async function startGateway({connectionString, port=17433, host='127.0.0.1'}) {
  const pool = new pg.Pool({connectionString, connectionTimeoutMillis:1500, statement_timeout:3000, max:4});
  pool.on('error',()=>{});
  await pool.query(await readFile(new URL('./schema.sql',import.meta.url),'utf8'));
  for (const [id,[label,kind]] of Object.entries(entities)) await pool.query('INSERT INTO entities VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING',[id,label,kind]);
  const streams = new Set();
  let listener, stopped=false, retry;
  function broadcast() { for (const response of streams) { if (response.writableLength>65536) response.destroy(); else response.write('event: change\ndata: {}\n\n'); } }
  async function listen() {
    if(stopped)return;
    const next=new pg.Client({connectionString, connectionTimeoutMillis:1500});
    listener=next;
    let failed=false;
    const failure=()=>{if(failed||stopped)return; failed=true; next.end().catch(()=>{}); retry=setTimeout(listen,1000); for(const response of streams) response.end();};
    next.on('error',failure); next.on('end',failure);
    try { await next.connect(); await next.query('LISTEN monitor_changed'); next.on('notification',broadcast); broadcast(); }
    catch { failure(); }
  }
  await listen();
  async function write(item) {
    const client=await pool.connect();
    try {
      await client.query('BEGIN');
      const params=[item.entity,item.observedAt,item.payload];
      if(item.eventId) {
        const inserted=await client.query('INSERT INTO events(id,entity_id,observed_at,payload) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING RETURNING id',[item.eventId,...params]);
        if(!inserted.rowCount) { await client.query('COMMIT'); return; }
      }
      await client.query(`INSERT INTO current_snapshots(entity_id,observed_at,payload) VALUES($1,$2,$3)
        ON CONFLICT(entity_id) DO UPDATE SET observed_at=EXCLUDED.observed_at,received_at=now(),payload=EXCLUDED.payload
        WHERE current_snapshots.observed_at < EXCLUDED.observed_at`,params);
      if(item.entity==='mac') await client.query('INSERT INTO metric_samples VALUES($1,$2,$3) ON CONFLICT DO NOTHING',params);
      await client.query("SELECT pg_notify('monitor_changed','')"); await client.query('COMMIT');
    } catch(error) { await client.query('ROLLBACK').catch(()=>{}); throw error; } finally { client.release(); }
  }
  const cleanup=()=>pool.query("DELETE FROM metric_samples WHERE observed_at < now()-interval '30 days'").catch(()=>{});
  await cleanup(); const interval=setInterval(cleanup,3600000);
  const heartbeat=setInterval(()=>{for(const response of streams) response.write(': heartbeat\n\n');},5000);
  const html=await readFile(new URL('./panel.html',import.meta.url));
  const server=createServer(async(req,res)=>{
    try {
      if(req.headers.host!==`${host}:${server.address().port}` && req.headers.host!==`localhost:${server.address().port}`) {res.writeHead(403);res.end();return;}
      if(req.headers.origin && ![`http://${host}:${server.address().port}`,`http://localhost:${server.address().port}`].includes(req.headers.origin)) {res.writeHead(403);res.end();return;}
      if(req.method==='GET' && req.url==='/') { res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}); res.end(html); return; }
      if(req.method==='GET'&&req.url==='/api/v1/stream') {
        res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'}); res.write('event: change\ndata: {}\n\n'); streams.add(res); res.on('close',()=>streams.delete(res)); return;
      }
      if(req.method==='GET'&&req.url==='/api/v1/overview') {
        const {rows:[overview]}=await pool.query(`SELECT
          (SELECT COALESCE(json_agg(s ORDER BY s.id),'[]') FROM
            (SELECT e.*,c.observed_at,c.received_at,c.payload FROM entities e LEFT JOIN current_snapshots c ON e.id=c.entity_id WHERE e.kind<>'agent') s) AS snapshots,
          (SELECT COALESCE(json_agg(e ORDER BY e.observed_at DESC),'[]') FROM
            (SELECT v.entity_id,v.observed_at,v.payload FROM events v JOIN entities e ON e.id=v.entity_id WHERE e.kind<>'agent' ORDER BY observed_at DESC LIMIT 12) e) AS events,
          (SELECT COALESCE(json_agg(s ORDER BY s.observed_at DESC),'[]') FROM
            (SELECT e.id,c.observed_at,c.received_at,c.payload FROM current_snapshots c JOIN entities e ON e.id=c.entity_id WHERE e.kind='agent' ORDER BY c.observed_at DESC LIMIT 100) s) AS agents,
          (SELECT COALESCE(json_agg(e ORDER BY e.observed_at DESC),'[]') FROM
            (SELECT v.entity_id,v.observed_at,v.payload FROM events v JOIN entities e ON e.id=v.entity_id WHERE e.kind='agent' ORDER BY v.observed_at DESC LIMIT 24) e) AS "agentEvents"`);
        res.setHeader('Content-Type','application/json'); res.end(JSON.stringify({...overview,serverTime:new Date()})); return;
      }
      if(req.method==='POST'&&['/api/v1/snapshots','/api/v1/events','/api/v1/agent-events'].includes(req.url)) {
        if(!req.headers['content-type']?.startsWith('application/json')) {res.writeHead(415);res.end();return;}
        const chunks=[]; let size=0;
        for await(const chunk of req) {size+=chunk.length; if(size>16384){res.writeHead(413);res.end();return;} chunks.push(chunk);}
        const agentEvent = req.url === '/api/v1/agent-events';
        let item;
        try {
          const payload = JSON.parse(Buffer.concat(chunks));
          item = agentEvent ? validateAgent(payload) : validate(payload);
          if (req.url === '/api/v1/events' && !item.eventId) throw new Error();
        } catch {res.writeHead(400);res.end();return;}
        if (agentEvent) {
          const client = await pool.connect();
          try { await writeAgentEvent(client, item); } finally { client.release(); }
        } else await write(item);
        res.writeHead(204);res.end();return;
      }
      res.writeHead(404);res.end();
    }catch {if(!res.headersSent)res.writeHead(503);res.end();}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,resolve);});
  return {server, close:async()=>{stopped=true;clearTimeout(retry);clearInterval(interval);clearInterval(heartbeat);for(const stream of streams)stream.end();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await listener?.end().catch(()=>{});await pool.end();}};
}
