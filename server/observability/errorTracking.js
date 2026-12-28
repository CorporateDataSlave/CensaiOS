// Error tracking: sends the server's crashes and error lines to a
// Sentry-compatible service (Sentry, GlitchTip, Bugsink...) so a failure on a
// hosted box is seen without anyone reading the box's log file.
//
// Off unless ERROR_TRACKING_DSN (or SENTRY_DSN) is set. No SDK: one small
// envelope POST per event. Everything sent goes through the same scrubbing as
// the local log file (keys, tokens, emails and home folder names come out),
// and stack frames name files relative to the app folder, never a full path.

import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { scrubText, scrubStack } from '../selfFix/scrubText.js';
import { redact } from '../logger.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MAX_PER_MINUTE = 30;
const REPEAT_WINDOW_MS = 60_000;

/** A DSN like https://<key>@<host>/<project> as the address to post to and its key. */
export function parseDsn(dsn) {
  try {
    const url = new URL(String(dsn || '').trim());
    const projectId = url.pathname.replace(/^\/+|\/+$/g, '').split('/').pop();
    if (!url.username || !projectId || !/^https?:$/.test(url.protocol)) return null;
    const prefix = url.pathname.replace(/\/+$/, '').split('/').slice(0, -1).join('/');
    return {
      key: decodeURIComponent(url.username),
      projectId,
      endpoint: `${url.protocol}//${url.host}${prefix}/api/${projectId}/envelope/`,
    };
  } catch { /* quiet: a bad DSN means tracking stays off, said once at start */
    return null;
  }
}

function relativeFile(file) {
  const plain = String(file || '').replace(/^file:\/\//, '');
  if (!plain) return '';
  let rel = path.isAbsolute(plain) ? path.relative(APP_ROOT, plain) : plain;
  // Outside the app folder: keep the full path, which scrubText strips of the account name.
  if (rel.startsWith('..')) rel = plain;
  return scrubText(rel.replace(/\\/g, '/'), 300);
}

/** Node stack lines as Sentry frames, oldest call first, paths relative to the app. */
export function stackFrames(stack) {
  const frames = [];
  for (const line of String(stack || '').split('\n').slice(1)) {
    const m = line.match(/^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/);
    if (!m) continue;
    const filename = relativeFile(m[2]);
    frames.push({
      function: m[1] ? scrubText(m[1], 200) : '<anonymous>',
      filename,
      lineno: Number(m[3]),
      colno: Number(m[4]),
      in_app: !filename.startsWith('node_modules') && !filename.startsWith('node:') && !filename.startsWith('/') && !/^[A-Za-z]:/.test(filename),
    });
  }
  return frames.reverse().slice(-40);
}

/** The event for one thrown error (a crash, a rejected promise). */
export function eventFromError(err, { kind = 'error', level = 'error', tags = {} } = {}) {
  const error = err instanceof Error ? err : new Error(String(err));
  const frames = stackFrames(error.stack);
  return {
    level,
    tags: { kind, ...tags },
    exception: {
      values: [{
        type: scrubText(error.name || 'Error', 100),
        value: scrubText(error.message, 1000),
        ...(frames.length ? { stacktrace: { frames } } : {}),
      }],
    },
    ...(frames.length ? {} : { extra: { stack: scrubStack(error.stack) } }),
  };
}

/** The event for one error line written with createLogger (message + code, never the error's text). */
export function eventFromLogRecord(record) {
  const meta = record.meta && typeof record.meta === 'object' ? redact(record.meta) : undefined;
  let extra;
  if (meta) {
    try { extra = JSON.parse(scrubText(JSON.stringify(meta), 4000)); } catch { extra = { meta: '[unreadable]' }; }
  }
  return {
    level: record.level === 'fatal' ? 'fatal' : 'error',
    logger: scrubText(record.namespace || 'app', 100),
    message: { formatted: scrubText(record.message, 1000) },
    tags: { kind: 'log', namespace: scrubText(record.namespace || 'app', 100) },
    fingerprint: [scrubText(record.namespace || 'app', 100), scrubText(String(record.message || '').slice(0, 200), 300)],
    ...(extra ? { extra } : {}),
  };
}

function fingerprintOf(event) {
  return JSON.stringify(event.fingerprint || [event.exception?.values?.[0]?.type, event.exception?.values?.[0]?.value]);
}

/**
 * A tracker bound to one DSN. send() never throws; repeats of the same error
 * within a minute and anything past MAX_PER_MINUTE are dropped and counted.
 */
export function createErrorTracker({
  dsn,
  role = 'web',
  environment = process.env.NODE_ENV || 'development',
  release = process.env.CENSAI_RELEASE || process.env.npm_package_version || undefined,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
} = {}) {
  const target = parseDsn(dsn);
  if (!target) return null;
  const recent = new Map();
  let windowStart = now();
  let sentThisWindow = 0;
  const stats = { sent: 0, dropped: 0, failed: 0 };
  const pending = new Set();

  function allow(event) {
    const t = now();
    if (t - windowStart >= 60_000) { windowStart = t; sentThisWindow = 0; }
    for (const [key, at] of recent) if (t - at > REPEAT_WINDOW_MS) recent.delete(key);
    const key = fingerprintOf(event);
    if (recent.has(key) || sentThisWindow >= MAX_PER_MINUTE) return false;
    recent.set(key, t);
    sentThisWindow += 1;
    return true;
  }

  function send(event) {
    if (!allow(event)) { stats.dropped += 1; return Promise.resolve(false); }
    const eventId = crypto.randomUUID().replace(/-/g, '');
    const full = {
      event_id: eventId,
      timestamp: now() / 1000,
      platform: 'node',
      environment,
      ...(release ? { release: String(release) } : {}),
      server_name: role,
      contexts: { runtime: { name: 'node', version: process.version }, os: { name: os.type() } },
      ...event,
      tags: { role, ...(event.tags || {}) },
    };
    const body = [
      JSON.stringify({ event_id: eventId, sent_at: new Date(now()).toISOString() }),
      JSON.stringify({ type: 'event' }),
      JSON.stringify(full),
    ].join('\n');
    const auth = `Sentry sentry_version=7, sentry_client=censai-errors/1.0, sentry_key=${target.key}`;
    const p = Promise.resolve()
      .then(() => fetchImpl(target.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-sentry-envelope', 'X-Sentry-Auth': auth },
        body,
        signal: AbortSignal.timeout(5000),
      }))
      .then((res) => { if (res?.ok) { stats.sent += 1; return true; } stats.failed += 1; return false; })
      .catch(() => { stats.failed += 1; return false; }) // counted: the status shows failures
      .finally(() => pending.delete(p));
    pending.add(p);
    return p;
  }

  return {
    endpointHost: new URL(target.endpoint).host,
    captureError: (err, opts) => send(eventFromError(err, opts)),
    captureLogRecord: (record) => send(eventFromLogRecord(record)),
    /** Wait (at most `ms`) for events still on their way, before the process exits. */
    flush: (ms = 2000) => Promise.race([Promise.allSettled([...pending]), new Promise((r) => setTimeout(r, ms).unref?.())]),
    stats: () => ({ ...stats }),
  };
}
