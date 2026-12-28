import pool from '../db.js';
import { resolveWorkspaceContext } from '../workspaces/context.js';
import { sendPublicModelError } from './chat/httpErrors.js';
import { moduleModelConfig } from '../modules/modelConfig.js';
import { sketchProblem } from '../modules/sketch.js';
import { readHandwriting } from '../modules/handwriting.js';

/**
 * POST /api/modules/handwriting
 * Body: { image (PNG data URL), workspaceId? } -> { text }
 * The Sketchpad's "Read handwriting": the default chat agent's model reads
 * the picture, so it uses the provider and key the person already chats with.
 */
export async function readHandwritingHandler(req, res) {
  const userId = req.session?.userId;
  if (!userId) return res.status(401).json({ error: 'Authentication required', code: 'AUTHENTICATION_REQUIRED' });
  const image = typeof req.body?.image === 'string' ? req.body.image : '';
  if (!image) return res.status(400).json({ error: 'There is nothing written to read yet.', code: 'HANDWRITING_EMPTY' });
  try {
    const workspace = await resolveWorkspaceContext(pool, { userId, workspaceId: req.body?.workspaceId || null });
    const config = await moduleModelConfig({ userId, workspaceId: workspace.id });
    const problem = sketchProblem(image, config);
    if (problem) {
      const error = problem.code === 'MODULE_SKETCH_NEEDS_VISION'
        ? `${config?.model || 'The Censai agent\'s model'} can't read images. Pick a model that can (Claude, GPT-4o, Gemini) for the Censai agent to read handwriting.`
        : problem.error;
      return res.status(problem.status).json({ error, code: problem.code });
    }
    const text = await readHandwriting({ userId, workspaceId: workspace.id, image, config });
    return res.json({ text, model: config.model || null });
  } catch (err) {
    return sendPublicModelError(res, err, 'HANDWRITING_FAILED');
  }
}
