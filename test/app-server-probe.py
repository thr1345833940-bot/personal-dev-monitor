"""Exercise the local Codex desktop engine via its public app-server protocol.
Only event methods, trust counts and final turn status are retained/printed.
"""
import json
from pathlib import Path
from queue import Queue, Empty
import subprocess
import tempfile
import threading
import time
import sys

PROJECT = Path(__file__).resolve().parents[1]


def run():
    with tempfile.TemporaryDirectory(prefix='monitor-app-server-') as logs:
        process = subprocess.Popen(['codex', 'app-server', '--stdio', '--log-dir', logs], cwd=PROJECT,
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        responses = Queue()
        def read():
            for line in process.stdout:
                try: responses.put(json.loads(line))
                except ValueError: pass
        threading.Thread(target=read, daemon=True).start()
        events = []
        def send(obj):
            process.stdin.write(json.dumps(obj)+'\n'); process.stdin.flush()
        def request(id, method, params):
            send({'id': id, 'method': method, 'params': params})
            deadline = time.monotonic() + 35
            while time.monotonic() < deadline:
                item = responses.get(timeout=max(.1,deadline-time.monotonic()))
                if item.get('id') == id:
                    if 'error' in item: raise RuntimeError(f'{method}: {item["error"].get("code")}')
                    return item.get('result', {})
                if 'method' in item: events.append(item['method'])
            raise TimeoutError(method)
        try:
            request(1,'initialize',{'clientInfo':{'name':'monitor-appserver-probe','version':'1'}})
            send({'method':'initialized','params':{}})
            roots = [PROJECT, PROJECT.parent/'qwen3-tts-local']
            info = request(2,'hooks/list',{'cwds':[str(r) for r in roots]})
            for entry in info.get('data',[]):
                hooks = entry.get('hooks',[])
                print('hook list',Path(entry.get('cwd','')).name,len(hooks), 'metadata keys', sorted(hooks[0]) if hooks else [], flush=True)
                print('trust state', {str(h.get('trustStatus')):sum(1 for other in hooks if other.get('trustStatus')==h.get('trustStatus')) for h in hooks},flush=True)
            if '--turn' not in sys.argv: return
            thread = request(3,'thread/start',{'cwd':str(PROJECT),'ephemeral':True,'approvalPolicy':'never','sandbox':'read-only'})['thread']['id']
            request(4,'turn/start',{'threadId':thread,'input':[{'type':'text','text':'Run only printf monitor_phase2_appserver and reply with its output. Do not read or change any files.','text_elements':[]}]})
            deadline = time.monotonic()+90
            while time.monotonic()<deadline:
                item=responses.get(timeout=max(.1,deadline-time.monotonic()))
                method=item.get('method','')
                events.append(method)
                if method=='turn/completed':
                    print('turn status',item.get('params',{}).get('turn',{}).get('status'),flush=True)
                    break
            else: raise TimeoutError('turn not completed')
            print('hook notifications',{m:events.count(m) for m in set(events) if 'hook' in m.lower()},flush=True)
        finally:
            process.terminate()
            try: process.wait(timeout=5)
            except subprocess.TimeoutExpired: process.kill(); process.wait()

if __name__ == '__main__':
    run()
