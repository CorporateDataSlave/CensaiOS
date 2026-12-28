// The shared feel of every window's controls (src/styles/window-feel.css).
// It must reach every window, weigh nothing (so a module's own styling always
// wins), leave the shared header alone, and use only tokens.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const css = read('src/styles/window-feel.css').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(([, sel, body]) => ({ sel: sel.trim(), body }));

describe('window feel', () => {
  test('every window body carries the hook the rules hang on', () => {
    expect(read('src/components/windows/WindowFrame.jsx')).toMatch(/key="content-wrapper" data-win-body/);
  });

  test('is loaded with the shared depth pieces', () => {
    expect(read('src/styles/depth.css')).toMatch(/@import '\.\/window-feel\.css';/);
    expect(read('src/styles/depth.css')).toMatch(/@import '\.\/window-states\.css';/);
  });

  test('every rule weighs nothing and stays inside the window body', () => {
    expect(rules.length).toBeGreaterThan(5);
    for (const { sel } of rules) {
      for (const one of sel.split(/,(?![^(]*\))/)) {
        // Only :where(...) groups and the spaces between them: zero specificity.
        expect(one.trim()).toMatch(/^:where\(\[data-win-body\]\)(\s*:where\((?:[^()]|\([^()]*(?:\([^()]*\)[^()]*)*\))*\))*$/);
      }
    }
  });

  test('a button answers the pointer and a press goes deeper', () => {
    const hover = rules.find((r) => r.sel.includes(':where(:hover)') && r.sel.includes('button'));
    const press = rules.find((r) => r.sel.includes(':where(:active)'));
    expect(hover.body).toMatch(/box-shadow:\s*inset 0 0 0 100vmax var\(--win-hover-veil\)/);
    expect(press.body).toMatch(/var\(--win-press-veil\)/);
    expect(css).toMatch(/transition-duration:\s*var\(--dur-fast\)/);
  });

  test('a module can opt out, and disabled controls get no hover', () => {
    expect(css).toMatch(/\[data-own-feel\] \*/);
    expect(css).toMatch(/:not\(:disabled, \[aria-disabled="true"\]/);
  });

  test('uses only tokens: no typed colours', () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|oklch\(/i);
  });
});
