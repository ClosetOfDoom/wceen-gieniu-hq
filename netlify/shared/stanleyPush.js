// stanleyPush.js — web push "Brief gotowy" at 09:00, no environment variables.
//
// VAPID: an EC P-256 key pair generated on first use and kept in Blobs (push/vapid, store "stanley"); the public key goes to
// the browser (stanley-push GET), the private key never leaves the store. Subscriptions: push/sub/<sha256(endpoint)>.
// The push carries NO payload (so no payload encryption is needed): the service worker (public/push-sw.js) shows the fixed
// notification "Brief gotowy" and opens HOME on click. A subscription that the push service reports gone (404 / 410) is deleted.
// The VAPID "sub" claim is the site URL, not an e-mail address.

// Since 2026-12-02 a push MAY carry a payload (send-verify alarms: { title, body, tag, url }), encrypted per RFC 8291
// (aes128gcm) with the subscription's p256dh / auth keys; the brief push stays payload-less.
import { createHash, generateKeyPairSync, createPrivateKey, sign, createECDH, createHmac, createCipheriv, randomBytes } from 'node:crypto'
import { DEFAULT_APP_ORIGIN } from './auth.js'

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromB64url = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64')

export function generateVapid() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pub = publicKey.export({ format: 'jwk' })
  const priv = privateKey.export({ format: 'jwk' })
  return { publicKey: b64url(Buffer.concat([Buffer.from([4]), fromB64url(pub.x), fromB64url(pub.y)])), privateJwk: priv, createdAt: new Date().toISOString() }
}

/** The stored key pair, generated (once, race-safe) when missing. */
export async function getVapid(kv) {
  const cur = await kv.getJSON('push/vapid')
  if (cur?.publicKey && cur?.privateJwk) return cur
  await kv.setJSONIfNew('push/vapid', generateVapid())
  return kv.getJSON('push/vapid')
}

/** ES256 JWT for one push service origin, valid 12 h. */
export function vapidJwt(audience, privateJwk, now = new Date(), subject = DEFAULT_APP_ORIGIN) {
  const header = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))
  const payload = b64url(JSON.stringify({ aud: audience, exp: Math.floor(now.getTime() / 1000) + 12 * 3600, sub: subject }))
  const key = createPrivateKey({ key: privateJwk, format: 'jwk' })
  const sig = sign('sha256', Buffer.from(`${header}.${payload}`), { key, dsaEncoding: 'ieee-p1363' })
  return `${header}.${payload}.${b64url(sig)}`
}

const subKey = (endpoint) => `push/sub/${createHash('sha256').update(String(endpoint)).digest('hex').slice(0, 32)}`

/** Saves a PushSubscription JSON ({ endpoint, keys: { p256dh, auth } }); only https endpoints. */
export async function saveSubscription(kv, sub, now = new Date()) {
  const endpoint = String(sub?.endpoint ?? '')
  let url
  try { url = new URL(endpoint) } catch { throw new Error('subskrypcja bez poprawnego endpoint') }
  if (url.protocol !== 'https:') throw new Error('endpoint musi być https')
  if (!sub?.keys?.p256dh || !sub?.keys?.auth) throw new Error('subskrypcja bez kluczy p256dh / auth')
  const key = subKey(endpoint)
  await kv.setJSON(key, { endpoint, keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) }, createdAt: now.toISOString() })
  return key
}

export async function listSubscriptions(kv) {
  const keys = await kv.list('push/sub/')
  return (await Promise.all(keys.map(async (k) => ({ key: k, sub: await kv.getJSON(k) })))).filter((x) => x.sub)
}

const hkdf = (salt, ikm, info, len) => {
  const prk = createHmac('sha256', salt).update(ikm).digest()
  return createHmac('sha256', prk).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, len)
}

/** RFC 8291 / RFC 8188 (aes128gcm, one record) body for one subscription. */
export function encryptPayload(sub, plaintext, { salt = randomBytes(16), ecdh = null } = {}) {
  const uaPublic = fromB64url(sub.keys.p256dh)
  const authSecret = fromB64url(sub.keys.auth)
  const as = ecdh ?? createECDH('prime256v1')
  if (!ecdh) as.generateKeys()
  const asPublic = as.getPublicKey()
  const ikm = hkdf(authSecret, as.computeSecret(uaPublic), Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32)
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16)
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12)
  const cipher = createCipheriv('aes-128-gcm', cek, nonce)
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(plaintext, 'utf8'), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()])
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096)
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body])
}

/** One push (payload-less unless `payload` is given). Returns the HTTP status of the push service. */
export async function sendPush(sub, vapid, { fetchImpl = fetch, now = new Date(), ttl = 6 * 3600, payload = null, urgency = 'normal' } = {}) {
  const audience = new URL(sub.endpoint).origin
  const headers = { Authorization: `vapid t=${vapidJwt(audience, vapid.privateJwk, now)}, k=${vapid.publicKey}`, TTL: String(ttl), Urgency: urgency }
  let body = null
  if (payload != null) {
    body = encryptPayload(sub, typeof payload === 'string' ? payload : JSON.stringify(payload))
    Object.assign(headers, { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', 'Content-Length': String(body.length) })
  } else headers['Content-Length'] = '0'
  const res = await fetchImpl(sub.endpoint, { method: 'POST', headers, ...(body ? { body } : {}), signal: AbortSignal.timeout(10000) })
  return res.status
}

/** A push with text to every subscription (send-verify alarms). → { subscriptions, sent, removed, failed } */
export async function notifyAlert(kv, { title, body, tag = 'stanley-alert', url = '/' }, opts = {}) {
  const subs = await listSubscriptions(kv)
  if (!subs.length) return { subscriptions: 0, sent: 0, removed: 0, failed: 0 }
  const vapid = await getVapid(kv)
  let sent = 0, removed = 0, failed = 0
  for (const { key, sub } of subs) {
    try {
      const status = await sendPush(sub, vapid, { ...opts, payload: { title: String(title).slice(0, 120), body: String(body).slice(0, 400), tag, url }, urgency: 'high' })
      if (status >= 200 && status < 300) sent++
      else if (status === 404 || status === 410) { await kv.delete(key); removed++ }
      else failed++
    } catch {
      failed++
    }
  }
  return { subscriptions: subs.length, sent, removed, failed }
}

/** "Brief gotowy" to every subscription: { subscriptions, sent, removed, failed }. */
export async function notifyBriefReady(kv, _brief, opts = {}) {
  const subs = await listSubscriptions(kv)
  if (!subs.length) return { subscriptions: 0, sent: 0, removed: 0, failed: 0 }
  const vapid = await getVapid(kv)
  let sent = 0, removed = 0, failed = 0
  for (const { key, sub } of subs) {
    try {
      const status = await sendPush(sub, vapid, opts)
      if (status >= 200 && status < 300) sent++
      else if (status === 404 || status === 410) { await kv.delete(key); removed++ }
      else failed++
    } catch {
      failed++
    }
  }
  return { subscriptions: subs.length, sent, removed, failed }
}
