"""Read-only observation of the running monitor's own process tree and hardware samples."""
import argparse
import json
import statistics
import subprocess
import time
from datetime import datetime, timezone
from urllib.request import urlopen


def sample(port):
    # Resolve only the monitor listener PID, then include its parent launcher and descendants.
    pid = int(subprocess.check_output(['lsof', '-nP', f'-iTCP:{port}', '-sTCP:LISTEN', '-t'], text=True).splitlines()[0])
    rows = [line.split() for line in subprocess.check_output(['ps','-axo','pid=,ppid=,pcpu=,rss='],text=True).splitlines()]
    table = {int(p):(int(parent),float(cpu),int(rss)) for p,parent,cpu,rss in rows}
    root = table[pid][0]
    owners = {root, pid}
    while True:
        expanded = owners | {child for child,(parent,_,_) in table.items() if parent in owners}
        if expanded == owners: break
        owners = expanded
    with urlopen(f'http://127.0.0.1:{port}/api/v1/overview', timeout=3) as response:
        overview=json.load(response)
    hardware=next(row for row in overview['snapshots'] if row['id']=='mac')
    data=hardware['payload']
    return {'at':datetime.now(timezone.utc).isoformat(),'monitorCpu':round(sum(table[p][1] for p in owners if p in table),2),
            'monitorRssMiB':round(sum(table[p][2] for p in owners if p in table)/1024,1),
            'pressureLevel':data['pressureLevel'],'swapMiB':round(data['swapUsed']/1048576),
            'hardwareAgeSec':round((datetime.now(timezone.utc)-datetime.fromisoformat(hardware['observed_at'])).total_seconds(),2)}


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--port',type=int,default=17433)
    parser.add_argument('--samples',type=int,default=11)
    parser.add_argument('--interval',type=int,default=30)
    args=parser.parse_args()
    rows=[]
    for index in range(args.samples):
        item=sample(args.port);rows.append(item);print(json.dumps(item),flush=True)
        if index<args.samples-1:time.sleep(args.interval)
    print(json.dumps({'samples':len(rows),'cpuMedian':statistics.median(r['monitorCpu'] for r in rows),
                      'cpuMax':max(r['monitorCpu'] for r in rows),'rssMiBMedian':statistics.median(r['monitorRssMiB'] for r in rows),
                      'rssMiBMax':max(r['monitorRssMiB'] for r in rows),'maxAgeSec':max(r['hardwareAgeSec'] for r in rows),
                      'pressureLevels':sorted({r['pressureLevel'] for r in rows})}),flush=True)


if __name__=='__main__':main()
