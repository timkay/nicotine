param([Parameter(Mandatory=$true)][string]$Request)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$requestData = Get-Content -LiteralPath $Request -Raw | ConvertFrom-Json
$statusPath = $requestData.status
function Write-Status($Value) {
    $Value.worker = @{pid=$PID; startTime=(Get-Process -Id $PID).StartTime.ToUniversalTime().ToFileTimeUtc().ToString()}
    $temporary = "$statusPath.$PID.tmp"
    [IO.File]::WriteAllText($temporary, ($Value | ConvertTo-Json -Depth 8))
    Move-Item -LiteralPath $temporary -Destination $statusPath -Force
}
function Confirm-Package {
    $release = $requestData.release
    $file = Get-Item -LiteralPath $requestData.package
    if ($file.Length -ne $release.bytes -or (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant() -cne $release.sha256) {
        throw 'Package checksum or size mismatch'
    }
    $archive = [IO.Compression.ZipFile]::OpenRead($file.FullName)
    try {
        $entry = $archive.GetEntry('AppxManifest.xml')
        if (!$entry -or $entry.Length -gt 1048576) { throw 'Missing or oversized package manifest' }
        $reader = [IO.StreamReader]::new($entry.Open())
        try {
            $settings = [Xml.XmlReaderSettings]::new()
            $settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
            $settings.XmlResolver = $null
            $xmlReader = [Xml.XmlReader]::Create($reader, $settings)
            $manifest = [Xml.XmlDocument]::new()
            $manifest.XmlResolver = $null
            try { $manifest.Load($xmlReader) } finally { $xmlReader.Dispose() }
        } finally { $reader.Dispose() }
        $identity = $manifest.DocumentElement.SelectSingleNode('*[local-name()="Identity"]')
        if ($identity.Name -cne $release.identity -or $identity.Publisher -cne $release.publisher -or
            $identity.Version -cne $release.packageVersion -or $identity.ProcessorArchitecture -cne $release.architecture) {
            throw 'Package identity, publisher, architecture or version mismatch'
        }
        $app = $manifest.DocumentElement.SelectSingleNode('*[local-name()="Applications"]/*[local-name()="Application"]')
        if ($app.Id -cne 'App' -or $app.Executable -cne 'app.exe' -or !$archive.GetEntry('app.exe') -or !$archive.GetEntry('app.exe.nic')) {
            throw 'Package application or companion missing'
        }
    } finally { $archive.Dispose() }
    # The Windows SIP validates the package signature and certificate chain.
    $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -cne $release.publisher) {
        throw 'Package signature or signed publisher verification failed'
    }
    $installed = @(Get-AppxPackage -Name $release.identity | Where-Object { $_.Name -ceq $release.identity -and $_.Publisher -ceq $release.publisher })
    if ($installed.Count -ne 1 -or [version]$release.packageVersion -le [version]$installed[0].Version) {
        throw 'No matching installed identity or package version is not newer'
    }
    return $installed[0]
}
function Restart-Installed($Package) {
    $commit = Get-Content -LiteralPath $requestData.commit -Raw | ConvertFrom-Json
    foreach ($name in @('NICOTINE_RESUME','NICOTINE_APP')) {
        [Environment]::SetEnvironmentVariable($name, $null, 'Process')
    }
    if ($commit.session) { $env:NICOTINE_SETTINGS_RESUME = $commit.session | ConvertTo-Json -Depth 16 -Compress }
    $arguments = @($requestData.args | ForEach-Object { '"' + ($_ -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"' }) -join ' '
    $launch = @{FilePath=(Join-Path $Package.InstallLocation 'app.exe')}
    if ($arguments) { $launch.ArgumentList = $arguments }
    Start-Process @launch
}

try {
    $installed = Confirm-Package
    if ($requestData.mode -eq 'verify') { Write-Status @{status='verified'}; exit 0 }
    if ($requestData.mode -eq 'restart') {
        Write-Status @{status='ready'}
        $deadline = [DateTime]::UtcNow.AddSeconds(30)
        while (!(Test-Path -LiteralPath $requestData.commit) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }
        if (!(Test-Path -LiteralPath $requestData.commit)) { throw 'App did not confirm update handoff' }
        do {
            $caller = Get-Process -Id $requestData.caller.pid -ErrorAction SilentlyContinue
            $alive = $caller -and $caller.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -eq $requestData.caller.startTime
            if ($alive) { Start-Sleep -Milliseconds 100 }
        } while ($alive -and [DateTime]::UtcNow -lt $deadline)
        if ($alive) { throw 'App did not exit; update cancelled' }
        $handoffComplete = $true
        # Settings maps the same installed package. Its presenter exits through
        # session IPC; wait for that exact process before replacing package files.
        $commit = Get-Content -LiteralPath $requestData.commit -Raw | ConvertFrom-Json
        $presenter = $commit.session.presenter
        if ($presenter) {
            do {
                $settings = Get-Process -Id $presenter.pid -ErrorAction SilentlyContinue
                $settingsAlive = $settings -and $settings.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -eq $presenter.startTime
                if ($settingsAlive) { Start-Sleep -Milliseconds 100 }
            } while ($settingsAlive -and [DateTime]::UtcNow -lt $deadline)
            if ($settingsAlive) { throw 'Settings did not exit; update cancelled' }
        }
        $installed = Confirm-Package
        Add-AppxPackage -Path $requestData.package -ErrorAction Stop
        $updated = Get-AppxPackage -Name $requestData.release.identity | Where-Object { $_.Publisher -ceq $requestData.release.publisher }
        if ($updated.Version.ToString() -cne $requestData.release.packageVersion) { throw 'Installed version does not match update' }
        Restart-Installed $updated
        Write-Status @{status='success'}
    } elseif ($requestData.mode -eq 'defer') {
        Add-AppxPackage -Path $requestData.package -DeferRegistrationWhenPackagesAreInUse -ErrorAction Stop
        Write-Status @{status='deferred'}
    } else { throw 'Unknown package update mode' }
} catch {
    $failure = $_.Exception.Message
    if ($handoffComplete) {
        # Windows keeps the previous registration on deployment failure. Return
        # to that installed app with the saved Settings session and arguments.
        try {
            $recovery = Get-AppxPackage -Name $requestData.release.identity | Where-Object { $_.Publisher -ceq $requestData.release.publisher }
            if ($recovery) { Restart-Installed $recovery }
        } catch { $failure += '; could not relaunch the installed app' }
    }
    Write-Status @{status='failed'; error=$failure}
    exit 1
}
