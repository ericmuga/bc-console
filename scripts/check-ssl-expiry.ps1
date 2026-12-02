<#
.SYNOPSIS
  Shows when SSL/TLS certificates expire. Read-only.

.DESCRIPTION
  With no -Target, checks the LDAPS server in AD_LDAPS_URL (server\.env), which password reset uses.
  Only that line of the file is used. No login is made: the script reads the certificate and disconnects.

  Exit code: 0 = OK, 1 = expires within -WarnDays, 2 = expired, not yet valid, or could not be checked.

.PARAMETER Target
  One or more servers: host, host:port, https://host[:port] or ldaps://host[:port].
  The default port is 443 (636 for ldaps://). The server must use TLS from the start of the connection,
  so SQL Server (1433) and STARTTLS ports (25, 587, 389) can't be checked.

.PARAMETER LocalStore
  Also checks the certificates in this computer's Personal store (LocalMachine\My).

.EXAMPLE
  .\check-ssl-expiry.ps1
.EXAMPLE
  .\check-ssl-expiry.ps1 -Target example.com, server01:8443 -WarnDays 60
.EXAMPLE
  .\check-ssl-expiry.ps1 -LocalStore
#>
[CmdletBinding()]
param(
    [string[]]$Target,
    [int]$WarnDays = 30,
    [int]$TimeoutSeconds = 10,
    [switch]$LocalStore,
    [string]$EnvFile
)

$ErrorActionPreference = 'Stop'
# Set here because Windows PowerShell 5.1 can leave $PSScriptRoot empty in param()
if (-not $EnvFile) { $EnvFile = Join-Path $PSScriptRoot '..\server\.env' }

# The validation callback is in C# because a PowerShell one can run on a thread that has no runspace.
# It accepts any certificate so that expired and self-signed ones can be read; nothing is sent after that.
if (-not ('SslExpiryProbe' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography.X509Certificates;

public class SslExpiryProbe
{
    public X509Certificate2 Certificate;
    public string Trust = "";

    public static SslExpiryProbe Read(string host, int port, int timeoutMs)
    {
        var probe = new SslExpiryProbe();
        using (var client = new TcpClient())
        {
            if (!client.ConnectAsync(host, port).Wait(timeoutMs))
                throw new TimeoutException("No connection within " + (timeoutMs / 1000) + " seconds");
            client.ReceiveTimeout = timeoutMs;
            client.SendTimeout = timeoutMs;
            using (var ssl = new SslStream(client.GetStream(), false, probe.Accept))
            {
                // 0 = let Windows choose the TLS version
                ssl.AuthenticateAsClient(host, null, (SslProtocols)0, false);
            }
        }
        if (probe.Certificate == null) throw new Exception("The server sent no certificate");
        return probe;
    }

    private bool Accept(object sender, X509Certificate cert, X509Chain chain, SslPolicyErrors errors)
    {
        if (cert != null) Certificate = new X509Certificate2(cert);
        Trust = errors == SslPolicyErrors.None ? "Trusted" : errors.ToString();
        return true;
    }
}
'@
}

function New-Result($Source, $Cert, $Trust) {
    $now = Get-Date
    $days = [int][math]::Floor(($Cert.NotAfter - $now).TotalDays)
    $status = if ($Cert.NotAfter -le $now) { 'EXPIRED' }
              elseif ($Cert.NotBefore -gt $now) { 'NOT YET VALID' }
              elseif ($days -le $WarnDays) { 'EXPIRING' }
              else { 'OK' }
    [pscustomobject]@{
        Source = $Source; Status = $status; DaysLeft = $days; Expires = $Cert.NotAfter.ToString('yyyy-MM-dd HH:mm')
        Subject = $Cert.Subject; Issuer = $Cert.Issuer; Trust = $Trust; Thumbprint = $Cert.Thumbprint
    }
}

function New-Failure($Source, $Message) {
    [pscustomobject]@{
        Source = $Source; Status = 'FAILED'; DaysLeft = $null; Expires = $null
        Subject = $null; Issuer = $null; Trust = $Message; Thumbprint = $null
    }
}

$results = @()

if (-not $Target) {
    $line = $null
    if (Test-Path -LiteralPath $EnvFile) {
        $line = Select-String -LiteralPath $EnvFile -Pattern '^\s*AD_LDAPS_URL\s*=\s*["'']?([^"''\s#]+)' | Select-Object -Last 1
    }
    if ($line) {
        $Target = @($line.Matches[0].Groups[1].Value)
    } elseif (-not $LocalStore) {
        Write-Host "AD_LDAPS_URL was not found in $EnvFile. Use -Target host:port." -ForegroundColor Red
        exit 2
    }
}

foreach ($item in $Target) {
    $source = $item
    try {
        $text = if ($item -match '^[a-z][a-z0-9+.-]*://') { $item } else { "https://$item" }
        $uri = [uri]$text
        if ($uri.Scheme -notin 'https', 'ldaps') { throw "Use https:// or ldaps://, not $($uri.Scheme)://" }
        if (-not $uri.Host) { throw 'Not a valid address' }
        $port = if ($uri.Port -gt 0) { $uri.Port } elseif ($uri.Scheme -eq 'ldaps') { 636 } else { 443 }
        $source = "$($uri.Host):$port"
        $probe = [SslExpiryProbe]::Read($uri.DnsSafeHost, $port, $TimeoutSeconds * 1000)
        $results += New-Result $source $probe.Certificate $probe.Trust
    } catch {
        $results += New-Failure $source $_.Exception.GetBaseException().Message
    }
}

if ($LocalStore) {
    foreach ($cert in Get-ChildItem Cert:\LocalMachine\My) {
        $results += New-Result 'LocalMachine\My' $cert 'Not checked'
    }
}

if (-not $results) {
    Write-Host 'No certificates found.'
    exit 0
}

$colours = @{ 'OK' = 'Green'; 'EXPIRING' = 'Yellow' }
foreach ($r in $results | Sort-Object { if ($null -eq $_.DaysLeft) { [int]::MinValue } else { $_.DaysLeft } }) {
    $colour = if ($colours[$r.Status]) { $colours[$r.Status] } else { 'Red' }
    Write-Host ''
    Write-Host "[$($r.Status)] $($r.Source)" -ForegroundColor $colour
    if ($r.Status -eq 'FAILED') {
        Write-Host "  Error:      $($r.Trust)"
        continue
    }
    Write-Host "  Expires:    $($r.Expires) ($($r.DaysLeft) days left)"
    Write-Host "  Subject:    $($r.Subject)"
    Write-Host "  Issuer:     $($r.Issuer)"
    Write-Host "  Trust:      $($r.Trust)"
    Write-Host "  Thumbprint: $($r.Thumbprint)"
}
Write-Host ''

if ($results | Where-Object { $_.Status -notin 'OK', 'EXPIRING' }) { exit 2 }
if ($results | Where-Object Status -eq 'EXPIRING') { exit 1 }
exit 0
