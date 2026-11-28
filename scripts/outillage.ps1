# Variante Windows de scripts/outillage.sh : même travail, par le bash de Git pour Windows
# (Claude Code s'en sert déjà sous Windows). Mêmes options :
#
#   .\scripts\outillage.ps1
#   .\scripts\outillage.ps1 --verifier
#   .\scripts\outillage.ps1 --tests --ssh root@hote:/chemin/claude-remote
#
# Si PowerShell refuse les scripts : powershell -ExecutionPolicy Bypass -File .\scripts\outillage.ps1
$ErrorActionPreference = 'Stop'

$candidats = @(
    $env:CLAUDE_CODE_GIT_BASH_PATH,
    (Join-Path $env:ProgramFiles 'Git\bin\bash.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'Git\bin\bash.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\Git\bin\bash.exe')
)
$git = Get-Command git.exe -ErrorAction SilentlyContinue
if ($git) { $candidats += (Join-Path (Split-Path (Split-Path $git.Source)) 'bin\bash.exe') }
$bash = $candidats | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $bash) {
    Write-Error "bash de Git pour Windows introuvable. Installer Git (https://git-scm.com) ou définir CLAUDE_CODE_GIT_BASH_PATH."
}

$script = Join-Path $PSScriptRoot 'outillage.sh'
& $bash $script @args
exit $LASTEXITCODE
