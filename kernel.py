"""Local Python notebook worker. Run from the project's root via Jeg."""
import ast
from collections import deque
import contextlib
import io
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import time
import traceback


def analyze(node, lines, start):
    writes, reads = set(), set()
    for part in ast.walk(node):
        if isinstance(part, ast.Name):
            (reads if isinstance(part.ctx, ast.Load) else writes).add(part.id)
        elif isinstance(part, ast.alias):
            writes.add(part.asname or part.name.split('.')[0])
        elif isinstance(part, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            writes.add(part.name)
        elif isinstance(part, ast.AugAssign) and isinstance(part.target, ast.Name):
            reads.add(part.target.id)
        elif isinstance(part, (ast.Attribute, ast.Subscript)) and isinstance(part.ctx, ast.Store):
            writes.update(x.id for x in ast.walk(part.value) if isinstance(x, ast.Name))
        elif isinstance(part, ast.Call) and isinstance(part.func, ast.Attribute):
            if part.func.attr in {'append','extend','update','add','remove','fit','plot','scatter','hist','sort','insert','pop'} or any(k.arg == 'inplace' for k in part.keywords):
                writes.update(x.id for x in ast.walk(part.func.value) if isinstance(x, ast.Name))
    return dict(source=''.join(lines[start:node.end_lineno]), reads=sorted(reads), writes=sorted(writes))


def execute(source, env):
    out = io.StringIO()
    try:
        tree = ast.parse(source)
        units = []
        start = 0
        lines = source.splitlines(True)
        for node in tree.body:
            unit = analyze(node, lines, start)
            if node.lineno <= start:
                previous = units.pop()
                for key in ('reads', 'writes'):
                    unit[key] += previous[key]
                unit['source'] = previous['source'] + unit['source']
            units.append(unit)
            start = node.end_lineno
        expr = tree.body.pop() if tree.body and isinstance(tree.body[-1], ast.Expr) else None
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            exec(compile(tree, '<cell>', 'exec'), env)
            if expr:
                value = eval(compile(ast.Expression(expr.value), '<cell>', 'eval'), env)
                if value is not None:
                    env['_'] = value
                    print(repr(value))
        return dict(units=units, output=out.getvalue()[:8000])
    except BaseException:
        return dict(error=True, units=[], output=(out.getvalue() + traceback.format_exc())[-8000:])


def handle(req, env):
    op = req['op']
    if op == 'run':
        cells = req['cells']
        for cell in cells:
            print('Python input', ascii(cell['source']), flush=True)
        if input('Execute this code? [y/N] ').lower() != 'y':
            raise ValueError('Execution cancelled')
        if req.get('reset'):
            env.clear()
            env['__name__'] = '__main__'
        runs = []
        for cell in cells:
            runs.append(dict(**cell, **execute(cell['source'], env)))
            if runs[-1].get('error'):
                break
        return dict(runs=runs)
    if op == 'save':
        name = req['name']
        if not re.fullmatch(r'[\w -][\w .-]*\.(ipynb|py)', name):
            raise ValueError('Use a simple .ipynb or .py filename')
        with open(name, 'x', encoding='utf8') as f:
            f.write(req['text'])
    if op == 'open':
        path = Path(req['name'])
        if path.name != str(path) or path.is_symlink() or path.suffix != '.ipynb' or path.stat().st_size > 128000:
            raise ValueError('Choose a local notebook under 128 KB')
        return dict(book=json.loads(path.read_text(encoding='utf8')))
    return dict(files=sorted(p.name for p in Path.cwd().iterdir() if p.is_file() and not p.is_symlink() and p.suffix == '.ipynb')[:100], python=sys.version.split()[0])


def discover(project):
    """Prefer conventional environments, then search nested layouts breadth first."""
    roots = [project / name for name in ('.venv', 'venv')]
    queue = deque(roots)
    while queue:
        root = queue.popleft()
        if not root.is_dir():
            continue
        for folder in ('bin', 'Scripts', ''):
            base = root / folder
            if not base.is_dir():
                continue
            for name in ['python', 'python3', 'python.exe', 'python3.exe', *sorted(
                    p.name for p in base.glob('python3.*') if re.fullmatch(r'python3[.]\d+', p.name))]:
                candidate = base / name
                if candidate.is_file() and os.access(candidate, os.X_OK):
                    return candidate
        try:
            queue.extend(p for p in sorted(root.iterdir())
                         if p.name not in {'site-packages', '__pycache__', '.git'}
                         and not p.is_symlink() and p.is_dir())
        except OSError:
            continue
    return None


def serve(prefix, failure=None):
    if not re.fullmatch(r'jeg-lab-\d+', prefix):
        raise ValueError(prefix)
    os.umask(0o077)
    with tempfile.TemporaryDirectory(dir='.', prefix=prefix+'-') as tmp:
        root = Path(tmp)
        # Use a known unique directory for the duration of this session.
        target = Path(prefix)
        target.mkdir(mode=0o700)
        try:
            env = {'__name__': '__main__'}
            def publish(i, result):
                data = json.dumps(result, ensure_ascii=True)
                if len(data) > 240000:
                    data = json.dumps(dict(failure='Response exceeds 240 KB'))
                chunks = [data[j:j+4000] for j in range(0, len(data), 4000)]
                for j, chunk in enumerate(chunks):
                    (target / f'out{j}').write_text(chunk)
                (root / 'ready').write_text(f'{i} {len(chunks)}')
                (root / 'ready').replace(target / 'ready')
            for j in range(128):
                (target / f'in{j}').touch()
            request = target / 'request'
            request.touch()
            if failure:
                publish(0, dict(failure=failure))
                time.sleep(3)
                return
            publish(0, dict(handle({'op':'list'}, env), executable=sys.executable))
            print('Python ready in', Path.cwd(), '• Ctrl+C to stop', flush=True)
            last = ''
            while True:
                time.sleep(.15)
                message = request.read_text()
                if not message or message == last:
                    continue
                last = message
                i, n = map(int, message.split())
                try:
                    req = json.loads(''.join((target / f'in{j}').read_text() for j in range(min(n,128))))
                    result = handle(req, env)
                except Exception as e:
                    result = dict(failure=str(e))
                publish(i, result)
        finally:
            for item in target.iterdir():
                if re.fullmatch(r'(in|out)\d+|ready|request', item.name):
                    item.unlink()
            target.rmdir()


if __name__ == '__main__':
    try:
        if sys.argv[1] == '--discover':
            candidate = discover(Path.cwd())
            if candidate:
                print('Using', candidate, flush=True)
                try:
                    os.execv(candidate, [str(candidate), '-I', str(Path(__file__).absolute()), sys.argv[2]])
                except OSError as error:
                    serve(sys.argv[2], str(error))
            else:
                serve(sys.argv[2], 'No Python interpreter in .venv or venv. Enter a path or python3.')
        else:
            serve(sys.argv[1])
    except KeyboardInterrupt:
        pass
