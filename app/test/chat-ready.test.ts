import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ProviderCheck } from '../src/main/adapters/types'
import { fixture, tick, waitFor } from './fakes'

const loggedOut = '로그인이 풀렸습니다. 다시 로그인한 뒤 메시지를 보내 주세요.'
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
for (const provider of ['claude', 'codex'] as const) test(`${provider} clears the initial send only with the official user echo`, async () => {
  const f = fixture()
  const service = f.createService()
  const ready = deferred<void>()
  const localEcho = deferred<void>()
  const adapter = f.adapters[provider]
  const open = adapter.open.bind(adapter)
  adapter.open = async options => {
    await ready.promise
    const session = await open(options)
    const send = session.send.bind(session)
    session.send = async function* (text, opts) {
      if (provider === 'codex') {
        yield { t: 'user', id: 'remote-message', clientId: 'remote-client', text: 'remote input' }
        await localEcho.promise
      }
      for await (const event of send(text, opts)) {
        if (event.t !== 'user' || !opts?.userMessageId) yield event
        else yield provider === 'codex' ? { ...event, clientId: opts.userMessageId } : { ...event, id: opts.userMessageId }
      }
    }
    return session
  }
  try {
    const { id } = service.create(f.project.id, '', provider)
    service.send(id, 'hello')
    await waitFor(() => service.snapshot(id).active)
    assert.equal(service.snapshot(id).awaitingFirstUserEcho, true)
    assert.ok(!service.snapshot(id).messages.some(message => message.role === 'user'))
    ready.resolve(undefined)
    if (provider === 'codex') {
      await waitFor(() => f.notifications.some(({ event }) => event.t === 'user' && event.id === 'remote-message'))
      assert.equal(service.snapshot(id).awaitingFirstUserEcho, true)
      assert.deepEqual(service.snapshot(id).pendingSends, ['hello'])
      localEcho.resolve(undefined)
    }
    await waitFor(() => f.notifications.some(({ event }) => event.t === 'user' && event.text === 'hello'))
    const echo = f.notifications.map(({ event }) => event).find(event => event.t === 'user' && event.text === 'hello')
    assert.ok(echo?.t === 'user')
    assert.equal(echo.acknowledged, true)
    assert.deepEqual(echo.pendingSends, [])
    assert.equal(echo.display?.[0].text, 'hello')
    assert.equal(service.snapshot(id).awaitingFirstUserEcho, false)
    assert.equal(service.snapshot(id).active, true)
    adapter.sessions[0].emit({ t: 'done', text: 'answer' })
    await waitFor(() => !service.snapshot(id).active)
  } finally { ready.resolve(undefined); localEcho.resolve(undefined); await f.cleanup() }
})
for (const provider of ['claude', 'codex'] as const) {
  for (const login of ['ok', 'logged_out'] as const) {
    test(`${provider} sends during startup and survives late ${login}`, async () => {
      const f = fixture(), check = deferred<ProviderCheck>()
      const adapter = f.adapters[provider]
      Object.assign(adapter, { check: () => check.promise })
      const service = f.createService(), checking = service.refreshStatus(provider)
      try {
        await service.checkModel(provider, 'default')
        const draft = service.prestart(f.project.id, provider)
        await waitFor(() => service.prestartInfo()?.ready === true)
        const conversation = service.create(f.project.id, '', provider, 'default', draft.draftId)
        await service.readyForChat(provider)
        service.send(conversation.id, 'hello')
        await waitFor(() => adapter.sessions[0]?.sent.length === 1)
        assert.equal(service.status().find(s => s.provider === provider)!.checking, true)
        check.resolve({ installed: true, login, models: ['account-model'] })
        await checking
        assert.equal(service.snapshot(conversation.id).active, true)
        adapter.sessions[0].emit({ t: 'done', text: 'answer' })
        await waitFor(() => !service.snapshot(conversation.id).active)
        assert.ok(!f.notifications.some(n => n.event.t === 'error'))
        assert.equal(adapter.opens.length, 1)
      } finally { check.resolve({ installed: true, login }); await checking; await f.cleanup() }
    })
  }
  for (const failure of ['throw', 'event'] as const) {
    test(`${provider} ${failure} failure uses pending logged-out check`, async () => {
      const f = fixture(), check = deferred<ProviderCheck>(), failed = deferred<void>()
      const adapter = f.adapters[provider]
      Object.assign(adapter, { check: () => check.promise })
      if (failure === 'throw') adapter.open = async () => { failed.resolve(); throw new Error('startup process failed') }
      const service = f.createService(), checking = service.refreshStatus(provider)
      try {
        const conversation = service.create(f.project.id, '', provider)
        service.send(conversation.id, 'hello')
        if (failure === 'throw') await failed.promise
        else {
          await waitFor(() => adapter.sessions[0]?.sent.length === 1)
          adapter.sessions[0].emit({ t: 'error', code: 'process', message: 'startup process failed' })
        }
        await tick()
        assert.ok(!f.notifications.some(n => n.event.t === 'error'))
        check.resolve({ installed: true, login: 'logged_out' })
        await checking
        await waitFor(() => !service.snapshot(conversation.id).active)
        const errors = f.notifications.filter(n => n.event.t === 'error')
        assert.equal(errors.length, 1)
        assert.equal((errors[0].event as { message: string }).message, loggedOut)
      } finally { check.resolve({ installed: true, login: 'logged_out' }); await checking; await f.cleanup() }
    })
  }
  test(`${provider} completed logged-out check rejects send after one recheck`, async () => {
    const f = fixture()
    let checks = 0
    Object.assign(f.adapters[provider], { check: async (): Promise<ProviderCheck> => { checks++; return { installed: true, login: 'logged_out' } } })
    const service = f.createService()
    try {
      await service.refreshStatus(provider)
      const conversation = service.create(f.project.id, '', provider)
      await assert.rejects(async () => { await service.readyForChat(provider); await service.send(conversation.id, 'hello') }, { message: loggedOut })
      assert.equal(checks, 2)
      assert.equal(f.adapters[provider].opens.length, 0)
    } finally { await f.cleanup() }
  })
  test(`${provider} non-default model waits for startup catalog`, async () => {
    const f = fixture(), check = deferred<ProviderCheck>()
    Object.assign(f.adapters[provider], { check: () => check.promise })
    const service = f.createService(), checking = service.refreshStatus(provider)
    let finished = false
    const model = service.checkModel(provider, 'account-model').then(() => { finished = true })
    try {
      await tick()
      assert.equal(finished, false)
      check.resolve({ installed: true, login: 'ok', models: ['account-model'] })
      await checking
      await model
      assert.equal(finished, true)
    } finally { check.resolve({ installed: true, login: 'ok', models: ['account-model'] }); await checking; await model; await f.cleanup() }
  })
}
