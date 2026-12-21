"""Run one synthetic turn. Only retain event names and event key shapes."""
import json
import subprocess
import tempfile
import sys

agent = sys.argv[1]
with tempfile.TemporaryDirectory(prefix='monitor-events-') as directory:
    if agent == 'codex':
        args = ['codex', '-a', 'never', 'exec', '--ephemeral', '--ignore-user-config', '--json', '--skip-git-repo-check', '-s', 'read-only', '-C', directory]
    else:
        args = ['agy', '--no-server', '--output-format', 'stream-json', '--print']
    result = subprocess.run(args + ['Run only the harmless shell command printf monitor_probe, then report the result.'], cwd=directory, capture_output=True, timeout=90, text=True)
    for line in result.stdout.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if isinstance(event, dict):
            print(json.dumps({'event': event.get('type') or event.get('event'), 'keys': sorted(event), 'item_keys': sorted(event.get('item',{})) if isinstance(event.get('item'),dict) else []}))
    print('exit:', result.returncode)
