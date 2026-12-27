import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { CodexAdapter } from '../src/main/adapters/codex'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import { noCodexFeatures } from '../src/main/adapters/codexFeatures'
import { initLog } from '../src/main/log'
import { consumeWorkerEvent, progressReducer } from '../src/renderer/src/progress'

const logDir = mkdtempSync(path.join(tmpdir(), 'hanul-progress-detail-'))
initLog(logDir)
class Child extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); exitCode: number | null = null; signalCode = null
  sent: any[] = []
  constructor(private respond: (m: any, child: Child) => void) { super() }
  stdin = new Writable({ write: (chunk, _enc, done) => { const m = JSON.parse(String(chunk)); this.sent.push(m); queueMicrotask(() => this.respond(m, this)); done() } })
  emitMessage(m: unknown) { this.stdout.write(JSON.stringify(m) + '\n') }
  reply(m: any, result: any = {}) { this.emitMessage({ id: m.id, result }) }
  kill() { this.exitCode = 0; this.emit('exit', 0); this.stdout.end(); this.stderr.end(); return true }
  asChild() { return this as unknown as ChildProcessWithoutNullStreams }
}
const options = (provider: 'claude' | 'codex') => ({ acc: { id: 'test', name: 'test', provider, home: logDir }, cwd: logDir, role: 'lead' as const, instructions: '' })
const collect = async (stream: AsyncIterable<any>) => { const events = []; for await (const event of stream) events.push(event); return events }
const claudeInit = (m: any, c: Child) => { if (m.type === 'control_request') c.emitMessage({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } }) }
const codexBase = (m: any, c: Child) => {
  if (m.id === undefined || !m.method) return false
  if (m.method === 'turn/start') return true
  c.reply(m, m.method === 'thread/start' ? { thread: { id: 'thread' }, approvalPolicy: 'never' } : {})
  return false
}

test('Claude official tool detail blocks reach the event stream; unknown tools add no diff', async () => {
 const child = new Child((m,c) => {
  claudeInit(m,c)
  if (m.type !== 'user') return
  c.emitMessage({type:'assistant',message:{content:[
   {type:'tool_use',id:'edit',name:'Edit',input:{file_path:'x',old_string:'before',new_string:'after'}},
   {type:'tool_use',id:'todo',name:'TodoWrite',input:{todos:[{content:'check',status:'pending',activeForm:'checking'}]}},
   {type:'tool_use',id:'unknown',name:'FutureEdit',input:{old_string:'x',new_string:'y'}}]}})
  c.emitMessage({type:'user',message:{content:[{type:'tool_result',tool_use_id:'edit',content:[{type:'text',text:'result'}]}]}})
  c.emitMessage({type:'result',result:'ok'})
 })
 const session=await new ClaudeAdapter(()=>child.asChild()).open(options('claude'))
 try {
  const events=await collect(session.send('hi'))
  assert.equal(events.filter(e=>e.t==='diff').length,1)
  assert.match(events.find(e=>e.t==='diff').text,/before/)
  assert.deepEqual(events.find(e=>e.t==='todos').items,[{text:'check',status:'pending',activeForm:'checking'}])
  assert.deepEqual(events.find(e=>e.t==='toolOutput'),{t:'toolOutput',id:'edit',text:'result'})
 } finally { await session.close() }
})
test('Codex official output, diff and plan notifications are forwarded', async () => {
 const child=new Child((m,c)=>{
  if (!codexBase(m,c)) return
  c.reply(m,{turn:{id:'turn'}})
  const send=(method:string,p:any)=>c.emitMessage({method,params:{threadId:'thread',turnId:'turn',...p}})
  send('turn/started',{turn:{id:'turn'}})
  send('item/commandExecution/outputDelta',{itemId:'cmd',delta:'partial'})
  send('item/completed',{item:{id:'cmd',type:'commandExecution',status:'completed',aggregatedOutput:'full'}})
  send('turn/diff/updated',{diff:'--- x\n+++ x'})
  send('turn/plan/updated',{plan:[{step:'verify',status:'inProgress'}],explanation:'why'})
  send('turn/completed',{turn:{id:'turn',status:'completed'}})
 })
 const session=await new CodexAdapter(()=>child.asChild(), undefined, undefined, undefined, async () => noCodexFeatures()).open(options('codex'))
 try {
  const events=await collect(session.send('hi'))
  assert.deepEqual(events.filter(e=>e.t==='toolOutput'),[{t:'toolOutput',id:'cmd',text:'partial',append:true},{t:'toolOutput',id:'cmd',text:'full'}])
  assert.equal(events.find(e=>e.t==='diff').text,'--- x\n+++ x')
  assert.deepEqual(events.find(e=>e.t==='todos'),{t:'todos',items:[{text:'verify',status:'inProgress'}],explanation:'why'})
 } finally { await session.close() }
})
test('progress details bound output, replace final output and latest plan, isolate cards',()=>{
 let state=progressReducer([],{t:'begin',id:'a',who:'lead',at:1})
 state=progressReducer(state,{t:'begin',id:'b',who:'worker',at:1})
 const detail=(event:any)=>{state=progressReducer(state,{t:'detail',id:'a',event})}
 detail({t:'toolOutput',id:'cmd',text:'a'.repeat(25000)})
 detail({t:'toolOutput',id:'cmd',text:'tail',append:true})
 assert.equal(state[0].outputs?.cmd.length,20000)
 assert.ok(state[0].outputs?.cmd.endsWith('tail'))
 detail({t:'toolOutput',id:'cmd',text:'final'})
 assert.equal(state[0].outputs?.cmd,'final')
 detail({t:'diff',text:'x'.repeat(30000)})
 assert.equal(state[0].diffs?.turn.length,20000)
 detail({t:'diff',text:'latest'})
 assert.equal(state[0].diffs?.turn,'latest')
 detail({t:'todos',items:[{text:'old',status:'pending'}],explanation:'old'})
 detail({t:'todos',items:[]})
 assert.deepEqual(state[0].todos,[])
 assert.equal(state[0].explanation,undefined)
 assert.equal(state[1].outputs,undefined)
})

test('worker details stay on the worker card and restart clears previous details', () => {
 let state = progressReducer([], { t: 'begin', id: 'lead', who: 'lead', at: 1 })
 const consume = (event: any) => consumeWorkerEvent({ conversationId: 'c', version: 1, taskId: 'worker', event }, action => { state = progressReducer(state, action) }, 2)
 assert.equal(consume({ t: 'toolOutput', id: 'cmd', text: 'worker output' }), true)
 assert.equal(state[0].outputs, undefined)
 assert.equal(state[1].outputs?.cmd, 'worker output')
 consume({ t: 'idle' })
 consume({ t: 'task', status: 'running' })
 assert.equal(state[1].outputs, undefined)
})
