import EmbeddedPostgres from 'embedded-postgres';
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { startGateway } from './gateway.mjs';
import { startCollector } from './collector.mjs';
import { startAgentInbox } from './agent-inbox.mjs';
const directory=resolve(process.env.MONITOR_DATA||'data');
const pgPort=Number(process.env.MONITOR_PG_PORT||17432), port=Number(process.env.MONITOR_PORT||17433);
await mkdir(directory,{recursive:true,mode:0o700});
const secret=join(directory,'db-password');
let password;
try{password=await readFile(secret,'utf8');}catch(error){if(error.code!=='ENOENT')throw error;password=randomUUID();await writeFile(secret,password,{flag:'wx',mode:0o600});}
const databaseDir=join(directory,'postgres');
const database=new EmbeddedPostgres({databaseDir,user:'monitor',password,port:pgPort,persistent:true,onLog:()=>{},onError:()=>{}});
let gateway,collector,agentInbox,started=false,closing=false;
async function close(){if(closing)return;closing=true;await Promise.all([collector?.stop(),agentInbox?.stop()]);await gateway?.close();if(started)await database.stop();}
try {
  try{await stat(join(databaseDir,'PG_VERSION'));}catch(error){if(error.code!=='ENOENT')throw error;await database.initialise();}
  await database.start();started=true;
  gateway=await startGateway({connectionString:`postgresql://monitor:${password}@127.0.0.1:${pgPort}/postgres`,port});
  collector=startCollector({base:`http://127.0.0.1:${port}`,directory});
  agentInbox=startAgentInbox({base:`http://127.0.0.1:${port}`,directory});
  console.log(`监控面板 http://127.0.0.1:${port}`);
  for(const sig of ['SIGINT','SIGTERM'])process.on(sig,()=>close().catch(()=>process.exitCode=1));
}catch(error){await close();console.error('启动失败:',error.message);process.exitCode=1;}
