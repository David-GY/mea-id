# MEA App development

## Agent workflow

Apply this workflow by default to development requests that span the frontend and backend. For a clearly scoped frontend-only or backend-only task, use the corresponding worker directly. Handle questions and read-only lookups in the current Codex chat. Follow explicit user routing changes.

- Use [the PowerShell launcher](.dev-workflow/Start-WebAppFlow.ps1) and [project settings](.dev-workflow/MEA.project.json). The settings resolve the checkout relative to their own directory.
- Claude Sonnet 5.5 High produces the shared contract and assignments. The launcher prefers Claude Code and falls back to the same model through Antigravity. Specify the expected behavior and relevant files in the task. Keep the plan and handoff notes in a temporary directory outside the checkout.
- Route frontend work to Gemini 4 Neon and backend work to Codex. Agree on interface fields and fixture cases before either worker edits. Use one writer at a time in a shared checkout and preserve existing staged and unstaged changes. Collect each worker's changed files, test results, and blockers.
- Bring the plan, both worker reports, and resulting diff back to the originating Codex chat. Codex owns integration and verification. Use the launcher's integration stage for a CLI handoff, or perform the equivalent integration in the originating Codex chat.
- Codex owns GitHub delivery. When the user authorizes a commit, push, PR, or deployment, deliver only the authorized changes and verify the result on the requested branch or environment. For MEA App, confirm the GitHub Pages source and consult [rollout and rollback guidance](DEPLOYMENT-SUSCART.md) before release. Treat Apps Script rollout as a separate delivery action. Validate locally against fixtures.

## Start from the checkout root

From PowerShell, create a task plan with a fresh temporary filename:

```powershell
$flow = '.\.dev-workflow\Start-WebAppFlow.ps1'
$project = '.\.dev-workflow\MEA.project.json'
$plan = Join-Path $env:TEMP ("mea-task-" + [guid]::NewGuid() + ".json")
powershell -NoProfile -ExecutionPolicy Bypass -File $flow -Project $project -Task "Describe the requested change and acceptance checks" -PlanFile $plan
Get-Content -LiteralPath $plan
```

Use `-Run frontend` and `-Run backend` with the same `-Project` and `-PlanFile` in the plan's dependency order. Use `-Run integrate` with both worker summaries in `-WorkerReports` if handing integration to Codex CLI. The worker commands open interactive CLI sessions. For a read-only routing check, add `-SmokeTest` to the worker and integration stages.

## Reuse in another repository

Copy `.dev-workflow` and adapt this workflow section in the other repository's `AGENTS.md`. Rename the project JSON if desired and update the pointer and command above. Set the project name, model choices, entry points, ownership boundaries, checks, and delivery instructions for that repo. Leave the repository setting at `..` when the settings directory sits directly inside the checkout. The launcher can be reused directly with `-Project` and an absolute settings path.
