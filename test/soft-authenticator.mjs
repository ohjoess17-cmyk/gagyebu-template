// 테스트용 소프트웨어 인증기: 실제 기기의 Face ID 패스키가 하는 일을 흉내 낸다.
import crypto from 'node:crypto';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (s) => Buffer.from(s, 'base64url');

function cborHead(major, n) {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  return Buffer.from([(major << 5) | 25, n >> 8, n & 0xff]);
}
const cborInt = (n) => (n >= 0 ? cborHead(0, n) : cborHead(1, -1 - n));
const cborBytes = (b) => Buffer.concat([cborHead(2, b.length), b]);
const cborText = (s) => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([cborHead(3, b.length), b]); };
const cborMap = (pairs) => Buffer.concat([cborHead(5, pairs.length), ...pairs.flat()]);

export class SoftAuthenticator {
  constructor() { this.creds = new Map(); }

  create(options, origin) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' });
    const credId = crypto.randomBytes(16);
    const rpIdHash = crypto.createHash('sha256').update(options.rp.id).digest();
    const cose = cborMap([
      [cborInt(1), cborInt(2)], [cborInt(3), cborInt(-7)], [cborInt(-1), cborInt(1)],
      [cborInt(-2), cborBytes(fromB64u(jwk.x))], [cborInt(-3), cborBytes(fromB64u(jwk.y))],
    ]);
    const len = Buffer.alloc(2); len.writeUInt16BE(credId.length);
    const authData = Buffer.concat([rpIdHash, Buffer.from([0x5d]), Buffer.alloc(4), Buffer.alloc(16), len, credId, cose]);
    const attestationObject = cborMap([
      [cborText('fmt'), cborText('none')],
      [cborText('attStmt'), cborMap([])],
      [cborText('authData'), cborBytes(authData)],
    ]);
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin, crossOrigin: false }));
    this.creds.set(b64u(credId), { privateKey, userHandle: options.user.id, rpId: options.rp.id });
    return {
      id: b64u(credId), rawId: b64u(credId), type: 'public-key', authenticatorAttachment: 'platform',
      response: { clientDataJSON: b64u(clientDataJSON), attestationObject: b64u(attestationObject), transports: ['internal', 'hybrid'] },
      clientExtensionResults: {},
    };
  }

  get(options, origin, credentialId) {
    const id = credentialId ?? [...this.creds.keys()].find((k) => this.creds.get(k).rpId === options.rpId);
    const cred = this.creds.get(id);
    if (!cred) throw new Error('no credential');
    const rpIdHash = crypto.createHash('sha256').update(options.rpId).digest();
    const authData = Buffer.concat([rpIdHash, Buffer.from([0x1d]), Buffer.alloc(4)]);
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin, crossOrigin: false }));
    const signature = crypto.sign('sha256', Buffer.concat([authData, crypto.createHash('sha256').update(clientDataJSON).digest()]), cred.privateKey);
    return {
      id, rawId: id, type: 'public-key', authenticatorAttachment: 'platform',
      response: { clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(authData), signature: b64u(signature), userHandle: cred.userHandle },
      clientExtensionResults: {},
    };
  }
}
