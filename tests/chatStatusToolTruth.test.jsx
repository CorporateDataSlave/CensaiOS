/**
 * @jest-environment jsdom
 */
import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import { ChatStatus } from '../src/components/chat/ChatStatus.jsx';
import { ChatBubble } from '../src/components/chat/ChatBubble.jsx';
import fs from 'node:fs';
import path from 'node:path';

const thinking = { status: 'thinking', detail: null };

function renderStatus(activityLog) {
  return render(React.createElement(ChatStatus, { liveStatus: thinking, activityLog }));
}

describe('ChatStatus: steps as dots while the reply comes', () => {
  const dots = (container) => [...container.querySelectorAll('.hb-steps-dot')].map((d) => d.dataset.state);

  test('a failed step is a red dot, not hidden among the others', () => {
    const { container } = renderStatus([{ tool: 'send_email', ms: 80, ok: false }]);
    // The failed step, then the green dot for the step the agent is thinking about.
    expect(dots(container)).toEqual(['failed', 'active']);
  });

  test('finished steps are done dots and the next one is green while the agent thinks', () => {
    const { container, getByText } = renderStatus([
      { tool: 'web_search', summary: { target: 'postgres healthcheck' }, ms: 120, ok: true },
    ]);
    expect(dots(container)).toEqual(['done', 'active']);
    getByText('Thinking it over');
    getByText('1 done');
  });

  test('legacy details without ok count as done (back-compat)', () => {
    const { container } = renderStatus([{ tool: 'recall', ms: 15 }]);
    expect(dots(container)).toEqual(['done', 'active']);
  });

  test('the call in flight is the one green dot, named beside the grid; no step cards or bouncing dots', () => {
    const { container, getByText } = render(React.createElement(ChatStatus, {
      liveStatus: { status: 'calling_tool', detail: { tool: 'web_search', summary: { target: 'oklch' } } },
      activityLog: [],
    }));
    expect(dots(container)).toEqual(['active']);
    getByText('Searching the web “oklch”');
    expect(container.querySelector('.hb-tool')).toBeNull();
    expect(container.querySelector('.hb-thinking-dot')).toBeNull();
  });

  test('once text streams, every step is done and nothing is green', () => {
    const { container, getByText } = render(React.createElement(ChatStatus, {
      liveStatus: thinking, activityLog: [{ tool: 'recall', ok: true }], streaming: true,
    }));
    expect(dots(container)).toEqual(['done']);
    getByText('Writing the answer');
  });

  test('failed rows use the danger color in the stylesheet', () => {
    const css = fs.readFileSync(path.join(process.cwd(), 'src/styles/chat.css'), 'utf8');
    expect(css).toMatch(/\.hb-tool\[data-outcome="failed"\] \.hb-tool-label \{ color: var\(--danger\); \}/);
    expect(css).toMatch(/\.hb-steps-dot\[data-state="failed"\] \{ background: var\(--danger\); \}/);
    // The motion follows the board's motion speed, so slow motion slows it too.
    expect(css).toMatch(/hb-step-ripple calc\(2800ms \* var\(--motion-scale\)\)/);
  });
});

describe('ChatBubble tool cards', () => {
  test('a finished reply folds its steps behind "N steps"; failed ones are marked and expand to details', () => {
    const message = {
      from: 'agent',
      text: 'Mail server is fine.',
      activity: {
        totalMs: 900,
        modelMs: 700,
        toolMs: 200,
        rounds: 2,
        tools: [
          { name: 'mailcow_domains', ms: 80, ok: false },
          { name: 'web_search', ms: 120, ok: true, summary: { target: 'mailcow' } },
        ],
      },
    };
    const { container, getByText, queryByText } = render(
      React.createElement(ChatBubble, { message, index: 0, copied: false, onCopy: () => {} })
    );

    expect(container.querySelectorAll('.hb-tool')).toHaveLength(0);
    expect([...container.querySelectorAll('.hb-steps-dot')].map((d) => d.dataset.state)).toEqual(['failed', 'done']);
    fireEvent.click(getByText('2 steps · 1 failed'));

    const cards = container.querySelectorAll('.hb-tool');
    expect(cards).toHaveLength(2);
    expect(cards[0].dataset.outcome).toBe('failed');
    expect(cards[1].dataset.outcome).toBe('ok');
    getByText('Ran mailcow_domains · failed');

    fireEvent.click(getByText('Ran mailcow_domains · failed'));
    getByText('Outcome');
    getByText('Failed');
    // Total time sits behind the (i) under the reply, not on show.
    expect(queryByText('900ms')).toBeNull();
    fireEvent.click(container.querySelector('[aria-label="How this reply was made"]'));
    getByText('900ms');
  });
});
