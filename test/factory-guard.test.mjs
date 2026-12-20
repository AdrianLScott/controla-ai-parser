// Plain JS so `npm run typecheck` doesn't need types for scripts/factory (zero-dependency .mjs, run without a build).
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  addedLines,
  checkHashAge,
  allowedPaths,
  checkCases,
  checkPaths,
  decodeHashes,
  earlierFactoryPrs,
  encodeHashes,
  findRawText,
  formatHashList,
  hashGram,
  inputGrams,
  keySafePaths,
  onlyNumbersChanged,
  parseHashList,
  textGrams,
  words,
} from '../scripts/factory/lib.mjs';
import { DEFAULT_REVIEW_BELOW } from '../src/thresholds.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const policy = JSON.parse(readFileSync(join(root, '.github/factory/policy.json'), 'utf8'));
const p = { ...policy, rung: 1 };

describe('policy', () => {
  it('lists only files that exist', () => {
    for (const path of allowedPaths(policy, 3)) expect(() => readFileSync(join(root, path)), path).not.toThrow();
  });

  it('keeps every threshold a probability', () => {
    for (const [k, v] of Object.entries(DEFAULT_REVIEW_BELOW)) expect(v > 0 && v <= 1, k).toBe(true);
  });
});

describe('checkPaths', () => {
  it('passes edits inside the rung and rejects the rest', () => {
    expect(checkPaths([{ status: 'M', path: 'evals/cases.json' }], p)).toEqual([]);
    expect(checkPaths([{ status: 'M', path: 'src/guards.ts' }], p)).toHaveLength(1);
    expect(checkPaths([{ status: 'M', path: 'src/guards.ts' }], { ...p, rung: 2 })).toEqual([]);
    expect(checkPaths([{ status: 'M', path: '.github/workflows/test.yml' }], { ...p, rung: 3 })).toHaveLength(1);
    expect(checkPaths([{ status: 'M', path: 'package.json' }], { ...p, rung: 3 })).toHaveLength(1);
    expect(checkPaths([{ status: 'D', path: 'evals/cases.json' }], p)).toHaveLength(1);
  });
});

describe('keySafePaths', () => {
  it('lets only rung-1 data run with the key, whatever the rung', () => {
    const r3 = { ...p, rung: 3 };
    expect(keySafePaths([{ status: 'M', path: 'evals/cases.json' }, { status: 'M', path: 'src/thresholds.ts' }], r3)).toEqual([]);
    expect(keySafePaths([{ status: 'M', path: 'src/guards.ts' }], r3)).toHaveLength(1);
  });
});

describe('onlyNumbersChanged', () => {
  const before = 'export const T = {\n  amount: 0.8,\n  category: 0.9,\n};\n';
  it('allows new numbers and nothing else', () => {
    expect(onlyNumbersChanged(before, before.replace('0.9', '0.85'))).toBe(true);
    expect(onlyNumbersChanged(before, before.replace('0.9', '1'))).toBe(true);
    expect(onlyNumbersChanged(before, before.replace('category', 'kategory'))).toBe(false);
    expect(onlyNumbersChanged(before, `${before}console.log(1);\n`)).toBe(false);
  });
});

describe('checkCases', () => {
  const a = { id: 'a', input: 'tacos 300', tags: ['es'], expect: { amount: 30000 } };
  const b = { id: 'b', input: 'uber 50', tags: [], expect: { reject: true } };
  const before = JSON.stringify([a]);
  it('accepts added cases, even with the file reformatted', () => {
    const r = checkCases(before, JSON.stringify([{ tags: ['es'], expect: { amount: 30000 }, input: 'tacos 300', id: 'a' }, b], null, 2));
    expect(r.errors).toEqual([]);
    expect(r.added).toEqual([b]);
  });
  it('rejects removed, changed and duplicate cases', () => {
    expect(checkCases(before, JSON.stringify([b])).errors).toEqual(['evals/cases.json: case a was removed']);
    expect(checkCases(before, JSON.stringify([{ ...a, tags: ['es', 'hard'] }])).errors).toEqual(['evals/cases.json: case a was changed']);
    expect(checkCases(before, JSON.stringify([a, b, b])).errors).toHaveLength(1);
    expect(checkCases(before, '{').errors).toHaveLength(1);
  });
});

describe('no-raw-text check', () => {
  const key = 'test-key';
  const hashes = decodeHashes(encodeHashes(['Gasté 180 en hamburguesas con la tarjeta', 'Tacos 300', 'uber'].flatMap((t) => inputGrams(t).map((g) => hashGram(key, g)))));

  it('normalizes accents, case and punctuation', () => {
    expect(words('¡Gasté $180.50, en CAFÉ!')).toEqual(['gaste', '180', '50', 'en', 'cafe']);
  });

  it('hashes short inputs whole, long ones as 4-word windows, and skips single words', () => {
    expect(inputGrams('tacos 300')).toEqual(['tacos 300']);
    expect(inputGrams('uber')).toEqual([]);
    expect(inputGrams('a b c d e')).toEqual(['a b c d', 'b c d e']);
    expect(textGrams('a b c')).toEqual(['a b', 'b c', 'a b c']);
  });

  it('finds a copied input inside other text, and only reports where', () => {
    const hits = findRawText(
      [
        { where: 'x:1', text: '  { "id": "n1", "input": "TACOS 300" },' },
        { where: 'x:2', text: 'Add case: gaste 180 en hamburguesas.' },
        { where: 'x:3', text: 'tacos de 300' },
        { where: 'x:4', text: 'uber 99' },
      ],
      key,
      hashes,
    );
    expect(hits).toEqual(['x:1', 'x:2']);
  });

  it('needs the key', () => {
    expect(findRawText([{ where: 'x', text: 'tacos 300' }], 'other-key', hashes)).toEqual([]);
  });

  it('stores the build time with the list, and refuses a list without one', () => {
    const built = new Date('2026-12-18T19:00:00Z');
    const { builtAt, hashes: h } = parseHashList(formatHashList(['00112233445566ff'], built));
    expect(builtAt).toEqual(built);
    expect([...h]).toEqual(['00112233445566ff']);
    expect(() => parseHashList('AAAAAAAAAAA=')).toThrow(/build time/);
    expect(() => parseHashList('yesterday|AAAAAAAAAAA=')).toThrow(/build time/);
    expect(() => parseHashList(formatHashList([], built))).toThrow(/empty/);
  });

  it('fails a list older than the limit, or from the future', () => {
    const now = new Date('2026-12-25T00:00:00Z');
    expect(checkHashAge(new Date('2026-12-19T00:00:00Z'), 7, now)).toEqual([]);
    expect(checkHashAge(new Date('2026-12-17T00:00:00Z'), 7, now)[0]).toMatch(/8 days ago/);
    expect(checkHashAge(new Date('2026-12-26T00:00:00Z'), 7, now)).toHaveLength(1);
  });

  it('round-trips the stored list', () => {
    const hexes = ['00112233445566ff', 'ffeeddccbbaa9988'];
    expect([...decodeHashes(encodeHashes(hexes))].sort()).toEqual(hexes);
    expect(() => decodeHashes('AAAA')).toThrow();
  });
});

describe('addedLines', () => {
  it('numbers added lines per file', () => {
    const diff = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,0 +2,2 @@\n+one\n+two\n';
    expect(addedLines(diff)).toEqual([
      { where: 'x:2', text: 'one' },
      { where: 'x:3', text: 'two' },
    ]);
  });
});

describe('earlierFactoryPrs', () => {
  const pr = (number, label, login = 'someone') => ({ number, labels: label ? [{ name: label }] : [], user: { login } });
  it('makes a newer factory PR wait for the older one', () => {
    const open = [pr(3, 'factory'), pr(5, 'factory'), pr(4, null), pr(2, null, 'factory-bot')];
    expect(earlierFactoryPrs(5, open, policy)).toEqual([3]);
    expect(earlierFactoryPrs(5, open, { ...policy, authors: ['factory-bot'] })).toEqual([2, 3]);
    expect(earlierFactoryPrs(3, open, policy)).toEqual([]);
  });
});

describe('guard.mjs --offline', () => {
  const guard = join(root, 'scripts/factory/guard.mjs');
  const repo = () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-guard-'));
    const g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
    g('init', '-q');
    g('config', 'user.email', 't@example.com');
    g('config', 'user.name', 't');
    mkdirSync(join(dir, 'evals'));
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'evals/cases.json'), JSON.stringify([{ id: 'a', input: 'x', tags: [] }]));
    writeFileSync(join(dir, 'src/thresholds.ts'), 'export const T = { amount: 0.8 };\n');
    writeFileSync(join(dir, 'src/guards.ts'), 'export {};\n');
    g('add', '.');
    g('commit', '-qm', 'base');
    const base = g('rev-parse', 'HEAD');
    return { dir, base, g };
  };
  const run = (dir, base, head) =>
    spawnSync('node', [guard, '--offline'], { cwd: dir, encoding: 'utf8', env: { ...process.env, BASE_SHA: base, HEAD_SHA: head, GITHUB_STEP_SUMMARY: '' } });

  it('passes a rung-1 change', () => {
    const { dir, base, g } = repo();
    writeFileSync(join(dir, 'src/thresholds.ts'), 'export const T = { amount: 0.75 };\n');
    writeFileSync(join(dir, 'evals/cases.json'), JSON.stringify([{ id: 'a', input: 'x', tags: [] }, { id: 'b', input: 'y', tags: [] }]));
    g('commit', '-qam', 'change');
    const r = run(dir, base, g('rev-parse', 'HEAD'));
    expect(r.stdout).toContain('passed');
    expect(r.status).toBe(0);
  });

  it('fails a change outside the rung, or code in the thresholds file', () => {
    const { dir, base, g } = repo();
    writeFileSync(join(dir, 'src/guards.ts'), 'export const x = 1;\n');
    writeFileSync(join(dir, 'src/thresholds.ts'), 'export const T = { amount: 0.75 };\nfetch("x");\n');
    g('commit', '-qam', 'change');
    const r = run(dir, base, g('rev-parse', 'HEAD'));
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('src/guards.ts: not allowed at rung 1');
    expect(r.stdout).toContain('src/thresholds.ts: only the numbers may change');
  });
});
