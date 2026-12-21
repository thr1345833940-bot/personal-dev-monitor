import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import { appendFileSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
const exec=promisify(execFile);
const servicePorts={ollama:Number(process.env.MONITOR_OLLAMA_PORT||11439),tts:Number(process.env.MONITOR_TTS_PORT||8765),ttsweb:7860,voice:4192};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function tcp(port) {
  return new Promise(resolve=>{const socket=createConnection({host:'127.0.0.1',port}); const done=value=>{socket.destroy();resolve(value);};socket.setTimeout(250);socket.once('connect',()=>done(true));socket.once('timeout',()=>done(false));socket.once('error',()=>done(false));});
}
async function service(id,port) {
  const running=await tcp(port); const result={running};
  if(running&&['ollama','tts'].includes(id)) {
    try {
      const endpoint=id==='ollama'?'/api/ps':'/v1/models';
      const response=await fetch(`http://127.0.0.1:${port}${endpoint}`,{signal:AbortSignal.timeout(300)});
      if(response.ok) { const data=await response.json(); const models=id==='ollama'?data.models:data.data; if(Array.isArray(models))result.loaded=models.length>0; }
    }catch{}
  }
  return result;
}
export class EventSpool {
  constructor(directory) {mkdirSync(directory,{recursive:true,mode:0o700});this.path=join(directory,'events.jsonl');this.items=[];try{this.items=readFileSync(this.path,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));}catch(error){if(error.code!=='ENOENT')throw error;}}
  append(item) {appendFileSync(this.path,JSON.stringify(item)+'\n',{mode:0o600});this.items.push(item);}
  acknowledge() {const remaining=this.items.slice(1);const temp=this.path+'.next';writeFileSync(temp,remaining.map(item=>JSON.stringify(item)+'\n').join(''),{mode:0o600});renameSync(temp,this.path);this.items=remaining;}
}
export function startCollector({base='http://127.0.0.1:17433',directory,macmon='/opt/homebrew/bin/macmon'}) {
  const spool=new EventSpool(directory), latest=new Map(), states=new Map(), lastHeartbeat=new Map();
  let stopped=false, processHandle, lastTime=0, lastProcessProbe=0;
  const stamp=()=>new Date(lastTime=Math.max(Date.now(),lastTime+1)).toISOString();
  function sample(entity,payload) { latest.set(entity,{entity,payload,observedAt:stamp()}); }
  async function monitorServices() {
    while(!stopped) {
      const values=await Promise.all(Object.entries(servicePorts).map(async ([id,port])=>[id,await service(id,port)]));
      if(Date.now()-lastProcessProbe>=5000) try {
        lastProcessProbe=Date.now();
        const {stdout}=await exec('/bin/ps',['-axo','comm'],{timeout:350,maxBuffer:4*1024*1024});
        const running=stdout.split('\n').some(line=>/(^|\/)llama-(server|cli)$/.test(line.trim()));
        values.push(['llamacpp',{running}]);
      }catch{}
      for(const [id,payload] of values) {
        const previous=states.get(id); const next=JSON.stringify(payload);
        const prior=previous===undefined?null:JSON.parse(previous);
        const changed=prior&&(prior.running!==payload.running || (typeof prior.loaded==='boolean'&&typeof payload.loaded==='boolean'&&prior.loaded!==payload.loaded));
        if(changed) {
          try { spool.append({entity:id,payload,observedAt:stamp(),eventId:randomUUID()}); }
          catch { continue; }
        }
        states.set(id,next);
        if(previous!==next || Date.now()-(lastHeartbeat.get(id)||0)>=5000) {sample(id,payload);lastHeartbeat.set(id,Date.now());}
      }
      await sleep(950);
    }
  }
  async function monitorHardware() {
    while(!stopped){
      processHandle=spawn(macmon,['pipe','-i','3000'],{stdio:['ignore','pipe','ignore']});
      const closed=new Promise(resolve=>{processHandle.once('exit',resolve);processHandle.once('error',resolve);});
      const lines=createInterface({input:processHandle.stdout});
      for await(const line of lines) {
        try {
          const data=JSON.parse(line); const {stdout}=await exec('/usr/bin/vm_stat');
          const size=Number(stdout.match(/page size of (\d+) bytes/)[1]);
          const pages=Number(stdout.match(/Pages occupied by compressor:\s*(\d+)/)[1]);
          const m=data.memory;
          sample('mac',{cpu:Number((data.cpu_active_ratio*100).toFixed(2)),ramTotal:m.ram_total,ramUsed:m.ram_usage,pressure:m.pressure_percent,pressureLevel:m.pressure_level,compressed:size*pages,swapUsed:m.swap_usage,swapTotal:m.swap_total});
        }catch{}
      }
      await closed;if(!stopped)await sleep(2000);
    }
  }
  async function send(item,path) {
    const response=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(item),signal:AbortSignal.timeout(750)});
    if(!response.ok)throw new Error('upload failed');
  }
  async function upload() {
    while(!stopped) {
      try {
        for(let i=0;i<50&&spool.items.length;i++){await send(spool.items[0],'/api/v1/events');spool.acknowledge();}
        const batch=[...latest.values()];
        await Promise.all(batch.map(async item=>{await send(item,'/api/v1/snapshots');if(latest.get(item.entity)===item)latest.delete(item.entity);}));
      }catch{}
      await sleep(250);
    }
  }
  const tasks=[monitorServices(),monitorHardware(),upload()];
  return { stop:async()=>{stopped=true;processHandle?.kill();await Promise.allSettled(tasks);} };
}
