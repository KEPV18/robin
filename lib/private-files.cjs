// POSIX modes do not reflect Windows DACLs. Check effective allow entries by SID,
// never by localized account names. A failed check means no private add-on runs.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function privateFiles(files, { writeOnly = false } = {}) {
  if (process.platform !== 'win32') return files.every(file => {
    const stat = fs.lstatSync(file);
    return !stat.isSymbolicLink() && stat.uid === process.getuid() && !(stat.mode & (writeOnly ? 0o022 : 0o077));
  });
  const script = [
    "$ErrorActionPreference='Stop'",
    '$me=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
    "$trusted=@($me,'S-1-5-18','S-1-5-32-544')",
    '$type=[Security.Principal.SecurityIdentifier]',
    '$files=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json',
    'foreach ($file in $files) {',
    '  if ((Get-Item -LiteralPath $file -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 1 }',
    '  $acl=if ([IO.Directory]::Exists($file)) { [IO.Directory]::GetAccessControl($file) } else { [IO.File]::GetAccessControl($file) }',
    '  if ($acl.GetOwner($type).Value -ne $me -or !$acl.Access.Count) { exit 1 }',
    '  foreach ($r in $acl.GetAccessRules($true,$true,$type)) {',
    '    if ($r.AccessControlType -ne "Allow" -or $r.IdentityReference.Value -in $trusted) { continue }',
    '    if ($r.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) { continue }',
    writeOnly ? '    if ([int]$r.FileSystemRights -band 0x500d0156) { exit 1 }' : '    exit 1',
    '  }',
    '}',
    'exit 0',
  ].join('\n');
  const result = spawnSync(path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
    { input: Buffer.from(JSON.stringify(files)).toString('base64'), stdio: ['pipe','ignore','ignore'], windowsHide: true, timeout: 12000 });
  return result.status === 0;
}
module.exports = { privateFiles };
