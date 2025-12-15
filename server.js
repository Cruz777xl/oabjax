const http = require('http')
const fs = require('fs')
const path = require('path')
const https = require('https')
try {
  if (typeof fetch === 'undefined') {
    const { fetch: f } = require('undici')
    if (f) global.fetch = f
  }
} catch {}

const PORT = process.env.PORT || 3000
const ROOT = process.cwd()
const state = {
  users: {},
  sessions: {},
  webhooks: {},
  logs: [],
  rate: {}
}

function mime(file) {
  const ext = path.extname(file).toLowerCase()
  if (ext === '.html') return 'text/html; charset=utf-8'
  if (ext === '.css') return 'text/css; charset=utf-8'
  if (ext === '.js') return 'application/javascript; charset=utf-8'
  if (ext === '.json') return 'application/json; charset=utf-8'
  if (ext === '.svg') return 'image/svg+xml'
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  return 'text/plain; charset=utf-8'
}

function send(res, code, body, type) {
  res.statusCode = code
  if (type) res.setHeader('Content-Type', type)
  res.end(body)
}

function sendJson(res, code, obj) {
  send(res, code, JSON.stringify(obj), 'application/json')
}

function parseCookies(req) {
  const header = req.headers.cookie || ''
  const out = {}
  header.split(';').forEach(p => {
    const idx = p.indexOf('=')
    if (idx > -1) out[p.slice(0, idx).trim()] = p.slice(idx + 1).trim()
  })
  return out
}

function setCookie(res, name, value, maxAgeSeconds) {
  const parts = [`${name}=${value}`, 'Path=/', 'HttpOnly']
  if (process.env.SECURE_COOKIES === 'true') {
    parts.push('SameSite=None', 'Secure')
  } else {
    parts.push('SameSite=Lax')
  }
  if (maxAgeSeconds) parts.push(`Max-Age=${maxAgeSeconds}`)
  res.setHeader('Set-Cookie', parts.join('; '))
}

function readBody(req) {
  return new Promise(resolve => {
    let s = ''
    req.on('data', c => s += c)
    req.on('end', () => {
      try { resolve(JSON.parse(s || '{}')) } catch { resolve({}) }
    })
  })
}

function ensureUser(id, props) {
  const u = state.users[id]
  if (u) {
    Object.assign(u, props || {})
    return u
  }
  const nu = Object.assign({ discord_id: id, username: 'Usuário Dev', avatar: '', status: 'pending', permissions: [], is_admin: false, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }, props || {})
  state.users[id] = nu
  return nu
}

function isAdmin(user) {
  const admins = (process.env.ADMIN_DISCORD_IDS || '').split(',').map(s => s.trim()).filter(Boolean)
  return !!(user && (user.is_admin || admins.includes(user.discord_id)))
}

function rateKey(userId, key) {
  return `${userId}:${key}`
}

function checkRate(userId, key) {
  const k = rateKey(userId, key)
  const now = Date.now()
  const windowMs = 60 * 1000
  const limit = 5
  const r = state.rate[k] || { count: 0, reset: now + windowMs }
  if (now > r.reset) { r.count = 0, r.reset = now + windowMs }
  if (r.count >= limit) return false
  r.count++
  state.rate[k] = r
  return true
}

const KEYS = ['INTIMACAO','DIVORCIO','FAMILIA','BAIXA_FAMILIA','CERTIDAO_NASCIMENTO','TROCA_DE_NOME']

function route(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`)
  const origin = req.headers.origin || '*'
  if (origin && origin !== '*') {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Credentials', 'true')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
    if (req.method === 'OPTIONS') return send(res, 204, '')
  }
  const p = url.pathname
  if (p === '/api/auth/discord/start' && req.method === 'GET') {
    if (process.env.DISCORD_CLIENT_ID && process.env.DISCORD_REDIRECT_URI) {
      const authUrl = `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(process.env.DISCORD_CLIENT_ID)}&response_type=code&scope=${encodeURIComponent('identify')}&redirect_uri=${encodeURIComponent(process.env.DISCORD_REDIRECT_URI)}`
      if (url.searchParams.get('dry') === '1') {
        return sendJson(res, 200, { client_id: process.env.DISCORD_CLIENT_ID, redirect_uri: process.env.DISCORD_REDIRECT_URI, auth_url: authUrl })
      }
      res.statusCode = 302
      res.setHeader('Location', authUrl)
      return res.end('')
    } else {
      res.statusCode = 302
      res.setHeader('Location', '/api/auth/discord/callback?code=dev')
      return res.end('')
    }
  }
  if (p === '/api/auth/discord/callback' && req.method === 'GET') {
    const code = url.searchParams.get('code')
    if (code && process.env.DISCORD_CLIENT_ID && process.env.DISCORD_CLIENT_SECRET && process.env.DISCORD_REDIRECT_URI) {
      const body = new URLSearchParams({
        client_id: process.env.DISCORD_CLIENT_ID,
        client_secret: process.env.DISCORD_CLIENT_SECRET,
        grant_type: 'authorization_code',
        code,
        redirect_uri: process.env.DISCORD_REDIRECT_URI
      }).toString()
      const tokenReq = https.request('https://discord.com/api/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) }
      }, tokenRes => {
        let data = ''
        tokenRes.on('data', c => data += c)
        tokenRes.on('end', () => {
          let token
          try { token = JSON.parse(data) } catch { token = null }
          if (!token || !token.access_token) {
            return sendJson(res, 400, { error: 'token_exchange_failed' })
          }
          const uReq = https.request('https://discord.com/api/users/@me', {
            method: 'GET',
            headers: { 'Authorization': `Bearer ${token.access_token}` }
          }, uRes => {
            let uData = ''
            uRes.on('data', c => uData += c)
          uRes.on('end', () => {
            let meObj
            try { meObj = JSON.parse(uData) } catch { meObj = null }
            if (!meObj || !meObj.id) return sendJson(res, 400, { error: 'user_fetch_failed' })
            const discord_id = meObj.id
            const username = `${meObj.username}${meObj.discriminator && meObj.discriminator !== '0' ? '#' + meObj.discriminator : ''}`
            const me = ensureUser(discord_id, { username, status: state.users[discord_id]?.status || 'pending' })
            const admins = (process.env.ADMIN_DISCORD_IDS || '').split(',').map(s => s.trim()).filter(Boolean)
            if (admins.includes(discord_id)) {
              me.is_admin = true
            }
              const sid = `sid_${discord_id}_${Date.now()}`
              state.sessions[sid] = { discord_id: me.discord_id, expires_at: Date.now() + 7 * 24 * 60 * 60 * 1000 }
              setCookie(res, 'sid', sid, 7 * 24 * 60 * 60)
              res.statusCode = 302
              res.setHeader('Location', admins.includes(discord_id) ? '/admin.html' : '/status.html')
              return res.end('')
            })
          })
          uReq.on('error', () => sendJson(res, 502, { error: 'user_request_failed' }))
          uReq.end()
        })
      })
      tokenReq.on('error', () => sendJson(res, 502, { error: 'token_request_failed' }))
      tokenReq.write(body)
      tokenReq.end()
      return
    } else {
      const me = ensureUser('1234567890', { username: 'Usuário Dev', status: 'pending' })
      const sid = 'devsid'
      state.sessions[sid] = { discord_id: me.discord_id, expires_at: Date.now() + 7 * 24 * 60 * 60 * 1000 }
      setCookie(res, 'sid', sid, 7 * 24 * 60 * 60)
      res.statusCode = 302
      res.setHeader('Location', '/status.html')
      return res.end('')
    }
  }
  if (p === '/api/config' && req.method === 'GET') {
    const publicAccess = process.env.PUBLIC_ACCESS === 'true'
    return sendJson(res, 200, { public_access: publicAccess })
  }
  if (p === '/api/auth/dev-admin' && req.method === 'GET') {
    const admin = ensureUser('1000', { username: 'Admin Dev', status: 'approved', is_admin: true })
    const sid = 'adminsid'
    state.sessions[sid] = { discord_id: admin.discord_id, expires_at: Date.now() + 7 * 24 * 60 * 60 * 1000 }
    setCookie(res, 'sid', sid, 7 * 24 * 60 * 60)
    res.statusCode = 302
    res.setHeader('Location', '/admin.html')
    return res.end('')
  }
  if (p === '/api/auth/session' && req.method === 'GET') {
    const cookies = parseCookies(req)
    const sid = cookies.sid
    if (!sid) return sendJson(res, 200, { authenticated: false })
    const s = state.sessions[sid]
    if (!s || s.expires_at < Date.now()) return sendJson(res, 200, { authenticated: false })
    const u = state.users[s.discord_id]
    if (!u) return sendJson(res, 200, { authenticated: false })
    const admins = (process.env.ADMIN_DISCORD_IDS || '').split(',').map(x => x.trim()).filter(Boolean)
    if (admins.includes(u.discord_id)) u.is_admin = true
    return sendJson(res, 200, { authenticated: true, user: u })
  }
  if (p === '/api/auth/logout' && req.method === 'POST') {
    const cookies = parseCookies(req)
    const sid = cookies.sid
    if (sid) delete state.sessions[sid]
    setCookie(res, 'sid', '', 0)
    return sendJson(res, 200, { ok: true })
  }
  if (p === '/api/admin/users' && req.method === 'GET') {
    const cookies = parseCookies(req)
    const sid = cookies.sid
    const s = state.sessions[sid]
    const u = s && state.users[s.discord_id]
    if (!isAdmin(u)) return sendJson(res, 401, { error: 'unauthorized' })
    return sendJson(res, 200, Object.values(state.users))
  }
  if (p === '/api/admin/approve' && req.method === 'POST') {
    const cookies = parseCookies(req)
    const sid = cookies.sid
    const s = state.sessions[sid]
    const u = s && state.users[s.discord_id]
    if (!isAdmin(u)) return sendJson(res, 401, { error: 'unauthorized' })
    return readBody(req).then(body => {
      const target = state.users[body.discord_id]
      if (!target) return sendJson(res, 404, { error: 'not_found' })
      if (!['pending','approved','denied'].includes(body.status)) return sendJson(res, 400, { error: 'invalid_status' })
      target.status = body.status
      target.updated_at = new Date().toISOString()
      sendJson(res, 200, { ok: true })
    })
  }
  if (p === '/api/admin/permissions' && req.method === 'POST') {
    const cookies = parseCookies(req)
    const sid = cookies.sid
    const s = state.sessions[sid]
    const u = s && state.users[s.discord_id]
    if (!isAdmin(u)) return sendJson(res, 401, { error: 'unauthorized' })
    return readBody(req).then(body => {
      const target = state.users[body.discord_id]
      if (!target) return sendJson(res, 404, { error: 'not_found' })
      const arr = Array.isArray(body.permissions) ? body.permissions : []
      if (arr.some(k => !KEYS.includes(k))) return sendJson(res, 400, { error: 'invalid_permissions' })
      target.permissions = arr
      target.updated_at = new Date().toISOString()
      sendJson(res, 200, { ok: true })
    })
  }
  if (p === '/api/admin/webhooks' && req.method === 'GET') {
    const cookies = parseCookies(req)
    const sid = cookies.sid
    const s = state.sessions[sid]
    const u = s && state.users[s.discord_id]
    if (!isAdmin(u)) return sendJson(res, 401, { error: 'unauthorized' })
    const map = {}
    KEYS.forEach(k => { map[k] = state.webhooks[k] || '' })
    return sendJson(res, 200, map)
  }
  if (p === '/api/admin/webhooks' && req.method === 'POST') {
    const cookies = parseCookies(req)
    const sid = cookies.sid
    const s = state.sessions[sid]
    const u = s && state.users[s.discord_id]
    if (!isAdmin(u)) return sendJson(res, 401, { error: 'unauthorized' })
    return readBody(req).then(body => {
      KEYS.forEach(k => {
        if (typeof body[k] === 'string') state.webhooks[k] = body[k]
      })
      sendJson(res, 200, { ok: true })
    })
  }
  if (p === '/api/admin/logs' && req.method === 'GET') {
    const cookies = parseCookies(req)
    const sid = cookies.sid
    const s = state.sessions[sid]
    const u = s && state.users[s.discord_id]
    if (!isAdmin(u)) return sendJson(res, 401, { error: 'unauthorized' })
    const limit = Math.max(1, Math.min(200, parseInt((new URL(req.url, `http://${req.headers.host}`)).searchParams.get('limit') || '50', 10)))
    return sendJson(res, 200, state.logs.slice(-limit).reverse())
  }
  if (p === '/api/admin/dev-promote' && req.method === 'GET') {
    const cookies = parseCookies(req)
    const sid = cookies.sid
    const s = state.sessions[sid]
    const u = s && state.users[s.discord_id]
    if (!u) return sendJson(res, 401, { error: 'unauthorized' })
    u.is_admin = true
    u.updated_at = new Date().toISOString()
    return sendJson(res, 200, { ok: true, user: u })
  }
  if (p === '/api/webhooks/send' && req.method === 'POST') {
    const cookies = parseCookies(req)
    const sid = cookies.sid
    const s = state.sessions[sid]
    const u = s && state.users[s.discord_id]
    const publicAccess = process.env.PUBLIC_ACCESS === 'true'
    if (!u && !publicAccess) return sendJson(res, 401, { error: 'unauthorized' })
    return readBody(req).then(body => {
      const key = body.button_key
      if (!KEYS.includes(key)) return sendJson(res, 400, { error: 'invalid_button' })
      const allowed = new Set((u && u.permissions) || [])
      if (!u || (!allowed.has(key) && !isAdmin(u))) return sendJson(res, 403, { error: 'forbidden' })
      if (!checkRate(u.discord_id, key)) return sendJson(res, 429, { error: 'rate_limited' })
      const ts = new Date().toISOString()
      const entry = { timestamp: ts, type: key, discord_id: u.discord_id, username: u.username, success: true }
      state.logs.push(entry)
      sendJson(res, 200, { ok: true })
    })
  }
  if (p === '/api/webhooks/intimacao' && req.method === 'POST') {
    const cookies = parseCookies(req)
    const sid = cookies.sid
    const s = state.sessions[sid]
    const u = s && state.users[s.discord_id]
    const publicAccess = process.env.PUBLIC_ACCESS === 'true'
    if (!u && !publicAccess) return sendJson(res, 401, { error: 'unauthorized' })
    const admin = u ? isAdmin(u) : false
    if (u && !admin && u.status !== 'approved') return sendJson(res, 401, { error: 'unauthorized' })
    const allowed = new Set((u && u.permissions) || [])
    if (u && !admin && !allowed.has('INTIMACAO')) return sendJson(res, 403, { error: 'forbidden' })
    return readBody(req).then(body => {
      const nome = (body.nome || '').trim()
      const passaporte = (body.passaporte || '').trim()
      let discordIdInput = (body.discord_id_input || '').trim()
      discordIdInput = discordIdInput.replace(/[^0-9]/g, '')
      if (!nome || !passaporte || !discordIdInput) return sendJson(res, 400, { error: 'missing_fields' })
      const urlWebhook = process.env.INTIMACAO_WEBHOOK_URL || state.webhooks.INTIMACAO
      if (!urlWebhook) return sendJson(res, 400, { error: 'webhook_not_configured' })
      const color = 805486
      const payload = JSON.stringify({
        username: 'OAB REVOADARJ S6',
        content: `<@${discordIdInput}>`,
        allowed_mentions: { parse: ['users'], users: [discordIdInput] },
        embeds: [{
          title: '⚖️ OAB REVOADARJ S6 • Intimação',
          description: '📄 Registro de Intimação',
          color,
          fields: [
            { name: '👤 Nome', value: nome, inline: true },
            { name: '🛂 Passaporte', value: passaporte, inline: true },
            { name: '🔗 ID Discord', value: discordIdInput, inline: true },
            { name: '✍️ Solicitante', value: `${u ? u.username : 'Público'} (${u ? u.discord_id : '-'})`, inline: false }
          ],
          footer: { text: 'OAB REVOADARJ S6' },
          timestamp: new Date().toISOString()
        }]
      })
      const reqUrl = new URL(urlWebhook)
      const opts = {
        hostname: reqUrl.hostname,
        path: reqUrl.pathname + reqUrl.search,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
      }
      const hreq = https.request(opts, hres => {
        let d = ''
        hres.on('data', c => d += c)
        hres.on('end', () => {
          const ok = hres.statusCode === 204 || (hres.statusCode >= 200 && hres.statusCode < 300)
          if (!ok) return sendJson(res, 502, { error: 'discord_error', status: hres.statusCode })
          const entry = { timestamp: new Date().toISOString(), type: 'INTIMACAO', discord_id: u ? u.discord_id : 'public', username: u ? u.username : 'Público', success: true }
          state.logs.push(entry)
          sendJson(res, 200, { ok: true })
        })
      })
      hreq.on('error', () => sendJson(res, 502, { error: 'discord_error' }))
      hreq.write(payload)
      hreq.end()
    })
  }
  const filePath = path.join(ROOT, p === '/' ? 'index.html' : p.slice(1))
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    res.setHeader('Content-Type', mime(filePath))
    return fs.createReadStream(filePath).pipe(res)
  }
  send(res, 404, 'Not Found', 'text/plain')
}

function bootstrap() {
  ensureUser('1000', { username: 'Admin Dev', status: 'approved', is_admin: true })
  const server = http.createServer(route)
  server.listen(PORT, () => {
    console.log(`Server running: http://localhost:${PORT}/`)
  })
}

bootstrap()
