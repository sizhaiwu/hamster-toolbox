# Windows signed-update acceptance. Run with pwsh from this checkout.
# The test app uses an isolated AppId, mutexes, data directory and loopback
# release service. Production signature, installer and process checks stay on.
[CmdletBinding()]
param([string]$ISCC='')
$ErrorActionPreference='Stop'
$repo=Split-Path -Parent $PSScriptRoot
. "$repo/release/installer-support.ps1"
. "$repo/release/desktop-bundle-support.ps1"
. "$repo/release/package-support.ps1"
$compiler=Resolve-InnoCompiler $ISCC $repo
$id='HamsterQA'+[guid]::NewGuid().ToString('N')
$qa=Join-Path $repo "work\$id"
$assets=Join-Path $qa 'assets'
$key=Join-Path $qa 'test-only.seed'
$stamp=Get-Date -Format 'yyyyMMdd-HHmmss'
$hash=(Get-FileHash "$repo/tools-manifest.json").Hash
New-Item -ItemType Directory -Path $assets|Out-Null
Write-Output "Test directory $qa"
$originalCGO=$env:CGO_ENABLED
$env:CGO_ENABLED='0'
$encoding=[Text.UTF8Encoding]::new($false)
function Write-TestText($file,$text){[IO.File]::WriteAllText($file,$text,$encoding)}
function Set-TestRelease($target){Write-TestText "$qa/tag" $target}
function Build-TestRelease($version,$source){
    $stage=Join-Path $qa $version
    $payload=Join-Path $stage 'payload'
    New-Item -ItemType Directory -Path $payload | Out-Null
    $desktop=Build-HamsterDesktopClient $repo $version $payload
    $overlay=@{}
    foreach ($name in 'version_update.go','application_update_windows.go','desktop_windows.go','autostart_windows.go','main.go'){
        $original=Join-Path $source "cmd/hamster-toolbox/$name"
        $text=[IO.File]::ReadAllText($original)
        $text=$text.Replace('HamsterToolbox_is1',($id+'_is1')).Replace('HamsterToolbox.Running',($id+'.Running')).Replace('HamsterToolbox.Updating',($id+'.Updating'))
        if ($name -eq 'autostart_windows.go'){
            $text=$text.Replace('Software\Microsoft\Windows\CurrentVersion\Run',("Software\"+$id))
        }
        $text=$text.Replace('https://github.com/sizhaiwu/hamster-toolbox/releases',"$origin/releases").Replace('https://api.github.com/repos/sizhaiwu/hamster-toolbox/releases/latest',"$origin/api/latest")
        if ($name -eq 'main.go') {
            $line='url := managementURL(listener.Addr().(*net.TCPAddr).Port, s.token)'
            if(!$text.Contains($line)){throw 'Missing QA startup point'}
            $text=$text.Replace($line,($line+[Environment]::NewLine+'if _, e := os.Stat(filepath.Join(*dataDir, "qa-profile")); e != nil {return}; *noOpen=true; _=os.WriteFile(filepath.Join(*dataDir,"qa-url"),[]byte(url),0600)'))
        }
        Write-TestText "$stage/$name" $text
        $overlay[$original]="$stage/$name"
    }
    Write-TestText "$stage/overlay.json" (@{Replace=$overlay}|ConvertTo-Json -Depth 4)
    $flags="-s -w -X main.appVersion=$version -X main.buildRevision=$stamp -X main.toolsManifestSHA256=$hash -X main.desktopBundleSHA256=$($desktop.SHA256) -X main.applicationUpdateKey=$pub"
    Push-Location $source
    try{
        foreach($name in 'hamster-toolbox','hamster-toolbox-desktop'){
            $argsForBuild=$flags
            if($name -like '*desktop'){$argsForBuild+=' -H windowsgui -X main.desktopMode=true'}
            & go build -trimpath -buildvcs=false "-overlay=$stage/overlay.json" -ldflags $argsForBuild -o "$payload/$name.exe" ./cmd/hamster-toolbox
            if($LASTEXITCODE){throw "Go build failed for $version"}
        }
    }finally{Pop-Location}
    foreach($n in 'LICENSE','start-toolbox.cmd','tools-manifest.json'){Copy-Item -LiteralPath "$repo/$n" -Destination $payload}
    foreach($n in 'THIRD-PARTY.txt','GO-DEPENDENCIES.txt','TERMINAL-LICENSES.txt','QUICKSTART.txt'){Copy-Item -LiteralPath "$repo/release/$n" -Destination $payload}
    Write-TestText "$payload/VERSION.txt" $version
    Write-TestText "$payload/desktop-client-info.json" (@{Version=$version;SHA256=$desktop.SHA256;Runtime=$desktop.Runtime;Bytes=$desktop.Bytes}|ConvertTo-Json)
    Write-TestText "$payload/release-info.json" (@{Version=$version;Revision=$stamp;ToolsManifestSHA256=$hash;ExecutableSHA256=(Get-FileHash "$payload/hamster-toolbox.exe").Hash;DesktopExecutableSHA256=(Get-FileHash "$payload/hamster-toolbox-desktop.exe").Hash;DesktopClient=@{SHA256=$desktop.SHA256}}|ConvertTo-Json)
    $prefix="hamster-toolbox-$version-windows-x64-$stamp"
    if($version -eq '0.3.7'){
        $zip="$assets/$prefix-update.zip"
        [IO.Compression.ZipFile]::CreateFromDirectory($payload,$zip,[IO.Compression.CompressionLevel]::Fastest,$false)
        & go run ./cmd/hamster-update-sign -key $key -version $version -installer $zip -tools $hash -notes docs/releases/next.md
        if($LASTEXITCODE){throw 'Bundle signing failed'}
        $small=Join-Path $stage 'small'
        New-Item -ItemType Directory -Path "$small/desktop-runtime/resources"|Out-Null
        Get-ChildItem -LiteralPath $payload -File|Copy-Item -Destination $small
        Copy-Item "$payload/desktop-runtime/bundle.json" "$small/desktop-runtime"
        Copy-Item "$payload/desktop-runtime/resources/app" "$small/desktop-runtime/resources" -Recurse
        $zip="$assets/$prefix-app.zip"
        [IO.Compression.ZipFile]::CreateFromDirectory($small,$zip,[IO.Compression.CompressionLevel]::Optimal,$false)
        & go run ./cmd/hamster-update-sign -key $key -version $version -installer $zip -tools $hash -runtime $desktop.Runtime -notes docs/releases/next.md
        if($LASTEXITCODE){throw 'App signing failed'}
    }
    Copy-VerifiedReleaseTools "$repo/tools" "$payload/tools" $hash
    & $compiler '/Qp' ('/DPayload='+$payload) ('/DAppVersion='+$version) ('/DNumericVersion='+$version+'.0') ('/DBrandIcon='+$repo+'\web\favicon.ico') ('/DOutputDir='+$assets) ('/DOutputName='+$prefix+'-setup') "$qa/qa.iss" *> "$stage/compile.log"
    if($LASTEXITCODE){throw "Installer build failed for $version"}
    & go run ./cmd/hamster-update-sign -key $key -version $version -installer "$assets/$prefix-setup.exe"
    if($LASTEXITCODE){throw 'Setup signing failed'}
    Write-Output "Prepared $version"
}
function Initialize-TestBuild {
    & git archive --format=zip "--output=$qa/legacy.zip" v0.3.5 cmd internal web catalog go.mod go.sum resources.go native_controls.lua
    if($LASTEXITCODE){throw 'Missing v0.3.5 sources'}
    [IO.Compression.ZipFile]::ExtractToDirectory("$qa/legacy.zip","$qa/legacy")
    & go run ./cmd/hamster-update-sign -generate -key $key
    if($LASTEXITCODE){throw 'Key generation failed'}
    $script:pub=(& go run ./cmd/hamster-update-sign -key $key|Out-String).Trim()
    if($LASTEXITCODE -or $pub.Length -ne 44){throw 'Invalid test public key'}
    $template=Get-Content "$repo/release/hamster-toolbox.iss" -Raw -Encoding UTF8
    $template=$template.Replace('HamsterToolbox',$id).Replace('Software\Microsoft\Windows\CurrentVersion\Run',("Software\"+$id)).Replace('Compression=lzma2/ultra64','Compression=zip/1')
    $template=$template -replace '(?m)^LZMA.*$','' -replace '(?s)\[Icons\].*?\[Run\]','[Run]'
    if($template.Contains('HamsterToolbox') -or !$template.Contains("AppId=$id") -or $template.Contains('CurrentVersion\Run') -or $template.Contains('[Icons]')){throw 'QA isolation failure'}
    [IO.File]::WriteAllText("$qa/qa.iss",$template,[Text.UTF8Encoding]::new($true))
    Copy-Item -LiteralPath "$repo/release/installer" -Destination "$qa/installer" -Recurse
    Build-TestRelease '0.3.5' "$qa\legacy"
    Build-TestRelease '0.3.6' $repo
    Build-TestRelease '0.3.7' $repo
}

function Invoke-TestAPI($route,$body=@{},$session=''){
    $headers=@{'X-Toolbox-Token'=$script:token}
    if($session){$headers['X-Notes-Session']=$session}
    Invoke-RestMethod -Uri ($script:base+'api/'+$route) -Method Post -Headers $headers -ContentType 'application/json' -Body ($body|ConvertTo-Json -Depth 14 -Compress) -TimeoutSec 15
}
function Wait-TestBackend($version){
    $limit=[datetime]::UtcNow.AddSeconds(90)
    $script:token=''
    do{
        if(Test-Path "$profileDir/qa-url"){
            $text=[IO.File]::ReadAllText("$profileDir/qa-url")
            if($text -match '^(http://127\.0\.0\.1:\d+/)\?session=([a-f0-9]+)$'){
                $script:base=$Matches[1];$script:token=$Matches[2]
                Remove-Item -LiteralPath "$profileDir/qa-url"
                break
            }
        }
        Start-Sleep -Milliseconds 160
    }while([datetime]::UtcNow -lt $limit)
    if(!$script:token){throw "Backend not restarted for $version"}
    $actual=(Invoke-TestAPI 'info').Version
    if($actual -ne $version){throw "Backend version $actual instead of $version"}
    $expected=Get-Content "$qa/$version/payload/desktop-client-info.json" -Raw|ConvertFrom-Json
    Test-HamsterDesktopRuntime "$app/desktop-runtime" $version $expected.SHA256
    foreach($name in 'hamster-toolbox.exe','hamster-toolbox-desktop.exe','release-info.json','tools-manifest.json'){
        if((Get-FileHash "$app/$name").Hash -ne (Get-FileHash "$qa/$version/payload/$name").Hash){throw "Wrong installed $name"}
    }
    Write-Output "Verified running v$actual and all target binaries"
}
function Start-TestBackend($version){
    $null=Start-Process "$app/hamster-toolbox.exe" -ArgumentList ('-no-open -data "'+$profileDir+'"') -WorkingDirectory $app -WindowStyle Hidden -PassThru
    Wait-TestBackend $version
}
function Stop-TestBackend {
    if ($script:token){
        $null=Invoke-TestAPI 'desktop-client' @{Action='exit'}
        $script:token=''
        Start-Sleep -Seconds 1
    }
}
function Wait-TestUpdate {
    for($i=0;$i -lt 300;$i++){
        $state=Invoke-TestAPI 'application-update' @{Action='status'}
        if(!$state.Busy){return $state}
        Start-Sleep -Milliseconds 200
    }
    throw 'Update check timed out'
}
function Receive-TestPackage($target,$kind){
    $state=Wait-TestUpdate
    if(!$state.Supported){throw "Unsupported QA build: $($state.Message)"}
    $null=Invoke-TestAPI 'application-update' @{Action='download'}
    $state=Wait-TestUpdate
    if(!$state.Ready -or $state.Version -ne $target){throw "No package: $($state.Message)"}
    $cache="$profileDir/application-update"
    $meta=Get-Content "$cache/prepared.json" -Raw|ConvertFrom-Json
    $manifest=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($meta.Manifest))|ConvertFrom-Json
    $file=if($kind -eq 1){'setup.exe'}else{'components.zip'}
    if($manifest.schema -ne $kind -or $manifest.sha256 -ne (Get-FileHash "$cache/$file").Hash){throw "Wrong package or hash: $($manifest.asset)"}
    Write-Output "Verified download $($manifest.asset) ($($manifest.size) bytes)"
}
function Test-TaskProtection {
    $folder=Join-Path $qa 'rename-test'
    New-Item -ItemType Directory -Path $folder|Out-Null
    $count=700
    for($i=1;$i -le $count;$i++){Write-TestText "$folder/old$i.txt" "payload-$i"}
    $c=Invoke-TestAPI 'defaults'
    $c.Tool='rename';$c.Root=$folder;$c.Find='old';$c.Replace='new';$c.Dirs=$false;$c.Files=$true;$c.Recursive=$false
    $null=Invoke-TestAPI 'plan' $c
    for($i=0;$i -lt 120;$i++){
        $st=Invoke-TestAPI 'state' @{Summary=$true;OmitLogs=$true}
        if($st.Status -ne 'scanning'){break}
        Start-Sleep -Milliseconds 100
    }
    if($st.Status -ne 'ready' -or $st.Total -ne $count){throw "Plan: $($st.Status) $($st.Total) $($st.Error)"}
    $null=Invoke-TestAPI 'execute' @{PlanID=$st.PlanID}
    $scheduled=Invoke-TestAPI 'application-update' @{Action='schedule'}
    $check=Invoke-TestAPI 'desktop-client' @{Action='exit-check';InstallUpdate=$true}
    $reservation=Invoke-TestAPI 'desktop-client' @{Action='reserve-update';UpdateIntent='scheduled'}
    if(!$scheduled.Scheduled -or $scheduled.CanInstall -or $check.CanExit -or $reservation.Lease){throw 'Upgrade not blocked during rename'}
    for($i=0;$i -lt 300;$i++){
        $st=Invoke-TestAPI 'state' @{Summary=$true;OmitLogs=$true}
        if($st.Status -ne 'running'){break}
        Start-Sleep -Milliseconds 100
    }
    if($st.Status -ne 'finished' -or $st.Result.Success -ne $count){throw "Rename failed $($st.Status) $($st.Error)"}
    for($i=1;$i -le $count;$i++){
        if([IO.File]::ReadAllText("$folder/new$i.txt") -ne "payload-$i"){throw "Changed file $i"}
    }
    $res=Invoke-TestAPI 'desktop-client' @{Action='reserve-update';UpdateIntent='scheduled'}
    if(!$res.Lease -or !(Invoke-TestAPI 'desktop-client' @{Action='cancel-update-exit';UpdateLease=$res.Lease}).OK){throw 'Cancellation failed'}
    $state=Invoke-TestAPI 'application-update' @{Action='cancel-schedule'}
    if($state.Scheduled -or !$state.CanInstall){throw 'Reservation not released'}
    Write-Output "PASS: upgrade blocked while renaming, all $count files verified, cancelled reservation released"
}
function Test-CaptionProtection([string]$intent=''){
    # Between video segments there is no active HTTP request or inference
    # worker. The batch itself must still veto the installer and tray exit.
    $batch=(Invoke-TestAPI 'captions' @{Action='batch-start'}).Batch
    if(!$batch){throw 'Missing caption batch token'}
    try{
        $null=Invoke-TestAPI 'captions' @{Action='batch-ping';Batch=$batch}
        $status=Invoke-TestAPI 'application-update' @{Action='status'}
        $normal=Invoke-TestAPI 'desktop-client' @{Action='exit-check'}
        $update=Invoke-TestAPI 'desktop-client' @{Action='exit-check';InstallUpdate=$true}
        $reservation=Invoke-TestAPI 'desktop-client' @{Action='reserve-update';UpdateIntent=$intent}
        if($reservation.Lease){
            $null=Invoke-TestAPI 'desktop-client' @{Action='cancel-update-exit';UpdateLease=$reservation.Lease}
            throw 'Reserved an upgrade during caption generation'
        }
        if(!$status.Ready -or $status.CanInstall -or $normal.CanExit -or $update.CanExit){throw 'Caption batch did not block exit'}
    }finally{
        $null=Invoke-TestAPI 'captions' @{Action='batch-end';Batch=$batch}
    }
    if(!(Invoke-TestAPI 'application-update' @{Action='status'}).CanInstall){throw 'Caption hold was not released'}
    Write-Output 'PASS: exit and upgrade blocked between caption requests, then released'
}
function Test-CaptionData([switch]$After){
    $baseDir=Join-Path $profileDir '字幕 models'
    $models=Join-Path $baseDir 'ai-subtitles'
    $cache=Join-Path $profileDir 'caption-cache'
    if(!$After){
        New-Item -ItemType Directory -Path $baseDir -Force|Out-Null
        $state=Invoke-TestAPI 'captions' @{Action='location';Path=$baseDir}
        $state.Options.Language='ja'
        $state.Options.Target='zh'
        $state.Options.Device='cpu'
        $null=Invoke-TestAPI 'captions' @{Action='save';Options=$state.Options}
        # Only write sentinels in the isolated QA profile.
        New-Item -ItemType Directory -Path $cache -Force|Out-Null
        foreach($dir in $models,$cache){Write-TestText (Join-Path $dir 'qa-retain.bin') $id}
    }
    $state=Invoke-TestAPI 'captions' @{Action='settings'}
    if($state.Root -ne $models -or $state.Cache -ne $cache -or $state.Options.Language -ne 'ja' -or
       $state.Options.Target -ne 'zh' -or $state.Options.Device -ne 'cpu'){throw 'Caption preferences or folder changed'}
    foreach($dir in $models,$cache){
        if([IO.File]::ReadAllText((Join-Path $dir 'qa-retain.bin')) -ne $id){throw 'Caption data changed'}
    }
    if($After){Write-Output 'PASS: caption preferences, custom model folder and cache retained'}
}
function Invoke-TestUpgrade($target,[switch]$Legacy,[switch]$Damaged){
    $body=@{Action='exit';InstallUpdate=$true}
    if(!$Legacy){
        $schedule=Invoke-TestAPI 'application-update' @{Action='schedule'}
        $reserve=Invoke-TestAPI 'desktop-client' @{Action='reserve-update';UpdateIntent='scheduled'}
        if(!$reserve.Lease){throw 'Failed to reserve'}
        $body.UpdateLease=$reserve.Lease
        $body.BackgroundUpdate=$true
    }
    $file="$profileDir/application-update/result.json"
    if(Test-Path $file){Remove-Item -LiteralPath $file}
    $null=Invoke-TestAPI 'desktop-client' $body
    $script:token=''
    Wait-TestBackend $target
    $result=Get-Content $file -Raw -Encoding utf8|ConvertFrom-Json
    if($result.Success -eq [bool]$Damaged){throw "Unexpected upgrade result: $($result.Message)"}
    if($Damaged -and $result.Message -notmatch '校验'){throw "Unexpected rejection: $($result.Message)"}
    Write-Output "PASS: installer success=$($result.Success) restarted v$target"
}
function Test-InstalledUpdates {
    $app="$qa/installed toolbox"
    $profileDir="$qa/upgrade profile"
    New-Item -ItemType Directory -Path $profileDir|Out-Null
    Write-TestText "$profileDir/qa-profile" $id
    Set-TestRelease '0.3.6'
    $installer="$assets/hamster-toolbox-0.3.5-windows-x64-$stamp-setup.exe"
    $p=Start-Process $installer -ArgumentList ('/VERYSILENT /NORESTART /SUPPRESSMSGBOXES /NOICONS /TASKS="" /DIR="'+$app+'"') -WindowStyle Hidden -Wait -PassThru
    if($p.ExitCode){throw "Initial install failed $($p.ExitCode)"}
    try{
        Start-TestBackend '0.3.5'
        $password=[guid]::NewGuid().ToString('N')
        $created=Invoke-TestAPI 'notes/create' @{Password=$password;NoExample=$true}
        $note=(Invoke-TestAPI 'notes/save' @{Note=@{Title='test';Markdown='sample'}} $created.Session).Note
        $attachment=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('test attachment'))
        $null=Invoke-TestAPI 'notes/attachment-add' @{Note=$note;Name='test.txt';Content=$attachment} $created.Session
        $null=Invoke-TestAPI 'ui-settings' @{FontScale=110}
        Receive-TestPackage '0.3.6' 1
        Set-TestRelease '0.3.7'
        Invoke-TestUpgrade '0.3.6' -Legacy
        $downloaded=Wait-TestUpdate
        $native=Invoke-TestAPI 'state' @{Summary=$true;NativeLanguage=$true}
        if($downloaded.Mode -ne 'download' -or !$downloaded.Ready -or !$downloaded.PromptID -or $native.UpdatePrompt -ne $downloaded.PromptID -or $native.UpdateIntent){
            throw "Expected a verified update awaiting confirmation: $($downloaded.Message)"
        }
        Write-Output 'PASS: default download prompts without requesting an automatic exit'
        Receive-TestPackage '0.3.7' 1
        Test-TaskProtection
        Test-CaptionProtection
        Test-CaptionData
        Invoke-TestUpgrade '0.3.7'
        Test-CaptionData -After
        $unlocked=Invoke-TestAPI 'notes/unlock' @{Password=$password}
        if($unlocked.Notes[0].Markdown -ne 'sample' -or (Invoke-TestAPI 'settings').FontScale -ne 110){throw 'Data lost'}
        $content=Invoke-TestAPI 'notes/attachment-read' @{Note=$unlocked.Notes[0];AttachmentID=$unlocked.Notes[0].Attachments[0].ID} $unlocked.Session
        if($content.Content -ne $attachment){throw 'Lost encrypted attachment'}
        Write-Output 'PASS: settings, encrypted note and attachment retained across both upgrades'
    }finally{
        Stop-TestBackend
        if(Test-Path "$app/unins000.exe"){
            $p=Start-Process "$app/unins000.exe" -ArgumentList '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART' -WindowStyle Hidden -Wait -PassThru
            if($p.ExitCode){throw 'Uninstall failed'}
        }
    }
}
function Test-PortableUpdates {
    $app="$qa/portable toolbox"
    $profileDir="$qa/portable profile"
    Copy-Item -LiteralPath "$qa/0.3.6/payload" -Destination $app -Recurse
    New-Item -ItemType Directory -Path $profileDir|Out-Null
    Write-TestText "$profileDir/qa-profile" $id
    Set-TestRelease '0.3.7'
    try{
        Start-TestBackend '0.3.6'
        Receive-TestPackage '0.3.7' 3
        Test-CaptionData
        $zip=[IO.File]::OpenWrite("$profileDir/application-update/components.zip")
        try{$zip.WriteByte(0)}finally{$zip.Dispose()}
        Invoke-TestUpgrade '0.3.6' -Damaged
        Test-CaptionData -After
        Receive-TestPackage '0.3.7' 2
        Invoke-TestUpgrade '0.3.7'
        Test-CaptionData -After
        Stop-TestBackend
        $app="$qa/portable small"
        $profileDir="$qa/portable small profile"
        Copy-Item -LiteralPath "$qa/0.3.6/payload" -Destination $app -Recurse
        New-Item -ItemType Directory -Path $profileDir|Out-Null
        Write-TestText "$profileDir/qa-profile" $id
        Start-TestBackend '0.3.6'
        Receive-TestPackage '0.3.7' 3
        Invoke-TestUpgrade '0.3.7'
    }finally{Stop-TestBackend}
}

function Test-AutomaticMode($mode) {
    $app="$qa/portable $mode"
    $profileDir="$qa/$mode profile"
    Copy-Item -LiteralPath "$qa/0.3.6/payload" -Destination $app -Recurse
    New-Item -ItemType Directory -Path $profileDir|Out-Null
    Write-TestText "$profileDir/qa-profile" $id
    Set-TestRelease '0.3.7'
    try{
        Start-TestBackend '0.3.6'
        $null=Wait-TestUpdate
        $null=Invoke-TestAPI 'application-update' @{Action='mode';Mode=$mode}
        $state=Wait-TestUpdate
        if(!$state.Ready -or $state.Mode -ne $mode -or $state.Version -ne '0.3.7'){throw "Automatic download failed: $($state.Message)"}
        $idle=$mode -eq 'idle'
        $intent=if($idle){'idle'}else{''}
        Test-CaptionProtection $intent
        $check=Invoke-TestAPI 'desktop-client' @{Action='exit-check';InstallUpdate=$idle}
        if(!$check.CanExit -or !$check.Updating){throw 'Update not detected on exit'}
        $lease=(Invoke-TestAPI 'desktop-client' @{Action='reserve-update';UpdateIntent=$intent}).Lease
        if(!$lease){throw 'No lease for automatic mode'}
        $null=Invoke-TestAPI 'desktop-client' @{Action='exit';UpdateLease=$lease;InstallUpdate=$idle;BackgroundUpdate=$idle}
        $script:token=''
        $resultFile="$profileDir/application-update/result.json"
        for($i=0;$i -lt 450 -and !(Test-Path $resultFile);$i++){Start-Sleep -Milliseconds 200}
        $result=Get-Content $resultFile -Raw -Encoding utf8|ConvertFrom-Json
        if(!$result.Success -or $result.Asset -notlike '*-app.zip'){throw "Automatic install failed: $($result.Message)"}
        if($idle){
            Wait-TestBackend '0.3.7'
        }else{
            Start-Sleep -Seconds 2
            if((Test-Path "$profileDir/qa-url") -or (Get-Process hamster-toolbox* -ErrorAction SilentlyContinue | Where-Object {$_.Path -like "$app\*"})){throw 'Unexpected restart after exit'}
            Start-TestBackend '0.3.7'
        }
        if((Wait-TestUpdate).Mode -ne $mode){throw 'Upgrade mode lost'}
        Write-Output "PASS: $mode automatic download, upgrade, restart policy and settings"
    }finally{Stop-TestBackend}
}
$feed=$null
$script:token=''
Push-Location $repo
try{
    Set-TestRelease '0.3.6'
    $feed=Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList ('"'+$repo+'/tests/update-test-feed.cjs" "'+$qa+'"') -WindowStyle Hidden -PassThru -RedirectStandardError "$qa/feed.err"
    for($i=0;$i -lt 80 -and !(Test-Path "$qa/port");$i++){Start-Sleep -Milliseconds 100}
    $origin='http://127.0.0.1:'+[int](Get-Content "$qa/port")
    Initialize-TestBuild
    Test-InstalledUpdates | Tee-Object "$qa/installed.log"
    Test-PortableUpdates | Tee-Object "$qa/portable.log"
    Test-AutomaticMode 'idle' | Tee-Object "$qa/idle.log"
    Test-AutomaticMode 'on-exit' | Tee-Object "$qa/on-exit.log"
    Write-Output 'PASS: signed installer and portable upgrades'
}finally{
    if($feed -and !$feed.HasExited){Stop-Process -InputObject $feed}
    if(Test-Path -LiteralPath $key){Remove-Item -LiteralPath $key}
    $env:CGO_ENABLED=$originalCGO
    Pop-Location
}
