function Update-HamsterLocalRelease([string]$Repository,[string]$Payload) {
    $root=[IO.Path]::GetFullPath($Repository).TrimEnd('\','/')
    $source=[IO.Path]::GetFullPath($Payload).TrimEnd('\','/')
    $names=@('hamster-toolbox.exe','hamster-toolbox-desktop.exe','desktop-runtime','desktop-client-info.json')
    $targets=@($names|ForEach-Object {Join-Path $root $_})
    $runtimeProgram=Join-Path $root 'desktop-runtime\hamster-desktop-client.exe'
    $active=@(Get-CimInstance Win32_Process | Where-Object {$_.ExecutablePath -in @($targets[0],$targets[1],$runtimeProgram)})
    if($active.Count){Write-Host 'Local toolbox/runtime is running. Release files are ready; local replacement was skipped.';return $false}
    $transaction=Join-Path $root ('work\local-release-'+[guid]::NewGuid().ToString('N'))
    $stage=Join-Path $transaction 'new';$backup=Join-Path $transaction 'previous'
    # All directory moves/removals below are confined to these explicit roots.
    foreach($name in $names){
        $from=[IO.Path]::GetFullPath((Join-Path $source $name));$to=[IO.Path]::GetFullPath((Join-Path $root $name))
        if(-not $from.StartsWith($source+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase) -or -not $to.StartsWith($root+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Unsafe local release path.'}
        $item=Get-Item -LiteralPath $from -Force -ErrorAction Stop
        if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Release items cannot be links.'}
        if(Test-Path -LiteralPath $to){if((Get-Item -LiteralPath $to -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Local release destination cannot be a link.'}}
    }
    if(-not ([IO.Path]::GetFullPath($transaction)).StartsWith((Join-Path $root 'work')+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Unsafe release transaction path.'}
    New-Item -ItemType Directory -Path $stage,$backup -Force|Out-Null
    foreach($name in $names){Copy-Item -LiteralPath (Join-Path $source $name) -Destination (Join-Path $stage $name) -Recurse -ErrorAction Stop}
    $saved=@();$installed=@()
    try {
        # Remove launchers first; install them last after the matching runtime.
        foreach($name in $names){$target=Join-Path $root $name;if(Test-Path -LiteralPath $target){Move-Item -LiteralPath $target -Destination (Join-Path $backup $name) -ErrorAction Stop;$saved+=,$name}}
        foreach($name in @('desktop-runtime','desktop-client-info.json','hamster-toolbox.exe','hamster-toolbox-desktop.exe')){Move-Item -LiteralPath (Join-Path $stage $name) -Destination (Join-Path $root $name) -ErrorAction Stop;$installed+=,$name}
    } catch {
        foreach($name in $installed){$target=[IO.Path]::GetFullPath((Join-Path $root $name));if(-not $target.StartsWith($root+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Unsafe rollback target.'};Remove-Item -LiteralPath $target -Recurse -Force}
        foreach($name in $saved){Move-Item -LiteralPath (Join-Path $backup $name) -Destination (Join-Path $root $name) -ErrorAction Stop}
        throw
    }
    Write-Host ('Local launchers, runtime and runtime manifest updated together. Previous files: '+$backup)
    return $true
}
