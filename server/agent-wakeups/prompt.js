// A message back to the agent who woke you does not wake them unless it asks
// for something (threadGuards.js, reply_no_ask); the agent is told so here.
function replyRuleLine(wake) {
  const who = wake.sender_name || wake.sender_id || 'the agent who woke you';
  return `A message from you back to ${who} is a reply: it is delivered, but it does not wake them unless you set needs_reply: true or send it as a work_request. Set needs_reply only when you need an answer or an action from them.`;
}

// Whether the message wants an answer, and what happens to the answer this
// wake ends with. Without this an agent replies with reply_to and its final
// answer goes back as well, which woke the sender twice.
function answerLine(wake) {
  const who = wake.sender_name || wake.sender_id || 'the sender';
  if (wake.needs_reply === false) {
    return `This message does not ask for an answer. Take it in and do what it needs. Your final answer is filed for ${who} but does not wake them, so do not also message them only to confirm or thank.`;
  }
  return `This message asks for an answer. Your final answer goes back to ${who} by itself and wakes them; do not also send the same thing with reply_to or message_to.`;
}

function exchangeLine(exchange = {}) {
  if (!Number.isFinite(exchange.turn) || !Number.isFinite(exchange.maxTurns)) return null;
  const left = exchange.maxTurns - exchange.turn;
  return left > 0
    ? `Exchange turn ${exchange.turn} of ${exchange.maxTurns}. After turn ${exchange.maxTurns} family mail on this stops by itself, in any thread: messages are stored but wake nobody. Finish in as few messages as you can.`
    : `Exchange turn ${exchange.turn} of ${exchange.maxTurns}: this is the last one. Anything you send now is stored but wakes nobody, and a new thread does not change that. Do not message anyone about this again. In your final answer say what is done and what is still open, for the person.`;
}

export function buildWakePrompt(wake, tasks = [], thread = {}, exchange = {}) {
  const isReview = wake.phase === 'review' || tasks.length > 0;
  const lines = [
    `You were woken by a direct family message from ${wake.sender_name} (${wake.sender_id}).`,
    `Message ID: ${wake.message_id}`,
    wake.subject ? `Subject: ${wake.subject}` : null,
    `Message type: ${wake.message_type}`,
    '',
    wake.content,
    '',
  ].filter(v => v !== null);

  if (isReview) {
    lines.push('## Delegated work to review');
    for (const task of tasks) {
      lines.push(`- ${task.title}: ${task.status}`);
      if (task.result) lines.push(`  Result: ${task.result}`);
      if (task.error) lines.push(`  Error: ${task.error}`);
    }
    lines.push(
      '',
      'Review the results critically. If work is incomplete, dispatch corrective work.',
      'If it is satisfactory, produce a concise final report for the original sender.',
      replyRuleLine(wake),
      exchangeLine(exchange),
    );
  } else if (wake.message_type === 'agent_report') {
    lines.push(
      'This is a reply to you, from the family member you wrote to. Take it in now.',
      'In your answer, say what you will do with it. That answer is you accepting the reply.',
      'Do not wait for a person to tell you to read your mail.',
      'Do not send a bare acknowledgement (done/ok/thanks), and do not reply_to only to confirm you saw it. Bare acknowledgements are stored but never wake anyone.',
      'Message someone or dispatch work only when the reply needs a real next step.',
      'When a next step belongs in this thread, use reply_to with this thread id.',
      'Delivery needs no human in the middle and no webhooks: your message enqueues a wakeup and the worker wakes the recipient automatically.',
      replyRuleLine(wake),
      exchangeLine(exchange),
    );
  } else {
    const roundLine = Number.isFinite(thread.round) && Number.isFinite(thread.maxRounds)
      ? `Thread round ${thread.round} of ${thread.maxRounds}: when the cap is hit, further replies are stored without waking. Wrap up; a new thread does not get around the limit.`
      : null;
    lines.push(
      'This wake is how the message reaches you. Take it in now; a person does not have to ask you to read your mail.',
      'Treat this as an actionable request. You may answer directly or delegate to your sub-agents.',
      'When delegating, give concrete acceptance criteria. You will be woken again when all linked tasks finish.',
      'To continue the conversation, use reply_to with this thread id — do not mint a new thread per message.',
      'Do not reply with a bare acknowledgement; it will be stored but will not wake anyone.',
      'Delivery needs no human in the middle and no webhooks: your message enqueues a wakeup and the worker wakes the recipient automatically.',
      answerLine(wake),
      replyRuleLine(wake),
      roundLine,
      exchangeLine(exchange),
    );
  }
  return lines.filter((line) => line !== null).join('\n');
}
