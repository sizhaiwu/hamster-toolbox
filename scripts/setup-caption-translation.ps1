# Optional local Japanese translation. Read the HY-MT license before installing.
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$repo=Split-Path -Parent $PSScriptRoot
$py=Join-Path $repo 'ai-subtitles\py\python.exe'
$dest=Join-Path $repo 'ai-subtitles\mt'
if(!(Test-Path -LiteralPath $py)){throw 'Install the base caption runtime first.'}
if(Test-Path -LiteralPath $dest){throw 'Translation components already exist.'}
$stage=Join-Path $repo ('work\mt-'+[guid]::NewGuid().ToString('N'))
$payload=Join-Path $stage 'mt'
New-Item -ItemType Directory -Path $payload -Force|Out-Null
function Get-TranslationAsset([string]$Url,[string]$File,[string]$Hash){
    & curl.exe --proto '=https' --proto-redir '=https' -fSL --retry 3 $Url -o $File
    if($LASTEXITCODE -or (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash -ne $Hash){throw "Download or checksum error: $File"}
}
$remote='https://huggingface.co/tencent/HY-MT1.5-1.8B-GGUF/resolve/265b2e615a7dc9b06c435dc878829ad99a512ba2'
Get-TranslationAsset "$remote/License.txt" "$payload\License.txt" 'D7D9DB858500AC9073F4B5DECEF8E208454357226F535F65079CE4376047569F'
$weights='HY-MT1.5-1.8B-Q6_K.gguf'
Get-TranslationAsset "$remote/$weights" "$payload\$weights" 'c3819200ab9a79cb29b9a05ce8920e2eb01ae7ce520094fc5b57356494f3c641'
& $py -I -B -m pip install --isolated --disable-pip-version-check --no-cache-dir --only-binary=:all: --require-hashes --no-deps --target $payload -r "$repo\captions\requirements-mt.txt"
if($LASTEXITCODE){throw 'Translation dependencies failed'}
$wheel='llama_cpp_python-0.3.38-py3-none-win_amd64.whl'
$base='https://github.com/abetlen/llama-cpp-python/releases/download/v0.3.38'
Get-TranslationAsset "$base-vulkan/$wheel" "$stage\$wheel" '8FF57108F7D4F5FE52B5C258A845A351DB497F220F8257EEE75C6191F408A065'
& $py -I -B -m pip install --isolated --disable-pip-version-check --no-deps --no-index --target $payload "$stage\$wheel"
if($LASTEXITCODE){throw 'Translation GPU engine failed'}
if((Resolve-Path -LiteralPath $payload).Path -ne "$stage\mt" -or (Test-Path -LiteralPath $dest)){throw 'Unexpected component path'}
Move-Item -LiteralPath $payload -Destination $dest
Write-Output "Local Japanese translation ready at $dest"
