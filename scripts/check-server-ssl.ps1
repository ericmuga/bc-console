<#
.SYNOPSIS
  Run this ON the Windows server that has the SSL certificate. Shows what is in use and when it expires.

.DESCRIPTION
  Standalone and read-only. Works in Windows PowerShell 5.1 and PowerShell 7. Run it as administrator.
  It checks:
    Binding  certificates bound to HTTPS in Windows (IIS, Business Central web services, WinRM...)
    Port     the certificate other programs (nginx, Apache, LDAPS...) are serving now on common TLS ports
    File     .pem, .crt and .cer files under -Path (.pfx files need a password and are skipped)
    Store    certificates in the computer's Personal and Web Hosting stores that are not bound.
             Listed for information only: they don't affect the exit code.

  Exit code (Binding, Port and File only): 0 = OK, 1 = expires within -WarnDays,
  2 = expired, not yet valid, could not be checked, or nothing found.

.PARAMETER WarnDays
  Warn when a certificate expires within this many days. Default 30.

.PARAMETER Port
  Check these ports instead of the common ones, whichever program uses them.
  SQL Server (1433) and STARTTLS ports (25, 587, 389) can't be checked.

.PARAMETER HostName
  Site name to ask for, when one port serves several sites. Default: this computer's name.

.PARAMETER Path
  Certificate files or folders to check, for example C:\nginx\conf. Subfolders are included.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\check-server-ssl.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\check-server-ssl.ps1 -Port 8443 -HostName www.example.com
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\check-server-ssl.ps1 -Path C:\nginx\conf -WarnDays 60
#>
[CmdletBinding()]
param(
    [int]$WarnDays = 30,
    [int[]]$Port,
    [string]$HostName = $env:COMPUTERNAME,
    [string[]]$Path,
    [int]$TimeoutSeconds = 5
)

$ErrorActionPreference = 'Stop'
$commonPorts = 443, 636, 3269, 4443, 5001, 8443, 9443
$results = New-Object System.Collections.ArrayList

# C#, because a PowerShell validation callback can run on a thread that has no runspace.
# It accepts any certificate so that expired ones can be read; nothing is sent after that.
if (-not ('ServerSslProbe' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography.X509Certificates;

public class ServerSslProbe
{
    private X509Certificate2 found;

    public static X509Certificate2 Read(string address, int port, string name, int timeoutMs)
    {
        var probe = new ServerSslProbe();
        IPAddress ip = IPAddress.Parse(address);
        using (var client = new TcpClient(ip.AddressFamily))
        {
            if (!client.ConnectAsync(ip, port).Wait(timeoutMs))
                throw new TimeoutException("No connection within " + (timeoutMs / 1000) + " seconds");
            client.ReceiveTimeout = timeoutMs;
            client.SendTimeout = timeoutMs;
            using (var ssl = new SslStream(client.GetStream(), false, probe.Accept))
            {
                try { ssl.AuthenticateAsClient(name, null, (SslProtocols)0, false); }
                // e.g. the server wants a client certificate: its own certificate has been read by then
                catch (Exception) { if (probe.found == null) throw; }
            }
        }
        if (probe.found == null) throw new Exception("The server sent no certificate");
        return probe.found;
    }

    private bool Accept(object sender, X509Certificate cert, X509Chain chain, SslPolicyErrors errors)
    {
        if (cert != null) found = new X509Certificate2(cert);
        return true;
    }
}
'@
}

function Add-Cert($Type, $Where, $Cert) {
    $now = Get-Date
    $days = [int][math]::Floor(($Cert.NotAfter - $now).TotalDays)
    $status = if ($Cert.NotAfter -le $now) { 'EXPIRED' }
              elseif ($Cert.NotBefore -gt $now) { 'NOT YET VALID' }
              elseif ($days -le $WarnDays) { 'EXPIRING' }
              else { 'OK' }
    $san = $Cert.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.17' } | Select-Object -First 1
    [void]$results.Add([pscustomobject]@{
        Type = $Type; Where = $Where; Status = $status; Days = $days; Expires = $Cert.NotAfter
        Subject = $Cert.Subject; Names = $(if ($san) { $san.Format($false) }); Issuer = $Cert.Issuer
        Thumbprint = $Cert.Thumbprint; Error = $null
    })
}

function Add-Failure($Type, $Where, $Message) {
    [void]$results.Add([pscustomobject]@{
        Type = $Type; Where = $Where; Status = 'FAILED'; Days = [int]::MinValue; Expires = $null
        Subject = $null; Names = $null; Issuer = $null; Thumbprint = $null; Error = $Message
    })
}

# 1. HTTPS bindings. Read from the registry because netsh output depends on the Windows language.
$installed = @{}
Get-ChildItem Cert:\LocalMachine -Recurse -ErrorAction SilentlyContinue |
    Where-Object { $_ -is [System.Security.Cryptography.X509Certificates.X509Certificate2] } |
    ForEach-Object { $installed[$_.Thumbprint] = $_ }

$bound = @{}
foreach ($kind in 'SslBindingInfo', 'SslSniBindingInfo', 'SslCcsBindingInfo') {
    $key = "HKLM:\SYSTEM\CurrentControlSet\Services\HTTP\Parameters\$kind"
    if (-not (Test-Path -LiteralPath $key)) { continue }
    try {
        foreach ($entry in Get-ChildItem -LiteralPath $key) {
            $where = $entry.PSChildName
            $hash = $entry.GetValue('SslCertHash')
            if (-not $hash) {
                Add-Failure 'Binding' $where 'No certificate on this binding. If IIS uses a Central Certificate Store, check it with -Port and -HostName.'
                continue
            }
            $thumbprint = ([BitConverter]::ToString([byte[]]$hash)) -replace '-', ''
            $bound[$thumbprint] = $true
            if ($installed[$thumbprint]) { Add-Cert 'Binding' $where $installed[$thumbprint] }
            else { Add-Failure 'Binding' $where "Certificate $thumbprint is bound but is not installed" }
        }
    } catch {
        Add-Failure 'Binding' $kind $_.Exception.GetBaseException().Message
    }
}

# 2. What is being served now. By default, skip ports owned by Windows (process 4): step 1 covers them.
$listeners = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue)
if ($Port) {
    $wanted = $Port
    $listeners = @($listeners | Where-Object { $Port -contains $_.LocalPort })
} else {
    $wanted = @()
    $listeners = @($listeners | Where-Object { $commonPorts -contains $_.LocalPort -and $_.OwningProcess -ne 4 })
}
foreach ($p in $wanted | Where-Object { @($listeners | ForEach-Object LocalPort) -notcontains $_ }) {
    Add-Failure 'Port' "port $p" 'Nothing is listening on this port'
}
foreach ($group in $listeners | Group-Object LocalPort) {
    # One check per port, on IPv4 if there is one
    $l = $group.Group | Sort-Object { $_.LocalAddress -like '*:*' } | Select-Object -First 1
    $address = switch ($l.LocalAddress) { '0.0.0.0' { '127.0.0.1' } '::' { '::1' } default { $l.LocalAddress } }
    $process = (Get-Process -Id $l.OwningProcess -ErrorAction SilentlyContinue).ProcessName
    $where = "port $($l.LocalPort) ($process)"
    try {
        Add-Cert 'Port' $where ([ServerSslProbe]::Read($address, $l.LocalPort, $HostName, $TimeoutSeconds * 1000))
    } catch {
        Add-Failure 'Port' $where "No certificate could be read: $($_.Exception.GetBaseException().Message)"
    }
}

# 3. Certificate files. A .pem or .crt file can hold several certificates; private keys are ignored.
foreach ($item in $Path) {
    if (-not (Test-Path -LiteralPath $item)) {
        Add-Failure 'File' $item 'Not found'
        continue
    }
    $denied = $null
    $files = @(Get-ChildItem -LiteralPath $item -Recurse -File -ErrorAction SilentlyContinue -ErrorVariable denied |
        Where-Object { '.pem', '.crt', '.cer' -contains $_.Extension })
    foreach ($problem in $denied) { Add-Failure 'File' $item $problem.Exception.Message }
    if (-not $files -and -not $denied) { Add-Failure 'File' $item 'No .pem, .crt or .cer files here' }
    foreach ($file in $files) {
        try {
            $bytes = [IO.File]::ReadAllBytes($file.FullName)
            $text = [Text.Encoding]::ASCII.GetString($bytes)
            $blocks = [regex]::Matches($text, '-----BEGIN CERTIFICATE-----([^-]+)-----END CERTIFICATE-----')
            if ($blocks.Count) {
                foreach ($block in $blocks) {
                    $der = [Convert]::FromBase64String($block.Groups[1].Value)
                    Add-Cert 'File' $file.FullName (New-Object Security.Cryptography.X509Certificates.X509Certificate2 (, $der))
                }
            } elseif ($text -notmatch '-----BEGIN ') {
                Add-Cert 'File' $file.FullName (New-Object Security.Cryptography.X509Certificates.X509Certificate2 (, $bytes))
            }
        } catch {
            Add-Failure 'File' $file.FullName $_.Exception.GetBaseException().Message
        }
    }
}

# 4. Installed certificates that are not bound
foreach ($store in 'My', 'WebHosting') {
    if (-not (Test-Path "Cert:\LocalMachine\$store")) { continue }
    foreach ($cert in Get-ChildItem "Cert:\LocalMachine\$store") {
        if (-not $bound[$cert.Thumbprint]) { Add-Cert 'Store' "LocalMachine\$store" $cert }
    }
}

function Show-Results($Title, $Rows) {
    Write-Host ''
    Write-Host "== $Title ==" -ForegroundColor Cyan
    if (-not $Rows) { Write-Host 'None found.' }
    foreach ($r in $Rows | Sort-Object Days) {
        $colour = switch ($r.Status) { 'OK' { 'Green' } 'EXPIRING' { 'Yellow' } default { 'Red' } }
        Write-Host ''
        Write-Host "[$($r.Status)] $($r.Type): $($r.Where)" -ForegroundColor $colour
        if ($r.Error) { Write-Host "  Error:      $($r.Error)"; continue }
        Write-Host "  Expires:    $($r.Expires.ToString('yyyy-MM-dd HH:mm')) ($($r.Days) days left)"
        Write-Host "  Subject:    $($r.Subject)"
        if ($r.Names) { Write-Host "  Names:      $($r.Names)" }
        Write-Host "  Issuer:     $($r.Issuer)"
        Write-Host "  Thumbprint: $($r.Thumbprint)"
    }
}

$used = @($results | Where-Object { $_.Type -ne 'Store' })
$other = @($results | Where-Object { $_.Type -eq 'Store' })
Write-Host "SSL certificates on $env:COMPUTERNAME, $(Get-Date -Format 'yyyy-MM-dd HH:mm')"
Show-Results 'Bindings, ports and files' $used
Show-Results 'Other installed certificates (information only)' $other
Write-Host ''

if (-not $used) {
    Write-Host 'No certificate in use was found. Try -Port <port> or -Path <certificate folder>.' -ForegroundColor Yellow
    exit 2
}
if ($used | Where-Object { 'OK', 'EXPIRING' -notcontains $_.Status }) { exit 2 }
if ($used | Where-Object { $_.Status -eq 'EXPIRING' }) { exit 1 }
exit 0
