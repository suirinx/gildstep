$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../../scripts/guard-sensitive-files.ps1')

$blocked = @(
    'gildstep.db', 'data/gildstep.db-wal', 'private.db-shm', 'saved.db.bak',
    'ledger.sqlite', 'ledger.sqlite3-journal', 'data/ledger.sqlite-wal',
    'backup.sqlite2', 'data/ledger.SQLite3_backup', 'db.sqlite.bak',
    'daily.gsbackup', 'op-001.gsop', 'manual.gsdelta', 'latest.gsproj', 'draft-01.gsdraft',
    'sync-config.json', 'sync-secrets.enc.json', 'ocr-config.json', 'ocr-byok.bin',
    'mcp-config.json', 'lock-config.json', 'lock-config.bak.json', 'locale-config.json',
    'security\agent-config.json', 'last-backup-drill-real.json',
    '.env', '.envrc', '.env.production', 'sub/.npmrc', 'cert.PFX', 'key.pem', 'key.p8',
    'key.key', 'key.p12', 'key.keystore', 'key.jks', 'credentials.json', 'key.properties', 'keystore.properties',
    '.gs-export-123-test.tmp', '.gs-sync-stage.tmp', '.rb-abc-main-123.tmp',
    'data/.restore-ops/real/abc/journal.json.tmp-123-abc',
    'security/.lock-config.tmp.123.aabbccddeeff', 'security/agent-config.json.123.456.tmp',
    'agent-config.json.corrupt-2026-12-16T01-02-03-000Z.bak', 'locale-config.json.uuid.tmp',
    'ocr-byok.bin.tmp.uuid', 'ocr-config.json.tmp.uuid', 'mcp-config.json.tmp.uuid',
    'last-backup-drill-real.json.tmp.uuid', 'Gildstep-EmergencyKit-2026-12-16.html.tmp.uuid',
    'gs-agent-abc123/prompt.txt', 'work\gs-agent-aBc123\output.json',
    'gildstep-sync-manifest.json', 'Gildstep-EmergencyKit-2026-12-16.html',
    'gildstep-report-2026-12.md', 'gildstep-report-Q4.md', 'gildstep-report-FY2026.md',
    'gildstep-ledger-2026-12-16.csv',
    'gildstep-share-card-2026-12-16.png', 'gildstep-share-card-export.png'
)
foreach ($item in $blocked) {
    if (!(Test-GildstepSensitivePath -Path $item)) { throw "Guard missed $item" }
}
$allowed = @(
    'docs/gildstep-report-guide.md', 'docs/gildstep-ledger-guide.csv',
    'docs/gildstep-share-card-guide.png', 'docs/gildstep-report-2026.txt',
    'docs/prompt.txt', 'samples/output.json', 'docs/gs-agent-guide.md',
    'desktop/src/main/db/backup.ts', 'desktop/tests/main/db-safety.test.ts',
    'desktop/resources/icon.png', 'desktop/src/renderer/components/settings/SyncMirrorSection.tsx'
)
foreach ($item in $allowed) {
    if (Test-GildstepSensitivePath -Path $item) { throw "Guard rejected $item" }
}

# Require the shared composite guard action to run both checks in order,
# and require both workflows to invoke it after checkout and before npm ci.
$guardActionPath = Join-Path $PSScriptRoot '../../../.github/actions/gildstep-guards/action.yml'
$guardActionYaml = Get-Content -Raw -LiteralPath $guardActionPath
$actionScan = $guardActionYaml.IndexOf('./desktop/scripts/guard-sensitive-files.ps1')
$actionTest = $guardActionYaml.IndexOf('./desktop/tests/release/guard-sensitive-files.ps1')
if ($actionScan -lt 0 -or $actionTest -le $actionScan) {
    throw 'gildstep-guards composite action must execute guard-sensitive-files.ps1 before its test script.'
}
foreach ($workflow in 'ci', 'release') {
    $yaml = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot "../../../.github/workflows/$workflow.yml")
    $checkout = $yaml.IndexOf('uses: actions/checkout@')
    $guardStep = $yaml.IndexOf('uses: ./.github/actions/gildstep-guards')
    $install = $yaml.IndexOf('run: npm ci')
    if ($checkout -lt 0 -or $guardStep -le $checkout -or $install -le $guardStep) {
        throw "$workflow must invoke ./.github/actions/gildstep-guards after checkout and before npm ci."
    }
}
Write-Output "Sensitive-file tests passed ($($blocked.Count) blocked, $($allowed.Count) allowed, composite guard + workflows)."
