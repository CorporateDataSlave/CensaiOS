import { partialModuleReply } from '../src/lib/modules/moduleFormat.js';
import { buildLiveBuildDocument, splitPartialModule } from '../src/lib/modules/liveBuild.js';
import { styleFirst } from '../server/modules/prompt.js';

describe('partialModuleReply', () => {
  test('nothing yet', () => {
    expect(partialModuleReply('')).toEqual({ manifest: null, html: null, done: false });
  });
  test('the manifest only counts once its block closes', () => {
    expect(partialModuleReply('```json\n{"name":"Tally"').manifest).toBeNull();
    expect(partialModuleReply('```json\n{"name":"Tally"}\n```\n').manifest).toEqual({ name: 'Tally' });
  });
  test('the html so far, and done once it closes', () => {
    const open = partialModuleReply('```json\n{"name":"Tally"}\n```\n\n```html\n<style>a{}</style><div>');
    expect(open.html).toBe('<style>a{}</style><div>');
    expect(open.done).toBe(false);
    const closed = partialModuleReply('```json\n{}\n```\n```html\n<p>hi</p>\n```');
    expect(closed).toMatchObject({ html: '<p>hi</p>\n', done: true });
  });
});

describe('splitPartialModule', () => {
  test('keeps finished style and markup, drops a style still being written', () => {
    expect(splitPartialModule('<style>.a{color:red}</style><div class="a">One</div><style>.b{')).toEqual({
      css: '.a{color:red}\n',
      body: '<div class="a">One</div>',
    });
  });
  test('never shows a script, finished or not', () => {
    expect(splitPartialModule('<p>x</p><script>alert(1)</script><p>y</p>').body).toBe('<p>x</p><p>y</p>');
    expect(splitPartialModule('<p>x</p><script>alert(').body).toBe('<p>x</p>');
  });
  test('cuts a tag written half way', () => {
    expect(splitPartialModule('<ul><li>One</li><li cla').body).toBe('<ul><li>One</li>');
  });
});

test('the preview document has no network and carries the theme', () => {
  const doc = buildLiveBuildDocument({ tokens: { '--accent': 'orange' } });
  expect(doc).toContain("default-src 'none'");
  expect(doc).toContain('--accent:orange');
  expect(doc).toContain('id="hb-live-root"');
  // The renderer is copied in as text and must not close its own script tag early.
  const script = doc.slice(doc.lastIndexOf('<script>') + 8, doc.lastIndexOf('</script>'));
  expect(script).not.toMatch(/<\/script/i);
  expect(() => new Function(script)).not.toThrow();
});

test('examples are shown to the model style first', () => {
  expect(styleFirst('<div>a</div>\n<style>.a{}</style>\n<script>x()</script>')).toBe('<style>.a{}</style>\n<div>a</div>\n<script>x()</script>');
  expect(styleFirst('<p>no style</p>')).toBe('<p>no style</p>');
});
