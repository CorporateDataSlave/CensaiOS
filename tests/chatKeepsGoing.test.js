import { jest } from '@jest/globals';

// Asked in its own chat window to build something, a family agent did a few steps,
// was told "answer now, no more tools" and waited, so the person typed "do it" again
// and again. A chat turn now has the room a job Censai hands off has (JOB_ROUNDS),
// and only loops, a save waiting for the person's OK or the agent saying it is done
// end it early. When a limit does cut it off, its answer says what is still to do.
const callModel = jest.fn();

jest.unstable_mockModule('../server/tools.js', () => ({ executeTool: jest.fn(), TOOL_DEFINITIONS: [] }));
// Saves to this computer go past the policy check first; here it allows them, with no database.
jest.unstable_mockModule('../server/policy/engine.js', () => ({ evaluatePolicy: async () => ({ decision: 'allow' }) }));
jest.unstable_mockModule('../server/policy/evidence.js', () => ({ recordPolicyEvidence: async () => undefined }));
// The model is the stand-in below: it sees whether tools are still offered this round.
jest.unstable_mockModule('../server/routes/chat/modelRound.js', () => ({
  callWithRoomToAnswer: async ({ activeTools, includeTools, chatMessages }) => callModel({
    body: { tools: includeTools ? activeTools : [], messages: chatMessages },
  }),
  callChatModelRound: jest.fn(),
  chatModelAccessContext: () => ({}),
  CHAT_MAX_TOKENS: 4096,
  ROOMY_MAX_TOKENS: 16384,
  ranOutBeforeWriting: () => false,
  modelTokens: () => ({}),
  forwardDeltas: () => () => {},
  throwIfChatAborted: () => {},
}));

const { runChatLoop } = await import('../server/routes/chat/chatExecution.js');
const { shouldSynthesizeAfterToolBatch, buildToolSynthesisPrompt } = await import('../server/routes/chat/prompts.js');
const { turnLimits } = await import('../server/routes/chat/turnLimits.js');
const { JOB_ROUNDS } = await import('../server/censaiOrchestrator/shape.js');

const def = (name) => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } });
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const reply = (message) => ({ choices: [{ finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: '', ...message } }] });
const STOPPED = 'I did part of it.';
const DONE = 'Built the whole page: six files saved.';

// A model working through steps; once told to answer (no tools offered) it can only answer.
function model(steps) {
  const queue = [...steps];
  callModel.mockReset();
  callModel.mockImplementation(async ({ body }) => {
    if (!body.tools?.length) return reply({ content: STOPPED });
    return reply(queue.shift() || { content: DONE });
  });
}

async function chatTurn(tools) {
  const runTool = jest.fn(async (_agentId, name) => ({ ok: true, result: `${name} done` }));
  const chatMessages = [{ role: 'system', content: 'You are Genesis.' }, { role: 'user', content: 'Build the landing page.' }];
  const timings = { model_ms: 0, tool_ms: 0, model_calls: [], tool_calls: [] };
  // No `rounds`: a person typing in the agent's own chat window.
  const result = await runChatLoop({
    agentId: 'genesis', chatMessages, toolsForCaller: tools.map(def), reqModel: 'made-up-model',
    authorizationWorkspaceId: 'workspace-1', userId: 7, sendEvent: jest.fn(), timings, runTool,
  });
  const saves = runTool.mock.calls.filter(([, name]) => /write|edit/.test(name));
  return { result, saves, chatMessages, timings };
}

const FILES = ['index.html', 'style.css', 'app.js', 'hero.svg', 'about.html', 'contact.html'];

describe('a chat turn keeps going until the job is done', () => {
  test('8 rounds of tools with 6 saves keep their tools, and the agent finishes with its own answer', async () => {
    model([
      { tool_calls: [call('r1', 'project_read', { path: 'index.html' })] },
      { tool_calls: [call('r2', 'project_read', { path: 'style.css' })] },
      ...FILES.map((file, i) => ({ tool_calls: [call(`w${i}`, 'project_write', { path: file, content: `v${i}` })] })),
      { content: DONE },
    ]);
    const { result, saves, timings } = await chatTurn(['project_read', 'project_write']);
    expect(saves).toHaveLength(6);
    expect(result.finalText).toBe(DONE);
    expect(timings.model_calls.every((round) => !round.synthesis_requested)).toBe(true);
  });

  test('one local_write_file call does not end the turn', async () => {
    model([
      { tool_calls: [call('l1', 'local_write_file', { file_path: 'notes/plan.md', content: 'plan' })] },
      { tool_calls: [call('l2', 'local_write_file', { file_path: 'notes/steps.md', content: 'steps' })] },
      { content: DONE },
    ]);
    const { result, saves } = await chatTurn(['local_write_file']);
    expect(saves).toHaveLength(2);
    expect(result.finalText).toBe(DONE);
    const write = (path) => ({ tool: 'local_write_file', args: { file_path: path, content: 'x' }, ok: true });
    expect(shouldSynthesizeAfterToolBatch([write('a.md')], 1)).toBe(false);
    expect(shouldSynthesizeAfterToolBatch([{ tool: 'github_write_file', args: { path: 'a.md', content: 'x' }, ok: true }], 1)).toBe(false);
  });

  test('a chat turn has the room of a job Censai hands off', () => {
    expect(turnLimits()).toMatchObject({
      max: JOB_ROUNDS.max, forceAfter: JOB_ROUNDS.forceAfter, maxWrites: JOB_ROUNDS.maxWrites, maxFailedWrites: JOB_ROUNDS.maxFailedWrites,
    });
  });
});

describe('the stops that are about loops, not size, still end a chat turn', () => {
  const write = (tool, path, content, ok = true) => ({ tool, args: tool === 'local_write_file' ? { file_path: path, content } : { path, content }, ok });

  test('an exact repeated save ends it, whichever kind of save', async () => {
    expect(shouldSynthesizeAfterToolBatch([write('project_write', 'index.html', 'a'), write('project_write', 'index.html', 'a')], 2)).toBe(true);
    expect(shouldSynthesizeAfterToolBatch([write('local_write_file', 'a.md', 'x'), write('local_write_file', 'a.md', 'x')], 2)).toBe(true);
    model([
      { tool_calls: [call('w1', 'project_write', { path: 'index.html', content: 'same' })] },
      { tool_calls: [call('w2', 'project_write', { path: 'index.html', content: 'same' })] },
      { tool_calls: [call('w3', 'project_write', { path: 'index.html', content: 'same' })] },
    ]);
    const { result, saves } = await chatTurn(['project_write']);
    expect(saves).toHaveLength(2);
    expect(result.finalText).toBe(STOPPED);
  });

  test('a save waiting for the person\'s OK ends it, and so do report and task_done', () => {
    const parked = { ...write('local_write_file', 'a.md', 'x', false), result: 'APPROVAL_REQUIRED: waiting for the person to allow it' };
    expect(shouldSynthesizeAfterToolBatch([parked], 1)).toBe(true);
    expect(shouldSynthesizeAfterToolBatch([{ tool: 'report', args: {} }], 1)).toBe(true);
    expect(shouldSynthesizeAfterToolBatch([{ tool: 'task_done', args: {} }], 1)).toBe(true);
  });
});

describe('a turn stopped by a limit says what is still to do', () => {
  const actions = [{ tool: 'project_write', result_preview: 'saved index.html' }];

  test('the limit wording is there only when a limit cut the turn off', () => {
    for (const reason of ['tool_round_limit', 'save_limit', 'time_limit']) {
      const prompt = buildToolSynthesisPrompt(actions, reason);
      expect(prompt).toMatch(/stopped at the limit for one turn/);
      expect(prompt).toMatch(/what is still to do/);
      expect(prompt).toMatch(/"keep going"/);
      expect(prompt).toMatch(/do not ask whether they want you to continue/);
    }
    for (const reason of [null, 'finished', 'repeated_write', 'waiting_for_ok', 'empty_after_tools']) {
      expect(buildToolSynthesisPrompt(actions, reason)).not.toMatch(/limit for one turn/);
    }
    // A job Censai hands off is read by Censai's checks, not a person: it keeps its old words.
    expect(buildToolSynthesisPrompt(actions, 'tool_round_limit', { handOff: true })).toBe(buildToolSynthesisPrompt(actions, null));
  });

  test('a GitHub save sent again to another branch is not taken for a loop', () => {
    const save = (branch) => ({ tool: 'github_write_file', args: { repo: 'acme/shop', branch, path: 'a.md', content: 'x' }, ok: true });
    expect(shouldSynthesizeAfterToolBatch([save('main'), save('work')], 2)).toBe(false);
    expect(shouldSynthesizeAfterToolBatch([save('work'), save('work')], 2)).toBe(true);
  });

  test('a turn that runs to the round limit is told so in the prompt it answers from', async () => {
    const reads = Array.from({ length: 40 }, (_, i) => ({ tool_calls: [call(`r${i}`, 'project_read', { path: `f${i}.js` })] }));
    model(reads);
    const { result, chatMessages, timings } = await chatTurn(['project_read']);
    expect(result.finalText).toBe(STOPPED);
    const told = chatMessages.filter((message) => message.role === 'user').pop().content;
    expect(told).toMatch(/stopped at the limit for one turn/);
    expect(timings.model_calls.at(-1).synthesis_reason).toBe('tool_round_limit');
    expect(timings.model_calls.filter((round) => !round.synthesis_requested)).toHaveLength(JOB_ROUNDS.forceAfter);
  });
});
