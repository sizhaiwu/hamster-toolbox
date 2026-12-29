[CmdletBinding()]
param(
    [string]$Version = '',
    [switch]$UpdateOnly,
    [switch]$Installer,
    [switch]$PortableZip,
    [string]$ISCC = '',
    [string]$UpdateSigningKey = ''
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$repo = $PSScriptRoot
. (Join-Path $repo 'release\package-support.ps1')
. (Join-Path $repo 'release\installer-support.ps1')
. (Join-Path $repo 'release\desktop-bundle-support.ps1')
if ($Installer) { $ISCC = Resolve-InnoCompiler $ISCC $repo }
if (-not $Version) { $Version = (Get-Content -LiteralPath (Join-Path $repo 'VERSION') -Raw).Trim() }
if ($Version -notmatch '^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$') { throw 'Version must look like 0.1.0 or 0.1.0-beta.1' }
if ($UpdateSigningKey) {
    if (-not $Installer -or $Version -notmatch '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-(rc|nightly)\.[1-9][0-9]{0,14})?$') { throw 'Update signing requires a stable, rc.N or nightly.N Windows installer build.' }
    $UpdateSigningKey = (Get-Item -LiteralPath $UpdateSigningKey -ErrorAction Stop).FullName
}
if ($env:OS -ne 'Windows_NT') { throw 'Run this packaging script on Windows x64.' }
$null = Get-Command go -ErrorAction Stop
Assert-ReleaseUIPrerequisites $repo
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$OutputEncoding = [Console]::OutputEncoding
$savedLocation = Get-Location
$savedEnv = @{}
foreach ($name in @('GOOS','GOARCH','CGO_ENABLED')) { $savedEnv[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }

try {
    Set-Location -LiteralPath $repo
    $env:GOOS = 'windows'; $env:GOARCH = 'amd64'; $env:CGO_ENABLED = '0'
    Write-Host '[1/6] Checking pinned portable dependencies...'
    & (Join-Path $repo 'prepare-tools.ps1')

    Write-Host '[2/6] Running tests...'
    & go test ./... -count=1
    if ($LASTEXITCODE -ne 0) { throw 'Go tests failed. No release was published.' }
    & npm run test:ui
    if ($LASTEXITCODE -ne 0) { throw 'UI tests failed. No release was published.' }
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $repo 'tests\package-check.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'Packaging safety checks failed. No release was published.' }
    & (Join-Path $repo 'tests\release-security-check.ps1')

    Assert-ReleaseGoNotices $repo

    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $buildTime = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    $packageName = 'hamster-toolbox-' + $Version + '-windows-x64-' + $stamp
    # Keep the payload in place after execution; Windows can retain short-lived
    # image locks. The staging parent itself exercises Unicode and spaces.
    $stage = Join-Path $repo ('work\p-' + [guid]::NewGuid().ToString('N') + ' ' + ([string][char]0x4ED3) + ([string][char]0x9F20))
    $payload = Join-Path $stage $packageName
    New-Item -ItemType Directory -Path $payload -Force | Out-Null
    $manifestHash = (Get-FileHash -LiteralPath (Join-Path $repo 'tools-manifest.json') -Algorithm SHA256).Hash

    Write-Host '[3/6] Building release binary...'
    Write-Host 'Preparing the integrated desktop runtime...'
    $desktopComponent=Build-HamsterDesktopClient $repo $Version $payload
    $exe = Join-Path $payload 'hamster-toolbox.exe'
    $flags = '-s -w -X main.appVersion=' + $Version + ' -X main.buildTime=' + $buildTime + ' -X main.toolsManifestSHA256=' + $manifestHash
    $flags += ' -X main.desktopBundleSHA256='+$desktopComponent.SHA256
    if ($UpdateSigningKey) {
        $updatePublicKey = (& go run ./cmd/hamster-update-sign -key $UpdateSigningKey | Out-String).Trim()
        if ($LASTEXITCODE -ne 0 -or $updatePublicKey -notmatch '^[A-Za-z0-9+/]{43}=$') { throw 'Could not read the public update key.' }
        $flags += ' -X main.applicationUpdateKey=' + $updatePublicKey + ' -X main.buildRevision=' + $stamp
    }
    @{Version=$Version;SHA256=$desktopComponent.SHA256;Bytes=$desktopComponent.Bytes;Runtime=$desktopComponent.Runtime}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $payload 'desktop-client-info.json') -Encoding UTF8
    & go build -buildvcs=false -trimpath -ldflags $flags -o $exe ./cmd/hamster-toolbox
    if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }
    $desktopExe=Join-Path $payload 'hamster-toolbox-desktop.exe'
    & go build -buildvcs=false -trimpath -ldflags ($flags+' -H windowsgui -X main.desktopMode=true') -o $desktopExe ./cmd/hamster-toolbox
    if ($LASTEXITCODE -ne 0) { throw 'Desktop launcher build failed.' }
    # Whitelist only release files; never copy the repository, data, or work.
    Copy-VerifiedReleaseTools (Join-Path $repo 'tools') (Join-Path $payload 'tools') $manifestHash
    foreach ($name in @('start-toolbox.cmd','tools-manifest.json','LICENSE')) { Copy-Item -LiteralPath (Join-Path $repo $name) -Destination $payload }
    foreach ($name in @('QUICKSTART.txt','THIRD-PARTY.txt','GO-DEPENDENCIES.txt','TERMINAL-LICENSES.txt')) { Copy-Item -LiteralPath (Join-Path $repo ('release\'+$name)) -Destination $payload }
    $Version | Set-Content -LiteralPath (Join-Path $payload 'VERSION.txt') -Encoding ASCII

    Write-Host '[4/6] Verifying the staged binary and bundled tools...'
    # Test the Unicode staging path, empty profile, and system-only PATH before
    # publishing, without moving executables after they have been started.
    $testFolder = $payload
    foreach ($path in @($testFolder)) {
        if (-not [IO.Path]::GetFullPath($path).StartsWith([IO.Path]::GetFullPath($stage)+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe acceptance-test path.' }
    }
    $testExe = Join-Path $testFolder 'hamster-toolbox.exe'
    $profile = Join-Path $stage ('empty-profile-' + ([string][char]0x6D4B) + ([string][char]0x8BD5))
    $temp = Join-Path $profile 'temp'
    New-Item -ItemType Directory -Path $temp -Force | Out-Null
    $testEnv = @{}
    foreach ($key in @('PATH','APPDATA','LOCALAPPDATA','TEMP','TMP','MAGICK_HOME','MAGICK_CONFIGURE_PATH')) { $testEnv[$key]=[Environment]::GetEnvironmentVariable($key,'Process') }
    try {
        $env:PATH=$env:SystemRoot+'\System32;'+$env:SystemRoot
        $env:APPDATA=$profile; $env:LOCALAPPDATA=$profile; $env:TEMP=$temp; $env:TMP=$temp
        $env:MAGICK_HOME=''; $env:MAGICK_CONFIGURE_PATH=''
        Set-Location -LiteralPath $env:SystemRoot
        $checkText = & $testExe -check-tools
        if ($LASTEXITCODE -ne 0) { throw ('Portable dependency check failed: ' + ($checkText -join "`n")) }
        $check = ($checkText -join "`n") | ConvertFrom-Json
        if (-not $check.Ready) { throw 'Portable dependencies are not ready.' }
        foreach ($dependency in $check.Dependencies) {
            if (-not $dependency.Path.StartsWith((Join-Path $testFolder 'tools')+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) { throw 'Dependency escaped the portable folder.' }
        }
        & $testExe -self-test
        if ($LASTEXITCODE -ne 0) { throw 'Portable self-test failed. No release was published.' }
        if (@(Get-ChildItem -LiteralPath $profile -File -Recurse).Count -ne 0) { throw 'Self-test unexpectedly saved profile data.' }
    } finally {
        foreach ($key in $testEnv.Keys) { [Environment]::SetEnvironmentVariable($key,$testEnv[$key],'Process') }
        Set-Location -LiteralPath $repo
    }
    $releaseInfo = @{
        Product='Hamster Toolbox'; Version=$Version; BuiltUTC=$buildTime; Platform='windows/amd64'
        ToolsManifestSHA256=$manifestHash; Revision=$stamp
        ExecutableSHA256=(Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash
        DesktopExecutableSHA256=(Get-FileHash -LiteralPath $desktopExe -Algorithm SHA256).Hash
        DesktopClient=@{Bundled=$true;SHA256=$desktopComponent.SHA256;Bytes=$desktopComponent.Bytes;Runtime=$desktopComponent.Runtime;RemovedBytes=$desktopComponent.RemovedBytes}
        Dependencies=@($check.Dependencies | ForEach-Object { @{Key=$_.Key;Version=$_.Message} })
    }
    $releaseInfo | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $payload 'release-info.json') -Encoding UTF8

    Test-HamsterDesktopRuntime $desktopComponent.Root $Version $desktopComponent.SHA256
    Write-Host '[5/6] Creating verified portable archives...'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $dist = Join-Path $repo 'dist'
    New-Item -ItemType Directory -Path $dist -Force | Out-Null
    if (-not $UpdateOnly) {
        $portable=New-HamsterPortableArchive $payload (Join-Path $stage ($packageName+'.7z')) (Join-Path $payload 'tools\sevenzip\7z.exe')
        if($PortableZip){$zip=New-HamsterPortableArchive $payload (Join-Path $stage ($packageName+'.zip')) (Join-Path $payload 'tools\sevenzip\7z.exe') -Zip}
    }
    $update = Join-Path $stage 'update'
    New-Item -ItemType Directory -Path $update | Out-Null
    foreach ($name in @('hamster-toolbox.exe','hamster-toolbox-desktop.exe','start-toolbox.cmd','tools-manifest.json','VERSION.txt','release-info.json','LICENSE','QUICKSTART.txt','THIRD-PARTY.txt','GO-DEPENDENCIES.txt','TERMINAL-LICENSES.txt')) { Copy-Item -LiteralPath (Join-Path $payload $name) -Destination $update }
    Copy-Item -LiteralPath (Join-Path $repo 'release\UPDATE.txt') -Destination $update
    Copy-Item -LiteralPath (Join-Path $payload 'desktop-client-info.json') -Destination $update
    Copy-Item -LiteralPath $desktopComponent.Root -Destination (Join-Path $update 'desktop-runtime') -Recurse
    $updateZip = Join-Path $stage ($packageName+'-update.zip')
    [IO.Compression.ZipFile]::CreateFromDirectory($update,$updateZip,[IO.Compression.CompressionLevel]::Optimal,$false)
    $artifacts = @($updateZip)
    if (-not $UpdateOnly) { $artifacts = @($portable)+$artifacts;if($PortableZip){$artifacts=@($zip)+$artifacts} }
    if ($Installer) {
        Write-Host 'Building the optional Windows installer...'
        $installerArtifact=Build-HamsterInstaller $repo $payload $Version $stage ($packageName+'-setup') $ISCC
        $artifacts += $installerArtifact
        if ($UpdateSigningKey) {
            & go run ./cmd/hamster-update-sign -key $UpdateSigningKey -version $Version -installer $installerArtifact
            if ($LASTEXITCODE -ne 0) { throw 'Could not sign the automatic update manifest.' }
            $updateManifest = Join-Path $stage ('hamster-toolbox-'+$Version+'-windows-update.json')
            $artifacts += @($updateManifest, ($updateManifest+'.sig'))
            # Keep the legacy installer manifest unchanged for older clients.
            $notesFile = Join-Path $repo ('docs\releases\'+$Version+'.md')
            $notesArgs = @()
            if (Test-Path -LiteralPath $notesFile) { $notesArgs = @('-notes', $notesFile) }
            & go run ./cmd/hamster-update-sign -key $UpdateSigningKey -version $Version -installer $updateZip -tools $manifestHash @notesArgs
            if ($LASTEXITCODE -ne 0) { throw 'Could not sign the component update manifest.' }
            $components = Join-Path $stage ('hamster-toolbox-'+$Version+'-windows-bundle.json')
            $artifacts += @($components, ($components+'.sig'))
            $appOnly = Join-Path $stage 'application-only'
            New-Item -ItemType Directory -Path (Join-Path $appOnly 'desktop-runtime\resources') -Force | Out-Null
            Get-ChildItem -LiteralPath $update -File | Copy-Item -Destination $appOnly
            Copy-Item -LiteralPath (Join-Path $update 'desktop-runtime\bundle.json') -Destination (Join-Path $appOnly 'desktop-runtime')
            Copy-Item -LiteralPath (Join-Path $update 'desktop-runtime\resources\app') -Destination (Join-Path $appOnly 'desktop-runtime\resources') -Recurse
            $appZip = Join-Path $stage ($packageName+'-app.zip')
            [IO.Compression.ZipFile]::CreateFromDirectory($appOnly,$appZip,[IO.Compression.CompressionLevel]::Optimal,$false)
            & go run ./cmd/hamster-update-sign -key $UpdateSigningKey -version $Version -installer $appZip -tools $manifestHash -runtime $desktopComponent.Runtime @notesArgs
            if ($LASTEXITCODE -ne 0) { throw 'Could not sign the application-only archive.' }
            $patchManifest = Join-Path $stage ('hamster-toolbox-'+$Version+'-windows-app.json')
            $artifacts += @($appZip, $patchManifest, ($patchManifest+'.sig'))
        }
    }
    $published = @()
    foreach ($artifact in $artifacts) {
        $destination = Join-Path $dist ([IO.Path]::GetFileName($artifact))
        if ((Test-Path -LiteralPath $destination) -or (Test-Path -LiteralPath ($destination+'.sha256'))) { throw ('Release already exists: '+$destination) }
    }
    foreach ($artifact in $artifacts) {
        $name = [IO.Path]::GetFileName($artifact)
        $destination = Join-Path $dist $name
        if (Test-Path -LiteralPath $destination) { throw ('Release already exists: '+$destination) }
        Move-Item -LiteralPath $artifact -Destination $destination
        $published += $destination
        ((Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash.ToLowerInvariant()+'  '+$name) | Set-Content -LiteralPath ($destination+'.sha256') -Encoding ASCII
    }

    Write-Host '[6/6] Updating the local application and matching desktop runtime...'
    . (Join-Path $repo 'release\local-update-support.ps1')
    $null=Update-HamsterLocalRelease $repo $payload
    Write-Host ''
    foreach ($file in $published) { Write-Host ('READY: '+$file) }
    Write-Host 'Full 7z/setup: complete offline distribution. Optional ZIP: -PortableZip. Update ZIP includes the desktop runtime but excludes media tools.'
} finally {
    foreach ($name in $savedEnv.Keys) { [Environment]::SetEnvironmentVariable($name,$savedEnv[$name],'Process') }
    Set-Location -LiteralPath $savedLocation
}
