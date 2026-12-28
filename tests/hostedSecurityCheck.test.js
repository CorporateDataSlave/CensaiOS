// Launch blocker F, hosted security check: one test per hole found in the
// review of the terminal, Docker, files and CLI agents on a hosted server.
import express from 'express';
import request from 'supertest';
import rateLimiter, { disposeRateLimiter, resetRateLimiter } from '../server/middleware/rateLimiter.js';
import { getProxyTrustSetting } from '../server/security/httpBoundary.js';
import { getRuntimeMode, localFilesystemAllowed, RUNTIME_MODES } from '../server/middleware/runtimeMode.js';
import { assertSafeRuntimeMode } from '../server/boot/modeCheck.js';
import { terminalRuntimeAccess } from '../server/terminal/access.js';
import { systemStatusRouter, CONTAINERS_HOSTED, CONTAINERS_OWNER_ONLY } from '../server/routes/systemStatus.js';
import { assertHostToolAllowed, COMPUTER_TOOLS_OFF_MESSAGE } from '../server/tools/rbac/hostOwnerOnly.js';
import { kubernetesRouter } from '../server/routes/kubernetes.js';
import { vexRouter } from '../server/routes/vex/index.js';
import { windowSdkRouter } from '../server/routes/windowSdk.js';

const envSnapshot = { ...process.env };

afterEach(() => {
  process.env = { ...envSnapshot };
  resetRateLimiter();
});

afterAll(() => disposeRateLimiter());

// The public compose file is not in the open source copy, so its checks
// (holes 1 and 2) live in tests/developerLoginCompose.test.js, which stays private.
const adminDb = { query: async () => ({ rows: [{ role: 'admin' }] }) };

describe('1. sign-in behind Caddy counts each visitor on their own', () => {
  function signInApp(trust) {
    const app = express();
    app.set('trust proxy', trust);
    app.post('/api/auth/local', rateLimiter, (_req, res) => res.json({ ok: true }));
    return app;
  }

  async function bobAfterAliceUsesHerAllowance(app) {
    for (let i = 0; i < rateLimiter.MAX_REQUESTS; i += 1) {
      await request(app).post('/api/auth/local').set('X-Forwarded-For', '203.0.113.7');
    }
    const alice = await request(app).post('/api/auth/local').set('X-Forwarded-For', '203.0.113.7');
    const bob = await request(app).post('/api/auth/local').set('X-Forwarded-For', '198.51.100.9');
    return { alice: alice.status, bob: bob.status };
  }

  test('with the public setting, one visitor using up their tries does not lock out the next', async () => {
    const hops = getProxyTrustSetting({ CENSAI_TRUST_PROXY_HOPS: '1' });
    expect(await bobAfterAliceUsesHerAllowance(signInApp(hops))).toEqual({ alice: 429, bob: 200 });
  });

  test('without it (the old public setup) everyone behind Caddy shared one allowance', async () => {
    const off = getProxyTrustSetting({});
    expect(await bobAfterAliceUsesHerAllowance(signInApp(off))).toEqual({ alice: 429, bob: 429 });
  });
});

describe('2. the public server cannot run in desktop mode by mistake', () => {
  test('desktop mode on a public https address refuses to start', () => {
    expect(() => assertSafeRuntimeMode({ CENSAI_MODE: 'local_desktop', APP_ORIGIN: 'https://app.censai.dev' }))
      .toThrow(expect.objectContaining({ code: 'RUNTIME_MODE_DESKTOP_ON_PUBLIC_ADDRESS' }));
  });

  test('the usual setups still start', () => {
    expect(() => assertSafeRuntimeMode({ CENSAI_MODE: 'local_desktop', APP_ORIGIN: 'http://localhost:5173' })).not.toThrow();
    expect(() => assertSafeRuntimeMode({ CENSAI_MODE: 'local_desktop', APP_ORIGIN: 'http://localhost:3002' })).not.toThrow();
    expect(() => assertSafeRuntimeMode({ CENSAI_MODE: 'cloud_saas', APP_ORIGIN: 'https://app.censai.dev' })).not.toThrow();
    expect(() => assertSafeRuntimeMode({ HOMEBASE_MODE: 'private_server', APP_ORIGIN: 'http://flex:3002' })).not.toThrow();
    // The home server: desktop mode with its files switched off.
    expect(() => assertSafeRuntimeMode({
      CENSAI_MODE: 'local_desktop', CENSAI_LOCAL_FILES: 'off', APP_ORIGIN: 'https://box.example.ts.net',
    })).not.toThrow();
    // Desktop mode over https on a home network is not a public address.
    expect(() => assertSafeRuntimeMode({ CENSAI_MODE: 'local_desktop', APP_ORIGIN: 'https://192.168.1.20:3002' })).not.toThrow();
    expect(() => assertSafeRuntimeMode({ CENSAI_MODE: 'local_desktop', APP_ORIGIN: 'https://nas.home.arpa' })).not.toThrow();
    expect(() => assertSafeRuntimeMode({
      CENSAI_MODE: 'local_desktop', CENSAI_DESKTOP_ON_PUBLIC_ADDRESS: '1', APP_ORIGIN: 'https://pc.example.ts.net',
    })).not.toThrow();
  });
});

describe('3. an unknown mode name locks down instead of opening the computer', () => {
  test('a typo refuses to start', () => {
    expect(() => assertSafeRuntimeMode({ CENSAI_MODE: 'cloud' }))
      .toThrow(expect.objectContaining({ code: 'RUNTIME_MODE_UNKNOWN' }));
  });

  test('if it runs anyway, files and the terminal stay off', () => {
    const env = { CENSAI_MODE: 'cloud' };
    expect(getRuntimeMode(env)).toBe(RUNTIME_MODES.CLOUD_SAAS);
    process.env.CENSAI_MODE = 'cloud';
    expect(localFilesystemAllowed()).toBe(false);
    expect(terminalRuntimeAccess({ env }).allowed).toBe(false);
  });

  test('case and spaces around a real name are fine', () => {
    expect(getRuntimeMode({ CENSAI_MODE: ' Cloud_SaaS ' })).toBe(RUNTIME_MODES.CLOUD_SAAS);
    expect(getRuntimeMode({ CENSAI_MODE: 'PRIVATE_SERVER' })).toBe(RUNTIME_MODES.PRIVATE_SERVER);
    expect(() => assertSafeRuntimeMode({ CENSAI_MODE: 'Local_Desktop' })).not.toThrow();
  });
});

describe('4. System status keeps Docker containers to the owner', () => {
  const app = () => express().use('/api/system', systemStatusRouter);

  test('someone who is not the owner gets no container list', async () => {
    process.env.CENSAI_MODE = 'local_desktop';
    const res = await request(app()).get('/api/system/status');
    expect(res.status).toBe(200);
    expect(res.body.containers).toEqual(CONTAINERS_OWNER_ONLY);
  });

  test('the hosted version shows no containers at all', async () => {
    process.env.CENSAI_MODE = 'cloud_saas';
    const res = await request(app()).get('/api/system/status');
    expect(res.body.containers).toEqual(CONTAINERS_HOSTED);
  });
});

describe('5. agent tools that use the computer are off where its files are off', () => {
  test('on the hosted version even the owner\'s agent cannot read a file', async () => {
    await expect(assertHostToolAllowed(adminDb, {
      name: 'local_read_file', args: { file_path: '/workspace/CensaiHub/.env' }, context: { userId: 1 }, mode: RUNTIME_MODES.CLOUD_SAAS,
    })).rejects.toMatchObject({ code: 'COMPUTER_TOOLS_OFF', message: COMPUTER_TOOLS_OFF_MESSAGE });
  });

  test('on a shared box with files switched off, commands are refused too', async () => {
    process.env.CENSAI_LOCAL_FILES = 'off';
    await expect(assertHostToolAllowed(adminDb, {
      name: 'sandbox_exec', args: {}, context: { userId: 1 }, mode: RUNTIME_MODES.LOCAL_DESKTOP,
    })).rejects.toMatchObject({ code: 'COMPUTER_TOOLS_OFF' });
  });

  test('network tools with the owner\'s keys still work for the owner on the hosted version', async () => {
    await expect(assertHostToolAllowed(adminDb, {
      name: 'github_open_pull_request', args: {}, context: { userId: 1 }, mode: RUNTIME_MODES.CLOUD_SAAS,
    })).resolves.toMatchObject({ enforced: true });
  });

  test('the desktop app is unchanged', async () => {
    await expect(assertHostToolAllowed(adminDb, {
      name: 'local_read_file', args: {}, context: { userId: 1 }, mode: RUNTIME_MODES.LOCAL_DESKTOP,
    })).resolves.toMatchObject({ enforced: true });
  });
});

describe('6. Kubernetes status is the owner\'s alone', () => {
  test('a signed-out request is refused before the cluster is read', async () => {
    process.env.CENSAI_MODE = 'local_desktop';
    const res = await request(express().use('/api', kubernetesRouter)).get('/api/kubernetes/status');
    expect(res.status).toBe(401);
  });
});

describe('7. Vex runs and the Window SDK are off on the hosted version', () => {
  const asOwner = (router, mount) => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.session = { userId: 1 }; next(); });
    app.use(mount, router);
    return app;
  };

  test('a Vex run is refused', async () => {
    process.env.CENSAI_MODE = 'cloud_saas';
    const res = await request(asOwner(vexRouter, '/api/vex')).post('/api/vex/run').send({ task: 'demo' });
    expect(res.status).toBe(403);
  });

  test('making a new window is refused', async () => {
    process.env.CENSAI_MODE = 'cloud_saas';
    const res = await request(asOwner(windowSdkRouter, '/api')).post('/api/window-sdk/new').send({});
    expect(res.status).toBe(403);
  });
});

describe('5b. work the desktop app runs for itself', () => {
  test('is refused too when this box switched its files off', async () => {
    process.env.CENSAI_LOCAL_FILES = 'off';
    await expect(assertHostToolAllowed(adminDb, {
      name: 'local_write_file', args: {}, context: {}, mode: RUNTIME_MODES.LOCAL_DESKTOP,
    })).rejects.toMatchObject({ code: 'COMPUTER_TOOLS_OFF' });
  });
});
