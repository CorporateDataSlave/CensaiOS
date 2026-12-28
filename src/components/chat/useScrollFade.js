import React from 'react';

const MAX_FADE = 96;

/**
 * Older messages fade out as they scroll up toward the top of the chat (the
 * owner's sketch, "fade as it goes up"). The fade is a mask on the scroll box
 * whose height follows how far the chat is scrolled: none at the very top, so
 * the first message is never dimmed, growing smoothly to MAX_FADE pixels. It
 * moves with the scroll itself, so there is nothing to animate and nothing
 * that can jump.
 */
export function useScrollFade(scrollRef) {
  React.useEffect(() => {
    const el = scrollRef?.current;
    if (!el) return undefined;
    let frame = 0;
    const paint = () => {
      frame = 0;
      const fade = Math.min(MAX_FADE, Math.max(0, el.scrollTop * 0.6));
      el.style.setProperty('--hb-chat-fade', `${fade.toFixed(1)}px`);
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(paint); };
    paint();
    // A new message that scrolls the box down fires a scroll event too.
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [scrollRef]);
}
