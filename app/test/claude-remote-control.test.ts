import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ClaudeRemoteControl } from '../src/main/adapters/claudeRemoteControl'
import { remoteControlOffered, remoteControlAutoEnable } from '../src/shared/remoteControl'
const create = (control: (r: Record<string, unknown>) => Promise<any>) => new ClaudeRemoteControl(control, () => {}, () => {})
test('offered and automatic start match official runtime verdict', () => {
  assert.equal(remoteControlOffered(undefined, {status: 'disconnected'}), true)
  assert.equal(remoteControlOffered(false, {status: 'disconnected'}), false)
  assert.equal(remoteControlOffered(false, {status: 'error'}), true)
  assert.equal(remoteControlAutoEnable({}), false)
  assert.equal(remoteControlAutoEnable({remote_control_auto_enable:true}), false)
  assert.equal(remoteControlAutoEnable({remote_control_auto_enable:true,remote_control_auto_on_by_default:false}), true)
  assert.equal(remoteControlAutoEnable({remote_control_auto_enable:true,ide_rc_auto_enable_gate:true}), true)
  assert.equal(remoteControlAutoEnable({remote_control_auto_enable:true,ide_rc_auto_enable_gate:true,remote_control_available:false}), false)
})
test('connect, disable, missing URL, dismiss and wire requests', async () => {
  const sent: unknown[] = []; let answer: any = {session_url:'https://claude.ai/code/session'}
  const rc = create(async r => {sent.push(r);return answer})
  const pending = rc.toggle(); assert.equal(rc.state.status,'connecting'); await pending
  assert.equal(rc.state.status,'connected'); await rc.toggle(); assert.equal(rc.state.status,'disconnected')
  answer={}; await rc.toggle(); assert.equal(rc.state.error,'Bridge did not return a session URL')
  await rc.toggle(); assert.equal(rc.state.status,'disconnected')
  assert.deepEqual(sent,[true,false,true,false].map(enabled=>({subtype:'remote_control',enabled})))
})
test('stale toggles and process end discard pending connection', async () => {
  let finish!: (r:any)=>void
  const rc=create(r=>r.enabled?new Promise(resolve=>{finish=resolve}):Promise.resolve({}))
  const pending=rc.toggle(); await rc.toggle(); finish({session_url:'stale'}); await pending
  assert.equal(rc.state.status,'disconnected')
  const next=rc.toggle(); rc.reset(); finish({session_url:'stale'}); await next
  assert.equal(rc.state.status,'disconnected')
})
test('unknown subtype and missing method hide remote; automatic failure stays off', async () => {
  for(const message of ['Unsupported control request subtype: remote_control','Unknown control request subtype: remote_control']) {
    const rc=create(async()=>{throw new Error(message)});await rc.toggle()
    assert.equal(rc.available,false);assert.equal(rc.state.status,'disconnected')
  }
  const rc=create(async()=>{throw new Error('offline')});await rc.toggle(true);assert.equal(rc.state.status,'disconnected')
  // 공식과 같게: 실제 서버 오류는 숨기지 않고 오류로 보인다
  const real=create(async()=>{throw new Error('Remote Control is not supported for this account')});await real.toggle()
  assert.notEqual(real.available,false);assert.equal(real.state.status,'error')
})
