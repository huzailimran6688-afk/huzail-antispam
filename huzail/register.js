// Makes `import { fn } from './file.huzail'` work.
// Use it with:  node --import huzail/register app.js
import { registerHooks } from 'node:module';
import { load } from './runtime.js';

const RUNTIME = new URL('./runtime.js', import.meta.url).href;

registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith('file:') || !url.endsWith('.huzail')) return nextLoad(url, context);
    const module = load(new URL(url));
    const names = [...Object.keys(module.signatures), ...Object.keys(module.similar)];
    const source = [
      `import { load } from ${JSON.stringify(RUNTIME)};`,
      `const module = load(new URL(${JSON.stringify(url)}));`,
      ...names.map((name, i) => `const f${i} = module.fns[${JSON.stringify(name)}] ?? module.similar[${JSON.stringify(name)}];`),
      `export { ${names.map((name, i) => `f${i} as ${JSON.stringify(name)}`).join(', ')} };`,
    ].join('\n');
    return { format: 'module', source, shortCircuit: true };
  },
});
