[CmdletBinding(DefaultParameterSetName='Check')]
param(
    [Parameter(ParameterSetName='Check')][switch]$Check,
    [Parameter(Mandatory, ParameterSetName='Plan')][string]$Task,
    [Parameter(Mandatory, ParameterSetName='Plan')]
    [Parameter(Mandatory, ParameterSetName='Run')][string]$PlanFile,
    [Parameter(Mandatory, ParameterSetName='Run')]
    [ValidateSet('frontend','backend','integrate')][string]$Run,
    [Parameter(ParameterSetName='Run')][switch]$SmokeTest,
    [Parameter(ParameterSetName='Run')][string]$WorkerReports,
    [string]$Project
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$OutputEncoding = New-Object System.Text.UTF8Encoding
if (-not $Project) { $Project = Join-Path $PSScriptRoot 'MEA.project.json' }
$Project = (Resolve-Path -LiteralPath $Project).Path
$config = Get-Content -LiteralPath $Project -Raw | ConvertFrom-Json
$repoPath = $config.repository
if (-not [IO.Path]::IsPathRooted($repoPath)) {
    $repoPath = Join-Path (Split-Path $Project) $repoPath
}
$repo = Resolve-Path -LiteralPath $repoPath
$repo = $repo.Path
$PlanFilePath = $null
if ($PlanFile) { $PlanFilePath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($PlanFile) }

Push-Location -LiteralPath $repo
try {
    $root = git rev-parse --show-toplevel
    if ($LASTEXITCODE -ne 0 -or [IO.Path]::GetFullPath($root) -ne $repo) {
        throw "The project must point at the root of a Git checkout."
    }

    if ($PSCmdlet.ParameterSetName -eq 'Check') {
        Write-Host "Project: $($config.name) ($repo)"
        git status --short --branch
        Write-Host 'Codex'
        codex --version
        codex login status
        Write-Host 'Claude Code'
        claude --version
        claude auth status
        Write-Host 'Antigravity'
        agy --version
        agy login --status
        return
    }

    if ($PSCmdlet.ParameterSetName -eq 'Plan') {
        if (Test-Path -LiteralPath $PlanFilePath) { throw "Plan already exists: $PlanFilePath" }
        if (!(Test-Path -LiteralPath (Split-Path $PlanFilePath) -PathType Container)) {
            throw 'Create the plan output directory first.'
        }
        $context = $config.context -join [Environment]::NewLine
        $prompt = @"
You are the dispatcher for $($config.name). Turn the user's task into a small implementation plan.
Project context:
$context

User task:
$Task

Return a single JSON object with exactly three string properties: contract, frontend, backend.
contract defines observable acceptance criteria and any shared interface or fixture. State uncertainty explicitly.
frontend is Gemini's assignment. backend is Codex's assignment. Start each assigned brief by naming its worker. Use an empty string for an unneeded role.
Codex owns final integration, verification, and any authorized GitHub delivery. Give Codex the shared acceptance criteria it needs to verify both sides.
Each assignment lists likely files, owned paths, dependencies, and checks. Name one owner for overlapping files.
Keep each assignment under 200 words. Use current repository files for targeted checks when necessary.
Existing staged and unstaged changes belong to the user. Preserve them. Plan local development and fixture tests only.
"@
        $planner = 'Claude Code'
        $assignmentText = $null
        if (Get-Command claude -ErrorAction SilentlyContinue) {
            try {
                $authText = claude auth status
                if ($LASTEXITCODE -eq 0 -and (($authText -join "`n") | ConvertFrom-Json).loggedIn) {
                    $response = $prompt | claude -p --model $config.plannerModel --effort high --permission-mode plan --tools 'Read,Glob,Grep' --strict-mcp-config --output-format json
                    $reply = ($response -join [Environment]::NewLine) | ConvertFrom-Json
                    if ($LASTEXITCODE -eq 0 -and -not $reply.is_error) { $assignmentText = $reply.result }
                }
            } catch {
                Write-Warning 'Claude Code could not complete planning.'
            }
        }
        if ([string]::IsNullOrWhiteSpace($assignmentText)) {
            $planner = 'Antigravity'
            $fallbackModel = "$($config.plannerModel)-high"
            Write-Host "Using Antigravity fallback ($fallbackModel)."
            $fallbackPrompt = "Reply directly using the project context and task below. Use no tools. Return raw JSON only. Mark any paths you cannot verify as likely paths." + [Environment]::NewLine + $prompt
            if ($PSVersionTable.PSVersion.Major -lt 7) { $fallbackPrompt = $fallbackPrompt.Replace('"', '\"') }
            $response = agy --mode plan --model $fallbackModel --print-timeout 120s --output-format json -p $fallbackPrompt
            if ($LASTEXITCODE -ne 0) { throw "Antigravity planning failed. Check agy login --status and access to $fallbackModel." }
            $reply = ($response -join [Environment]::NewLine) | ConvertFrom-Json
            if ($reply.status -ne 'SUCCESS' -or [string]::IsNullOrWhiteSpace($reply.response)) {
                throw 'Antigravity returned no usable plan.'
            }
            $assignmentText = $reply.response
        }
        $assignment = ($assignmentText.Trim() -replace '\A(?:\x60{3}json|\x60{3})\s*|\s*\x60{3}\z', '') | ConvertFrom-Json
        foreach ($field in 'contract','frontend','backend') {
            if (-not $assignment.PSObject.Properties[$field] -or $assignment.PSObject.Properties[$field].Value -isnot [string]) {
                throw "Expected a text property named $field in the planner response."
            }
        }
        $branch = git branch --show-current
        [ordered]@{
            version = 1
            repository = $repo
            branch = [string]$branch
            planner = $planner
            contract = $assignment.contract
            frontend = $assignment.frontend
            backend = $assignment.backend
        } | ConvertTo-Json | Set-Content -LiteralPath $PlanFilePath -Encoding UTF8
        Write-Host "Saved plan from $planner to $PlanFilePath"
        return
    }

    $plan = Get-Content -LiteralPath $PlanFilePath -Raw | ConvertFrom-Json
    $branch = git branch --show-current
    if ($plan.version -ne 1 -or $plan.repository -ne $repo -or $plan.branch -ne [string]$branch) {
        throw 'This plan belongs to a different checkout or branch. Create a new plan for this checkout.'
    }
    if ($Run -eq 'integrate') {
        $workerPrompt = @"
You are Codex, the final integrator for $($config.name) on $branch.
Shared acceptance contract: $($plan.contract)
Gemini frontend assignment: $($plan.frontend)
Codex backend assignment: $($plan.backend)
Worker reports supplied by the caller: $WorkerReports

Review the actual working-tree and staged diffs against the contract. Preserve unrelated changes. Verify both sides with targeted fixture tests, resolve integration gaps, and report what is ready. You own GitHub delivery. Commit, push, open a PR, or deploy only as explicitly authorized by the user's delivery instructions. Keep unrelated staged and unstaged changes out of delivery. Verify the remote result after any authorized delivery.
"@
    } elseif ([string]::IsNullOrWhiteSpace($plan.$Run)) {
        Write-Host "Claude left the $Run role unassigned."
        return
    } else {
        $workerPrompt = @"
Implement the $Run assignment for $($config.name).
Shared contract: $($plan.contract)
Assignment: $($plan.$Run)
Preserve existing staged and unstaged work. Coordinate before editing another role's files.
Use local fixtures for checks. Leave changes for Codex integration. Report changed files, checks, and blockers. Leave commits, pushes, PRs, and deployments to the final Codex integration stage.
"@
    }
    if ($SmokeTest) {
        $instruction = "Read-only smoke test. Use no tools. Make no edits, commits, pushes, or deployments. Confirm the requested role and one relevant file. For integration, confirm receipt of both worker reports and ownership of final GitHub delivery. Reply in one sentence."
        $workerPrompt = $instruction + [Environment]::NewLine + $workerPrompt
        if ($Run -eq 'frontend') {
            if ($PSVersionTable.PSVersion.Major -lt 7) { $workerPrompt = $workerPrompt.Replace('"', '\"') }
            $result = agy --mode plan --model $config.frontendModel --print-timeout 90s --output-format json -p $workerPrompt
            if ($LASTEXITCODE -ne 0) { throw 'Gemini smoke test failed.' }
            $reply = ($result -join [Environment]::NewLine) | ConvertFrom-Json
            if ($reply.status -ne 'SUCCESS' -or [string]::IsNullOrWhiteSpace($reply.response)) { throw 'Gemini returned no acknowledgement.' }
            Write-Output $reply.response.Trim()
        } else {
            $workerPrompt | codex exec --sandbox read-only -
        }
    } else {
        # Windows PowerShell passes embedded double quotes through the legacy command-line parser.
        if ($PSVersionTable.PSVersion.Major -lt 7) { $workerPrompt = $workerPrompt.Replace('"', '\"') }
        if ($Run -eq 'frontend') {
            agy --model $config.frontendModel -i $workerPrompt
        } else {
            codex $workerPrompt
        }
    }
    if ($LASTEXITCODE -ne 0) { throw "$Run exited with code $LASTEXITCODE." }
} finally {
    Pop-Location
}
