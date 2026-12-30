// Guards that keep the docs and the code saying the same thing.
import { describe, expect, it } from 'vitest';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isOwned } from '../scripts/blueprint-lock.mjs';

// A count in prose drifts silently; the table it points at cannot. Digits and
// the spelled-out numbers around the real set, on every name the docs have
// used for it.
const STALE_COUNT =
  /\b(?:\d+|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b\s+(?:available\s+)?(?:block\s+types|section\s+types|variants)\b/i;

// `carry` keeps only owned paths: one missing from the list loses the clone's edits.
describe('the clone edit surface is owned', () => {
  it.each([
    'src/styles/tokens.css',
    'src/lib/fonts.mjs',
    'src/lib/locales.mjs',
    'src/content/site/es.json',
    'src/assets/brand/logo.svg',
    'package.json',
  ])('%s', (path) => {
    expect(isOwned(path), `A clone edits ${path}, so it must be in OWNED.`).toBe(true);
  });
});

describe('CONTENT_SCHEMA.md states no block-type count', () => {
  it('matches no count that could go stale', async () => {
    const doc = await readFile(join(process.cwd(), 'docs/ARCHITECTURE/CONTENT_SCHEMA.md'), 'utf8');
    expect(doc.match(STALE_COUNT)).toBeNull();
  });

  it('catches a count, not a bare mention of the tails', () => {
    expect('Nineteen variants'.match(STALE_COUNT)).not.toBeNull();
    expect('19 section types'.match(STALE_COUNT)).not.toBeNull();
    expect('The section types below are discriminated on `type`.'.match(STALE_COUNT)).toBeNull();
    expect('the renderer supports variants of a block'.match(STALE_COUNT)).toBeNull();
  });
});

// "Adding a route" named a route enum, a schema and a registry, all three deleted
// when the set was opened, and no gate noticed: a doc can disagree with the code
// silently.
describe("'Adding a route' stays content-only", () => {
  it('names no file outside src/content/', async () => {
    const doc = await readFile(join(process.cwd(), 'docs/ARCHITECTURE/ROUTING.md'), 'utf8');
    const section = doc.split('\n## ').find((part) => part.startsWith('Adding a route')) ?? '';
    expect(section, "ROUTING.md has no '## Adding a route' section -- point this guard at the new heading").not.toBe('');

    const named = [...section.matchAll(/src\/[\w./<>-]*\.\w+/g)].map(([path]) => path);
    expect(
      named.filter((path) => !path.startsWith('src/content/')),
      'Adding a route is two content edits. A code file in that section means it drifted from the open set again.',
    ).toEqual([]);
  });
});

// The lib/ annotation names every module in prose; social.ts shipped while Footer
// imported it and the list still said twelve (#637). Set equality, same trick as
// the TESTING.md table.
describe('STRUCTURE.md lib annotation', () => {
  it('lists exactly the modules in src/lib/', async () => {
    const doc = await readFile(join(process.cwd(), 'docs/ARCHITECTURE/STRUCTURE.md'), 'utf8');
    const lines = doc.split('\n');
    const start = lines.findIndex((line) => line.includes('├── lib/'));
    expect(start, "STRUCTURE.md has no lib/ annotation -- point this guard at it").not.toBe(-1);

    const block = [lines[start]!.slice(lines[start]!.indexOf('lib/') + 4)];
    for (const line of lines.slice(start + 1)) {
      if (!line.startsWith('│')) break;
      block.push(line.slice(line.indexOf('│') + 1));
    }
    const listed = block
      .join(' ')
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean)
      .sort();

    const actual = (await readdir(join(process.cwd(), 'src/lib')))
      .map((file) => file.replace(/\.(ts|mjs|js|tsx)$/, ''))
      .sort();

    expect(listed, 'STRUCTURE.md enumerates src/lib/; a module missing from the list hides the map.').toEqual(actual);
  });
});
