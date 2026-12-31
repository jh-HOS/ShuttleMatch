// Loads the ORIGINAL v1 Matching.gs into a node:vm context. The file on disk is never edited; the one
// rule added after v1 (no 남복 vs 여복) is injected into the loaded text so every other behavior is
// still compared against v1.
// Matching.gs depends on CommandError_, which v1 defines in Code.gs; that class is copied
// from Code.gs source text so no v1 file is edited.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const root = new URL('../../', import.meta.url);

export function loadV1Matching() {
  const original = readFileSync(new URL('Matching.gs', root), 'utf8');
  const matching = original.replace(/(let pairings = \[\[\[a, b\].*\]\];)/, `$1
  pairings = pairings.filter(([x, y]) => {
    const men = (team) => team.filter((id) => participants.get(id).gender === 'male').length;
    return Math.abs(men(x) - men(y)) !== 2;
  });`);
  if (matching === original) throw new Error('chooseTeams_ pairings not found in Matching.gs');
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
