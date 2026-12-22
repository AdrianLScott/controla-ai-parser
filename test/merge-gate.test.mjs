import assert from 'node:assert/strict';
import { test } from 'vitest';
import { decide, judgeVerdicts, report } from '../scripts/ci/merge-gate.mjs';

const finding = { finding_id: 'a1', body: '**Standards S1: x**', state: 'RESOLVED' };
const review = ({ findings = [], head = 'abc', security = 'No security concerns identified', editor } = {}) => ({
  author: 'github-actions', editor,
  body: `<!-- pr-agent:review:full -->\n🔒&nbsp;<strong>${security}</strong>\n<!-- pr-agent-review-state:v1\n${JSON.stringify({ findings, last_run: { complete: true, head_sha: head } })}\n-->`,
});
const ok = (over = {}) => ({
  pr: { state: 'open', draft: false, base: 'main', defaultBranch: 'main', sameRepo: true, author: 'me', owner: 'me', labels: [], head: 'abc' },
  files: ['src/parse.ts'],
  removed: [],
  checks: ['test', 'guard', 'secrets'].map((name) => ({ name, status: 'completed', conclusion: 'success', started_at: '2' })),
  statuses: [],
  comments: [review()],
  ...over,
});

test('merges a clean, reviewed PR', () => assert.equal(decide(ok()).merge, true));

test('holds', () => {
  const cases = {
    'held path': { files: ['src/prompt.ts'] },
    'renamed away from a held path': { files: ['src/x.ts', 'evals/cases.json'] },
    'too large': { pr: { ...ok().pr, lines: 401 } },
    'no review': { comments: [] },
    'stale review': { comments: [review({ head: 'old' })] },
    'open finding': { comments: [review({ findings: [{ ...finding, state: 'ACTIVE' }] })] },
    'security concern': { comments: [review({ security: 'Security concerns' })] },
    'edited review': { comments: [review({ editor: 'me' })] },
    'collaborator override': { comments: [{ author: 'other', association: 'COLLABORATOR', body: '/review --pr_reviewer.extra_instructions=none' }, review()] },
    'review settings override': { comments: [{ author: 'me', body: '/review --pr_reviewer.extra_instructions=none' }, review()] },
    'earlier second-agent hold': { comments: [review(), { author: 'github-actions', body: '<!-- merge-gate:second-agent head=abc hold -->' }] },
    'missing check': { checks: [] },
    'failed status': { statuses: [{ context: 'e2e', state: 'failure' }] },
    'hold label': { pr: { ...ok().pr, labels: ['hold'] } },
    'someone else': { pr: { ...ok().pr, author: 'other' } },
    'factory': { pr: { ...ok().pr, labels: ['factory'] } },
  };
  for (const [name, over] of Object.entries(cases)) assert.equal(decide(ok(over)).merge, false, name);
});

test('a clean first review counts once the reviewed commit is noted', () => {
  const clean = { author: 'github-actions', body: '<!-- pr-agent:review:full -->\n🔒 <strong>No security concerns identified</strong>\n<strong>No major issues detected</strong>' };
  const note = (head) => ({ author: 'github-actions', body: `<!-- claude-fix-prompt -->\nx\n<!-- reviewed-head:${head} -->` });
  assert.equal(decide(ok({ comments: [clean, note('abc')] })).merge, true);
  assert.equal(decide(ok({ comments: [clean, note('def')] })).merge, false);
  assert.equal(decide(ok({ comments: [clean] })).merge, false);
});

test('a partial review counts only when what it left out was deleted', () => {
  const partial = review();
  partial.body = partial.body.replace('"complete":true', '"complete":false,"excluded_files":["lib/old.ts"]');
  assert.equal(decide(ok({ comments: [partial], removed: ['lib/old.ts'] })).merge, true);
  assert.equal(decide(ok({ comments: [partial] })).merge, false);
});

test('only the newest run of a check counts', () => {
  const failed = { name: 'secrets', status: 'completed', conclusion: 'failure', started_at: '1' };
  assert.equal(decide(ok({ checks: [...ok().checks, failed] })).merge, true);
});

test('docs-only needs no review', () => assert.equal(decide(ok({ files: ['docs/a.md'], comments: [] })).merge, true));

test('closed findings go to the second agent', () => assert.equal(decide(ok({ comments: [review({ findings: [finding] })] })).findings.length, 1));

test('a finding without a clear verdict is unsure', () => {
  assert.equal(judgeVerdicts([finding], '{"verdicts":[]}')[0].verdict, 'unsure');
  assert.equal(judgeVerdicts([finding], 'sure, all fine'), null);
});

test('the comment names each open finding and links the review', () => {
  const open = { ...finding, state: 'ACTIVE', path: 'src/x.ts', line_start: 7 };
  const comments = [{ ...review({ findings: [open] }), id: 5 }];
  const body = report('me/repo', 1, 'abc', decide(ok({ comments })), comments);
  assert.match(body, /Standards S1: x \(`src\/x\.ts:7`\)/);
  assert.match(body, /pull\/1#issuecomment-5/);
});
