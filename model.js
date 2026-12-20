export function gather(log, selected) {
  const needed = new Set(), result = []
  for (let i = log.length - 1; i >= 0; i--) {
    const run = log[i]
    if (run.error) continue
    const whole = selected.has(String(run.number))
    const source = []
    for (let j = run.units.length - 1; j >= 0; j--) {
      const unit = run.units[j]
      if (whole || selected.has(run.number + '.' + j) || unit.writes.some(name => needed.has(name))) {
        unit.writes.forEach(name => needed.delete(name))
        unit.reads.forEach(name => needed.add(name))
        source.unshift(unit.source)
      }
    }
    if (whole || source.length) result.unshift({...run, source: whole ? run.source : source.join(''), output: whole ? run.output : ''})
  }
  return result
}

export function serialize(cells, script) {
  if (script) return cells.map(c => c.md ? c.source.split('\n').map(s=>'# '+s).join('\n') : c.source).join('\n\n')
  return JSON.stringify({nbformat:4, nbformat_minor:4, metadata:{kernelspec:{name:'python3',language:'python',display_name:'Python 3'}},
    cells: cells.map(c => ({
      cell_type:c.md?'markdown':'code', metadata:{}, source:c.source,
      ...(c.md ? {} : {execution_count:c.number ?? null, outputs:c.output ? [{output_type:'stream',name:c.error?'stderr':'stdout',text:c.output}] : []})
    }))}, null, 1)
}

const join = x => Array.isArray(x) ? x.join('') : String(x ?? '')
export function parse(book) {
  if (book.nbformat !== 4 || !Array.isArray(book.cells)) throw Error('Expected a format 4 notebook')
  return book.cells.map(c => ({
    md:c.cell_type !== 'code', source:join(c.source), number:c.execution_count,
    output:(c.outputs || []).map(o=>join(o.text ?? o.data?.['text/plain'] ?? o.traceback ?? '[Rich output]')).join('\n')
  }))
}
