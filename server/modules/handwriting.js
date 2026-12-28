// Sketchpad "Read handwriting": one picture of pen notes to the workspace's
// module model, typed text back.
import { callModel, createModelAccessContext } from '../aiGateway/index.js';

export const HANDWRITING_RULES = [
  'You turn a picture of handwritten notes into typed text.',
  'Write exactly what the person wrote, in their words. Do not summarise, answer, or add anything.',
  'Keep their line breaks. Write a list as lines that start with "- ". Write a heading on its own line.',
  'Fix nothing but obvious pen slips. If a word can\'t be read, write [?] in its place.',
  'Ignore boxes, arrows and doodles unless they hold words.',
  'If the picture has no handwriting, reply with exactly: NO_HANDWRITING',
  'Reply with the text only: no introduction, no quotes, no code fences.',
].join('\n');

export function handwritingMessages(image) {
  return [
    { role: 'system', content: HANDWRITING_RULES },
    { role: 'user', content: [{ type: 'text', text: 'Type out these handwritten notes.' }, { type: 'image_url', image_url: { url: image } }] },
  ];
}

/** The model's reply as plain notes text; '' when it saw no handwriting. */
export function cleanHandwritingReply(reply) {
  const text = String(reply || '').replace(/^```[a-z]*\n?|\n?```$/gi, '').trim();
  return text === 'NO_HANDWRITING' ? '' : text;
}

export async function readHandwriting({ userId, workspaceId, image, config }) {
  const completion = await callModel({
    accessContext: createModelAccessContext({ userId, workspaceId, source: 'handwriting' }),
    config,
    body: { model: config.model, temperature: 0, messages: handwritingMessages(image) },
    timeoutMs: 60000,
    logContext: { source: 'handwriting' },
  });
  return cleanHandwritingReply(completion?.choices?.[0]?.message?.content);
}
