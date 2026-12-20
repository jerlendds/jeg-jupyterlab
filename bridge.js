import { commands, files, readTextFile, writeTextFile } from 'jeg'

// Host command queues only exist during the synchronous part of an event/job.
const pending = []
function submit(call) {
  return new Promise((resolve,reject)=>pending.push(()=>{
    try { resolve(call()) } catch (e) { reject(e) }
  }))
}
export function dispatch() {
  for (let i=0; i<4 && pending.length; i++) pending.shift()()
}
const read = path=>submit(()=>readTextFile(path))

export async function detect() {
  for (const folder of ['.venv','venv']) {
    for (const marker of ['pyvenv.cfg','bin/activate','bin/activate.fish','Scripts/activate']) {
      const r = await submit(()=>files.read(folder+'/'+marker))
      if (r.ok) return './'+folder+(marker.startsWith('Scripts')?'/Scripts/python.exe':'/bin/python')
      if (r.error.code !== 'file_unavailable') throw Error(r.error.message)
    }
  }
  return ''
}

export async function terminal(argv, name) {
  const r = await submit(()=>commands.call('terminal.open', {argv, name, place:'down'}))
  if (!r.ok) throw Error(r.error.message)
}

export class Kernel {
  constructor(id) {
    this.path = 'jeg-lab-'+id+'/'
    this.seq = 0
  }
  async start(python, task, auto) {
    const boot = "import runpy,pathlib;runpy.run_path(str(pathlib.Path.home()/'.config/jeg/mods/jupyterlab/kernel.py'),run_name='__main__')"
    const args = auto ? ['/usr/bin/python3','-I','-S','-c',boot,'--discover'] : [python,'-I','-c',boot]
    await terminal([...args,this.path.slice(0,-1)], 'Notebook Python')
    return this.receive(0, task)
  }
  async receive(id, task) {
    for (let attempt=0; attempt < (id ? 1200 : 40); attempt++) {
      await task.sleep(250)
      if (task.cancelled) return
      let ready
      const response = await submit(()=>files.read(this.path+'ready'))
      if (!response.ok) {
        if (response.error.code === 'file_unavailable') continue
        throw Error(response.error.message)
      }
      ready = response.value
      const [seq, count] = ready.split(' ').map(Number)
      if (seq !== id || !Number.isInteger(count) || count > 60) continue
      let data = ''
      for (let j=0; j<count; j++) data += await read(this.path+'out'+j)
      const result = JSON.parse(data)
      if (result.failure) throw Error(result.failure)
      return result
    }
    throw Error('No response. Check the Python terminal and project folder, then reconnect.')
  }
  async send(request, task) {
    const write = async (name,value) => {
      const file = this.path+name
      const expected = await read(file)
      await submit(()=>writeTextFile(file,value,expected))
    }
    const chunks = []
    let part = ''
    for (const ch of JSON.stringify(request)) {
      part += ch
      if (part.length >= 1000) { chunks.push(part); part = '' }
    }
    if (part) chunks.push(part)
    if (chunks.length > 128) throw Error('Request exceeds 128k characters')
    for (let j=0; j<chunks.length; j++) await write('in'+j,chunks[j])
    await write('request', (++this.seq)+' '+chunks.length)
    return this.receive(this.seq, task)
  }
}
