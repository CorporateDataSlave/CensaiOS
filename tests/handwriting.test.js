import { describe, expect, it } from '@jest/globals';
import { currentWindow } from '../src/components/excalidraw/SketchpadActions.jsx';
import { handwritingState } from '../src/components/excalidraw/HandwritingNotes.jsx';
import { HANDWRITING_RULES, cleanHandwritingReply, handwritingMessages } from '../server/modules/handwriting.js';

describe('Sketchpad "Read handwriting"', () => {
  it('sends the picture with rules that forbid summarising', () => {
    const image = 'data:image/png;base64,AAAA';
    const messages = handwritingMessages(image);
    expect(messages[0]).toEqual({ role: 'system', content: HANDWRITING_RULES });
    expect(messages[1].content[1]).toEqual({ type: 'image_url', image_url: { url: image } });
    expect(HANDWRITING_RULES).toMatch(/Do not summarise/);
    expect(HANDWRITING_RULES).toMatch(/\[\?\]/);
  });

  it('returns the typed text as it came, without code fences', () => {
    expect(cleanHandwritingReply('Call Tom Friday\n- send invoice')).toBe('Call Tom Friday\n- send invoice');
    expect(cleanHandwritingReply('```\nCall Tom\n```')).toBe('Call Tom');
  });

  it('returns nothing when the model saw no handwriting', () => {
    expect(cleanHandwritingReply('NO_HANDWRITING')).toBe('');
    expect(cleanHandwritingReply(null)).toBe('');
  });

  it('writes the typed text onto the drawing as it is now, not as it was when the button was pressed', () => {
    const atClick = { id: 'w1', state: { excalidraw: { elements: [{ id: 'a' }] } } };
    const now = { id: 'w1', state: { excalidraw: { elements: [{ id: 'a' }, { id: 'drawn-while-reading' }] } } };
    const fresh = currentWindow(atClick, { wins: [{ id: 'other' }, now] });
    expect(fresh).toBe(now);
    const patch = handwritingState(fresh, { text: 'Call Tom' });
    expect(patch.state.excalidraw.elements.map((el) => el.id)).toEqual(['a', 'drawn-while-reading']);
    expect(patch.state.handwriting).toEqual({ text: 'Call Tom' });
  });

  it('falls back to the window it was given when the board no longer lists it', () => {
    const win = { id: 'gone', state: {} };
    expect(currentWindow(win, { wins: [] })).toBe(win);
  });
});
