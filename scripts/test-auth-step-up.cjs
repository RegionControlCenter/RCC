// Real AuthService against in-memory auth responses; no account, code or key
// from the signed-in browser is read and no external authentication is sent.
const ts = require('../node_modules/typescript');
const vm = require('node:vm');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const source = ts.transpileModule(fs.readFileSync('src/app/core/auth.service.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true } }).outputText;
const helper = ts.transpileModule(fs.readFileSync('src/app/core/session-sync.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const hm = { exports: {} }; vm.runInNewContext(helper, { exports: hm.exports, atob });
const token = (sub, aal) => `fixture.${Buffer.from(JSON.stringify({ sub, aal, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.not-a-valid-signature`;
const session = (sub = 'fixture-admin', aal = 'aal1') => ({ access_token: token(sub, aal), refresh_token: 'fixture-only' });
const deferred = () => { let resolve; const promise = new Promise(r => resolve = r); return { promise, resolve }; };
async function harness(override = async () => undefined) {
  const calls = [], storage = new Map(), exports = {};
  vm.runInNewContext(source, {
    exports,
    require: name => name === '@angular/core' ? { Injectable: () => c => c, signal: value => Object.assign(() => value, { set: next => value = next }) } : name === './session-sync' ? hm.exports : { normalizeTotpQrCode: value => value },
    BroadcastChannel: class { postMessage() {} },
    window: { addEventListener() {}, sessionStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) }, clearTimeout() {}, setTimeout() { return 1; } },
    document: { addEventListener() {} },
    fetch: async (path, init) => {
      calls.push({ path, init });
      let body = await override(path, init);
      if (body === undefined) {
        if (path === '/auth/v1/user') body = { factors: [{ id: 'unverified', factor_type: 'totp', status: 'unverified' }, { id: 'verified-app', factor_type: 'totp', status: 'verified' }] };
        else if (path.endsWith('/challenge')) body = { id: 'fixture-challenge' };
        else if (path.endsWith('/verify')) body = session('fixture-admin', 'aal2');
        else body = { groups: ['console.admin'] };
      }
      return { ok: true, json: async () => body };
    },
    atob, Date, JSON, Number, String, Array, Map, Promise, AbortSignal, URLSearchParams,
  });
  const auth = new exports.AuthService(); await auth.activateSession(session());
  return { auth, calls, storage };
}
let passed = 0;
const pass = name => { passed++; console.log('PASS:', name); };
(async () => {
  {
    const { auth, calls } = await harness(); const before = calls.length;
    await assert.rejects(auth.stepUpWithTotp('12345'));
    assert.equal(calls.length, before);
    await auth.stepUpWithTotp('012345');
    const challenge = calls.find(c => c.path.endsWith('/challenge')), verify = calls.find(c => c.path.endsWith('/verify'));
    assert.equal(challenge.path, '/auth/v1/factors/verified-app/challenge');
    assert.equal(verify.path, '/auth/v1/factors/verified-app/verify');
    assert.equal(verify.init.headers.authorization, `Bearer ${token('fixture-admin', 'aal1')}`);
    assert.deepEqual(JSON.parse(verify.init.body), { challenge_id: 'fixture-challenge', code: '012345' });
    assert.equal(auth.assurance(), 'aal2'); assert.equal(auth.subject(), 'fixture-admin');
    pass('six-digit validation, verified factor, captured identity and genuine auth response activate step-up');
  }
  {
    const { auth, calls } = await harness(async path => path === '/auth/v1/user' ? { factors: [{ id: 'phone', factor_type: 'phone', status: 'verified' }, { id: 'app', factor_type: 'totp', status: 'unverified' }] } : undefined);
    await assert.rejects(auth.stepUpWithTotp('654321'));
    assert.equal(calls.filter(c => c.path.endsWith('/challenge')).length, 0); assert.equal(auth.assurance(), 'aal1');
    pass('missing verified authenticator is not bypassed or auto-enrolled');
  }
  {
    for (const response of [session('fixture-admin', 'aal1'), session('another-user', 'aal2')]) {
      const { auth } = await harness(async path => path.endsWith('/verify') ? response : undefined); const before = auth.token();
      await assert.rejects(auth.stepUpWithTotp('654321')); assert.equal(auth.token(), before); assert.equal(auth.assurance(), 'aal1');
    }
    pass('unverified assurance and another user response cannot activate the session');
  }
  {
    const started = deferred(), gate = deferred();
    const { auth } = await harness(async path => { if (path.endsWith('/verify')) { started.resolve(); await gate.promise; return session('fixture-admin', 'aal2'); } });
    const request = auth.stepUpWithTotp('654321'); await started.promise;
    auth.clearSession(); auth.loginRequired.set(true); gate.resolve();
    await assert.rejects(request); assert.equal(auth.token(), ''); assert.equal(auth.loginRequired(), true);
    pass('logout during verification cannot be undone by a late response');
  }
  {
    const started = deferred(), gate = deferred();
    const { auth, calls } = await harness(async path => { if (path === '/auth/v1/user') { started.resolve(); await gate.promise; return { factors: [{ id: 'old-user-app', factor_type: 'totp', status: 'verified' }] }; } });
    const request = auth.stepUpWithTotp('654321'); await started.promise;
    await auth.activateSession(session('another-user', 'aal1')); gate.resolve();
    await assert.rejects(request); assert.equal(auth.subject(), 'another-user'); assert.equal(calls.filter(c => c.path.endsWith('/challenge')).length, 0);
    pass('account switch during factor lookup cannot verify the previous user');
  }
  {
    const started = deferred(), gate = deferred(); let waitForAuthorization = false;
    const { auth } = await harness(async path => { if (path === '/api/identity/session' && waitForAuthorization) { started.resolve(); await gate.promise; return { groups: ['console.admin'] }; } });
    waitForAuthorization = true; const request = auth.stepUpWithTotp('654321'); await started.promise;
    auth.clearSession(); auth.loginRequired.set(true); gate.resolve();
    await assert.rejects(request); assert.equal(auth.token(), ''); assert.equal(auth.loginRequired(), true);
    pass('logout during authorization refresh cannot report authentication success');
  }
  console.log('Auth step-up cases passed:', passed);
})().catch(error => { console.error(error); process.exitCode = 1; });
