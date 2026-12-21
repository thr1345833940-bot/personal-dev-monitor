"""Read-only, allowlisted hardware and isolated service probe."""
import json
import pathlib
import re
import subprocess
import tempfile
import time
import urllib.request
import os

ROOT = pathlib.Path(__file__).resolve().parents[2]
OLLAMA = ROOT / 'mac-workstation-local/llm-qwen35-9b/runtime/ollama'


def read_hardware():
    data = json.loads(subprocess.check_output(['macmon', 'pipe', '-s', '1', '-i', '500']))
    vm = subprocess.check_output(['vm_stat'], text=True)
    size = int(re.search(r'page size of (\d+) bytes', vm)[1])
    compressed = int(re.search(r'Pages occupied by compressor:\s*(\d+)', vm)[1]) * size
    return {'cpu_active_percent': round(data['cpu_active_ratio'] * 100, 2),
            'memory': data['memory'], 'compressed_bytes': compressed}


def online(port):
    try:
        with urllib.request.urlopen(f'http://127.0.0.1:{port}/api/version', timeout=.3) as response:
            return isinstance(json.load(response).get('version'), str)
    except (OSError, ValueError):
        return False


def probe():
    print(json.dumps(read_hardware()), flush=True)
    port = 17439
    if online(port):
        raise RuntimeError('Test port already occupied')
    with tempfile.TemporaryDirectory(prefix='devmonitor-ollama-') as path:
        env = {**os.environ, 'OLLAMA_HOST': f'127.0.0.1:{port}', 'OLLAMA_MODELS': path,
               'OLLAMA_NO_CLOUD': '1', 'OLLAMA_KEEP_ALIVE': '0'}
        before = online(port)
        start = time.monotonic()
        process = subprocess.Popen([str(OLLAMA), 'serve'], env=env,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            while not online(port):
                if process.poll() is not None or time.monotonic() - start > 10:
                    raise RuntimeError('Isolated service failed to start')
                time.sleep(.1)
            print(json.dumps({'before': before, 'running': True,
                              'discovery_seconds': round(time.monotonic()-start, 3)}), flush=True)
        finally:
            if process.poll() is None:
                process.terminate()
                process.wait(timeout=10)
        print(json.dumps({'after_stop': online(port)}))


if __name__ == '__main__':
    probe()
