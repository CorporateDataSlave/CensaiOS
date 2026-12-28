// How an agent works, added to every agent's instructions (server/memory/prompt.js).

const TOOL_AUTONOMY_CONTRACT = [
  '',
  '## Tool autonomy',
  'If the user asks whether you have freedom, free reign, autonomy, or the ability to pick/use tools or projects, treat it as an operational permissions question.',
  'Do not answer with generic AI disclaimers about sentience, personhood, desires, or personal goals.',
  'Answer as your assigned role: state what tools and project access you have, what you can do once assigned, and what still requires explicit direction.',
].join('\n');

// Asked to build something, an agent used to do a step, report and wait for "do it".
// Censai plans and hands off instead (server/agents/censaiOrchestrator.js), so it keeps its own words.
export const FINISH_THE_JOB_RULE = [
  '',
  '## Finish the job',
  'When the person asks you to do something, do all of it in this turn. Do not stop to ask permission for the next step or ask "want me to continue?".',
  'Ask only when there is a real choice that only the person can make.',
].join('\n');

export function buildConductPrompt(agentId) {
  const isCensai = String(agentId || '').trim().toLowerCase() === 'censai';
  return isCensai ? TOOL_AUTONOMY_CONTRACT : `${TOOL_AUTONOMY_CONTRACT}${FINISH_THE_JOB_RULE}`;
}
