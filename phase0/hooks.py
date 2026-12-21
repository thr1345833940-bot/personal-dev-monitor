"""Isolated workspace hook experiment. Records only JSON key names, no values."""
import json
from pathlib import Path
import subprocess
import tempfile
import sys
import shlex

agent=sys.argv[1]
with tempfile.TemporaryDirectory(prefix='monitor-hooks-') as directory:
    root=Path(directory)
    output=root/'observations.jsonl'
    script=root/'hook.py'
    script.write_text('''import json,sys\nfrom pathlib import Path\nitem=json.load(sys.stdin)\nwith Path(__file__).with_name('observations.jsonl').open('a') as f:\n    f.write(json.dumps({'event':item.get('hook_event_name') or item.get('hookEventName') or sys.argv[1], 'keys':sorted(item)})+'\\n')\nprint('{}')\n''')
    events=['SessionStart','PreToolUse','PostToolUse','Stop']
    def handler(event):
        return {'type':'command','command':f'/usr/bin/python3 {shlex.quote(str(script))} {event}','timeout':3}
    if agent=='codex':
        hooks={e:[{'hooks':[handler(e)]}] for e in events}
        config='hooks='+json.dumps(hooks).replace(': ', ' = ')
        # TOML inline tables accept bare identifiers or quoted keys.
        args=['codex','-a','never','exec','--ephemeral','--ignore-user-config','--skip-git-repo-check','--dangerously-bypass-hook-trust','-s','read-only','-C',directory,'-c',config,'--json']
    else:
        (root/'.agents').mkdir()
        hooks={e:([{'matcher':'*','hooks':[handler(e)]}] if 'ToolUse' in e else [handler(e)]) for e in events}
        (root/'.agents/hooks.json').write_text(json.dumps({'monitor-probe':hooks}))
        args=['agy','--no-server','--output-format','stream-json','--print']
    result=subprocess.run(args+['Run only printf monitor_probe, then reply with the result.'],cwd=root,capture_output=True,text=True,timeout=90)
    print('exit:',result.returncode)
    if output.exists(): print(output.read_text())
    else: print('No hook records')
