import json
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from kernel import discover


class NotebookTest(unittest.TestCase):
    def test_layouts(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.assertIsNone(discover(root))
            for relative in ('venv/nested/env/bin/python3.12', '.venv/Scripts/python.exe',
                             '.venv/bin/python3', '.venv/bin/python'):
                path = root / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.symlink_to(sys.executable)
                self.assertEqual(discover(root), path)

    def test_worker(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / 'jeg-lab-1'
            binary = Path(tmp) / 'venv/nested/bin/python3'
            binary.parent.mkdir(parents=True)
            binary.symlink_to(sys.executable)
            proc = subprocess.Popen([sys.executable, '-I', str(Path(__file__).resolve().with_name('kernel.py')), '--discover', root.name],
                                    cwd=tmp, stdin=subprocess.PIPE, text=True)
            def response(seq):
                for _ in range(100):
                    if (root/'ready').exists():
                        i, n = map(int, (root/'ready').read_text().split())
                        if i == seq:
                            return json.loads(''.join((root/f'out{j}').read_text() for j in range(n)))
                    time.sleep(.04)
                self.fail('Worker timeout')

            def send(seq, **payload):
                (root/'in0').write_text(json.dumps(payload))
                (root/'request').write_text(f'{seq} 1')
                return response(seq)

            try:
                self.assertIn('python', response(0))
                proc.stdin.write('y\ny\n')
                proc.stdin.flush()
                a = send(1, op='run', cells=[dict(id=1, source='x = 21\nnoise = 8')])
                self.assertEqual(a['runs'][0]['units'][0]['writes'], ['x'])
                b = send(2, op='run', cells=[dict(id=2, source='x * 2')])
                self.assertEqual(b['runs'][0]['output'], '42\n')
                book = dict(nbformat=4, cells=[])
                save = dict(op='save', name='demo.ipynb', text=json.dumps(book))
                self.assertIn('demo.ipynb', send(3, **save)['files'])
                self.assertIn('failure', send(4, **save))
                self.assertEqual(send(5, op='open', name='demo.ipynb')['book'], book)
            finally:
                proc.send_signal(signal.SIGINT)
                proc.wait(timeout=5)
                proc.stdin.close()
            self.assertFalse(root.exists())


if __name__ == '__main__':
    unittest.main()
