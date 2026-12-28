// What message_to and reply_to tell an agent about replies. A reply to the
// agent whose message woke you is delivered but does not wake them unless it
// asks for something (agent-wakeups/threadGuards.js, reply_no_ask). The
// handler (tools/handlers/memory.js) reads the two fields below.
export const REPLY_RULE = 'If you were woken by a message from this same agent, your message is a reply: it is delivered and they will see it in their messages, but it will NOT wake them unless you set needs_reply to true or send it as a work request. Set needs_reply only when you truly need an answer or an action from them; a status update or a thank-you does not need one. Family mail ends by itself: do not answer a message that only acknowledges or thanks, and after a fixed number of turns an exchange stops whatever thread it is in, so say what you need in as few messages as you can.';

export const ASK_PROPERTIES = Object.freeze({
  needs_reply: {
    type: 'boolean',
    description: 'Does this message want an answer? true: you need an answer or an action from them; their answer will wake you. false: it is for their information only; they will read it, and their answer will not wake you. A reply to the agent who woke you only wakes them when this is true (or when message_type is work_request). Left out, a message you start counts as wanting an answer and a reply to the agent who woke you does not.',
  },
  message_type: {
    type: 'string',
    enum: ['agent-to-agent', 'work_request'],
    description: 'agent-to-agent (default) for a normal message; work_request when you are handing them a job to do. A work request always counts as asking.',
  },
});
