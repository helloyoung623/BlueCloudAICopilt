import { createHmac, timingSafeEqual } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { parseEnvFile } from './env.mjs'

const COOKIE = 'bc-google'
const TTL = 600

export function googleConfig() {
  const env = parseEnvFile()
  return {
    url: process.env.SUPABASE_URL || env.SUPABASE_URL,
    key: process.env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_PUBLISHABLE_KEY,
    site: process.env.AUTH_SITE_URL || env.AUTH_SITE_URL,
  }
}

// 每次请求独立创建客户端。只把 PKCE 校验所需的临时状态放入签名的
// HttpOnly cookie，Supabase / Google 会话令牌不发到浏览器。
export async function googleLogin({ config, secret, req, res, code, now, request = fetch }) {
  const { url, key, site } = config
  if (!url || !key || !site) throw new Error('Missing Google configuration')
  const origin = new URL(site).origin
  if (req.headers.origin !== origin) throw new Error('Invalid login origin')
  const cookie = (value, age) => res.setHeader('Set-Cookie',
    COOKIE + '=' + value + '; HttpOnly; SameSite=Lax; Path=/api/model; Max-Age=' + age +
    (origin.startsWith('https:') ? '; Secure' : ''))
  const sign = value => createHmac('sha256', secret).update('google-pkce:' + value).digest('base64url')
  const storage = Object.create(null)
  if (code !== undefined) {
    const raw = req.headers.cookie?.split(/;\s*/).find(item => item.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1)
    cookie('', 0)
    const [value, signature] = (raw || '').split('.')
    const expected = Buffer.from(sign(value))
    const actual = Buffer.from(signature || '')
    if (!code || typeof code !== 'string' || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      throw new Error('Invalid login challenge')
    }
    const state = JSON.parse(Buffer.from(value, 'base64url').toString())
    if (!(state.expires > now) || state.origin !== origin) throw new Error('Expired login challenge')
    Object.assign(storage, state.storage)
  }
  const client = createClient(url, key, {
    global: { fetch: (input, init) => request(input, { ...init, signal: AbortSignal.timeout(12000) }) },
    auth: {
      flowType: 'pkce', detectSessionInUrl: false, autoRefreshToken: false,
      storage: {
        getItem: k => storage[k] ?? null,
        setItem: (k, v) => { storage[k] = v },
        removeItem: k => { delete storage[k] },
      },
    },
  })
  if (code === undefined) {
    const settings = await request(new URL('/auth/v1/settings', url), {
      headers: { apikey: key }, signal: AbortSignal.timeout(8000),
    })
    if (!settings.ok || !(await settings.json()).external?.google) throw new Error('Google unavailable')
    const { data, error } = await client.auth.signInWithOAuth({
      provider: 'google', options: { redirectTo: origin + '/login.html', skipBrowserRedirect: true },
    })
    if (error || !data.url) throw new Error('Cannot start Google login')
    const value = Buffer.from(JSON.stringify({ storage, origin, expires: now + TTL * 1000 })).toString('base64url')
    cookie(value + '.' + sign(value), TTL)
    return { redirect: data.url }
  }
  const { data, error } = await client.auth.exchangeCodeForSession(code)
  const user = data.user
  if (error || !data.session || !user?.id || user.app_metadata?.provider !== 'google' ||
      !user.identities?.some(identity => identity.provider === 'google')) throw new Error('Google sign-in failed')
  return { account: { id: user.id, displayName: user.user_metadata?.full_name || user.email || 'Google' } }
}
