<#
Opens an encrypted JAMANVAAR database backup (db-*.dump.enc or config-*.tar.gz.enc) on a Windows PC.

  powershell -ExecutionPolicy Bypass -File open-backup.ps1 -File "db-20261227T095712Z.dump.enc"

It asks for the encryption key (typing is hidden), and writes the opened file next to the original. The key is never
saved. Needs Node.js, and db-backup-helper.cjs in the same folder. The opened file holds customer data: delete it when done.
#>
param([Parameter(Mandatory = $true)][string]$File, [switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath $File).Path
if ($source -notmatch '\.enc$') { throw 'Choose a file that ends in .enc' }
$target = $source -replace '\.enc$', ''
$helper = Join-Path $PSScriptRoot 'db-backup-helper.cjs'
if (-not $env:BACKUP_ENCRYPTION_KEY_B64) {
  $secure = Read-Host 'Paste the encryption key' -AsSecureString
  $env:BACKUP_ENCRYPTION_KEY_B64 = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)).Trim()
}
try {
  # cmd redirects raw bytes; PowerShell 5 pipes would corrupt them.
  & cmd.exe /d /c "node ""$helper"" decrypt < ""$source"" > ""$target"""
  if ($LASTEXITCODE -ne 0) { Remove-Item -LiteralPath $target -ErrorAction SilentlyContinue; throw 'Could not open it: wrong key, or the file is damaged.' }
} finally { $env:BACKUP_ENCRYPTION_KEY_B64 = $null }
if ($CheckOnly) { $size = (Get-Item -LiteralPath $target).Length; Remove-Item -LiteralPath $target; Write-Host "OK: the key opens this backup ($size bytes inside). Nothing was left on disk."; exit 0 }
Write-Host "Opened: $target"
if ($target -like '*.dump') { Write-Host 'To load it into an EMPTY Postgres database:  pg_restore --no-owner --no-privileges -d EMPTY_DATABASE_NAME "' -NoNewline; Write-Host "$target`"" }
