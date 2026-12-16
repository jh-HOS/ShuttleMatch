// Loads the ORIGINAL v1 Matching.gs (unmodified) into a node:vm context.
// Matching.gs depends on CommandError_, which v1 defines in Code.gs; that class is copied
// from Code.gs source text so no v1 file is edited.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const root = new URL('../../', import.meta.url);

export function loadV1Matching() {
  const matching = readFileSync(new URL('Matching.gs', root), 'utf8');
  const code = readFileSync(new URL('Code.gs', root), 'utf8');
  const commandError = code.match(/class CommandError_ extends Error \{[\s\S]*?\r?\n\}/);
  if (!commandError) throw new Error('CommandError_ not found in Code.gs');

  const context = vm.createContext({});
  vm.runInContext(
    `${commandError[0]}\n${matching}\n` +
    'globalThis.__v1 = { startSession_, changeSession_, validateSession_, CommandError_ };',
    context,
    { filename: 'Matching.gs' },
  );
  return context.__v1;
}
