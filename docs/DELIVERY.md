# How changes reach `main`

`.github/workflows/merge-gate.yml` (rules in `scripts/ci/merge-gate.mjs`) squash-merges a PR and labels it `auto-merged` when:
- it is the owner's open, non-draft PR into `main`, without the `hold` or `factory` label and without conflicts;
- `test`, `guard` and `secrets` (gitleaks) passed and nothing else on the commit is red;
- PR-Agent's review of the latest commit (comment `/review`) has no open finding and no security concern;
- it changes at most 400 lines without the lockfile, or has the `large` label;
- it leaves these alone: `.github/`, `.claude/`, `scripts/`, `evals/`, `src/agent/`, the prompt, guards, schema, thresholds and judge, `package*.json` (a version bump releases to npm), `tsconfig*.json`, the gate and guard tests, `.pr_agent.toml`, `CLAUDE.md`;
- a second agent (DeepSeek, reads the code) confirms every finding no longer open was fixed or rightly rejected.
  Answer findings in a `## Review answers` section of the PR body.

Docs-only PRs (only `docs/` or the root `README.md`) need no review or second agent.

Everything else waits for the owner; the gate's comment on the PR says why, and `needs-you` marks the ones only the owner
can unblock. Agents never merge. To stop one PR, add `hold`; to stop all, `gh workflow disable "Merge gate"`.

## Setup
`main` requires an approval, so the gate merges as the GitHub App `controla-merger`. It stays off until the variable
`MERGER_APP_ID` and the `merge-gate` environment secret `MERGER_PRIVATE_KEY` exist and the App may bypass the approval rule.

## Limits
- The second agent reads text the author wrote and uses the reviewer's model, so it can be wrong. A bug the review
  never reported is not checked by anyone.
- A PR that deletes a file gets a partial review, which never closes findings: with findings, it waits for the owner.
