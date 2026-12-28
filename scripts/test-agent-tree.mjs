import assert from 'node:assert/strict'
import { agentTree, needsYouFirst } from '../src/lib/agentTree.js'
const rooms=[{roomId:'b',parentAgentRoomId:'a'},{roomId:'c',parentAgentRoomId:'b'},{roomId:'a'},{roomId:'orphan',parentAgentRoomId:'gone'}]
assert.deepEqual(agentTree(rooms).map(r=>[r.roomId,r.agentTreeDepth]),[['a',0],['b',1],['c',2],['orphan',0]])
assert.equal(agentTree([{roomId:'a',parentAgentRoomId:'b'},{roomId:'b',parentAgentRoomId:'a'}]).length,2)
// The agents that need you lead, a waiting child bringing its parents along.
const recent=[{roomId:'x'},{roomId:'p'},{roomId:'y'},{roomId:'kid2',parentAgentRoomId:'p'},{roomId:'kid',parentAgentRoomId:'p'},{roomId:'z'}]
const order=(...ids)=>agentTree(needsYouFirst(recent,id=>ids.includes(id))).map(r=>r.roomId)
assert.deepEqual(order(),['x','p','kid2','kid','y','z'])
assert.deepEqual(order('z'),['z','x','p','kid2','kid','y'])
assert.deepEqual(order('kid'),['p','kid','kid2','x','y','z'])
assert.deepEqual(order('z','y'),['y','z','x','p','kid2','kid'])
assert.equal(needsYouFirst([{roomId:'a',parentAgentRoomId:'b'},{roomId:'b',parentAgentRoomId:'a'}],()=>true).length,2)
console.log('agent tree: parent-first nesting, orphans, cycles and needs-you-first OK')
