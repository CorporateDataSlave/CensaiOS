// server/routes/githubAgentWebhook.js
//
// GitHub's webhook for coding jobs agents hand to the @grok / @claude
// workflows (server/github/agentTasks.js). Mounted before the sign-in guard
// with a raw body so the X-Hub-Signature-256 can be checked, like Stripe's
// (server/routes/lessonsBilling.js). Off (503) until
// GITHUB_AGENT_WEBHOOK_SECRET is set. Never calls GitHub back.
//
// Point the repository's webhook here with these events: Pull requests,
// Pull request reviews, Issue comments, Check runs, Check suites, Statuses.
// The answer tells GitHub the truth: 204 for a delivery this does not follow,
// 200 once it is applied and the agent was told, and 5xx when applying it or
// telling the agent failed, so the failure shows in GitHub's delivery list.
// GitHub does not send a failed delivery again by itself. What is still owed
// goes out with the next delivery about the same job, and sending a delivery
// again by hand is safe (a job moves once and each notice goes out once). The
// catch-up that asks GitHub by itself lands in the change right after this one.

import express from 'express';
import pool from '../db.js';
import { createLogger } from '../logger.js';
import { safeErrorCode } from '../security/errorCode.js';
import { handleGithubAgentDelivery, stillOwed, verifyGithubSignature } from '../github/agentTasks.js';

const log = createLogger('github-agent-webhook');

export const GITHUB_AGENT_WEBHOOK_PATH = '/api/webhooks/github-agent';

/** The router, with its database and notice sender swappable for tests. */
export function createGithubAgentWebhookRouter({ db = pool, notify } = {}) {
  const router = express.Router();
  router.post('/github-agent', express.raw({ type: '*/*', limit: '2mb' }), async (req, res) => {
    const secret = process.env.GITHUB_AGENT_WEBHOOK_SECRET;
    const event = String(req.get('x-github-event') || '').slice(0, 64);
    if (!secret) {
      log.warn('github agent webhook off', { event });
      return res.status(503).json({ error: 'This webhook is off: GITHUB_AGENT_WEBHOOK_SECRET is not set.' });
    }
    const raw = Buffer.isBuffer(req.body) ? req.body : null;
    if (!verifyGithubSignature(raw, req.get('x-hub-signature-256'), secret)) {
      log.warn('github agent webhook refused', { event, reason: 'bad_signature' });
      return res.status(401).json({ error: 'Bad signature.' });
    }
    let payload;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      log.warn('github agent webhook refused', { event, reason: 'not_json' });
      return res.status(400).json({ error: 'Body is not JSON.' });
    }
    const action = String(payload?.action || '').slice(0, 64);
    try {
      const result = await handleGithubAgentDelivery(db, { event, payload }, notify ? { notify } : {});
      // A notice waiting out its pause after a failed try is tried again by itself (the catch-up): not a failure of this delivery.
      const failedNotices = (result.notices || []).filter((item) => stillOwed(item) && !item.waiting).length;
      log.info('github agent webhook delivery', {
        event, action, matched: result.matched, linked: result.linked || 0,
        changed: result.changed.length, failedNotices,
      });
      if (!result.handled) return res.status(204).end();
      if (failedNotices) {
        res.set('Retry-After', '60');
        return res.status(503).json({ error: 'Applied, but the agent could not be told yet. Send this delivery again.' });
      }
      return res.status(200).json({ received: true, matched: result.matched });
    } catch (error) {
      log.warn('github agent webhook failed', { event, action, code: safeErrorCode(error) });
      return res.status(500).json({ error: 'Could not apply this delivery yet.' });
    }
  });
  return router;
}

export const githubAgentWebhookRouter = createGithubAgentWebhookRouter();
