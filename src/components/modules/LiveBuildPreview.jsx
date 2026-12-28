/* eslint-disable no-unused-vars -- JSX references are not detected by the legacy lint config. */
import React from 'react';
import { buildLiveBuildDocument } from '../../lib/modules/liveBuild.js';

/**
 * The module as it is being written, drawn in its own sandbox (scripts only
 * for the renderer, no network, opaque origin). The document loads once; each
 * new piece of the reply is posted in and diffed into the page, so what has
 * landed stays put and only the new part animates.
 */
export function LiveBuildPreview({ html, tokens }) {
  const frameRef = React.useRef(null);
  const [loaded, setLoaded] = React.useState(false);
  const tokenKey = JSON.stringify(tokens || {});
  // Theme changes mid-build reload the preview; it redraws from the latest html.
  const doc = React.useMemo(() => buildLiveBuildDocument({ tokens: JSON.parse(tokenKey) }), [tokenKey]);
  React.useEffect(() => { setLoaded(false); }, [doc]);

  React.useEffect(() => {
    if (!loaded) return undefined;
    const frame = requestAnimationFrame(() => {
      frameRef.current?.contentWindow?.postMessage({ __hbLive: 1, html: String(html || '') }, '*');
    });
    return () => cancelAnimationFrame(frame);
  }, [html, loaded]);

  return (
    <iframe
      ref={frameRef}
      className="hb-module-frame hb-module-live"
      title="Module being built"
      srcDoc={doc}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      data-module-live
      onLoad={() => setLoaded(true)}
    />
  );
}
