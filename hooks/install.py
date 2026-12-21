#!/usr/bin/env python3
"""Generate or install only the monitor's named hook declarations."""
import argparse
import json
import os
from pathlib import Path
import shlex
import tempfile

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'hooks/agent_hook.py'
CODEX_EVENTS = ('SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse',
                'PermissionRequest', 'PreModelRequest', 'PostModelRequest', 'Stop', 'Interrupt', 'SessionEnd')
AGY_EVENTS = ('SessionStart', 'PreInvocation', 'PostInvocation', 'PreToolUse', 'PostToolUse', 'Stop')
GROUP = 'personal-dev-monitor'


def definitions(agent, directory, roots):
    def command(event):
        parts = ['/usr/bin/python3', str(SCRIPT), '--agent', agent, '--hook', event,
                 '--directory', str(Path(directory).resolve())]
        for root in roots:
            parts.extend(('--root', str(Path(root).expanduser().resolve())))
        return {'type': 'command', 'command': shlex.join(parts), 'timeout': 1}
    if agent == 'codex':
        return {event: [{'hooks': [command(event)]}] for event in CODEX_EVENTS}
    return {event: ([{'matcher': '*', 'hooks': [command(event)]}]
                    if event in ('PreToolUse', 'PostToolUse') else [command(event)])
            for event in AGY_EVENTS}


def edit_configuration(path, transform):
    path = Path(path)
    if path.is_symlink():
        raise ValueError('Refusing to edit a symlinked hook file')
    existing = json.loads(path.read_text()) if path.exists() else {}
    if not isinstance(existing, dict):
        raise ValueError('Invalid hook configuration')
    existing = transform(existing)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(prefix='.monitor-hooks-', dir=path.parent)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            json.dump(existing, stream, indent=2, ensure_ascii=False)
            stream.write('\n')
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def add_hooks(existing, agent, directory, roots):
    generated = definitions(agent, directory, roots)
    if agent == 'codex':
        hooks = existing.setdefault('hooks', {})
        if not isinstance(hooks, dict):
            raise ValueError('Invalid Codex hooks configuration')
        for event, entries in generated.items():
            current = hooks.setdefault(event, [])
            if not isinstance(current, list):
                raise ValueError('Invalid Codex hook event')
            # Preserve all unrelated hooks. Re-running installation is idempotent.
            command = entries[0]['hooks'][0]['command']
            if not any(h.get('command') == command for entry in current for h in entry.get('hooks', [])):
                if any(str(SCRIPT) in str(h.get('command', '')) for entry in current for h in entry.get('hooks', [])):
                    raise ValueError('Monitor hook already exists with different scope; review configuration')
                current.extend(entries)
    else:
        if GROUP in existing and {k: v for k, v in existing[GROUP].items() if k != 'enabled'} != generated:
            raise ValueError('Monitor hook group already exists with different scope; review configuration')
        existing[GROUP] = generated
    return existing


def remove_hooks(existing, agent):
    if agent == 'codex':
        hooks = existing.get('hooks', {})
        for event in CODEX_EVENTS:
            entries = hooks.get(event, [])
            retained = []
            for match in entries:
                handlers = [h for h in match.get('hooks', []) if str(SCRIPT) not in str(h.get('command', ''))]
                if handlers:
                    retained.append({**match, 'hooks': handlers})
            if event in hooks:
                hooks[event] = retained
    else:
        group = existing.get(GROUP)
        if group and isinstance(group, dict):
            # The key is reserved by the monitor installer. Refuse to remove a group
            # containing unrelated commands if someone later reused the name.
            commands = [handler.get('command', '') for event in AGY_EVENTS
                        for entry in group.get(event, [])
                        for handler in (entry.get('hooks', []) if event in ('PreToolUse', 'PostToolUse') else [entry])]
            if commands and all(str(SCRIPT) in command for command in commands):
                group['enabled'] = False
    return existing


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--workspace', help='Install in the chosen project; otherwise install user-level hooks')
    parser.add_argument('--directory', default=str(ROOT / 'data/agent-inbox'))
    parser.add_argument('--root', action='append', help='Allowed working directory root (repeatable)')
    parser.add_argument('--disable', action='store_true', help='Disable only this monitor’s hooks')
    parser.add_argument('--agent', choices=('codex', 'antigravity', 'both'), default='both')
    args = parser.parse_args()
    if not args.disable and not args.root:
        parser.error('--root is required for installation')
    workspace = Path(args.workspace).resolve() if args.workspace else None
    home = Path.home()
    paths = {'codex': (workspace / '.codex/hooks.json' if workspace else home / '.codex/hooks.json'),
             'antigravity': (workspace / '.agents/hooks.json' if workspace else home / '.gemini/config/hooks.json')}
    for agent, path in paths.items():
        if args.agent in (agent, 'both'):
            if args.disable:
                if path.exists():
                    edit_configuration(path, lambda config: remove_hooks(config, agent))
            else:
                edit_configuration(path, lambda config: add_hooks(config, agent, args.directory, args.root))
            print(path)


if __name__ == '__main__':
    main()
