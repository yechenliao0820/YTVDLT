# YTVDLT user-data migration (D-358) -- run by the NSIS installer BEFORE the
# old version is uninstalled. Copies legacy data from an old install directory
# ($INSTDIR) into the stable %APPDATA%\YTVDLT data directory.
#
# Inputs (environment variables, set by ytvdltMigrateUserData in installer.nsh):
#   YTVDLT_MIGRATE_SOURCE  old install directory that may contain user data
#   YTVDLT_MIGRATE_TARGET  stable data directory (%APPDATA%\YTVDLT)
#   YTVDLT_MIGRATE_LOG     optional log path (default: <target parent>\YTVDLT-migration.log)
#   YTVDLT_MIGRATE_STAGING optional staging dir override (tests only)
#   YTVDLT_MIGRATE_TEST_FAULT  test seam only: "stage-corrupt" corrupts one staged
#                              byte to exercise verification failure
#
# Exit codes (NSIS aborts installation on anything other than 0):
#   0  success: migrated / nothing to migrate / already migrated (idempotent)
#   10 conflict: target has different data; both original trees are left intact
#      and full diagnostic copies + report.txt are written to
#      <target>.migration-conflict-<timestamp>\
#   11 copy / IO failure (permission, sharing violation, disk full, ...)
#   12 verification failure (size / SHA-256 / count mismatch)
#   13 migration marker or commit failure
#   14 invalid source data or unsafe path (reparse point / junction / missing
#      key file / corrupt JSON). D-362: orphaned auth vault / profiles tmp
#      files left by an interrupted profile save (no auth\profiles.json) are
#      ignored with a WARN log instead of aborting every retry.
#   15 invalid arguments (relative path, overlapping source/target, ...)
#
# The script never deletes or modifies the source tree and never overwrites an
# existing target file whose bytes differ. The marker is written only after
# every copied file passed size + SHA-256 verification. Re-running after a
# crash is safe: identical target files are accepted and missing ones are
# copied; a completed marker makes the run a no-op.
#
# ASCII only on purpose: Windows PowerShell 5.1 reads BOM-less files as ANSI.

$ErrorActionPreference = 'Stop'
$ScriptVersion = '1.0.1'
$MarkerName = 'user-data-migration.json'

$script:LogPath = $null
$script:StagingPath = $null
$script:Committed = $false

function Write-Log {
    param([string]$Level, [string]$Message)
    $line = '{0} [{1}] {2}' -f [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ'), $Level, $Message
    if ($null -ne $script:LogPath) {
        try {
            [IO.File]::AppendAllText($script:LogPath, $line + "`r`n", (New-Object Text.UTF8Encoding($false)))
        } catch {
            # logging must never mask the migration outcome
        }
    }
}

function Fail {
    param([int]$Code, [string]$Message)
    Write-Log 'ERROR' ('exit={0} {1}' -f $Code, $Message)
    exit $Code
}

function Normalize-FullPath {
    param([string]$Path)
    if ([string]::IsNullOrWhiteSpace($Path)) { return '' }
    $trimmed = $Path.Trim().Trim('"')
    if (-not [IO.Path]::IsPathRooted($trimmed)) { return '' }
    $full = [IO.Path]::GetFullPath($trimmed)
    $full = $full.TrimEnd('\', '/')
    if ($full -match '^[A-Za-z]:$') { $full = $full + '\' }
    return $full
}

function Test-IsRootPath {
    param([string]$Path)
    return ($Path -match '^[A-Za-z]:\\?$')
}

function Test-SamePath {
    param([string]$Left, [string]$Right)
    return [string]::Equals($Left, $Right, [StringComparison]::OrdinalIgnoreCase)
}

function Test-PathWithin {
    param([string]$Child, [string]$Parent)
    $prefix = $Parent.TrimEnd('\') + '\'
    return ($Child.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase))
}

function Assert-NoReparse {
    param([string]$Path, [string]$Label)
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        Fail 14 ("$Label is a reparse point (symlink/junction): $Path")
    }
}

function Get-Sha256 {
    param([string]$Path)
    # .NET SHA-256 instead of `Get-FileHash`: the cmdlet depends on the
    # utility module auto-loading, which is not guaranteed in every
    # host/policy context (observed on GitHub windows-latest: every hashing
    # call failed and the script bailed out with exit 11). The BCL call has
    # no module dependency and streams the file in one pass.
    $algorithm = [System.Security.Cryptography.SHA256]::Create()
    $stream = $null
    try {
        $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
        $hash = $algorithm.ComputeHash($stream)
    } finally {
        if ($null -ne $stream) { $stream.Dispose() }
        $algorithm.Dispose()
    }
    return ([BitConverter]::ToString($hash) -replace '-', '').ToLowerInvariant()
}

function Join-Under {
    param([string]$Root, [string]$Rel)
    return [IO.Path]::Combine($Root, $Rel)
}

function New-ItemRecord {
    param([string]$Root, [string]$Rel)
    $full = Join-Under $Root $Rel
    $item = Get-Item -LiteralPath $full -Force -ErrorAction Stop
    if ($item.PSIsContainer) { Fail 14 ("expected a file but found a directory: $Rel") }
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        Fail 14 ("file is a reparse point: $Rel")
    }
    return [pscustomobject]@{
        rel = $Rel
        full = $full
        size = [int64]$item.Length
        sha256 = ''
    }
}

function Add-DirFiles {
    param([string]$Root, [string]$RelDir, [System.Collections.ArrayList]$List, [string]$Label)
    $fullDir = Join-Under $Root $RelDir
    if (-not (Test-Path -LiteralPath $fullDir)) { return }
    Assert-NoReparse -Path $fullDir -Label "$Label directory $RelDir"
    $dirItem = Get-Item -LiteralPath $fullDir -Force -ErrorAction Stop
    if (-not $dirItem.PSIsContainer) {
        Fail 14 ("$Label path is not a directory: $RelDir")
    }
    foreach ($child in @(Get-ChildItem -LiteralPath $fullDir -Force -ErrorAction Stop)) {
        $rel = '{0}\{1}' -f $RelDir, $child.Name
        if (($child.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            Fail 14 ("$Label entry is a reparse point (symlink/junction): $rel")
        }
        if ($child.PSIsContainer) {
            Add-DirFiles -Root $Root -RelDir $rel -List $List -Label $Label
        } else {
            [void]$List.Add((New-ItemRecord -Root $Root -Rel $rel))
        }
    }
}

# Whitelist only: user data owners. work/, auth-work/ and installer binaries
# are deliberately excluded (see docs/DECISIONS.md D-358).
$WhitelistDirs = @('config', 'auth', 'thumbs', 'logs')
$WhitelistFiles = @(
    'runtime-state.json',
    'runtime-hash-cache.json',
    'updates\pending-update-cleanup.json',
    'updates\pending-staged-install.json',
    'updates\installer-launch.log'
)

function Get-WhitelistEntries {
    param([string]$Root, [string]$Label)
    $list = New-Object System.Collections.ArrayList
    Assert-NoReparse -Path $Root -Label "$Label root"
    if (-not (Test-Path -LiteralPath $Root)) { return ,$list }
    $rootItem = Get-Item -LiteralPath $Root -Force -ErrorAction Stop
    if (-not $rootItem.PSIsContainer) { Fail 14 ("$Label root is not a directory: $Root") }
    foreach ($dir in $WhitelistDirs) {
        Add-DirFiles -Root $Root -RelDir $dir -List $list -Label $Label
    }
    foreach ($rel in $WhitelistFiles) {
        $parentRel = Split-Path -Path $rel -Parent
        if ($parentRel) {
            $parentFull = Join-Under $Root $parentRel
            if (Test-Path -LiteralPath $parentFull) {
                Assert-NoReparse -Path $parentFull -Label "$Label directory $parentRel"
            }
        }
        $full = Join-Under $Root $rel
        if (Test-Path -LiteralPath $full) {
            $item = Get-Item -LiteralPath $full -Force -ErrorAction Stop
            if (-not $item.PSIsContainer) {
                [void]$list.Add((New-ItemRecord -Root $Root -Rel $rel))
            }
        }
    }
    return ,$list
}

function Assert-ValidJsonFile {
    param([string]$Root, [string]$Rel)
    $full = Join-Under $Root $Rel
    if (-not (Test-Path -LiteralPath $full)) { return }
    $item = Get-Item -LiteralPath $full -Force -ErrorAction Stop
    if ($item.PSIsContainer) { Fail 14 ("expected JSON file but found a directory: $Rel") }
    try {
        $raw = [IO.File]::ReadAllText($full, [Text.Encoding]::UTF8)
    } catch {
        Fail 11 ("cannot read '$Rel': $($_.Exception.Message)")
    }
    try {
        if ([string]::IsNullOrWhiteSpace($raw)) { throw 'empty file' }
        $null = $raw | ConvertFrom-Json -ErrorAction Stop
    } catch {
        Fail 14 ("corrupt JSON in '$Rel': $($_.Exception.Message)")
    }
}

function Add-Hashes {
    param([System.Collections.ArrayList]$Entries, [switch]$FromTarget)
    foreach ($entry in $Entries) {
        try {
            if ($FromTarget) {
                $item = Get-Item -LiteralPath $entry.full -Force -ErrorAction Stop
                if ($item.PSIsContainer) { Fail 14 ("target path is a directory: $($entry.rel)") }
                $entry.size = [int64]$item.Length
            }
            $entry.sha256 = Get-Sha256 -Path $entry.full
        } catch {
            Fail 11 ("cannot read '{0}': {1}" -f $entry.rel, $_.Exception.Message)
        }
    }
}

function Get-RelSet {
    param([System.Collections.ArrayList]$Entries)
    $set = @{}
    foreach ($entry in $Entries) {
        $set[$entry.rel.ToLowerInvariant()] = $entry
    }
    return $set
}

function Get-KeyEntries {
    param([System.Collections.ArrayList]$Entries)
    $list = New-Object System.Collections.ArrayList
    foreach ($entry in $Entries) {
        $lower = $entry.rel.ToLowerInvariant()
        if ($lower.StartsWith('config\') -or $lower.StartsWith('auth\')) {
            [void]$list.Add($entry)
        }
    }
    return ,$list
}

function Write-ConflictReport {
    param(
        [string]$ConflictDir,
        [System.Collections.ArrayList]$SourceEntries,
        [System.Collections.ArrayList]$TargetEntries,
        [string[]]$Reasons
    )
    [void][IO.Directory]::CreateDirectory($ConflictDir)
    foreach ($entry in $SourceEntries) {
        $dest = Join-Under (Join-Path $ConflictDir 'source') $entry.rel
        [void][IO.Directory]::CreateDirectory((Split-Path -Path $dest -Parent))
        try { [IO.File]::Copy($entry.full, $dest, $true) }
        catch { Write-Log 'WARN' ("conflict backup: could not copy source '{0}': {1}" -f $entry.rel, $_.Exception.Message) }
    }
    foreach ($entry in $TargetEntries) {
        $dest = Join-Under (Join-Path $ConflictDir 'target') $entry.rel
        [void][IO.Directory]::CreateDirectory((Split-Path -Path $dest -Parent))
        try { [IO.File]::Copy($entry.full, $dest, $true) }
        catch { Write-Log 'WARN' ("conflict backup: could not copy target '{0}': {1}" -f $entry.rel, $_.Exception.Message) }
    }
    $lines = New-Object System.Collections.ArrayList
    [void]$lines.Add('YTVDLT user-data migration conflict report')
    [void]$lines.Add(('scriptVersion: {0}' -f $ScriptVersion))
    [void]$lines.Add(('generatedAt: {0}' -f [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')))
    [void]$lines.Add(('source: {0}' -f $script:SourcePath))
    [void]$lines.Add(('target: {0}' -f $script:TargetPath))
    [void]$lines.Add('exitCode: 10')
    [void]$lines.Add('')
    [void]$lines.Add('Both original locations were left untouched. Complete copies of both trees')
    [void]$lines.Add('are in this directory under source\ and target\. File contents are never')
    [void]$lines.Add('printed; only relative paths, sizes and SHA-256 digests are listed.')
    [void]$lines.Add('')
    [void]$lines.Add('conflicts:')
    foreach ($reason in $Reasons) { [void]$lines.Add(('  - {0}' -f $reason)) }
    [void]$lines.Add('')
    [void]$lines.Add('What to do next:')
    [void]$lines.Add('  1. Decide which copy holds the data you want to keep (source = old install')
    [void]$lines.Add('     directory, target = %APPDATA%\YTVDLT).')
    [void]$lines.Add('  2. Move or rename the copy you do NOT want out of the way (do not delete it).')
    [void]$lines.Add('  3. Run the installer again.')
    $reportPath = Join-Path $ConflictDir 'report.txt'
    [IO.File]::WriteAllText($reportPath, ($lines -join "`r`n") + "`r`n", (New-Object Text.UTF8Encoding($false)))
    Write-Log 'ERROR' ("conflict report written: {0}" -f $reportPath)
    return $reportPath
}

function Invoke-Conflict {
    param(
        [System.Collections.ArrayList]$SourceEntries,
        [System.Collections.ArrayList]$TargetEntries,
        [string[]]$Reasons
    )
    $stamp = [DateTime]::Now.ToString('yyyyMMdd-HHmmss-fff')
    $conflictDir = '{0}.migration-conflict-{1}' -f $script:TargetPath, $stamp
    $suffix = 1
    while (Test-Path -LiteralPath $conflictDir) {
        $suffix += 1
        $conflictDir = '{0}.migration-conflict-{1}-{2}' -f $script:TargetPath, $stamp, $suffix
    }
    Write-Log 'ERROR' ("conflict detected: {0}" -f ($Reasons -join '; '))
    try {
        $null = Write-ConflictReport -ConflictDir $conflictDir -SourceEntries $SourceEntries `
            -TargetEntries $TargetEntries -Reasons $Reasons
    } catch {
        Write-Log 'ERROR' ("could not write full conflict backup: {0}" -f $_.Exception.Message)
    }
    Fail 10 ("target already contains different user data: {0}" -f ($Reasons -join '; '))
}

function Remove-StagingBestEffort {
    if ($null -eq $script:StagingPath) { return }
    try {
        if (Test-Path -LiteralPath $script:StagingPath) {
            Assert-NoReparse -Path $script:StagingPath -Label 'staging directory'
            [IO.Directory]::Delete($script:StagingPath, $true)
        }
    } catch {
        Write-Log 'WARN' ("could not remove staging directory: {0}" -f $_.Exception.Message)
    }
}

function Ensure-Directory {
    param([string]$Path, [string]$Label)
    if (Test-Path -LiteralPath $Path) {
        Assert-NoReparse -Path $Path -Label $Label
        $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
        if (-not $item.PSIsContainer) { Fail 11 ("$Label exists and is not a directory: $Path") }
        return
    }
    try {
        [void][IO.Directory]::CreateDirectory($Path)
    } catch {
        Fail 11 ("cannot create $Label '$Path': $($_.Exception.Message)")
    }
}

function Copy-LegacyEngineOverride {
    param([string]$Source, [string]$Target)
    # D-366: 0.3.7 carried an in-app updated engine in
    # <install>\resources\runtime\yt-dlp.exe and recorded it in runtime-state.json.
    # Carry it into <dataDir>\runtime-overrides\yt-dlp.exe ONLY when the recorded
    # sha256/sizeBytes match the old file's real size + SHA-256. Every failure is
    # a WARN + skip: engine carry-over must never abort the installer.
    # D-367: a REAL 0.3.7 NSIS install already wrote runtime-state.json into
    # %APPDATA%\YTVDLT (D-358), i.e. the TARGET, while the replaced binary is
    # still in the install dir (SOURCE). Reading only $Source therefore skipped
    # every real 0.3.7 user. The pair is verified exactly the same way; only the
    # state file's location may differ. Source still wins when it has one.
    $stagingRoot = $null
    try {
        $sourceStatePath = Join-Under $Source 'runtime-state.json'
        $targetStatePath = Join-Under $Target 'runtime-state.json'
        $statePath = $null
        $stateOrigin = ''
        if (Test-Path -LiteralPath $sourceStatePath) {
            $statePath = $sourceStatePath
            $stateOrigin = 'source'
        } elseif (Test-Path -LiteralPath $targetStatePath) {
            $statePath = $targetStatePath
            $stateOrigin = 'target'
        } else {
            Write-Log 'WARN' 'engine carry-over skipped: runtime-state.json is missing in source and target'
            return
        }
        try {
            $stateItem = Get-Item -LiteralPath $statePath -Force -ErrorAction Stop
            if ($stateItem.PSIsContainer) {
                Write-Log 'WARN' ("engine carry-over skipped: {0} runtime-state.json is a directory" -f $stateOrigin)
                return
            }
            if (($stateItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                Write-Log 'WARN' ("engine carry-over skipped: {0} runtime-state.json is a reparse point" -f $stateOrigin)
                return
            }
            $rawState = [IO.File]::ReadAllText($statePath, [Text.Encoding]::UTF8)
            $state = $rawState | ConvertFrom-Json -ErrorAction Stop
        } catch {
            Write-Log 'WARN' ("engine carry-over skipped: cannot read {0} runtime-state.json: {1}" -f $stateOrigin, $_.Exception.Message)
            return
        }
        if ($null -eq $state -or $null -eq $state.entries) {
            Write-Log 'WARN' 'engine carry-over skipped: runtime-state.json has no entries'
            return
        }
        $entry = $null
        foreach ($prop in @($state.entries.PSObject.Properties)) {
            if ($prop.Name -ieq 'yt-dlp.exe') { $entry = $prop.Value; break }
        }
        if ($null -eq $entry) {
            Write-Log 'WARN' 'engine carry-over skipped: runtime-state.json has no yt-dlp.exe entry'
            return
        }
        $expectedSha = ''
        $expectedSize = [int64]0
        try {
            $expectedSha = ([string]$entry.sha256).ToLowerInvariant()
            $expectedSize = [int64]$entry.sizeBytes
        } catch {
            Write-Log 'WARN' 'engine carry-over skipped: yt-dlp.exe state entry is invalid'
            return
        }
        if ($expectedSize -le 0 -or ($expectedSha -notmatch '^[0-9a-f]{64}$')) {
            Write-Log 'WARN' 'engine carry-over skipped: yt-dlp.exe state entry is invalid'
            return
        }
        $enginePath = Join-Under $Source 'resources\runtime\yt-dlp.exe'
        if (-not (Test-Path -LiteralPath $enginePath)) {
            Write-Log 'WARN' 'engine carry-over skipped: source resources\runtime\yt-dlp.exe is missing'
            return
        }
        try {
            $engineItem = Get-Item -LiteralPath $enginePath -Force -ErrorAction Stop
            if ($engineItem.PSIsContainer) {
                Write-Log 'WARN' 'engine carry-over skipped: source resources\runtime\yt-dlp.exe is a directory'
                return
            }
            if (($engineItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                Write-Log 'WARN' 'engine carry-over skipped: source resources\runtime\yt-dlp.exe is a reparse point'
                return
            }
            if ([int64]$engineItem.Length -ne $expectedSize) {
                Write-Log 'WARN' ("engine carry-over skipped: source yt-dlp.exe size {0} != state size {1}" -f $engineItem.Length, $expectedSize)
                return
            }
            $actualSha = Get-Sha256 -Path $enginePath
        } catch {
            Write-Log 'WARN' ("engine carry-over skipped: cannot read source yt-dlp.exe: {0}" -f $_.Exception.Message)
            return
        }
        if (-not [string]::Equals($actualSha, $expectedSha, [StringComparison]::OrdinalIgnoreCase)) {
            Write-Log 'WARN' 'engine carry-over skipped: source yt-dlp.exe SHA-256 does not match runtime-state.json'
            return
        }
        $dest = Join-Under $Target 'runtime-overrides\yt-dlp.exe'
        if (Test-Path -LiteralPath $dest) {
            try {
                $existingItem = Get-Item -LiteralPath $dest -Force -ErrorAction Stop
                if ($existingItem.PSIsContainer -or (($existingItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) {
                    Write-Log 'WARN' 'engine carry-over skipped: target runtime-overrides\yt-dlp.exe is not a regular file'
                    return
                }
                $existingHash = Get-Sha256 -Path $dest
            } catch {
                Write-Log 'WARN' ("engine carry-over skipped: cannot read existing target override: {0}" -f $_.Exception.Message)
                return
            }
            if ([string]::Equals($existingHash, $expectedSha, [StringComparison]::OrdinalIgnoreCase)) {
                Write-Log 'INFO' 'engine carry-over: target runtime-overrides\yt-dlp.exe already present'
            } else {
                Write-Log 'WARN' 'engine carry-over skipped: target runtime-overrides\yt-dlp.exe has different bytes'
            }
            return
        }
        $overrideDir = Join-Path $Target 'runtime-overrides'
        $stagingRoot = Join-Path $script:StagingPath 'legacy-engine'
        try {
            if (Test-Path -LiteralPath $Target) {
                $targetItem = Get-Item -LiteralPath $Target -Force -ErrorAction Stop
                if (-not $targetItem.PSIsContainer -or (($targetItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) {
                    Write-Log 'WARN' 'engine carry-over skipped: target directory is not a regular directory'
                    return
                }
            }
            if (Test-Path -LiteralPath $overrideDir) {
                $dirItem = Get-Item -LiteralPath $overrideDir -Force -ErrorAction Stop
                if (-not $dirItem.PSIsContainer -or (($dirItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) {
                    Write-Log 'WARN' 'engine carry-over skipped: target runtime-overrides is not a regular directory'
                    return
                }
            }
            [void][IO.Directory]::CreateDirectory($overrideDir)
            [void][IO.Directory]::CreateDirectory($stagingRoot)
            $staged = Join-Path $stagingRoot 'yt-dlp.exe'
            [IO.File]::Copy($enginePath, $staged, $false)
            $stagedItem = Get-Item -LiteralPath $staged -Force -ErrorAction Stop
            if ([int64]$stagedItem.Length -ne $expectedSize -or -not [string]::Equals((Get-Sha256 -Path $staged), $expectedSha, [StringComparison]::OrdinalIgnoreCase)) {
                throw 'staged engine verification failed'
            }
            [IO.File]::Copy($staged, $dest, $false)
            $destItem = Get-Item -LiteralPath $dest -Force -ErrorAction Stop
            if ([int64]$destItem.Length -ne $expectedSize -or -not [string]::Equals((Get-Sha256 -Path $dest), $expectedSha, [StringComparison]::OrdinalIgnoreCase)) {
                try { [IO.File]::Delete($dest) } catch { }
                throw 'committed engine verification failed'
            }
            Write-Log 'INFO' ("engine carry-over copied: runtime-overrides\yt-dlp.exe version={0} size={1} sha256={2}" -f ([string]$entry.version), $expectedSize, $expectedSha)
        } catch {
            Write-Log 'WARN' ("engine carry-over skipped: {0}" -f $_.Exception.Message)
        } finally {
            if ($null -ne $stagingRoot -and (Test-Path -LiteralPath $stagingRoot)) {
                try { [IO.Directory]::Delete($stagingRoot, $true) } catch { }
            }
            if ($null -ne $script:StagingPath -and (Test-Path -LiteralPath $script:StagingPath)) {
                try {
                    if (@(Get-ChildItem -LiteralPath $script:StagingPath -Force).Count -eq 0) {
                        [IO.Directory]::Delete($script:StagingPath, $false)
                    }
                } catch { }
            }
        }
    } catch {
        Write-Log 'WARN' ("engine carry-over skipped: {0}" -f $_.Exception.Message)
    }
}

function Invoke-Migration {
    $rawSource = $env:YTVDLT_MIGRATE_SOURCE
    $rawTarget = $env:YTVDLT_MIGRATE_TARGET
    $source = Normalize-FullPath $rawSource
    $target = Normalize-FullPath $rawTarget
    if ($source -eq '' -or $target -eq '') {
        $script:LogPath = $null
        Fail 15 'YTVDLT_MIGRATE_SOURCE and YTVDLT_MIGRATE_TARGET must be absolute paths'
    }
    if ((Test-IsRootPath $source) -or (Test-IsRootPath $target) -or (Test-SamePath $source $target) `
            -or (Test-PathWithin $source $target) -or (Test-PathWithin $target $source)) {
        $script:LogPath = $null
        Fail 15 ("invalid source/target pair: source={0} target={1}" -f $source, $target)
    }
    $script:SourcePath = $source
    $script:TargetPath = $target

    $rawLog = $env:YTVDLT_MIGRATE_LOG
    if (-not [string]::IsNullOrWhiteSpace($rawLog)) {
        $script:LogPath = Normalize-FullPath $rawLog
    } else {
        $script:LogPath = Join-Path (Split-Path -Path $target -Parent) 'YTVDLT-migration.log'
    }
    try {
        $logParent = Split-Path -Path $script:LogPath -Parent
        if (-not [string]::IsNullOrEmpty($logParent)) { [void][IO.Directory]::CreateDirectory($logParent) }
    } catch {
        $script:LogPath = $null
    }
    Write-Log 'INFO' ("start scriptVersion={0} source={1} target={2}" -f $ScriptVersion, $source, $target)

    $stagingOverride = Normalize-FullPath $env:YTVDLT_MIGRATE_STAGING
    if ($stagingOverride -ne '') {
        $script:StagingPath = $stagingOverride
    } else {
        $script:StagingPath = '{0}.migration-staging' -f $target
    }
    if ((Test-SamePath $script:StagingPath $source) -or (Test-SamePath $script:StagingPath $target) `
            -or (Test-PathWithin $script:StagingPath $source)) {
        Fail 15 ("invalid staging path: {0}" -f $script:StagingPath)
    }

    $sourceEntries = Get-WhitelistEntries -Root $source -Label 'source'
    if ($sourceEntries.Count -eq 0) {
        Copy-LegacyEngineOverride -Source $source -Target $target
        Write-Log 'INFO' 'nothing to migrate: no whitelisted user data in source'
        Write-Log 'INFO' 'exit=0 result=nothing-to-migrate'
        return
    }

    $configEntries = @($sourceEntries | Where-Object { $_.rel.ToLowerInvariant().StartsWith('config\') })
    $authEntries = @($sourceEntries | Where-Object { $_.rel.ToLowerInvariant().StartsWith('auth\') })
    if ($configEntries.Count -eq 0 -and $authEntries.Count -eq 0) {
        Copy-LegacyEngineOverride -Source $source -Target $target
        Write-Log 'INFO' 'nothing to migrate: source has no config/ or auth/ user data'
        Write-Log 'INFO' 'exit=0 result=nothing-to-migrate'
        return
    }
    $hasConfig = $false
    $hasAuth = $false
    foreach ($entry in $sourceEntries) {
        if ($entry.rel -ieq 'config\config.json') { $hasConfig = $true }
        if ($entry.rel -ieq 'auth\profiles.json') { $hasAuth = $true }
    }
    if ($configEntries.Count -gt 0 -and -not $hasConfig) {
        Fail 14 'incomplete source data: config/ exists but config\config.json is missing'
    }
    if ($authEntries.Count -gt 0 -and -not $hasAuth) {
        # D-362: profiles.json is written AFTER the vault ciphertext. A hard
        # kill in between leaves only auth\vault\* (or an atomic-write tmp
        # file) with no metadata, so those entries are unreachable and must
        # not turn every retry into a permanent exit 14. Ignore ONLY those
        # recognizable orphans (with a WARN); anything else under auth/ is
        # still incomplete data.
        $unexpectedAuth = New-Object System.Collections.ArrayList
        foreach ($entry in $authEntries) {
            $rel = $entry.rel.ToLowerInvariant()
            $isVault = $rel.StartsWith('auth\vault\')
            $isTmp = $rel.StartsWith('auth\profiles.json.') -and $rel.EndsWith('.tmp')
            if (-not ($isVault -or $isTmp)) { [void]$unexpectedAuth.Add($entry) }
        }
        if ($unexpectedAuth.Count -gt 0) {
            Fail 14 'incomplete source data: auth/ exists but auth\profiles.json is missing (unrecognized auth entries)'
        }
        Write-Log 'WARN' ("ignoring {0} orphan auth vault/temp entr{1} without auth\profiles.json (interrupted profile save)" -f `
            $authEntries.Count, $(if ($authEntries.Count -eq 1) { 'y' } else { 'ies' }))
        $remaining = New-Object System.Collections.ArrayList
        foreach ($entry in $sourceEntries) {
            if (-not $entry.rel.ToLowerInvariant().StartsWith('auth\')) { [void]$remaining.Add($entry) }
        }
        $sourceEntries = $remaining
        $authEntries = @()
        if ($configEntries.Count -eq 0) {
            Copy-LegacyEngineOverride -Source $source -Target $target
            Write-Log 'INFO' 'nothing to migrate after ignoring orphan auth vault entries'
            Write-Log 'INFO' 'exit=0 result=nothing-to-migrate'
            return
        }
    }
    foreach ($rel in @('config\config.json', 'config\history.json', 'config\tasks.json', 'auth\profiles.json',
            'updates\pending-update-cleanup.json', 'updates\pending-staged-install.json')) {
        Assert-ValidJsonFile -Root $source -Rel $rel
    }
    Add-Hashes -Entries $sourceEntries
    $totalBytes = [int64]0
    foreach ($entry in $sourceEntries) { $totalBytes += $entry.size }
    Write-Log 'INFO' ("source data: files={0} bytes={1}" -f $sourceEntries.Count, $totalBytes)

    $markerPath = Join-Under $target $MarkerName
    if (Test-Path -LiteralPath $markerPath) {
        $markerItem = Get-Item -LiteralPath $markerPath -Force -ErrorAction Stop
        if ($markerItem.PSIsContainer) { Fail 13 ("migration marker path is a directory: {0}" -f $markerPath) }
        if (($markerItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            Fail 14 ("migration marker is a reparse point: {0}" -f $markerPath)
        }
        try {
            $marker = [IO.File]::ReadAllText($markerPath, [Text.Encoding]::UTF8) | ConvertFrom-Json -ErrorAction Stop
        } catch {
            Fail 13 ("existing migration marker is corrupt: {0}" -f $_.Exception.Message)
        }
        if ($marker.schemaVersion -ne 1 -or $marker.status -ne 'complete' -or @($marker.manifest).Count -eq 0) {
            Fail 13 'existing migration marker is not a completed v1 marker'
        }
        if (Test-SamePath ([string]$marker.source) $source) {
            # Marker is written only after full verification: the migration is
            # done. Re-running must not overwrite later user changes in target.
            Copy-LegacyEngineOverride -Source $source -Target $target
            Write-Log 'INFO' 'already migrated from this source (completed marker); no changes'
            Write-Log 'INFO' 'exit=0 result=already-migrated'
            return
        }
        # Completed marker from a different source directory: target already has
        # data from another install. Never silently merge or overwrite.
        $targetEntries = Get-WhitelistEntries -Root $target -Label 'target'
        Add-Hashes -Entries $targetEntries -FromTarget
        Invoke-Conflict -SourceEntries $sourceEntries -TargetEntries $targetEntries -Reasons @(
            ("target was already migrated from a different source: {0}" -f [string]$marker.source)
        )
    }

    $targetEntries = Get-WhitelistEntries -Root $target -Label 'target'
    Add-Hashes -Entries $targetEntries -FromTarget

    $sourceByRel = Get-RelSet -Entries $sourceEntries
    $targetByRel = Get-RelSet -Entries $targetEntries
    $conflictReasons = New-Object System.Collections.ArrayList
    foreach ($key in $sourceByRel.Keys) {
        if ($targetByRel.ContainsKey($key)) {
            $src = $sourceByRel[$key]
            $dst = $targetByRel[$key]
            if ($src.size -ne $dst.size -or -not [string]::Equals($src.sha256, $dst.sha256, [StringComparison]::OrdinalIgnoreCase)) {
                [void]$conflictReasons.Add(("same-name file differs: {0} (source {1} bytes {2} / target {3} bytes {4})" -f `
                    $src.rel, $src.size, $src.sha256, $dst.size, $dst.sha256))
            }
        }
    }
    $targetHasKey = ($targetByRel.ContainsKey('config\config.json') -or $targetByRel.ContainsKey('auth\profiles.json'))
    if ($targetHasKey) {
        $srcKey = Get-RelSet -Entries (Get-KeyEntries -Entries $sourceEntries)
        $dstKey = Get-RelSet -Entries (Get-KeyEntries -Entries $targetEntries)
        foreach ($key in $srcKey.Keys) {
            if (-not $dstKey.ContainsKey($key)) {
                [void]$conflictReasons.Add(("target is missing key file present in source: {0}" -f $srcKey[$key].rel))
            }
        }
        foreach ($key in $dstKey.Keys) {
            if (-not $srcKey.ContainsKey($key)) {
                [void]$conflictReasons.Add(("target has key file absent from source: {0}" -f $dstKey[$key].rel))
            }
        }
    }
    if ($conflictReasons.Count -gt 0) {
        Invoke-Conflict -SourceEntries $sourceEntries -TargetEntries $targetEntries -Reasons @($conflictReasons)
    }

    # ---- staging: copy source -> staging, verify every file, then commit ----
    if (Test-Path -LiteralPath $script:StagingPath) {
        Assert-NoReparse -Path $script:StagingPath -Label 'staging directory'
        $stagingItem = Get-Item -LiteralPath $script:StagingPath -Force -ErrorAction Stop
        if (-not $stagingItem.PSIsContainer) { Fail 11 ("staging path is not a directory: {0}" -f $script:StagingPath) }
        try { [IO.Directory]::Delete($script:StagingPath, $true) }
        catch { $script:StagingPath = '{0}-{1}' -f $script:StagingPath, $PID }
    }
    Ensure-Directory -Path $script:StagingPath -Label 'staging directory'
    Write-Log 'INFO' ("staging: {0}" -f $script:StagingPath)

    foreach ($entry in $sourceEntries) {
        $staged = Join-Under $script:StagingPath $entry.rel
        try {
            $parent = Split-Path -Path $staged -Parent
            if (-not (Test-Path -LiteralPath $parent)) { [void][IO.Directory]::CreateDirectory($parent) }
            [IO.File]::Copy($entry.full, $staged, $false)
        } catch {
            Remove-StagingBestEffort
            Fail 11 ("copy to staging failed for '{0}': {1}" -f $entry.rel, $_.Exception.Message)
        }
    }
    if ($env:YTVDLT_MIGRATE_TEST_FAULT -eq 'stage-corrupt' -and $sourceEntries.Count -gt 0) {
        $victim = Join-Under $script:StagingPath $sourceEntries[0].rel
        [IO.File]::AppendAllText($victim, 'X')
    }

    foreach ($entry in $sourceEntries) {
        $staged = Join-Under $script:StagingPath $entry.rel
        try {
            $item = Get-Item -LiteralPath $staged -Force -ErrorAction Stop
            $hash = Get-Sha256 -Path $staged
        } catch {
            Remove-StagingBestEffort
            Fail 11 ("cannot read staged file '{0}': {1}" -f $entry.rel, $_.Exception.Message)
        }
        if ([int64]$item.Length -ne $entry.size -or -not [string]::Equals($hash, $entry.sha256, [StringComparison]::OrdinalIgnoreCase)) {
            Remove-StagingBestEffort
            Fail 12 ("verification failed for '{0}': expected {1} bytes {2}, got {3} bytes {4}" -f `
                $entry.rel, $entry.size, $entry.sha256, $item.Length, $hash)
        }
    }
    Write-Log 'INFO' ("staging verified: files={0} bytes={1}" -f $sourceEntries.Count, $totalBytes)

    # ---- commit: merge into target, never overwrite differing bytes ----
    Ensure-Directory -Path $target -Label 'target directory'
    $copied = 0
    $skipped = 0
    foreach ($entry in $sourceEntries) {
        $staged = Join-Under $script:StagingPath $entry.rel
        $dest = Join-Under $target $entry.rel
        try {
            $parent = Split-Path -Path $dest -Parent
            Ensure-Directory -Path $parent -Label ("target directory for '{0}'" -f $entry.rel)
            if (Test-Path -LiteralPath $dest) {
                $existing = Get-Item -LiteralPath $dest -Force -ErrorAction Stop
                if ($existing.PSIsContainer) {
                    Fail 11 ("target path is a directory where a file belongs: {0}" -f $entry.rel)
                }
                if (($existing.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                    Fail 14 ("target file is a reparse point: {0}" -f $entry.rel)
                }
                $hash = Get-Sha256 -Path $dest
                if ([int64]$existing.Length -ne $entry.size -or -not [string]::Equals($hash, $entry.sha256, [StringComparison]::OrdinalIgnoreCase)) {
                    Fail 12 ("target file changed during migration: {0}" -f $entry.rel)
                }
                $skipped += 1
                continue
            }
            [IO.File]::Copy($staged, $dest, $false)
            $copied += 1
        } catch {
            Remove-StagingBestEffort
            if ($_.Exception.Message -match '^target file changed|^target path is a directory|reparse point') {
                Fail 12 ("commit failed for '{0}': {1}" -f $entry.rel, $_.Exception.Message)
            }
            Fail 11 ("commit failed for '{0}': {1}" -f $entry.rel, $_.Exception.Message)
        }
    }
    foreach ($entry in $sourceEntries) {
        $dest = Join-Under $target $entry.rel
        try {
            $item = Get-Item -LiteralPath $dest -Force -ErrorAction Stop
            $hash = Get-Sha256 -Path $dest
        } catch {
            Remove-StagingBestEffort
            Fail 12 ("cannot verify committed file '{0}': {1}" -f $entry.rel, $_.Exception.Message)
        }
        if ($item.PSIsContainer -or [int64]$item.Length -ne $entry.size -or -not [string]::Equals($hash, $entry.sha256, [StringComparison]::OrdinalIgnoreCase)) {
            Remove-StagingBestEffort
            Fail 12 ("committed file verification failed: {0}" -f $entry.rel)
        }
    }
    Write-Log 'INFO' ("commit verified: copied={0} already-identical={1}" -f $copied, $skipped)

    # ---- marker last: only a fully verified migration earns it ----
    $manifest = New-Object System.Collections.ArrayList
    foreach ($entry in $sourceEntries) {
        [void]$manifest.Add([ordered]@{ path = $entry.rel; size = $entry.size; sha256 = $entry.sha256 })
    }
    $markerObject = [ordered]@{
        schemaVersion = 1
        scriptVersion = $ScriptVersion
        status = 'complete'
        source = $source
        target = $target
        migratedAt = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
        fileCount = $sourceEntries.Count
        totalBytes = $totalBytes
        manifest = @($manifest)
    }
    $markerJson = $markerObject | ConvertTo-Json -Depth 6
    $markerTmp = $markerPath + '.tmp'
    try {
        if (Test-Path -LiteralPath $markerTmp) { [IO.File]::Delete($markerTmp) }
        [IO.File]::WriteAllText($markerTmp, $markerJson, (New-Object Text.UTF8Encoding($false)))
        [IO.File]::Move($markerTmp, $markerPath)
    } catch {
        try { if (Test-Path -LiteralPath $markerTmp) { [IO.File]::Delete($markerTmp) } } catch { }
        Fail 13 ("cannot write migration marker '{0}': {1}" -f $markerPath, $_.Exception.Message)
    }
    try {
        $written = [IO.File]::ReadAllText($markerPath, [Text.Encoding]::UTF8) | ConvertFrom-Json -ErrorAction Stop
        if ($written.schemaVersion -ne 1 -or $written.status -ne 'complete' -or @($written.manifest).Count -ne $sourceEntries.Count) {
            Fail 13 'migration marker read-back check failed'
        }
    } catch {
        Fail 13 ("migration marker read-back failed: {0}" -f $_.Exception.Message)
    }
    $script:Committed = $true
    Remove-StagingBestEffort
    Copy-LegacyEngineOverride -Source $source -Target $target
    Write-Log 'INFO' ("result=migrated files={0} bytes={1} marker={2}" -f $sourceEntries.Count, $totalBytes, $markerPath)
    Write-Log 'INFO' 'exit=0 result=migrated'
}

try {
    Invoke-Migration
    exit 0
} catch {
    Write-Log 'ERROR' ("unhandled failure: {0}" -f $_.Exception.Message)
    if (-not $script:Committed) { Remove-StagingBestEffort }
    exit 11
}
