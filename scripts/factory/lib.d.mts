/** Types for the parts of lib.mjs that build.ts uses (lib.mjs stays plain JS: the guard runs without a build). */
export interface Policy {
  label: string;
  authors: string[];
  rung: number;
  hashesMaxAgeDays?: number;
  rungs: Record<string, string[]>;
}
export function checkPaths(changes: { status: string; path: string }[], policy: Policy): string[];
export function onlyNumbersChanged(before: string, after: string): boolean;
export function checkCases(before: string, after: string): { errors: string[]; added: unknown[] };
export function words(text: string): string[];
export function hashGram(key: string, gram: string): string;
export function formatHashList(hexes: string[], builtAt?: Date): string;
export function parseHashList(value: string): { builtAt: Date; hashes: Set<string> };
export function checkHashAge(builtAt: Date, maxDays: number, now?: Date): string[];
export function findRawText(pieces: { where: string; text: string }[], key: string, hashes: Set<string>): string[];
export function isFactoryPr(pr: { labels: { name: string }[]; user: { login: string } }, policy: Policy): boolean;
