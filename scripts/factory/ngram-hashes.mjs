#!/usr/bin/env node
/**
 * Builds the hash list for the guard's no-raw-text check from real user inputs, one per line on stdin
 * (JSON-encoded strings are decoded, so inputs with newlines survive). Prints the list for the GitHub secret
 * FACTORY_NGRAM_HASHES. Needs FACTORY_NGRAM_KEY, the same key as the secret of that name.
 *
 *   <export of ai_runs inputs and transcripts> | FACTORY_NGRAM_KEY=… node scripts/factory/ngram-hashes.mjs \
 *     | gh secret set FACTORY_NGRAM_HASHES -R AdrianLScott/controla-ai-parser
 *
 * Run it where the inputs already are (never commit them here) and pipe straight into the secret.
 */
import { createInterface } from 'node:readline';
import { formatHashList, hashGram, inputGrams } from './lib.mjs';

const key = process.env.FACTORY_NGRAM_KEY;
if (!key) {
  console.error('FACTORY_NGRAM_KEY is not set');
  process.exit(1);
}
const hexes = [];
for await (const raw of createInterface({ input: process.stdin })) {
  let text = raw;
  if (raw.startsWith('"')) {
    try {
      text = JSON.parse(raw);
    } catch {}
  }
  for (const g of inputGrams(text)) hexes.push(hashGram(key, g));
}
if (!hexes.length) {
  console.error('no hashes: refusing to write an empty list (the guard would fail closed on it)');
  process.exit(1);
}
const out = formatHashList(hexes);
// GitHub secrets hold at most 48 KB.
if (out.length > 48 * 1024) {
  console.error(`hash list is ${out.length} bytes, over the 48 KB secret limit`);
  process.exit(1);
}
console.error(`${new Set(hexes).size} hashes`);
process.stdout.write(out);
