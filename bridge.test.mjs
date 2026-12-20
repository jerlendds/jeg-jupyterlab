import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Simulate the host's synchronous four-command budget, including after awaits.
const source = readFileSync(new URL('./bridge.js', import.meta.url),'utf8')
let budget = 0
function check() {
  assert.ok(budget-- > 0, 'Command outside a job or over budget')
}
const data = new Map([['jeg-lab-1/in0',''],['jeg-lab-1/request','']])
globalThis.mockJeg = {
  commands:{call:async()=>{check();return {ok:true}}},
  files:{read:async path=>{
    check()
    if (path==='venv/pyvenv.cfg') return {ok:true,value:'home = /usr/bin'}
    if (path.endsWith('ready')) return {ok:true,value:(data.get('jeg-lab-1/request')?'1':'0')+' 1'}
    return {ok:false,error:{code:'file_unavailable'}}
  }},
  readTextFile:async path=>{check(); return path.endsWith('out0')?'{}':data.get(path)},
  writeTextFile:async (path,text,expected)=>{check();assert.equal(data.get(path),expected);data.set(path,text)}
}
const bridge = await import('data:text/javascript,'+encodeURIComponent(
  source.replace(/^import .* from 'jeg'/,'const {commands, files, readTextFile, writeTextFile} = globalThis.mockJeg')
))
async function pump(promise) {
  let done = false
  promise.then(()=>done=true,()=>done=true)
  for (let i=0;i<50 && !done;i++) {
    budget=4
    bridge.dispatch()
    budget=0
    await new Promise(resolve=>setImmediate(resolve))
  }
  assert.ok(done)
  return promise
}
assert.equal(await pump(bridge.detect()),'./venv/bin/python')
const kernel=new bridge.Kernel(1), task={sleep:async()=>{}}
await pump(kernel.start('auto',task,true))
await pump(kernel.send({op:'list'},task))
assert.equal(data.get('jeg-lab-1/request'),'1 1')
