#!/usr/bin/env python3
"""Fail-open, local-only capture of allowlisted Agent lifecycle metadata."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tempfile
from datetime import datetime, timezone
import uuid

EVENTS = {
    'SessionStart': 'session_start', 'SessionEnd': 'session_end',
    'UserPromptSubmit': 'turn_start', 'PreModelRequest': 'model_start',
    'PostModelRequest': 'model_end', 'PreInvocation': 'model_start',
    'PostInvocation': 'model_end', 'PreToolUse': 'tool_start',
    'PostToolUse': 'tool_end', 'PermissionRequest': 'approval_request',
    'Stop': 'turn_stop', 'Interrupt': 'interrupt',
}


def identifier(agent, value):
    if isinstance(value, (str, int)) and not isinstance(value, bool) and str(value):
        return hashlib.sha256(f'{agent}:{value}'.encode()).hexdigest()
    return None


def project_name(cwd, roots):
    if not isinstance(cwd, str) or not cwd:
        return None
    path = Path(cwd).resolve()
    for root in roots:
        root = Path(root).expanduser().resolve()
        if not path.is_relative_to(root):
            continue
        relative = path.relative_to(root)
        if relative.parts:
            # Nested Git checkouts use their own project name without reading Git contents.
            for parent in [path, *path.parents]:
                if parent == root:
                    relative = Path(relative.parts[0])
                    break
                if (parent / '.git').exists():
                    relative = parent.relative_to(root)
                    break
        name = root.name if not relative.parts else f'{root.name}/{relative.as_posix()}'
        # Only a short display label; no absolute paths or arbitrary hook payload text.
        name = re.sub(r'[^\w ./@()+-]', '_', name, flags=re.UNICODE).replace('..', '_')[:160]
        return name or None
    return None


def tool_category(value):
    if not isinstance(value, str):
        return 'other'
    name = value.lower()
    if name in ('bash', 'exec_command', 'run_command', 'shell', 'terminal'):
        return 'shell'
    if name in ('apply_patch', 'write_file', 'edit_file', 'replace_file_content', 'edit', 'write'):
        return 'edit'
    if name in ('read_file', 'view_file', 'read', 'grep_search', 'find_by_name', 'list_dir'):
        return 'read'
    if name.startswith(('mcp_', 'mcp__', 'browser_')) or name == 'call_mcp_tool':
        return 'external'
    return 'other'


def normalize(agent, data, roots, hook):
    event_name = data.get('hook_event_name') if agent == 'codex' else data.get('hookEventName')
    if event_name != hook or hook not in EVENTS:
        return None
    project = project_name(data.get('cwd'), roots)
    session = identifier(agent, data.get('session_id') if agent == 'codex' else data.get('conversationId'))
    if not project or not session:
        return None
    event = EVENTS[hook]
    if agent == 'codex' and hook == 'SessionStart' and data.get('source') == 'compact':
        return None
    if agent == 'antigravity' and hook == 'Stop' and data.get('continuationActive') is True:
        # A continuation is still a live execution; the next true stop will close it.
        return None
    turn = identifier(agent, data.get('turn_id') if agent == 'codex' else data.get('executionNum'))
    result = {'eventId': str(uuid.uuid4()), 'observedAt': datetime.now(timezone.utc).isoformat(),
              'agent': agent, 'session': session, 'project': project, 'event': event}
    if turn:
        result['turn'] = turn
    if event in ('tool_start', 'tool_end', 'approval_request'):
        if agent == 'codex':
            tool_id = identifier(agent, data.get('tool_use_id'))
            category = tool_category(data.get('tool_name'))
        else:
            call = data.get('toolCall')
            call = call if isinstance(call, dict) else {}
            tool_id = identifier(agent, call.get('id') or call.get('toolCallId') or data.get('stepIdx'))
            category = tool_category(call.get('name') or call.get('toolName'))
        if tool_id:
            result['tool'] = tool_id
        result['category'] = category
    return result


def write_event(directory, event):
    directory = Path(directory)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Separate atomic files let independent Agent hooks write concurrently. The collector
    # observes only the published filename, and removes it after database acknowledgement.
    fd, path = tempfile.mkstemp(prefix='.writing-', dir=directory)
    name = f'{event["observedAt"].replace(":", "-")}-{event["eventId"]}.json'
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            json.dump(event, stream, ensure_ascii=False, separators=(',', ':'))
        os.replace(path, directory / name)
    finally:
        if os.path.exists(path):
            os.unlink(path)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--agent', choices=('codex', 'antigravity'), required=True)
    parser.add_argument('--hook', required=True)
    parser.add_argument('--directory', required=True)
    parser.add_argument('--root', action='append', required=True)
    args = parser.parse_args()
    try:
        # Oversized hook payloads can include bulk tool output. Drain them without
        # allocating or parsing more than 4 MiB; no payload reaches the filesystem.
        limit = 4 * 1024 * 1024
        raw = sys.stdin.buffer.read(limit + 1)
        if len(raw) > limit:
            while sys.stdin.buffer.read(65536):
                pass
            print('{}')
            return
        data = json.loads(raw)
        if isinstance(data, dict):
            event = normalize(args.agent, data, args.root, args.hook)
            if event:
                write_event(args.directory, event)
    except Exception:
        # The monitor is optional and may be offline or full. Do not expose payloads or
        # interrupt the Agent. The configured hook timeout is an additional upper bound.
        pass
    print('{}')


if __name__ == '__main__':
    main()
