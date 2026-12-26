/* 패스키(Face ID) 로그인. 비밀번호는 없고, 기기에 저장된 패스키로만 들어온다. */
(function () {
  'use strict';
  if (window.Auth) return; // 스크립트가 두 번 실행돼도 한 번만 준비한다
  const client = window.GagyebuClient;

  const b64uToBuf = (s) => {
    const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  };
  const bufToB64u = (buf) => {
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };

  class AuthError extends Error {
    constructor(code, message) { super(message); this.code = code; this.userMessage = message; }
  }

  async function call(action, body) {
    try {
      return await client.call('passkey', { action, ...(body || {}) });
    } catch (e) {
      throw new AuthError(e.code || 'error', e.userMessage || '요청을 처리하지 못했어요.');
    }
  }

  function supported() {
    return !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create);
  }

  function explain(e) {
    if (e instanceof AuthError) return e;
    if (e && e.name === 'NotAllowedError') return new AuthError('cancelled', '취소됐어요. 다시 시도해 주세요.');
    if (e && e.name === 'InvalidStateError') return new AuthError('exists', '이 기기에는 이미 패스키가 등록돼 있어요. 로그인해 보세요.');
    if (e && e.name === 'SecurityError') return new AuthError('origin', '이 주소에서는 패스키를 쓸 수 없어요.');
    return new AuthError('error', (e && e.message) || '알 수 없는 오류가 났어요.');
  }

  function creationOptions(o) {
    return {
      ...o,
      challenge: b64uToBuf(o.challenge),
      user: { ...o.user, id: b64uToBuf(o.user.id) },
      excludeCredentials: (o.excludeCredentials || []).map((c) => ({ ...c, id: b64uToBuf(c.id) })),
    };
  }
  function requestOptions(o) {
    return {
      ...o,
      challenge: b64uToBuf(o.challenge),
      allowCredentials: (o.allowCredentials || []).map((c) => ({ ...c, id: b64uToBuf(c.id) })),
    };
  }
  function registrationJSON(cred) {
    const r = cred.response;
    return {
      id: cred.id,
      rawId: bufToB64u(cred.rawId),
      type: cred.type,
      authenticatorAttachment: cred.authenticatorAttachment || undefined,
      clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
      response: {
        clientDataJSON: bufToB64u(r.clientDataJSON),
        attestationObject: bufToB64u(r.attestationObject),
        transports: r.getTransports ? r.getTransports() : undefined,
      },
    };
  }
  function authenticationJSON(cred) {
    const r = cred.response;
    return {
      id: cred.id,
      rawId: bufToB64u(cred.rawId),
      type: cred.type,
      authenticatorAttachment: cred.authenticatorAttachment || undefined,
      clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
      response: {
        clientDataJSON: bufToB64u(r.clientDataJSON),
        authenticatorData: bufToB64u(r.authenticatorData),
        signature: bufToB64u(r.signature),
        userHandle: r.userHandle ? bufToB64u(r.userHandle) : undefined,
      },
    };
  }

  async function startSession(result) {
    client.auth.start(result.token, result.user_id);
    try { localStorage.setItem('gagyebu.registered', '1'); } catch (e) { /* 무시 */ }
    return result.member_name;
  }

  /** 등록 코드로 이 기기에 패스키를 만들고 바로 로그인한다 */
  async function register(code, deviceName) {
    try {
      const start = await call('register-options', { code });
      const cred = await navigator.credentials.create({ publicKey: creationOptions(start.options) });
      if (!cred) throw new AuthError('cancelled', '취소됐어요. 다시 시도해 주세요.');
      const done = await call('register-verify', {
        challenge_id: start.challenge_id,
        credential: registrationJSON(cred),
        device_name: deviceName,
      });
      return await startSession(done);
    } catch (e) { throw explain(e); }
  }

  /**
   * 이 기기에 저장된 패스키로 로그인한다 (Face ID 확인).
   * 확인 창이 떠 있는 동안 또 부르면 새로 묻지 않고 같은 확인을 기다린다 (Face ID가 두 번 뜨지 않게).
   * via: 누가 시작했는지 ('auto' = 앱을 열 때, 'button' = 버튼)
   */
  let pendingLogin = null;
  function login(via) {
    if (pendingLogin) return pendingLogin;
    pendingLogin = doLogin(via === 'auto' ? 'auto' : 'button').finally(() => { pendingLogin = null; });
    return pendingLogin;
  }
  async function doLogin(via) {
    try {
      const start = await call('login-options', { via });
      const cred = await navigator.credentials.get({ publicKey: requestOptions(start.options) });
      if (!cred) throw new AuthError('cancelled', '취소됐어요. 다시 시도해 주세요.');
      const done = await call('login-verify', {
        challenge_id: start.challenge_id,
        credential: authenticationJSON(cred),
      });
      return await startSession(done);
    } catch (e) { throw explain(e); }
  }

  async function createInvite(memberId) {
    return call('create-invite', { member_id: memberId });
  }
  async function deletePasskey(id) {
    return call('delete-passkey', { passkey_id: id });
  }
  async function createShortcutToken() {
    return call('create-shortcut-token', {});
  }
  async function deleteShortcutToken() {
    return call('delete-shortcut-token', {});
  }
  /** 단축어가 기록을 보낼 주소 */
  function recordUrl() {
    return `${window.location.origin}/api/record`;
  }
  async function logout() {
    await client.auth.signOut();
  }
  /** 처음 설정이 필요한지, 폰을 잃어버린 사람이 다시 등록할 수 있는 상태인지 */
  const serverState = () => call('state');
  /** 처음 설정: 설치 암호와 쓰는 사람 이름을 보내고 첫 사람의 등록 코드를 받는다 */
  const setup = (code, names) => call('setup', { code, names });
  const recover = (code, name) => call('recover', { code, name });
  const addMember = (name) => call('add-member', { name });
  function everRegistered() {
    try { return localStorage.getItem('gagyebu.registered') === '1'; } catch (e) { return false; }
  }

  window.Auth = { client, serverState, setup, recover, addMember, supported, register, login, logout, createInvite, deletePasskey, createShortcutToken, deleteShortcutToken, recordUrl, everRegistered, AuthError };
})();
