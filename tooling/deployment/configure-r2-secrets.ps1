# Run interactively on the owner's PC. Credentials are hidden and sent over SSH
# to a mode-600 file outside the server repository. Does not restart services.
$ErrorActionPreference = 'Stop'
$bucketName = (Read-Host 'Private R2 bucket name').Trim()
$endpointText = (Read-Host 'R2 S3 API endpoint (https://ACCOUNT.r2.cloudflarestorage.com)').Trim().TrimEnd('/')
if ($bucketName -notmatch '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$') { throw 'Invalid bucket name' }
$endpointUri = [Uri]$endpointText
if ($endpointUri.Scheme -ne 'https' -or $endpointUri.Host -notmatch '^[a-z0-9]+(\.(eu|fedramp))?\.r2\.cloudflarestorage\.com$' -or $endpointUri.AbsolutePath -ne '/') { throw 'Expected the account R2 S3 API endpoint without a bucket path' }
$keyIdInput = Read-Host 'R2 Access Key ID (hidden)' -AsSecureString
$secretInput = Read-Host 'R2 Secret Access Key (hidden)' -AsSecureString
$keyPtr = [IntPtr]::Zero
$secretPtr = [IntPtr]::Zero
try {
    $keyPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($keyIdInput)
    $secretPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secretInput)
    $keyText = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($keyPtr)
    $secretText = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($secretPtr)
    if ($keyText -notmatch '^[A-Za-z0-9_-]{16,128}$' -or $secretText -notmatch '^[A-Za-z0-9/_+=.-]{24,256}$') { throw 'Unexpected credential format; nothing was saved' }
    $payload = "BACKUP_S3_BUCKET=$bucketName`nBACKUP_S3_ENDPOINT=$endpointText`nBACKUP_S3_REGION=auto`nBACKUP_S3_ACCESS_KEY_ID=$keyText`nBACKUP_S3_SECRET_ACCESS_KEY=$secretText`nBACKUP_S3_FORCE_PATH_STYLE=false`nAWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED`nBACKUP_KEEP_LOCAL_MIRROR=true`n"
    # A fixed destination avoids constructing shell commands from input. Atomic
    # rename preserves the prior file if SSH drops while transmitting the new one.
    # Keep this remote command free of nested quotes: legacy Windows ssh argument
    # handling can strip them. Backup readers and Compose accept CRLF env files.
    $payload | & ssh -o BatchMode=yes om 'umask 077; mkdir -p ~/.config/jamanvaar && cat > ~/.config/jamanvaar/offsite.env.new && chmod 600 ~/.config/jamanvaar/offsite.env.new && mv ~/.config/jamanvaar/offsite.env.new ~/.config/jamanvaar/offsite.env'
    if ($LASTEXITCODE -ne 0) { throw 'Secure transfer failed; no service was restarted' }
    Write-Host 'R2 settings saved securely on the VM. No service was restarted and no encryption key was changed.'
} finally {
    if ($keyPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($keyPtr) }
    if ($secretPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secretPtr) }
    $payload = $null; $keyText = $null; $secretText = $null
    $keyIdInput.Dispose(); $secretInput.Dispose()
}
