import { createApi, createFetchTransport, PplResponseSchema } from '@opengptdetect/core'
import samples from './demo-samples.json'

export const demo = import.meta.env.MODE === 'demo'
export const examples = demo ? samples : []

const SESSION_KEY = 'opengptdetect.demo-session.v1'
function getSessionId(): string {
  let id = localStorage.getItem(SESSION_KEY)
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
    id = crypto.randomUUID()
    localStorage.setItem(SESSION_KEY, id)
  }
  return id
}

interface Challenge {
  render: (el: HTMLElement, options: Record<string, unknown>) => string
  remove: (id: string) => void
}

function verify(): Promise<string> {
  return new Promise((resolve, reject) => {
    const el = document.getElementById('challenge')
    if (!el) return reject(new Error('Missing challenge container'))
    let id: string | undefined
    let done = false
    const api = () => (window as Window & { turnstile?: Challenge }).turnstile
    const finish = (token?: string) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (id) api()?.remove(id)
      if (token) resolve(token)
      else reject(new Error('Verification failed'))
    }
    const timer = setTimeout(() => finish(), 60000)
    const render = () => {
      if (done) return
      id = api()?.render(el, {
        sitekey: import.meta.env.VITE_TURNSTILE_SITE_KEY,
        action: 'analyze',
        appearance: 'interaction-only',
        callback: finish,
        'error-callback': () => finish(),
        'expired-callback': () => finish(),
      })
    }
    if (api()) return render()
    const script = document.createElement('script')
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    script.onload = render
    script.onerror = () => finish()
    document.head.append(script)
  })
}

export function demoApi() {
  const transport = createFetchTransport()
  const api = createApi(
    async (req) => {
      if (req.method === 'GET') return transport(req)
      const token = await verify()
      return transport({ ...req, body: { ...Object(req.body), token, session: getSessionId() } })
    },
    () => '/api',
  )
  return {
    health: api.health,
    async ppl(text: string) {
      const sample = examples.find((s) => s.text === text)
      return sample ? PplResponseSchema.parse(sample.result) : api.ppl(text)
    },
  }
}
