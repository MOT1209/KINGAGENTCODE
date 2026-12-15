# Bundled skills — attribution

The skills in this folder are bundled with KingAgent so they appear in the
`$` skill menu out of the box. Project and user skills with the same name
take precedence.

## design-hillclimb

- Source: https://github.com/amElnagdy/design-hillclimb (`skills/design-hillclimb`)
- Author: Ahmed Mohammed (amElnagdy)
- License: MIT — see `LICENSE-amElnagdy.txt`
- Included: `SKILL.md`, `assets/`, `references/`, `scripts/council.mjs`.
  The upstream `evals/` fixtures are not bundled.
- Note: `scripts/council.mjs` only runs when the agent invokes it through
  KingAgent's approved command flow; it dispatches design judging to
  external model CLIs the user has installed and authenticated.

## delegate skills (22)

`agy-delegate`, `aider-delegate`, `claude-delegate`, `cline-delegate`,
`codex-delegate`, `commandcode-delegate`, `copilot-delegate`,
`cursor-delegate`, `delegate-setup`, `devin-delegate`, `grok-delegate`,
`kimi-delegate`, `mcode-delegate`, `muse-delegate`, `omp-delegate`,
`opencode-delegate`, `pi-delegate`, `qoder-delegate`, `trae-delegate`,
`vibe-delegate`, `warp-delegate`, `zcode-delegate`.

- Source: https://github.com/amElnagdy/delegate-skills (`skills/`)
- Author: Ahmed Mohammed (amElnagdy)
- License: MIT — see `LICENSE-amElnagdy.txt`
- Included per skill: `SKILL.md`, `references/`, `scripts/` (relay scripts).
- Script review note: the relay scripts spawn the corresponding external
  coding CLI (e.g. `claude`, `codex`, `aider`) with arguments built from the
  task brief, and probe `--version` for discovery. They contain no network
  downloads, no `eval`, and no recursive deletes. They only run when the
  agent invokes them through KingAgent's approved command flow, and each
  requires that CLI to be installed and authenticated by the user.
