# Optional Windows x64 runtime. Install alongside the launchers, never in system Python.
[CmdletBinding()]
param([switch]$CpuOnly, [switch]$SmallOnly)
$ErrorActionPreference='Stop'
$repo=Split-Path -Parent $PSScriptRoot
$dest=Join-Path $repo 'ai-subtitles'
if(Test-Path -LiteralPath $dest){throw "Directory already exists. Keep your current components or move them aside first: $dest"}
$stage=Join-Path $repo ('work\cc-'+[guid]::NewGuid().ToString('N'))
$payload=Join-Path $stage 'ai-subtitles'
New-Item -ItemType Directory -Path $payload -Force|Out-Null
function Get-CaptionAsset([string]$Url,[string]$File,[string]$Hash){
    & curl.exe --proto '=https' --proto-redir '=https' -fSL --retry 3 $Url -o $File
    if($LASTEXITCODE -or (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash -ne $Hash){throw "Download or checksum error: $File"}
}
$py=Join-Path $payload 'py'
Get-CaptionAsset 'https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip' "$stage\python.zip" '4ACBED6DD1C744B0376E3B1CF57CE906F9DC9E95E68824584C8099A63025A3C3'
Get-CaptionAsset 'https://files.pythonhosted.org/packages/44/3c/d717024885424591d5376220b5e836c2d5293ce2011523c9de23ff7bf068/pip-25.3-py3-none-any.whl' "$stage\pip.zip" '9655943313A94722B7774661C21049070F6BBB0A1516BF02F7C8D5D9201514CD'
Expand-Archive -LiteralPath "$stage\python.zip" -DestinationPath $py
Expand-Archive -LiteralPath "$stage\pip.zip" -DestinationPath $py -Force
foreach($group in 'py','gpu'){
    if($CpuOnly -and $group -eq 'gpu'){continue}
    & "$py\python.exe" -I -B -m pip install --isolated --disable-pip-version-check --no-cache-dir --no-warn-script-location --only-binary=:all: --require-hashes --no-deps --target "$payload\$group" -r "$repo\captions\requirements-$group.txt"
    if($LASTEXITCODE){throw "Failed installing $group"}
}
foreach($model in (Get-Content -LiteralPath "$repo\captions\models.json" -Raw|ConvertFrom-Json)){
    if($model.name -notin 'small','turbo','m2m' -or ($SmallOnly -and $model.name -eq 'turbo')){continue}
    $folder=Join-Path $payload $model.name
    New-Item -ItemType Directory -Path $folder|Out-Null
    foreach($file in $model.files.PSObject.Properties){
        Get-CaptionAsset "https://huggingface.co/$($model.repo)/resolve/$($model.revision)/$($file.Name)" (Join-Path $folder $file.Name) $file.Value
    }
}
& "$py\python.exe" -I -B -c 'import faster_whisper, sentencepiece, opencc'
if($LASTEXITCODE){throw 'Runtime check failed'}
if((Resolve-Path -LiteralPath $payload).Path -ne "$stage\ai-subtitles" -or (Test-Path -LiteralPath $dest)){throw 'Unexpected component path'}
Move-Item -LiteralPath $payload -Destination $dest
Write-Output "Offline captions ready at $dest"
