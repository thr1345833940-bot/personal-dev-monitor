import { mkdir, readdir, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { validateAgent } from './agent.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function startAgentInbox({ base, directory }) {
  const inbox = join(directory, 'agent-inbox');
  const rejected = join(directory, 'agent-rejected');
  let stopped = false;

  async function quarantine(file) {
    await mkdir(rejected, { recursive: true, mode: 0o700 });
    await rename(join(inbox, file), join(rejected, file));
  }

  async function upload() {
    while (!stopped) {
      try {
        await mkdir(inbox, { recursive: true, mode: 0o700 });
        const files = (await readdir(inbox, { withFileTypes: true }))
          .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
          .map(entry => entry.name).sort().slice(0, 50);
        for (const file of files) {
          if (stopped) break;
          let item;
          try { item = validateAgent(JSON.parse(await readFile(join(inbox, file), 'utf8'))); }
          catch { await quarantine(file); continue; }
          const response = await fetch(base + '/api/v1/agent-events', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(item), signal: AbortSignal.timeout(1000),
          });
          if (response.status === 400) { await quarantine(file); continue; }
          if (!response.ok) break;
          await unlink(join(inbox, file));
        }
      } catch { /* Retain the inbox on gateway or local file errors. */ }
      await sleep(250);
    }
  }
  const work = upload();
  return { stop: async () => { stopped = true; await work; } };
}
