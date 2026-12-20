import assert from 'node:assert/strict'
import { gather, serialize, parse } from './model.js'

const unit = (source, writes=[], reads=[]) => ({source,writes,reads})
const log = [
  {number:1, units:[unit('x=1',['x'])]},
  {number:2, units:[unit('x=2\n',['x']), unit('noise=7',['noise'])]},
  {number:3, units:[unit('y=x',['y'],['x'])]},
  {number:4, error:true, units:[unit('y=bad()',['y'])]},
  {number:5, units:[unit('x=3',['x'])]},
  {number:6, units:[unit('print(y)',[],['y'])],output:'2'}
]
for (const r of log) r.source=r.units.map(u=>u.source).join('')
const slice = gather(log,new Set(['6']))
assert.deepEqual(slice.map(x=>x.source),['x=2\n','y=x','print(y)'])
assert.deepEqual(gather(log,new Set(['2.1','6'])).map(x=>x.number),[2,3,6])
assert.equal(parse(JSON.parse(serialize(slice)))[2].output,'2')
assert.equal(serialize([{md:true,source:'Notes'},...slice],true).startsWith('# Notes'),true)
