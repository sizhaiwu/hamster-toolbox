$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$taskRoot = Split-Path -Parent $PSScriptRoot
$taskLocation = Get-Location
$taskToolchain = [Environment]::GetEnvironmentVariable('GOTOOLCHAIN', 'Process')
try {
    Set-Location -LiteralPath $taskRoot
    # Use the same compiler selected by this repository, including when the
    # executable on PATH is an older toolchain launcher.
    $taskVersion = (& go env GOVERSION | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or $taskVersion -notmatch '^go\d+\.\d+(?:\.\d+)?$') {
        throw 'Cannot determine the Go toolchain for release security checks.'
    }
    $env:GOTOOLCHAIN = $taskVersion
    & go vet ./...
    if ($LASTEXITCODE -ne 0) { throw 'Go vet failed. Release packaging stopped.' }
    & go run golang.org/x/vuln/cmd/govulncheck@v1.10.0 ./...
    if ($LASTEXITCODE -ne 0) {
        throw 'Go vulnerability check failed or its database was unavailable. Release packaging stopped; review the output above.'
    }
    # Include build dependencies: several frontend packages ship as bundled JS.
    # Use the official advisory API; some registry mirrors have no audit API.
    & npm audit --registry=https://registry.npmjs.org --audit-level=high
    if ($LASTEXITCODE -ne 0) {
        throw 'JavaScript dependency audit failed or its service was unavailable. Release packaging stopped; review the output above.'
    }
    Write-Output 'PASS: release security gate (Go vet, reachable Go vulnerabilities, JavaScript high/critical advisories)'
} finally {
    [Environment]::SetEnvironmentVariable('GOTOOLCHAIN', $taskToolchain, 'Process')
    Set-Location -LiteralPath $taskLocation
}
