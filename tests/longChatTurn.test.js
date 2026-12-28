import { jest } from '@jest/globals';

// A chat turn can now run up to 30 rounds of tools. On a small model (32k-64k tokens) a
// dozen file reads used to pile up whole in the conversation until the AI service refused
// it as too long, and the whole turn failed with a generic error after saves had already
// landed. Now the oldest results shrink to one line each, and a model that stops answering
// partway through gets an answer that says what was saved and that the turn stopped early.
const callModel = jest.fn();

jest.unstable_mockModule('../server/tools.js', () => ({ executeTool: jest.fn(), TOOL_DEFINITIONS: [] }));
jest.unstable_mockModule('../server/routes/chat/modelRound.js', () => ({
  callWithRoomToAnswer: async ({ activeTools, includeTools, chatMessages }) => callModel({
    tools: includeTools ? activeTools : [], messages: chatMessages,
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
const { publicChatError } = await import('../server/routes/chat/httpErrors.js');

const def = (name) => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } });
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const reply = (message) => ({ choices: [{ finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: '', ...message } }] });
const BIG_FILE = 'x'.repeat(20_000);
const toolText = (messages) => messages.filter((m) => m.role === 'tool').reduce((sum, m) => sum + String(m.content).length, 0);

async function turn(steps, runTool, { signal = null } = {}) {
  const queue = [...steps];
  const seen = [];
  callModel.mockReset();
  callModel.mockImplementation(async ({ tools, messages }) => {
    seen.push({ toolChars: toolText(messages), messages: messages.map((m) => ({ ...m })) });
    const next = queue.shift();
    if (typeof next === 'function') return next();
    if (next instanceof Error) throw next;
    if (!tools.length) return reply({ content: 'Answer after tools.' });
    return reply(next || { content: 'All done.' });
  });
  const chatMessages = [{ role: 'system', content: 'You are Genesis.' }, { role: 'user', content: 'Redo the site.' }];
  const result = await runChatLoop({
    agentId: 'genesis', chatMessages, toolsForCaller: [def('project_read'), def('project_write')],
    reqModel: 'made-up-model', authorizationWorkspaceId: 'workspace-1', userId: 7, sendEvent: jest.fn(),
    timings: { model_ms: 0, tool_ms: 0, model_calls: [], tool_calls: [] }, runTool, signal,
  });
  return { result, seen };
}

describe('a long chat turn keeps fitting the model', () => {
  test('a dozen big reads: the oldest results shrink, the latest stay whole, and every tool call keeps its answer', async () => {
    const reads = Array.from({ length: 12 }, (_, i) => ({ tool_calls: [call(`r${i}`, 'project_read', { path: `page${i}.html` })] }));
    const { result, seen } = await turn([...reads, { content: 'Read them all.' }], async () => BIG_FILE);
    expect(result.finalText).toBe('Read them all.');
    const last = seen.at(-1);
    // Twelve whole files would be 240,000 characters; what the model is sent stays near a small model's share.
    expect(last.toolChars).toBeLessThan(100_000);
    const tools = last.messages.filter((m) => m.role === 'tool');
    expect(tools).toHaveLength(12);
    expect(tools[0].content).toMatch(/^Earlier result shortened .*project_read ok/);
    expect(tools.at(-1).content).toBe(BIG_FILE);
    // The pairing the AI service checks: every tool answer follows the call it answers.
    const callIds = last.messages.flatMap((m) => (m.tool_calls || []).map((c) => c.id));
    expect(tools.map((m) => m.tool_call_id)).toEqual(callIds);
  });

  test('small results are left alone', async () => {
    const reads = Array.from({ length: 5 }, (_, i) => ({ tool_calls: [call(`r${i}`, 'project_read', { path: `p${i}.js` })] }));
    const { seen } = await turn([...reads, { content: 'ok' }], async () => 'short file');
    expect(seen.at(-1).messages.filter((m) => m.role === 'tool').every((m) => m.content === 'short file')).toBe(true);
  });
});

describe('the model stops answering partway through', () => {
  test('after saves landed, the turn answers with what was saved instead of failing', async () => {
    const steps = [
      { tool_calls: [call('w1', 'project_write', { path: 'index.html', content: 'a' })] },
      { tool_calls: [call('w2', 'project_write', { path: 'style.css', content: 'b' })] },
      Object.assign(new Error('This model\'s maximum context length is 32768 tokens'), { statusCode: 400 }),
    ];
    const { result } = await turn(steps, async (_agentId, name) => `${name} done`);
    expect(result.finalText).toMatch(/I stopped early: the conversation got too long for this model/);
    expect(result.finalText).toMatch(/Saved before it stopped: index\.html, style\.css\./);
    expect(result.finalText).toMatch(/"keep going"/);
    expect(result.finalText).not.toMatch(/32768/);
  });

  test('a failure before any tool ran still fails the turn, so the person sees the usual error', async () => {
    const steps = [Object.assign(new Error('provider down'), { statusCode: 503 })];
    await expect(turn(steps, async () => 'x')).rejects.toThrow('provider down');
  });
});

describe('a failure the person has to act on keeps its own words, even after tools ran', () => {
  const saveThen = (failure) => [
    { tool_calls: [call('w1', 'project_write', { path: 'index.html', content: 'a' })] },
    failure,
  ];
  const failureOf = async (steps, options) => {
    try {
      await turn(steps, async (_agentId, name) => `${name} done`, options);
    } catch (err) {
      return err;
    }
    throw new Error('the turn did not fail');
  };

  test('a rate limit still reaches the person as "wait", with Retry-After, and says what was saved', async () => {
    const err = await failureOf(saveThen(Object.assign(new Error('Too many requests'), { statusCode: 429, retryAfter: 30 })));
    const shown = publicChatError(err);
    expect(shown.status).toBe(429);
    expect(shown.retryAfter).toBe(30);
    expect(shown.body.message).toMatch(/rate-limited right now/);
    expect(shown.body.message).toMatch(/Saved before it stopped: index\.html\./);
    expect(shown.body.message).not.toMatch(/keep going/);
  });

  test('a rejected key still carries which provider\'s key, for the Settings button', async () => {
    const err = await failureOf(saveThen(Object.assign(new Error('key rejected'), { code: 'MODEL_KEY_REJECTED', statusCode: 401, keyProvider: 'anthropic' })));
    const shown = publicChatError(err);
    expect(shown.body.code).toBe('MODEL_KEY_REJECTED');
    expect(shown.body.keyProvider).toBe('anthropic');
  });

  test('a used-up free allowance keeps its own message', async () => {
    const err = await failureOf(saveThen(Object.assign(new Error('You have used today\'s free AI allowance.'), { code: 'FREE_TIER_USER_DAILY_LIMIT', statusCode: 429 })));
    expect(publicChatError(err).body.message).toMatch(/^You have used today's free AI allowance\./);
  });

  test('pressing Stop after a tool ran still stops the turn', async () => {
    const controller = new AbortController();
    const err = await failureOf(saveThen(() => { controller.abort(); throw Object.assign(new Error('Stopped'), { code: 'CHAT_ABORTED' }); }), { signal: controller.signal });
    expect(err.code).toBe('CHAT_ABORTED');
  });
});
