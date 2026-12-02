#requires -Version 5.1
<#
.SYNOPSIS
Read-only account activity search across domain controllers and optional servers.
.EXAMPLE
.\check-ad-logins.ps1 -Account svc-bc -Days 7
.EXAMPLE
.\check-ad-logins.ps1 -Account svc-bc -ComputerName DC01,DC02,APP01 -Days 14
.NOTES
Use an account permitted to read remote Security logs. No password is requested.
Automatic DC discovery needs the ActiveDirectory module (RSAT). Explicit computer
names do not. Remote Event Log firewall/RPC access must be available.
No AD objects, audit policies, or event logs are changed. Only local report files
are written. Missing/overwritten/disabled audit logs cannot be reconstructed.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string]$Account,
    [string[]]$AccountAliases = @(),
    [string[]]$ComputerName = @(),
    [ValidateRange(1, 365)]
    [int]$Days = 7,
    [datetime]$StartTime = (Get-Date).AddDays(-$Days),
    [datetime]$EndTime = (Get-Date),
    [string]$OutputDirectory = (Join-Path (Get-Location) ('ad-review-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 6)))
)

$ErrorActionPreference = 'Stop'
if ($StartTime -ge $EndTime) { throw 'StartTime must precede EndTime.' }
$names = @($Account) + @($AccountAliases)
foreach ($name in @($names)) {
    if ($name.Contains('\')) { $names += ($name -split '\\')[-1] }
    if ($name.Contains('@')) { $names += ($name -split '@')[0] }
}
$names = @($names | ForEach-Object { $_.Trim() } | Where-Object { $_ } | Sort-Object -Unique)
foreach ($name in $names) {
    if ($name.Contains("'") -or $name.Contains('"')) {
        throw 'Account names containing quotation marks are not supported.'
    }
}
if (-not $ComputerName.Count) {
    Import-Module ActiveDirectory -ErrorAction Stop
    $ComputerName = @(Get-ADDomainController -Filter * | Select-Object -ExpandProperty HostName)
}
$ComputerName = @($ComputerName | Where-Object { $_ } | Sort-Object -Unique)
if (-not $ComputerName.Count) { throw 'No computers were selected.' }
if (Test-Path -LiteralPath $OutputDirectory) { throw 'Output directory already exists. Choose a new directory.' }
$null = New-Item -ItemType Directory -Path $OutputDirectory
$OutputDirectory = (Resolve-Path -LiteralPath $OutputDirectory).Path

$labels = @{
    4624 = 'Successful logon'; 4625 = 'Failed logon'
    4648 = 'Explicit credential use'; 4672 = 'Special privileges assigned'
    4768 = 'Kerberos TGT request'; 4769 = 'Kerberos service ticket request'
    4771 = 'Kerberos preauthentication failure'; 4776 = 'NTLM credential validation'
    4740 = 'Account locked out'; 4723 = 'Password change attempt'
    4724 = 'Password reset attempt'; 1102 = 'Security log cleared'
}
$ids = ($labels.Keys | Sort-Object | ForEach-Object { 'EventID=' + $_ }) -join ' or '
$from = $StartTime.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
$to = $EndTime.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
# XPath comparisons are case sensitive. Filter the time/event IDs on the server,
# then match account names case-insensitively using named XML fields locally.
$xpath = "*[System[($ids) and TimeCreated[@SystemTime >= '$from' and @SystemTime <= '$to']]]"
$eventFile = Join-Path $OutputDirectory 'events.csv'
$xmlFile = Join-Path $OutputDirectory 'matching-events.xml.jsonl'
$coverage = New-Object 'System.Collections.Generic.List[object]'
$total = 0

function Protect-CsvValue([object]$Value) {
    # Avoid interpreting event data as a formula when the report opens in Excel.
    $text = [string]$Value
    if ($text -match '^[=+@\-\t\r\n]') { return "'" + $text }
    return $text
}

foreach ($computer in $ComputerName) {
    Write-Host "Reading Security events on $computer ..."
    $count = 0
    $oldestUtc = $null
    $status = 'Complete'
    $errorText = ''
    try {
        $oldest = Get-WinEvent -ComputerName $computer -LogName Security -Oldest -MaxEvents 1
        $oldestUtc = $oldest.TimeCreated.ToUniversalTime().ToString('o')
        if ($oldest.TimeCreated -gt $StartTime) {
            Write-Warning "$computer : available Security log begins after the requested start."
        }
        try {
            Get-WinEvent -ComputerName $computer -LogName Security -FilterXPath $xpath | ForEach-Object {
                $event = $_
                $rawXml = $event.ToXml()
                [xml]$xml = $rawXml
                $data = @{}
                foreach ($entry in $xml.Event.EventData.Data) {
                    if ($entry.Name) { $data[[string]$entry.Name] = [string]$entry.'#text' }
                }
                $fields = @('TargetUserName', 'SubjectUserName') | Where-Object {
                    $names -contains $data[$_]
                }
                # Include log-clearing events regardless of account: they are
                # coverage context, not evidence that the searched account acted.
                if ($fields.Count -or $event.Id -eq 1102) {
                    [pscustomobject][ordered]@{
                        TimeUtc = $event.TimeCreated.ToUniversalTime().ToString('o')
                        Computer = Protect-CsvValue $computer
                        RecordId = $event.RecordId
                        EventId = $event.Id
                        Description = $labels[[int]$event.Id]
                        MatchedFields = ($fields -join ';')
                        TargetAccount = Protect-CsvValue $data.TargetUserName
                        TargetDomain = Protect-CsvValue $data.TargetDomainName
                        SubjectAccount = Protect-CsvValue $data.SubjectUserName
                        SourceIp = Protect-CsvValue $data.IpAddress
                        Workstation = Protect-CsvValue $data.WorkstationName
                        CallerComputer = Protect-CsvValue $data.CallerComputerName
                        LogonType = $data.LogonType
                        AuthenticationPackage = Protect-CsvValue $data.AuthenticationPackageName
                        ServiceName = Protect-CsvValue $data.ServiceName
                        Status = $data.Status
                        SubStatus = $data.SubStatus
                        TargetServer = Protect-CsvValue $data.TargetServerName
                        ProcessName = Protect-CsvValue $data.ProcessName
                    } | Export-Csv -LiteralPath $eventFile -NoTypeInformation -Append -Encoding UTF8
                    [pscustomobject]@{ Computer = $computer; RecordId = $event.RecordId; Xml = $rawXml } |
                        ConvertTo-Json -Compress | Add-Content -LiteralPath $xmlFile -Encoding UTF8
                    $count++
                }
            }
        } catch {
            if ($_.FullyQualifiedErrorId -notlike 'NoMatchingEventsFound*') { throw }
        }
    } catch {
        $status = 'Incomplete'
        $errorText = $_.Exception.Message
        Write-Warning "$computer : query failed or was interrupted. $errorText"
    }
    $total += $count
    $coverage.Add([pscustomobject]@{
        Computer = $computer; Status = $status; MatchingEvents = $count
        OldestAvailableEventUtc = $oldestUtc; Error = $errorText
    })
}
$coverage | Export-Csv -LiteralPath (Join-Path $OutputDirectory 'coverage.csv') -NoTypeInformation -Encoding UTF8
@"
Account activity review (read-only)
Requested account: $Account
Matched aliases: $($names -join ', ')
Requested UTC window: $from to $to
Matching events and log-clearing context: $total
Read coverage.csv first; Incomplete means the server was not fully searched.
An empty result does not prove that the account was not used. Audit policies,
retention, other DCs/domains and destination servers affect available evidence.
Automatic discovery covers DCs in the current domain only. Add destination
servers with -ComputerName, and UPN aliases with -AccountAliases if needed.
Subject matches show the account as actor; Target matches show it as target.
Ticket requests and explicit-credential events do not prove a successful logon.
All report timestamps are UTC. Reports contain internal security information.
Raw matching XML is preserved as JSON lines; CSV values are spreadsheet-escaped.
This script does not check Entra cloud sign-ins or change audit policy.
"@ | Set-Content -LiteralPath (Join-Path $OutputDirectory 'README.txt') -Encoding UTF8
Write-Host "Finished. Exported $total events/context entries to $OutputDirectory"
$coverage | Format-Table Computer, Status, MatchingEvents, OldestAvailableEventUtc -AutoSize
