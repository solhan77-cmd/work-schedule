// 웹 푸시: 내용 암호화(RFC 8291, aes128gcm)와 보내는 쪽 서명(RFC 8292, VAPID)
import crypto from 'node:crypto';

const b64 = (b) => Buffer.from(b).toString('base64url'), raw = (s) => Buffer.from(s, 'base64url');
const HOSTS = /^https:\/\/([a-z0-9-]+\.)*(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)\//;
export const okEndpoint = (u) => HOSTS.test(u) || Boolean(process.env.ALERT_TEST_PUSH && u.startsWith(process.env.ALERT_TEST_PUSH));

export function encrypt(text, sub, fixed = {}) {
  const ec = crypto.createECDH('prime256v1'); if (fixed.priv) ec.setPrivateKey(raw(fixed.priv)); else ec.generateKeys();
  const mine = ec.getPublicKey(), theirs = raw(sub.p), salt = fixed.salt ? raw(fixed.salt) : crypto.randomBytes(16);
  const hkdf = (ikm, s, info, n) => Buffer.from(crypto.hkdfSync('sha256', ikm, s, info, n));
  const ikm = hkdf(ec.computeSecret(theirs), raw(sub.a), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, mine]), 32);
  const key = hkdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), nonce = hkdf(ikm, salt, 'Content-Encoding: nonce\0', 12);
  const c = crypto.createCipheriv('aes-128-gcm', key, nonce), body = Buffer.concat([c.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const size = Buffer.alloc(4); size.writeUInt32BE(4096); return Buffer.concat([salt, size, Buffer.from([mine.length]), mine, body]);
}
export function vapid(endpoint, pub, priv, sub) {
  const p = raw(pub), key = crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: b64(p.subarray(1, 33)), y: b64(p.subarray(33)), d: priv } });
  const head = b64('{"typ":"JWT","alg":"ES256"}') + '.' + b64(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 6 * 3600, sub }));
  return `vapid t=${head}.${b64(crypto.sign('sha256', Buffer.from(head), { key, dsaEncoding: 'ieee-p1363' }))}, k=${pub}`;
}
/** 성공하면 'ok', 받는 쪽에서 없어졌으면 'gone', 그 밖에는 번호 */
export async function push(sub, pub, priv, note, from) {
  if (!okEndpoint(sub.e)) return 'bad';
  try {
    const r = await fetch(sub.e, { method: 'POST', signal: AbortSignal.timeout(20000), headers: { TTL: '10800', Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', Authorization: vapid(sub.e, pub, priv, from) }, body: encrypt(JSON.stringify(note), sub) });
    return r.ok ? 'ok' : r.status === 404 || r.status === 410 ? 'gone' : String(r.status);
  } catch { return '연결 실패'; }
}
