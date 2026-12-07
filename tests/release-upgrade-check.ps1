[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$OldPayload,[Parameter(Mandatory=$true)][string]$NewPayload,[string]$ISCC='')
$ErrorActionPreference='Stop'
$repo=Split-Path -Parent $PSScriptRoot
. (Join-Path $repo 'release\installer-support.ps1')
. (Join-Path $repo 'release\desktop-bundle-support.ps1')
$compiler=Resolve-InnoCompiler $ISCC $repo
$id=[guid]::NewGuid().ToString('N')
$qa=Join-Path $repo ('work\upgrade-qa-'+$id)
$app=Join-Path $qa 'installed';$data=Join-Path $qa 'profile';$original=Join-Path $qa 'before-upgrade';$rollback=Join-Path $qa 'rollback-profile'
$registry='Software\HamsterToolbox\UpgradeQA-'+$id
New-Item -ItemType Directory -Path $qa,$data -Force|Out-Null
$template=Get-Content (Join-Path $repo 'release\hamster-toolbox.iss') -Raw -Encoding UTF8
$template=$template.Replace('AppId=HamsterToolbox',('AppId=HamsterUpgradeQA-'+$id)).Replace('AppMutex=Local\HamsterToolbox.Running',('AppMutex=Local\HamsterUpgradeQA.'+$id)).Replace('Software\Microsoft\Windows\CurrentVersion\Run',$registry)
if($template.Contains('AppId=HamsterToolbox') -or $template.Contains('Software\Microsoft\Windows\CurrentVersion\Run')){throw 'Installer isolation failed.'}
[IO.File]::WriteAllText((Join-Path $qa 'qa.iss'),$template,[Text.UTF8Encoding]::new($true))
Copy-Item -LiteralPath (Join-Path $repo 'release\installer') -Destination (Join-Path $qa 'installer') -Recurse
$oldInfo=Get-Content (Join-Path $OldPayload 'desktop-client-info.json') -Raw|ConvertFrom-Json
$newInfo=Get-Content (Join-Path $NewPayload 'desktop-client-info.json') -Raw|ConvertFrom-Json
foreach($entry in @(@{Name='old';Payload=$OldPayload;Info=$oldInfo},@{Name='new';Payload=$NewPayload;Info=$newInfo})){
    Test-HamsterDesktopRuntime (Join-Path $entry.Payload 'desktop-runtime') $entry.Info.Version $entry.Info.SHA256
    $numeric=([regex]::Match($entry.Info.Version,'^\d+\.\d+\.\d+').Value)+'.0'
    & $compiler '/Qp' ('/DPayload='+$entry.Payload) ('/DAppVersion='+$entry.Info.Version) ('/DNumericVersion='+$numeric) ('/DBrandIcon='+(Join-Path $repo 'web\favicon.ico')) ('/DOutputDir='+$qa) ('/DOutputName='+$entry.Name) (Join-Path $qa 'qa.iss') *> (Join-Path $qa ($entry.Name+'-compile.log'))
    if($LASTEXITCODE -ne 0){throw ('Isolated '+$entry.Name+' installer compilation failed.')}
}
$script:backend=$null;$script:base='';$script:token='';$script:sequence=0
function Install-QA([string]$Name,[bool]$MustBlock=$false){
    $p=Start-Process -FilePath (Join-Path $qa ($Name+'.exe')) -ArgumentList @('/CURRENTUSER','/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/NOICONS','/TASKS=""',('/DIR="'+$app+'"')) -WindowStyle Hidden -Wait -PassThru
    if($MustBlock){if($p.ExitCode -eq 0){throw 'Installer replaced a running toolbox.'}}elseif($p.ExitCode -ne 0){throw ('Installer failed: '+$p.ExitCode)}
}
function Start-QA([string]$Profile,[string]$Version){
    $script:sequence++;$log=Join-Path $qa ('startup-'+$script:sequence+'.log')
    $script:backend=Start-Process -FilePath (Join-Path $app 'hamster-toolbox.exe') -ArgumentList @('-no-open','-data',('"'+$Profile+'"')) -WindowStyle Hidden -PassThru -RedirectStandardOutput $log -RedirectStandardError (Join-Path $qa ('stderr-'+$script:sequence+'.log'))
    for($i=0;$i -lt 150;$i++){
        $text=Get-Content $log -Raw -ErrorAction SilentlyContinue
        if($text){$match=[regex]::Match([string]$text,'http://127\.0\.0\.1:\d+/\?session=([a-f0-9]+)');if($match.Success){$script:base=$match.Value.Split('?')[0];$script:token=$match.Groups[1].Value;break}}
        Start-Sleep -Milliseconds 100
    }
    if(-not $script:token -or $script:backend.HasExited){throw 'Installed backend failed to start.'}
    if((Call-QA 'info').Version -ne $Version){throw 'Installed binary version mismatch.'}
}
function Call-QA([string]$Route,$Body=@{},[string]$Notes=''){
    $headers=@{'X-Toolbox-Token'=$script:token};if($Notes){$headers['X-Notes-Session']=$Notes}
    return Invoke-RestMethod -Uri ($script:base+'api/'+$Route) -Method Post -Headers $headers -ContentType 'application/json' -Body ($Body|ConvertTo-Json -Depth 16 -Compress)
}
function Stop-QA {
    if($script:backend -and -not $script:backend.HasExited){$null=Call-QA 'desktop-client' @{Action='exit'};if(-not $script:backend.WaitForExit(15000)){throw 'Backend did not exit cleanly.'}}
    $script:backend=$null;$script:token='';$script:base=''
}
$checks=@()
try{
    Install-QA 'old';Start-QA $data $oldInfo.Version
    $password='synthetic-upgrade-qa-passphrase'
    $created=Call-QA 'notes/create' @{Password=$password;NoExample=$true}
    $note=(Call-QA 'notes/save' @{Note=@{Title='Upgrade fixture';Markdown='Preserve encrypted note across upgrade'}} $created.Session).Note
    $attachment=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('SYNTHETIC-UPGRADE-ATTACHMENT'))
    $note=(Call-QA 'notes/attachment-add' @{Note=$note;Name='fixture.txt';Content=$attachment} $created.Session).Note
    $null=Call-QA 'ui-settings' @{FontScale=110}
    $null=Call-QA 'notes/export' @{} $created.Session
    $oldHash=(Get-FileHash (Join-Path $app 'hamster-toolbox.exe')).Hash
    Install-QA 'new' $true
    if($script:backend.HasExited -or (Get-FileHash (Join-Path $app 'hamster-toolbox.exe')).Hash -ne $oldHash){throw 'Blocked upgrade affected the running installation.'}
    $checks+='Running installation blocks replacement without terminating its process'
    Stop-QA;Copy-Item -LiteralPath $data -Destination $original -Recurse
    Install-QA 'new'
    Test-HamsterDesktopRuntime (Join-Path $app 'desktop-runtime') $newInfo.Version $newInfo.SHA256
    Start-QA $data $newInfo.Version
    $unlocked=Call-QA 'notes/unlock' @{Password=$password}
    if($unlocked.Notes[0].Markdown -ne 'Preserve encrypted note across upgrade' -or (Call-QA 'settings').FontScale -ne 110){throw 'Upgrade lost note content or settings.'}
    $content=Call-QA 'notes/attachment-read' @{Note=$unlocked.Notes[0];AttachmentID=$unlocked.Notes[0].Attachments[0].ID} $unlocked.Session
    if($content.Content -ne $attachment){throw 'Upgrade lost the encrypted attachment.'}
    if((Call-QA 'desktop-client' @{Action='status'}).Mode -ne 'desktop'){throw 'Installed desktop default was lost.'}
    $checks+='Old-to-new upgrade preserves settings, encrypted notes, attachments and integrated runtime'
    Stop-QA;Install-QA 'new';Start-QA $data $newInfo.Version
    if((Call-QA 'notes/unlock' @{Password=$password}).Notes[0].Markdown -ne 'Preserve encrypted note across upgrade'){throw 'Reinstall lost notes.'}
    Stop-QA;$checks+='Reinstallation succeeds and preserves user data'
    Copy-Item -LiteralPath $original -Destination $rollback -Recurse
    Install-QA 'old';Start-QA $rollback $oldInfo.Version
    if((Call-QA 'notes/unlock' @{Password=$password}).Notes[0].Markdown -ne 'Preserve encrypted note across upgrade'){throw 'Rollback with the original backup failed.'}
    Stop-QA;$checks+='Rollback using the pre-upgrade complete data snapshot succeeds'
    Install-QA 'new'
    $vault=Join-Path $data 'private-notes\vault.json';$before=(Get-FileHash $vault).Hash
    $p=Start-Process -FilePath (Join-Path $app 'unins000.exe') -ArgumentList '/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART' -WindowStyle Hidden -Wait -PassThru
    if($p.ExitCode -ne 0){throw 'Uninstall failed.'}
    for($i=0;$i -lt 100 -and (Test-Path (Join-Path $app 'desktop-runtime'));$i++){Start-Sleep -Milliseconds 100}
    if((Test-Path (Join-Path $app 'desktop-runtime')) -or (Get-FileHash $vault).Hash -ne $before){throw 'Uninstall left runtime files or changed user data.'}
    $checks+='Uninstall removes runtime and retains the complete user data directory'
    @{Passed=$true;OldVersion=$oldInfo.Version;NewVersion=$newInfo.Version;Checks=$checks;Scope='Same payload and installer template; isolated AppId, registry and profile'}|ConvertTo-Json -Depth 6|Set-Content (Join-Path $qa 'result.json')
    Write-Output ('PASS release lifecycle: '+$qa)
}finally{
    if($script:backend -and -not $script:backend.HasExited){try{Stop-QA}catch{if((Get-Process -Id $script:backend.Id -ErrorAction SilentlyContinue).Path -eq (Join-Path $app 'hamster-toolbox.exe')){Stop-Process -Id $script:backend.Id}}}
    if(Test-Path (Join-Path $app 'unins000.exe')){Start-Process -FilePath (Join-Path $app 'unins000.exe') -ArgumentList '/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART' -WindowStyle Hidden -Wait|Out-Null}
    [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($registry,$false)
}
