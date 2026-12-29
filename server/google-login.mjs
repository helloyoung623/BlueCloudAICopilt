import { createHmac, timingSafeEqual } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { parseEnvFile } from './env.mjs'

const COOKIE = 'bc-google'
const TTL = 600
const DESKTOP_TTL = 300
const DESKTOP_ORIGIN = 'bluecloud://app'

// 仅匹配桌面主进程生成的原始回跳地址，不接受 URL 归一化后的别名或额外参数。
function desktopCallback(headers) {
  const target = headers['x-bluecloud-desktop-callback']
  // Supabase Auth 单独放行回环 IP，端口与随机路径必须在这里校验。
  const match = typeof target === 'string' &&
    /^http:\/\/127\.0\.0\.1:([1-9]\d{4})\/bluecloud\/google\/([A-Za-z0-9_-]{43})$/.exec(target)
  // 只接受 Mac 动态端口和 32 字节随机数的规范无填充 base64url 编码。
  if (!match || Number(match[1]) < 49152 || Number(match[1]) > 65535 ||
      Buffer.from(match[2], 'base64url').toString('base64url') !== match[2]) {
    throw new Error('Invalid desktop callback')
  }
  return target
}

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
  const desktop = req.headers.origin === DESKTOP_ORIGIN
  if (!desktop && req.headers.origin !== origin) throw new Error('Invalid login origin')
  const redirectTo = desktop ? desktopCallback(req.headers) : origin + '/login.html'
  const ttl = desktop ? DESKTOP_TTL : TTL
  const cookie = (value, age) => res.setHeader('Set-Cookie',
    COOKIE + '=' + value + '; HttpOnly; SameSite=Lax; Path=/api/model; Max-Age=' + age +
    (desktop || origin.startsWith('https:') ? '; Secure' : ''))
  // Web 沿用原签名。桌面签名额外绑定端口和本次随机路径，两个入口不能互换 cookie。
  const context = desktop ? 'google-desktop-pkce:' + redirectTo + ':' : 'google-pkce:'
  const sign = value => createHmac('sha256', secret).update(context + value).digest('base64url')
  const storage = Object.create(null)
  if (code !== undefined) {
    const raw = req.headers.cookie?.split(/;\s*/).find(item => item.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1)
    cookie('', 0)
    if (desktop && (!/^[\w-]+\.[\w-]+$/.test(raw ?? '') ||
        typeof code !== 'string' || !/^[A-Za-z0-9._~-]{1,1024}$/.test(code))) {
      throw new Error('Invalid desktop login challenge')
    }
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
      provider: 'google', options: { redirectTo, skipBrowserRedirect: true },
    })
    if (error || !data.url) throw new Error('Cannot start Google login')
    const value = Buffer.from(JSON.stringify({ storage, origin, expires: now + ttl * 1000 })).toString('base64url')
    cookie(value + '.' + sign(value), ttl)
    return { redirect: data.url }
  }
  const { data, error } = await client.auth.exchangeCodeForSession(code)
  const user = data.user
  if (error || !data.session || !user?.id || user.app_metadata?.provider !== 'google' ||
      !user.identities?.some(identity => identity.provider === 'google')) throw new Error('Google sign-in failed')
  return { account: { id: user.id, displayName: user.user_metadata?.full_name || user.email || 'Google' } }
}
