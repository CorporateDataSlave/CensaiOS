// Error tracking (server/observability/errorTracking.js): a crash or an error
// line reaches a Sentry-compatible service as one envelope, scrubbed, with
// stack frames relative to the app folder, and a flood of the same error is
// sent once.
import path from 'node:path';
import {
  parseDsn, stackFrames, eventFromError, eventFromLogRecord, createErrorTracker,
} from '../server/observability/errorTracking.js';

function recorder(ok = true) {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return { ok, status: ok ? 200 : 500 }; };
  return { calls, fetchImpl };
}

function envelopeEvent(call) {
  const lines = call.init.body.split('\n');
  expect(JSON.parse(lines[1])).toEqual({ type: 'event' });
  return JSON.parse(lines[2]);
}

describe('error tracking', () => {
  it('reads a DSN into the envelope address and its key', () => {
    expect(parseDsn('https://abc123@o1.ingest.example.io/42')).toEqual({
      key: 'abc123', projectId: '42', endpoint: 'https://o1.ingest.example.io/api/42/envelope/',
    });
    expect(parseDsn('https://k@errors.example.org/sub/7').endpoint).toBe('https://errors.example.org/sub/api/7/envelope/');
    expect(parseDsn('')).toBeNull();
    expect(parseDsn('not a dsn')).toBeNull();
    expect(parseDsn('https://errors.example.org/7')).toBeNull();
  });

  it('turns a Node stack into frames relative to the app folder, oldest first', () => {
    const root = path.resolve('.');
    const stack = [
      'Error: boom',
      `    at runTask (${root}/server/task-worker/execution.js:10:5)`,
      `    at async poll (${root}/node_modules/pg/lib/client.js:3:1)`,
      '    at /home/alma/elsewhere/thing.js:1:2',
    ].join('\n');
    const frames = stackFrames(stack);
    expect(frames[frames.length - 1]).toMatchObject({ function: 'runTask', filename: 'server/task-worker/execution.js', lineno: 10, in_app: true });
    expect(frames.find((f) => f.filename.startsWith('node_modules'))).toMatchObject({ in_app: false });
    // A path outside the app keeps no account name.
    expect(JSON.stringify(frames)).not.toContain('alma');
    expect(frames[0]).toMatchObject({ filename: '/home/[user]/elsewhere/thing.js', in_app: false });
  });

  it('scrubs keys and emails out of a crash before it leaves the box', () => {
    const err = new Error('call failed with sk-ant-abcdefghijklmnop1234 for someone@example.com');
    const event = eventFromError(err, { kind: 'uncaughtException', level: 'fatal' });
    const text = JSON.stringify(event);
    expect(text).not.toContain('sk-ant-abcdefghijklmnop1234');
    expect(text).not.toContain('someone@example.com');
    expect(event.level).toBe('fatal');
    expect(event.tags.kind).toBe('uncaughtException');
  });

  it('sends an error line with its fields, secrets taken out', () => {
    const event = eventFromLogRecord({ level: 'error', namespace: 'chat', message: 'model call failed', meta: { code: 'ETIMEDOUT', apiKey: 'sk-live-secret-value-123456', agentId: 'atlas' } });
    expect(event.message.formatted).toBe('model call failed');
    expect(event.extra).toEqual({ code: 'ETIMEDOUT', apiKey: '[redacted]', agentId: 'atlas' });
    expect(event.tags.namespace).toBe('chat');
  });

  it('posts one envelope with the Sentry auth header and the process role', async () => {
    const { calls, fetchImpl } = recorder();
    const tracker = createErrorTracker({ dsn: 'https://pubkey@errors.example.org/3', role: 'worker', environment: 'production', fetchImpl });
    expect(await tracker.captureError(new Error('boom'))).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://errors.example.org/api/3/envelope/');
    expect(calls[0].init.headers['X-Sentry-Auth']).toContain('sentry_key=pubkey');
    const event = envelopeEvent(calls[0]);
    expect(event).toMatchObject({ platform: 'node', environment: 'production', server_name: 'worker', tags: { role: 'worker' } });
    expect(event.exception.values[0]).toMatchObject({ type: 'Error', value: 'boom' });
    expect(tracker.stats()).toMatchObject({ sent: 1 });
  });

  it('sends the same error once a minute and at most 30 a minute in all', async () => {
    let t = 1_000_000;
    const { calls, fetchImpl } = recorder();
    const tracker = createErrorTracker({ dsn: 'https://k@errors.example.org/1', fetchImpl, now: () => t });
    for (let i = 0; i < 5; i += 1) await tracker.captureLogRecord({ level: 'error', namespace: 'x', message: 'same' });
    expect(calls).toHaveLength(1);
    for (let i = 0; i < 40; i += 1) await tracker.captureLogRecord({ level: 'error', namespace: 'x', message: `different ${i}` });
    expect(calls).toHaveLength(30);
    t += 61_000;
    await tracker.captureLogRecord({ level: 'error', namespace: 'x', message: 'same' });
    expect(calls).toHaveLength(31);
    expect(tracker.stats().dropped).toBe(4 + 11);
  });

  it('never throws when the service is down, and counts the failure', async () => {
    const tracker = createErrorTracker({ dsn: 'https://k@errors.example.org/1', fetchImpl: async () => { throw new Error('offline'); } });
    await expect(tracker.captureError(new Error('x'))).resolves.toBe(false);
    expect(tracker.stats().failed).toBe(1);
  });

  it('is off without a DSN', () => {
    expect(createErrorTracker({ dsn: '' })).toBeNull();
  });
});
