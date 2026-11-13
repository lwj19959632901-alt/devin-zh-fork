# Push a repo to GitHub using the PAT stored by GCM in Windows Credential Manager.
# The token never leaves memory and is never printed.
# Usage: pwsh -NoProfile -File push-github.ps1 -RepoPath <dir> [-Remote origin] [-Branch master]
param(
  [Parameter(Mandatory = $true)][string]$RepoPath,
  [string]$Remote = 'origin',
  [string]$Branch = 'master'
)

$ErrorActionPreference = 'Stop'

$sig = @'
using System;
using System.Runtime.InteropServices;
public class CredNative {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct CREDENTIAL {
    public int Flags;
    public int Type;
    public IntPtr TargetName;
    public IntPtr Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public int CredentialBlobSize;
    public IntPtr CredentialBlob;
    public int Persist;
    public int AttributeCount;
    public IntPtr Attributes;
    public IntPtr TargetAlias;
    public IntPtr UserName;
  }
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CredRead(string target, int type, int reservedFlag, out IntPtr credentialPtr);
  [DllImport("advapi32.dll", SetLastError=true)]
  public static extern void CredFree(IntPtr cred);
}
'@
Add-Type -TypeDefinition $sig

$ptr = [IntPtr]::Zero
if (-not [CredNative]::CredRead('git:https://github.com', 1, 0, [ref]$ptr)) {
  Write-Output 'PUSH-FAIL no-credential (git:https://github.com not in Credential Manager)'
  exit 2
}
try {
  $c = [Runtime.InteropServices.Marshal]::PtrToStructure($ptr, [Type][CredNative+CREDENTIAL])
  $bytes = New-Object byte[] $c.CredentialBlobSize
  [Runtime.InteropServices.Marshal]::Copy($c.CredentialBlob, $bytes, 0, $c.CredentialBlobSize)
  $tok = [Text.Encoding]::Unicode.GetString($bytes).Trim([char]0)
} finally {
  [CredNative]::CredFree($ptr) | Out-Null
}

if ([string]::IsNullOrWhiteSpace($tok)) {
  Write-Output 'PUSH-FAIL empty-token'
  exit 2
}
Write-Output ("credential: len=" + $tok.Length)

$b64 = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes("x-access-token:$tok"))
$tok = $null
$bytes = $null

$env:GIT_TERMINAL_PROMPT = '0'
& git -C $RepoPath -c "http.extraheader=AUTHORIZATION: basic $b64" `
  -c http.version=HTTP/1.1 -c http.postBuffer=524288000 `
  push $Remote $Branch 2>&1 | ForEach-Object { $_.ToString() }
$rc = $LASTEXITCODE
Write-Output ("PUSH-RC=" + $rc)
if ($rc -eq 0) {
  $head = (& git -C $RepoPath rev-parse HEAD).Trim()
  $remoteHead = (& git -C $RepoPath rev-parse "$Remote/$Branch").Trim()
  Write-Output ("HEAD=" + $head)
  Write-Output ("REMOTE=" + $remoteHead)
  if ($head -ne $remoteHead) { Write-Output 'PUSH-FAIL remote-head-mismatch'; exit 3 }
  Write-Output 'PUSH-OK'
}
exit $rc
