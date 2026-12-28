import { jest } from '@jest/globals';
import {
  DEFAULT_WAKE_MAX_ROUNDS,
  ROUND_LIMIT_FALLBACK,
  WAKE_MAX_ROUNDS_CAP,
  resolveWakeMaxRounds,
  runWakeLoop,
} from '../server/agent-wakeups/wakeLoop.js';

const toolCallReply = (round) => ({
  role: 'assistant',
  content: '',
  tool_calls: [{ id: `call_${round}`, type: 'function', function: { name: 'loop', arguments: '{}' } }],
});

function baseMessages() {
  return [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'go' },
  ];
}

describe('resolveWakeMaxRounds', () => {
  test('defaults to 40 when unset', () => {
    expect(resolveWakeMaxRounds(undefined)).toBe(DEFAULT_WAKE_MAX_ROUNDS);
    expect(DEFAULT_WAKE_MAX_ROUNDS).toBe(40);
  });

  test('uses a valid value as given', () => {
    expect(resolveWakeMaxRounds('25')).toBe(25);
    expect(resolveWakeMaxRounds('100')).toBe(100);
  });

  test('clamps values above 100 to 100', () => {
    expect(resolveWakeMaxRounds('101')).toBe(WAKE_MAX_ROUNDS_CAP);
    expect(resolveWakeMaxRounds('5000')).toBe(100);
  });

  test('falls back to 40 for 0, negative and non-numbers', () => {
    expect(resolveWakeMaxRounds('0')).toBe(40);
    expect(resolveWakeMaxRounds('-3')).toBe(40);
    expect(resolveWakeMaxRounds('abc')).toBe(40);
    expect(resolveWakeMaxRounds('')).toBe(40);
  });
});

describe('runWakeLoop', () => {
  test('returns the model text when it stops asking for tools', async () => {
    const ask = jest.fn()
      .mockResolvedValueOnce(toolCallReply(1))
      .mockResolvedValueOnce({ role: 'assistant', content: ' done ' });
    const runTool = jest.fn(async () => 'ok');
    const out = await runWakeLoop({ messages: baseMessages(), tools: [], maxRounds: 5, ask, runTool });
    expect(out.text).toBe('done');
    expect(out.toolCalls).toEqual(['loop']);
    expect(out.hitRoundLimit).toBeUndefined();
  });

  test('a model that never stops asking for tools gets one final no-tools summary turn', async () => {
    const asks = [];
    const ask = jest.fn(async ({ round, final }) => {
      asks.push({ round, final });
      if (final) return { role: 'assistant', content: 'Did 3 rounds. Unfinished: X. Next: Y.' };
      return toolCallReply(round);
    });
    const runTool = jest.fn(async () => 'ok');
    const messages = baseMessages();
    const out = await runWakeLoop({ messages, tools: [], maxRounds: 3, ask, runTool });

    expect(ask).toHaveBeenCalledTimes(4);
    expect(asks.filter((a) => a.final)).toEqual([{ round: 4, final: true }]);
    expect(runTool).toHaveBeenCalledTimes(3);
    expect(out.hitRoundLimit).toBe(true);
    expect(out.text).toBe('Did 3 rounds. Unfinished: X. Next: Y.');
    expect(messages[messages.length - 1].role).toBe('user');
  });

  test('falls back to the fixed message when the summary turn fails', async () => {
    const ask = jest.fn(async ({ round, final }) => {
      if (final) throw new Error('provider refused');
      return toolCallReply(round);
    });
    const out = await runWakeLoop({
      messages: baseMessages(), tools: [], maxRounds: 2, ask, runTool: async () => 'ok',
    });
    expect(out.text).toBe(ROUND_LIMIT_FALLBACK);
    expect(out.summaryError).toBe('provider refused');
    expect(out.hitRoundLimit).toBe(true);
  });

  test('falls back to the fixed message when the summary is empty', async () => {
    const ask = jest.fn(async ({ round, final }) => (final ? { content: '   ' } : toolCallReply(round)));
    const out = await runWakeLoop({
      messages: baseMessages(), tools: [], maxRounds: 1, ask, runTool: async () => 'ok',
    });
    expect(out.text).toBe(ROUND_LIMIT_FALLBACK);
  });
});
