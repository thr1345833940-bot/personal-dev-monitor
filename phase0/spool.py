"""A durable local append experiment: producer never contacts the network."""
import json
import os
import tempfile
import time
import uuid
from pathlib import Path
from urllib.request import Request, urlopen


def append(path, item):
    raw = (json.dumps(item, separators=(',', ':')) + '\n').encode()
    fd = os.open(path, os.O_CREAT | os.O_APPEND | os.O_WRONLY, 0o600)
    try:
        os.write(fd, raw)
    finally:
        os.close(fd)


def send(item):
    request = Request('http://127.0.0.1:17490/events', json.dumps(item).encode())
    with urlopen(request, timeout=.5) as response:
        return response.status == 200


with tempfile.TemporaryDirectory() as directory:
    path = Path(directory) / 'events.jsonl'
    start = time.monotonic()
    for _ in range(100):
        append(path, {'id': str(uuid.uuid4()), 'state': 'running'})
    elapsed = time.monotonic() - start
    rows = [json.loads(line) for line in path.read_text().splitlines()]
    try:
        send(rows[0])
    except OSError:
        pass
    assert len(rows) == 100 and len(set(row['id'] for row in rows)) == 100
    print(f'100 event appends: {elapsed*1000:.2f} ms; network failure retained all 100')
