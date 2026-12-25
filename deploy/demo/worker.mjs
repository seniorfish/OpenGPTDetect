import { DurableObject } from 'cloudflare:workers'

const json = (data, status = 200) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } })
const fail = (status) => json({ detail: 'Request unavailable' }, status)

// One object serializes reservations. Hold a full timeout until the actual duration is known.
export class Quota extends DurableObject {
  async run(ip, session, text) {
    const storage = this.ctx.storage
    const start = Date.now()
    const day = Math.floor(start / 86400000)
    const digest = async (value) => {
      const bytes = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(day + value + this.env.GATEWAY_KEY),
      )
      return Array.from(new Uint8Array(bytes)).join('.')
    }
    const [ipKey, sessionKey] = await Promise.all([
      digest('ip:' + ip),
      digest('session:' + session),
    ])
    const reservedSeconds = 90
    const allowed = await storage.transaction(async (tx) => {
      const total = (await tx.get('total')) ?? { day, seconds: 0 }
      if (total.day !== day) {
        total.day = day
        total.seconds = 0
      }
      const ipUse = (await tx.get(ipKey)) ?? { count: 0, recent: [] }
      const sessionUse = (await tx.get(sessionKey)) ?? { count: 0, recent: [] }
      ipUse.recent = ipUse.recent.filter((time) => start - time < 60000)
      sessionUse.recent = sessionUse.recent.filter((time) => start - time < 60000)
      // LIMITS="off" lifts per-IP and per-session quotas; the daily GPU budget always applies.
      const perClient = this.env.LIMITS !== 'off'
      if (
        (perClient &&
          (ipUse.count >= 80 ||
            ipUse.recent.length >= 10 ||
            sessionUse.count >= 20 ||
            sessionUse.recent.length >= 3)) ||
        total.seconds + reservedSeconds > 3000
      )
        return false
      if (perClient) {
        ipUse.count++
        ipUse.recent.push(start)
        sessionUse.count++
        sessionUse.recent.push(start)
        await tx.put(ipKey, ipUse)
        await tx.put(sessionKey, sessionUse)
      }
      total.seconds += reservedSeconds
      await tx.put('total', total)
      return true
    })
    if (!allowed) return fail(429)
    if (!(await storage.getAlarm())) await storage.setAlarm((day + 1) * 86400000)
    let response
    try {
      response = await fetch(this.env.MODAL_ENDPOINT, {
        method: 'POST',
        // Never forward credentials to a redirect target. Reject 3xx below.
        redirect: 'manual',
        signal: AbortSignal.timeout(110000),
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + this.env.GATEWAY_KEY,
        },
        body: JSON.stringify({ text }),
      })
    } catch (error) {
      const name = error instanceof Error ? error.name : 'UnknownError'
      console.error('Modal request failed before receiving a response', name)
      response = null
    } finally {
      const elapsed = Math.ceil((Date.now() - start) / 1000)
      const charge = Math.min(reservedSeconds, elapsed + 10)
      await storage.transaction(async (tx) => {
        const total = await tx.get('total')
        if (total?.day === day) {
          total.seconds = Math.max(0, total.seconds - reservedSeconds + charge)
          await tx.put('total', total)
        }
      })
    }
    if (!response) return fail(503)
    if (!response.ok) {
      console.error('Modal gateway returned HTTP', response.status)
      return fail(response.status === 400 ? 400 : 503)
    }
    return json(await response.json())
  }
  async alarm() {
    await this.ctx.storage.deleteAll()
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/api/health' && request.method === 'GET') {
      return json({
        status: 'ok',
        model: env.LIVE === 'true' ? 'Qwen3.5-9B-Base · Cloud' : 'Samples',
        n_ctx: 2048,
        max_char_count: 2000,
        n_vocab: 248320,
        nll_backend: 'numpy',
      })
    }
    if (url.pathname !== '/api/ppl' || request.method !== 'POST') return fail(404)
    if (env.LIVE !== 'true') return fail(503)
    if (request.headers.get('Origin') !== url.origin) return fail(403)
    if (!request.headers.get('Content-Type')?.startsWith('application/json')) return fail(413)
    const length = Number(request.headers.get('Content-Length') ?? 0)
    if (length > 20000) return fail(413)
    const raw = await request.text()
    if (new TextEncoder().encode(raw).byteLength > 20000) return fail(413)
    const { text, token, session } =
      (() => {
        try {
          return JSON.parse(raw)
        } catch {
          return null
        }
      })() ?? {}
    if (typeof text !== 'string' || !text.trim() || [...text].length > 2000) return fail(400)
    if (typeof token !== 'string' || !token || token.length > 2048) return fail(403)
    if (typeof session !== 'string' || !/^[0-9a-f-]{36}$/i.test(session)) return fail(400)
    const ip = request.headers.get('CF-Connecting-IP')
    if (!ip) return fail(403)
    try {
      const verification = await fetch(
        'https://challenges.cloudflare.com/turnstile/v0/siteverify',
        {
          method: 'POST',
          body: new URLSearchParams({
            secret: env.TURNSTILE_SECRET,
            response: token,
            remoteip: ip,
          }),
        },
      )
      const check = await verification.json()
      console.log('Turnstile verification', {
        success: Boolean(check.success),
        hostnameMatches: check.hostname === url.hostname,
        actionMatches: check.action === 'analyze',
      })
      if (!check.success || check.hostname !== url.hostname || check.action !== 'analyze')
        return fail(403)
      const result = await env.QUOTA.getByName('public').run(ip, session, text)
      console.log('PPL request completed with HTTP', result.status)
      return result
    } catch (error) {
      console.error('PPL request failed', error instanceof Error ? error.name : 'UnknownError')
      return fail(503)
    }
  },
}
