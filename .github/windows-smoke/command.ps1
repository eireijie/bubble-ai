# The app's `bubble-ai` command (apps/desktop/src/commands.cjs) on a real Windows computer: a new terminal finds it,
# and the person's own Path is as they left it but for the one folder in front. Used by windows-smoke.yml.
#   command.ps1 before    before the app first runs: gives the person a Path with things worth keeping
#   command.ps1 after     once it has run (drive.mjs)
param([Parameter(Mandatory)][ValidateSet('before', 'after')][string]$When)
$ErrorActionPreference = 'Stop'
$bin = Join-Path $env:USERPROFILE '.local\bin'
$cmd = Join-Path $bin 'bubble-ai.cmd'
$entry = Join-Path $bin 'bubble-ai-entry.ps1'
$note = Join-Path $env:RUNNER_TEMP 'path-before.txt'
# kept here: the BUBBLE_ variables go before the new terminals are tried
$exe = $env:BUBBLE_EXE

function Fail($why) { Write-Host "FAILED: $why"; exit 1 }
function Pass($what) { Write-Host "PASS: $what" }

# the value as it's written, %VARS% and all, and its type
function Read-Path {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
  try { @{ Text = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames'); Kind = [string]$key.GetValueKind('Path') } }
  finally { $key.Close() }
}
function Write-Path($text) {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
  try { $key.SetValue('Path', $text, 'ExpandString') } finally { $key.Close() }
}

if ($When -eq 'before') {
  if (Test-Path $cmd) { Fail "$cmd is there before the app ran" }
  $own = [string][Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames')
  # a variable, a space, an entry that isn't there, letters outside English and an empty entry at the end
  Write-Path ('%USERPROFILE%\bubble check;C:\Own Tools\bin;D:\gone;C:\Wérkzeug;' + $(if ($own) { $own.TrimEnd(';') + ';' }))
  (Read-Path).Text | Set-Content -NoNewline -Encoding utf8 $note
  Write-Host "Path before: $((Read-Path).Text)"
  exit 0
}

$before = Get-Content -Raw -Encoding utf8 $note

# everything that runs from the app's folder, as its updater looks for it
function Close-App {
  $dir = (Split-Path $exe) + '\'
  Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($dir, 'OrdinalIgnoreCase') } | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep 3
}
# open the app until it has written its command again, and a little longer for the Path
function Open-App {
  Remove-Item -Force -ErrorAction SilentlyContinue $cmd, $entry
  Start-Process -FilePath $exe
  for ($i = 0; $i -lt 120 -and -not (Test-Path $cmd); $i++) { Start-Sleep 1 }
  if (-not (Test-Path $cmd)) { Close-App; Fail "the app didn't write $cmd in two minutes" }
  Start-Sleep 10
  Close-App
}

Close-App
foreach ($file in $cmd, $entry) { if (-not (Test-Path $file)) { Fail "$file isn't there" } }
Pass 'the app wrote its command'

$now = Read-Path
Write-Host "Path after:  $($now.Text)"
if ($now.Text -cne "$bin;$before") { Fail "the Path isn't the old one with $bin in front" }
if ($now.Kind -ne 'ExpandString') { Fail "the Path's type changed to $($now.Kind)" }
if ([Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment').GetValueNames() -contains 'BUBBLE_PATH_CHANGED') { Fail 'BUBBLE_PATH_CHANGED was left behind' }
Pass 'every old Path entry is as it was, with the one new folder in front'

# what a terminal opened now gets: the computer's Path, then the person's, with their variables filled in
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
Get-ChildItem Env: | Where-Object { $_.Name -match '^(BUBBLE|WISP|WARREN)_' } | ForEach-Object { Remove-Item "Env:$($_.Name)" }
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Set-Location $env:USERPROFILE

$shells = [ordered]@{
  'Command Prompt'     = { param($line) & "$env:SystemRoot\System32\cmd.exe" /d /c $line 2>&1 }
  'Windows PowerShell' = { param($line) & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -Command "$line; exit `$LASTEXITCODE" 2>&1 }
  'PowerShell 7'       = { param($line) & (Get-Process -Id $PID).Path -NoProfile -Command "$line; exit `$LASTEXITCODE" 2>&1 }
}
function In-Shell($shell, $line, $code, $says) {
  $out = (& $shells[$shell] $line | Out-String).Trim()
  $got = $LASTEXITCODE
  if ($got -ne $code -or $out -notmatch $says) { Fail "'$line' in $shell gave $got, not $code with '$says':`n$($out.Substring(0, [Math]::Min(1500, $out.Length)))" }
  # one of PowerShell's own errors, which wouldn't stop the command
  if ($out -match 'FullyQualifiedErrorId|CommandNotFoundException|is not recognized') { Fail "'$line' in $shell showed an error:`n$out" }
}

$where = @(& "$env:SystemRoot\System32\where.exe" bubble-ai)
if ($where[0] -ne $cmd) { Fail "a new terminal finds $($where -join ', '), not $cmd" }
foreach ($shell in $shells.Keys) {
  In-Shell $shell 'bubble-ai --help' 0 'reset-password'
  # what the app does itself is refused, and the exit code gets through
  In-Shell $shell 'bubble-ai hub start' 1 'Open the Bubble AI app'
  Pass "bubble-ai runs in a new $shell"
}
# it works on the app's own data, where the server looks too
$data = Join-Path $env:USERPROFILE '.bubble-ai\data'
if (-not (Test-Path (Join-Path $data 'wisp.db'))) { Fail "the app keeps no data in $data" }
Set-Content -NoNewline -Encoding utf8 (Join-Path $data 'setup-code') 'only-for-this-check'
In-Shell 'Command Prompt' 'bubble-ai setup-code' 0 'only-for-this-check'
Remove-Item -Force (Join-Path $data 'setup-code')
# a code for a new password is only shown to a person at a terminal, never to a script
In-Shell 'Command Prompt' 'bubble-ai reset-password' 1 'Run this yourself in a terminal'
Pass "bubble-ai works on the app's own data"

Open-App
if ((Read-Path).Text -cne "$bin;$before") { Fail "opening the app again changed the Path: $((Read-Path).Text)" }
Pass 'opening the app again adds nothing'

Write-Path $before
Open-App
if ((Read-Path).Text -cne $before) { Fail "the folder came back after the person took it out: $((Read-Path).Text)" }
Pass 'taken out by hand, it stays out'
exit 0
