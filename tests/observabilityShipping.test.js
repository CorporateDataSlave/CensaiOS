// Off-box logs and uptime pings (server/observability/): lines go out in
// batches as scrubbed JSON lines, wait and retry when the service is down,
// never pile up past the cap; pings stop while the process is unhealthy.
import { createLogShipper, shippedLine } from '../server/observability/logShipping.js';
import { createUptimePinger } from '../server/observability/uptimePing.js';
import { startObservability, getObservabilityStatus, resetObservabilityForTests } from '../server/observability/index.js';
import { createLogger } from '../server/logger.js';

function recorder(okFor = () => true) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const ok = okFor(calls.length);
    return { ok, status: ok ? 200 : 503 };
  };
  return { calls, fetchImpl };
}

const sentLines = (call) => call.init.body.trim().split('\n').map((l) => JSON.parse(l));

describe('log shipping', () => {
  it('writes one scrubbed JSON object per line, with role and host label', () => {
    const line = JSON.parse(shippedLine(
      { time: '2026-11-30T00:00:00.000Z', level: 'warn', namespace: 'chat', message: 'key sk-ant-abcdefghijklmnop1234 refused', meta: { password: 'hunter2', code: 'E401' } },
      { role: 'web', host: 'app-1' },
    ));
    expect(line).toMatchObject({ level: 'warn', namespace: 'chat', role: 'web', host: 'app-1', meta: { password: '[redacted]', code: 'E401' } });
    expect(line.message).not.toContain('sk-ant-abcdefghijklmnop1234');
  });

  it('sends queued lines as NDJSON with the bearer token, below the chosen level only', async () => {
    const { calls, fetchImpl } = recorder();
    const shipper = createLogShipper({ url: 'https://logs.example.org/ingest', token: 'tok', level: 'info', role: 'worker', fetchImpl });
    shipper.add({ level: 'info', namespace: 'a', message: 'one' });
    shipper.add({ level: 'debug', namespace: 'a', message: 'too chatty' });
    shipper.add({ level: 'error', namespace: 'a', message: 'two' });
    await shipper.flush();
    expect(calls).toHaveLength(1);
    expect(calls[0].init.headers).toMatchObject({ 'Content-Type': 'application/x-ndjson', Authorization: 'Bearer tok' });
    expect(sentLines(calls[0]).map((l) => l.message)).toEqual(['one', 'two']);
    expect(shipper.stats()).toMatchObject({ shipped: 2, queued: 0 });
  });

  it('keeps a failed batch and sends it on the next try', async () => {
    const { calls, fetchImpl } = recorder((n) => n > 1);
    const shipper = createLogShipper({ url: 'https://logs.example.org/ingest', fetchImpl });
    shipper.add({ level: 'info', namespace: 'a', message: 'kept' });
    await shipper.flush();
    expect(shipper.stats()).toMatchObject({ failedBatches: 1, queued: 1, shipped: 0 });
    await shipper.flush();
    expect(sentLines(calls[1]).map((l) => l.message)).toEqual(['kept']);
    expect(shipper.stats()).toMatchObject({ shipped: 1, queued: 0 });
  });

  it('drops the oldest lines past 5,000 while the service is down, and counts them', async () => {
    const shipper = createLogShipper({ url: 'https://logs.example.org/ingest', fetchImpl: async () => ({ ok: false, status: 503 }) });
    for (let i = 0; i < 5100; i += 1) shipper.add({ level: 'info', namespace: 'a', message: `n${i}` });
    await shipper.flush();
    const stats = shipper.stats();
    expect(stats.queued).toBeLessThanOrEqual(5000);
    expect(stats.dropped).toBeGreaterThanOrEqual(100);
  });

  it('is off without an http(s) address', () => {
    expect(createLogShipper({ url: '' })).toBeNull();
    expect(createLogShipper({ url: 'file:///tmp/x' })).toBeNull();
  });
});

describe('uptime pings', () => {
  it('pings while healthy and goes quiet while not', async () => {
    const { calls, fetchImpl } = recorder();
    let healthy = true;
    const pinger = createUptimePinger({ url: 'https://hc.example.org/abc', isHealthy: async () => healthy, fetchImpl });
    expect(await pinger.tick()).toBe(true);
    healthy = false;
    expect(await pinger.tick()).toBe(false);
    expect(calls).toHaveLength(1);
    expect(pinger.stats()).toMatchObject({ pings: 1, skipped: 1 });
  });

  it('is off without an address', () => {
    expect(createUptimePinger({ url: undefined })).toBeNull();
  });
});

describe('startObservability', () => {
  afterEach(() => resetObservabilityForTests());

  it('is all off when nothing is set', () => {
    startObservability({ role: 'web', env: {} });
    expect(getObservabilityStatus()).toEqual({
      role: 'web', errorTracking: { on: false }, logShipping: { on: false }, uptimePing: { on: false },
    });
  });

  it('sends logger error lines to error tracking and every line to the log service', async () => {
    const { calls, fetchImpl } = recorder();
    const obs = startObservability({
      role: 'worker',
      env: { ERROR_TRACKING_DSN: 'https://k@errors.example.org/9', LOG_SHIP_URL: 'https://logs.example.org/in' },
      fetchImpl,
    });
    const log = createLogger('obs-test');
    log.info('all good');
    log.error('it broke', { code: 'EBROKE' });
    await obs.flush(500);
    const tracked = calls.filter((c) => c.url.includes('/envelope/'));
    const shipped = calls.filter((c) => c.url === 'https://logs.example.org/in').flatMap(sentLines);
    expect(tracked).toHaveLength(1);
    expect(shipped.map((l) => l.message)).toEqual(expect.arrayContaining(['all good', 'it broke']));
    expect(shipped.every((l) => l.role === 'worker')).toBe(true);
    expect(getObservabilityStatus().errorTracking).toMatchObject({ on: true, host: 'errors.example.org' });
  });

  it('sends a crash and waits for it before the process exits', async () => {
    const { calls, fetchImpl } = recorder();
    const obs = startObservability({ role: 'web', env: { SENTRY_DSN: 'https://k@errors.example.org/9' }, fetchImpl });
    await obs.captureFatal('uncaughtException', new Error('fatal thing'), 1000);
    const event = JSON.parse(calls[0].init.body.split('\n')[2]);
    expect(event).toMatchObject({ level: 'fatal', tags: { kind: 'uncaughtException', role: 'web' } });
  });
});
