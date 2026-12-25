import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name !== 'cloudflare:workers') return next(name, context)
    return {
      shortCircuit: true,
      url: 'data:text/javascript,export class DurableObject { constructor(ctx,env){this.ctx=ctx; this.env=env} }',
    }
  },
})
const { default: worker, Quota } = await import('./worker.mjs')
hooks.deregister()
const url = 'https://demo.example'
const env = {
  LIVE: 'true',
  GATEWAY_KEY: 'test-key',
  TURNSTILE_SECRET: 'test-secret',
  MODAL_ENDPOINT: 'https://gpu.example',
}
function post(body, includeLength = true) {
  return new Request(url + '/api/ppl', {
    method: 'POST',
    headers: {
      Origin: url,
      'Content-Type': 'application/json',
      ...(includeLength ? { 'Content-Length': String(body.length) } : {}),
      'CF-Connecting-IP': '192.0.2.1',
    },
    body:
      body === '{}'
        ? body
        : JSON.stringify({ ...JSON.parse(body), session: '12345678-1234-1234-1234-123456789abc' }),
  })
}
test('health, blocked inputs and management routes do not use inference', async () => {
  assert.equal((await worker.fetch(new Request(url + '/api/health'), env)).status, 200)
  assert.equal((await worker.fetch(new Request(url + '/api/backends'), env)).status, 404)
  assert.equal((await worker.fetch(post('{"text":"hello"}'), env)).status, 403)
  assert.equal(
    (await worker.fetch(post(JSON.stringify({ text: 'hello' }), false), env)).status,
    403,
  )
  assert.equal(
    (await worker.fetch(post(JSON.stringify({ text: 'a'.repeat(2001) })), env)).status,
    400,
  )
  assert.equal(
    (await worker.fetch(post('{"text":"hello","token":"x"}'), { LIVE: 'false' })).status,
    503,
  )
})
test('verification, rolling minute, daily and global limits', async (t) => {
  const db = new Map()
  const storage = {
    get: (k) => db.get(k),
    put: (k, v) => db.set(k, v),
    transaction: (fn) => fn(storage),
    getAlarm: () => true,
  }
  const quota = new Quota({ storage }, env)
  env.QUOTA = { getByName: () => quota }
  let time = 86400000
  t.mock.method(Date, 'now', () => time)
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (target, opts) => {
    if (target === env.MODAL_ENDPOINT) {
      calls++
      assert.equal(opts.redirect, 'manual')
      assert.equal(opts.headers.Authorization, 'Bearer test-key')
      return Response.json({ ok: true })
    }
    return Response.json({
      success: opts.body.get('response') === 'valid',
      hostname: 'demo.example',
      action: 'analyze',
    })
  })
  const send = async (token = 'valid') =>
    (await worker.fetch(post(JSON.stringify({ text: 'hello', token })), env)).status
  assert.equal(await send('invalid'), 403)
  for (let i = 0; i < 20; i++) {
    if (i === 3) assert.equal(await send(), 429)
    if (i > 0 && i % 3 === 0) time += 61000
    assert.equal(await send(), 200)
  }
  time += 61000
  assert.equal(await send(), 429)
  db.set('total', { day: 1, seconds: 2990 })
  assert.equal(
    (await quota.run('other', '12345678-1234-1234-1234-123456789abc', 'test')).status,
    429,
  )
  assert.equal(calls, 20)
})

test('reject upstream redirects without forwarding the gateway key', async (t) => {
  const db = new Map()
  const storage = {
    get: (key) => db.get(key),
    put: (key, value) => db.set(key, value),
    transaction: (fn) => fn(storage),
    getAlarm: () => true,
  }
  const quota = new Quota({ storage }, env)
  const upstream = t.mock.method(globalThis, 'fetch', async () =>
    Response.redirect('https://other.example', 307),
  )
  const result = await quota.run('local', crypto.randomUUID(), 'hello world')
  assert.equal(result.status, 503)
  assert.equal(upstream.mock.callCount(), 1)
  const [url, options] = upstream.mock.calls[0].arguments
  assert.equal(url, env.MODAL_ENDPOINT)
  assert.equal(options.redirect, 'manual')
})

test('LIMITS=off lifts per-client quotas but keeps the daily GPU budget', async (t) => {
  const db = new Map()
  const storage = {
    get: (key) => db.get(key),
    put: (key, value) => db.set(key, value),
    transaction: (fn) => fn(storage),
    getAlarm: () => true,
  }
  const quota = new Quota({ storage }, { ...env, LIMITS: 'off' })
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true }))
  const session = crypto.randomUUID()
  for (let i = 0; i < 25; i++) assert.equal((await quota.run('ip', session, 'hi')).status, 200)
  db.set('total', { day: Math.floor(Date.now() / 86400000), seconds: 2990 })
  assert.equal((await quota.run('ip', session, 'hi')).status, 429)
})
