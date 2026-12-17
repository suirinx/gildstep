# Both CI and Release workflows run this against the entire checked-out index.
function Test-GildstepSensitivePath {
    param([Parameter(Mandatory)][string]$Path)
    $normalized = $Path -replace '\\', '/'
    $name = $normalized.Split('/')[-1]
    return (
        # A custom CLI may leave prompt.txt and output.json in its run directory.
        $normalized -match '(^|/)gs-agent-[^/]+/' -or
        # Match the same atomic-write stages as .gitignore, including rollback
        # copies, lock config, OCR secrets and interrupted export operations.
        $name -match '\.tmp($|[.-])' -or
        $name -match '^(\.env.*|\.npmrc)$' -or
        $name -match '\.sqlite|\.(db|gs(?:backup|op|delta|proj|draft))($|[.-])' -or
        $name -match '\.(pem|key|p8|p12|pfx|keystore|jks|mobileprovision)$' -or
        $name -match '^(credentials|key|keystore|secrets)\.(json|properties)$' -or
        $name -match '^(sync-config|sync-secrets\.enc|ocr-config|mcp-config|agent-config|locale-config|broker-live-config|broker-sync-config|lock-config.*|last-backup-drill-.*)\.json$' -or
        $name -match '^broker-live-audit\.jsonl$' -or
        $name -match '^agent-config\.json\.corrupt-.*\.bak$' -or
        $name -match '^ocr-byok\.bin$' -or
        $name -match '^gildstep-sync-manifest\.json$' -or
        $name -match '^gildstep-emergencykit-.*\.html$' -or
        (
            ($normalized -notmatch '^docs/gildstep-(report|ledger|share-card)-guide\.(md|csv|png)$') -and
            ($name -match '^gildstep-(report-.+\.md|ledger-.+\.csv|share-card-.+\.png)$')
        )
    )
}

if ($MyInvocation.InvocationName -ne '.') {
    $ErrorActionPreference = 'Stop'
    $psi = [System.Diagnostics.ProcessStartInfo]::new('git', 'ls-files -z')
    $psi.WorkingDirectory = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
    $psi.RedirectStandardOutput = $true
    $psi.UseShellExecute = $false
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $proc = [System.Diagnostics.Process]::Start($psi)
    try {
        $raw = $proc.StandardOutput.ReadToEnd()
        $proc.WaitForExit()
        if ($proc.ExitCode -ne 0) { throw "git ls-files failed with exit code $($proc.ExitCode)" }
    } finally {
        $proc.Dispose()
    }
    $tracked = @($raw -split "`0" | Where-Object { $_ -ne '' })
    if (!$tracked.Count) { throw 'Sensitive-file guard found no tracked files.' }
    $violations = @($tracked | Where-Object { Test-GildstepSensitivePath -Path $_ })
    if ($violations.Count) {
        throw "Sensitive-file guard rejected $($violations.Count) tracked file(s). Inspect the index locally."
    }
    Write-Output "Sensitive-file guard passed ($($tracked.Count) tracked files checked)."
}
