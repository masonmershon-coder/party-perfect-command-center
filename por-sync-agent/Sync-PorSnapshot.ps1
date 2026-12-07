<#
.SYNOPSIS
  Read-only POR SQL snapshot -> Command Center POST /api/por/sync

.NOTES
  Tuned for Party Perfect ENTERPRISE (POR on SQLEXP).
  SELECT only. Never INSERT/UPDATE/DELETE against POR.
#>
[CmdletBinding()]
param(
  [string]$ConfigPath = ""
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
} catch {}

if (-not $PSScriptRoot) {
  $PSScriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
}
if (-not $ConfigPath) {
  $ConfigPath = Join-Path $PSScriptRoot "config.json"
}

function Write-Log {
  param([string]$Message, [string]$Level = "INFO")
  $logDir = Join-Path $PSScriptRoot "logs"
  New-Item -ItemType Directory -Force -Path $logDir | Out-Null
  $line = "{0:o} [{1}] {2}" -f (Get-Date).ToUniversalTime(), $Level, $Message
  $line | Tee-Object -FilePath (Join-Path $logDir ("sync-{0:yyyyMMdd}.log" -f (Get-Date))) -Append
}

function Get-Config {
  if (-not (Test-Path $ConfigPath)) {
    throw "Missing config.json. Copy config.example.json to config.json and fill secrets."
  }
  Get-Content -Raw -Path $ConfigPath | ConvertFrom-Json
}

function New-SqlConnection([object]$Config) {
  if ($Config.UseWindowsAuth) {
    $cs = "Server=$($Config.SqlServer);Database=$($Config.SqlDatabase);Integrated Security=True;TrustServerCertificate=True;ApplicationIntent=ReadOnly;"
  } else {
    if (-not $Config.SqlUser -or -not $Config.SqlPassword) {
      throw "SqlUser/SqlPassword required when UseWindowsAuth is false."
    }
    $cs = "Server=$($Config.SqlServer);Database=$($Config.SqlDatabase);User ID=$($Config.SqlUser);Password=$($Config.SqlPassword);TrustServerCertificate=True;ApplicationIntent=ReadOnly;"
  }
  $conn = New-Object System.Data.SqlClient.SqlConnection $cs
  $conn.Open()
  return $conn
}

function Assert-SelectOnly([string]$Query) {
  $trimmed = $Query.TrimStart()
  if ($trimmed -notmatch '^(SELECT|WITH)\b') { throw "Blocked non-SELECT query." }
  if ($trimmed -match '\b(INSERT|UPDATE|DELETE|MERGE|DROP|ALTER|TRUNCATE|EXEC|EXECUTE)\b') {
    throw "Blocked dangerous SQL keyword."
  }
}

function Get-Scalar {
  param([System.Data.SqlClient.SqlConnection]$Connection, [string]$Query)
  Assert-SelectOnly $Query
  $cmd = $Connection.CreateCommand()
  $cmd.CommandText = $Query
  $cmd.CommandTimeout = 120
  $value = $cmd.ExecuteScalar()
  if ($null -eq $value -or $value -is [DBNull]) { return 0 }
  return [double]$value
}

function Read-Rows {
  param([System.Data.SqlClient.SqlConnection]$Connection, [string]$Query)
  Assert-SelectOnly $Query
  $cmd = $Connection.CreateCommand()
  $cmd.CommandText = $Query
  $cmd.CommandTimeout = 180
  $reader = $cmd.ExecuteReader()
  $rows = New-Object System.Collections.Generic.List[hashtable]
  try {
    while ($reader.Read()) {
      $map = @{}
      for ($i = 0; $i -lt $reader.FieldCount; $i++) {
        $name = $reader.GetName($i)
        if ($reader.IsDBNull($i)) {
          $map[$name] = $null
        } else {
          $map[$name] = $reader.GetValue($i)
        }
      }
      [void]$rows.Add($map)
    }
  } finally {
    $reader.Close()
  }
  return ,$rows.ToArray()
}

function Get-ColMap {
  param([System.Data.SqlClient.SqlConnection]$Connection, [string]$Table)
  $safe = $Table -replace '[^A-Za-z0-9_]', ''
  $rows = Read-Rows $Connection "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = N'dbo' AND TABLE_NAME = N'$safe'"
  $map = @{}
  foreach ($row in $rows) {
    $name = [string]$row.COLUMN_NAME
    if ($name -match '^[A-Za-z_][A-Za-z0-9_]*$') {
      $map[$name.ToLowerInvariant()] = $name
    }
  }
  return $map
}

function Select-Col {
  param($Map, [string[]]$Candidates)
  foreach ($candidate in $Candidates) {
    $key = $candidate.ToLowerInvariant()
    if ($Map.ContainsKey($key)) { return [string]$Map[$key] }
  }
  return $null
}

function Sql-Text {
  param([string]$Alias, [string]$Column)
  if (-not $Column) { return "NULL" }
  return "NULLIF(LTRIM(RTRIM(CAST($Alias.[$Column] AS nvarchar(300)))), N'')"
}

$config = Get-Config
Write-Log "Starting read-only POR sync -> $($config.CommandCenterUrl)"

$conn = $null
try {
  $conn = New-SqlConnection $config

  # Exclude POR "FEE - ..." and "DISCOUNT" categories from stock math - they are
  # service/fee lines (delivery, setup, waivers), NOT rentable inventory, and their
  # QTY/QYOT hold garbage counters that inflate out-on-rent and low-stock numbers.
  $notFee = "AND ISNULL(Category,'') NOT LIKE 'FEE%' AND ISNULL(Category,'') NOT LIKE 'DISCOUNT%'"

  $totalItems = [int](Get-Scalar $conn "SELECT COUNT(*) FROM dbo.ItemFile WHERE ISNULL(Inactive,0)=0 $notFee")
  $totalQty = Get-Scalar $conn @"
SELECT SUM(CASE WHEN ISNULL(QTY,0) > 100000 THEN 0 ELSE ISNULL(QTY,0) END)
FROM dbo.ItemFile WHERE ISNULL(Inactive,0)=0 $notFee
"@
  $outQty = Get-Scalar $conn @"
SELECT SUM(CASE WHEN ISNULL(QYOT,0) > 100000 THEN 0 ELSE ISNULL(QYOT,0) END)
FROM dbo.ItemFile WHERE ISNULL(Inactive,0)=0 $notFee
"@
  $availQty = [math]::Max(0, $totalQty - $outQty)

  $catRows = Read-Rows $conn @"
SELECT TOP 165
  ISNULL(NULLIF(LTRIM(RTRIM(Category)), ''), N'Uncategorized') AS CategoryName,
  COUNT(*) AS ItemCount,
  SUM(CASE WHEN ISNULL(QTY,0) > 100000 THEN 0 ELSE ISNULL(QTY,0) END) AS Quantity,
  SUM(CASE WHEN ISNULL(QYOT,0) > 100000 THEN 0 ELSE ISNULL(QYOT,0) END) AS QtyOut
FROM dbo.ItemFile
WHERE ISNULL(Inactive,0)=0 $notFee
GROUP BY ISNULL(NULLIF(LTRIM(RTRIM(Category)), ''), N'Uncategorized')
ORDER BY ItemCount DESC
"@

  $categories = @()
  foreach ($row in $catRows) {
    $q = [double]$row.Quantity
    $o = [double]$row.QtyOut
    $a = [math]::Max(0, $q - $o)
    $categories += @{
      name = [string]$row.CategoryName
      itemCount = [int]$row.ItemCount
      quantity = [math]::Round($q, 2)
      available = [math]::Round($a, 2)
    }
  }

  $itemRows = Read-Rows $conn @"
SELECT TOP 300
  CAST([KEY] AS nvarchar(64)) AS ItemKey,
  CAST([Name] AS nvarchar(200)) AS ItemName,
  ISNULL(NULLIF(LTRIM(RTRIM(Category)), ''), N'Uncategorized') AS CategoryName,
  CASE WHEN ISNULL(QTY,0) > 100000 THEN 0 ELSE ISNULL(QTY,0) END AS Quantity,
  CASE WHEN ISNULL(QYOT,0) > 100000 THEN 0 ELSE ISNULL(QYOT,0) END AS QtyOut,
  ISNULL(RATE1, ISNULL(SELL, 0)) AS Rate
FROM dbo.ItemFile
WHERE ISNULL(Inactive,0)=0 $notFee
ORDER BY QtyOut DESC, [Name]
"@

  $items = @()
  foreach ($row in $itemRows) {
    $q = [double]$row.Quantity
    $o = [double]$row.QtyOut
    $a = [math]::Max(0, $q - $o)
    $status = if ($a -le 0 -and $o -gt 0) { "reserved" } elseif (($a / [math]::Max($q, 1)) -lt 0.25) { "maintenance" } else { "available" }
    $items += @{
      id = "por-item-$($row.ItemKey)"
      name = [string]$row.ItemName
      category = [string]$row.CategoryName
      quantity = [math]::Round($q, 2)
      available = [math]::Round($a, 2)
      pricePerDay = [math]::Round([double]$row.Rate, 2)
      status = $status
      notes = "Live from Point of Rental (read-only)"
    }
  }

  $arActiveFilter = "ISNULL(Inactive,0)=0"
  try {
    # Probe Inactive column (POR CustomerFile usually has it; fall back if not).
    [void](Get-Scalar $conn "SELECT TOP 1 ISNULL(Inactive,0) FROM dbo.CustomerFile")
  } catch {
    $arActiveFilter = "1=1"
    Write-Log "CustomerFile.Inactive unavailable — AR query will not filter inactive customers" "WARN"
  }

  # Positive balances only (credits netted out of overdue/open AR). Active customers when column exists.
  $arOpen = Get-Scalar $conn "SELECT SUM(ISNULL(CurrentBalance,0)) FROM dbo.CustomerFile WHERE $arActiveFilter AND ISNULL(CurrentBalance,0) > 0"
  $arCount = [int](Get-Scalar $conn "SELECT COUNT(*) FROM dbo.CustomerFile WHERE $arActiveFilter AND ISNULL(CurrentBalance,0) > 0")

  $agingRows = Read-Rows $conn @"
SELECT
  SUM(CASE WHEN AgeDate IS NULL OR AgeDate >= DATEADD(day, -30, GETDATE()) THEN ISNULL(CurrentBalance,0) ELSE 0 END) AS AgingCurrent,
  SUM(CASE WHEN AgeDate < DATEADD(day, -30, GETDATE()) AND AgeDate >= DATEADD(day, -60, GETDATE()) THEN ISNULL(CurrentBalance,0) ELSE 0 END) AS Aging30,
  SUM(CASE WHEN AgeDate < DATEADD(day, -60, GETDATE()) AND AgeDate >= DATEADD(day, -90, GETDATE()) THEN ISNULL(CurrentBalance,0) ELSE 0 END) AS Aging60,
  SUM(CASE WHEN AgeDate < DATEADD(day, -90, GETDATE()) AND AgeDate >= DATEADD(day, -120, GETDATE()) THEN ISNULL(CurrentBalance,0) ELSE 0 END) AS Aging90,
  SUM(CASE WHEN AgeDate < DATEADD(day, -120, GETDATE()) THEN ISNULL(CurrentBalance,0) ELSE 0 END) AS Aging120
FROM dbo.CustomerFile
WHERE $arActiveFilter AND ISNULL(CurrentBalance,0) > 0
"@

  $aging = @{ current = 0.0; days30 = 0.0; days60 = 0.0; days90 = 0.0; days120Plus = 0.0 }
  if ($agingRows.Count -gt 0) {
    $ar = $agingRows[0]
    $aging.current = [math]::Round([double]$ar.AgingCurrent, 2)
    $aging.days30 = [math]::Round([double]$ar.Aging30, 2)
    $aging.days60 = [math]::Round([double]$ar.Aging60, 2)
    $aging.days90 = [math]::Round([double]$ar.Aging90, 2)
    $aging.days120Plus = [math]::Round([double]$ar.Aging120, 2)
  }

  $payCount = [int](Get-Scalar $conn "SELECT COUNT(*) FROM dbo.PaymentFile WHERE [Date] >= DATEADD(hour, -24, GETDATE())")
  $payVolume = Get-Scalar $conn "SELECT SUM(ISNULL(Amount,0)) FROM dbo.PaymentFile WHERE [Date] >= DATEADD(hour, -24, GETDATE())"

  # Revenue over time (real collected payments) so Mike can answer "how did we do this week/month/year".
  $revWeek = Get-Scalar $conn "SELECT SUM(ISNULL(Amount,0)) FROM dbo.PaymentFile WHERE [Date] >= DATEADD(day, -7, GETDATE())"
  $revMonthToDate = Get-Scalar $conn "SELECT SUM(ISNULL(Amount,0)) FROM dbo.PaymentFile WHERE [Date] >= DATEADD(day, 1-DAY(GETDATE()), CAST(CAST(GETDATE() AS date) AS datetime))"
  $rev30 = Get-Scalar $conn "SELECT SUM(ISNULL(Amount,0)) FROM dbo.PaymentFile WHERE [Date] >= DATEADD(day, -30, GETDATE())"
  $revYearToDate = Get-Scalar $conn "SELECT SUM(ISNULL(Amount,0)) FROM dbo.PaymentFile WHERE [Date] >= DATEFROMPARTS(YEAR(GETDATE()),1,1)"

  # Open contracts = ContractFile with open/out/reservation status (not customers with QtyOut).
  $openContracts = 0
  try {
    $openContracts = [int](Get-Scalar $conn @"
SELECT COUNT(*) FROM dbo.ContractFile
WHERE UPPER(LTRIM(RTRIM(CAST(Status AS nvarchar(10))))) IN (N'R', N'O')
"@)
  } catch {
    Write-Log ("ContractFile openContracts unavailable: {0}" -f $_.Exception.Message) "WARN"
    $openContracts = [int](Get-Scalar $conn "SELECT COUNT(*) FROM dbo.CustomerFile WHERE ISNULL(QtyOut,0) > 0")
  }

  # Deliveries / returns = Transactions on those dates (not CustomerFile.LastActive edits).
  $deliveriesToday = 0
  $returnsDueToday = 0
  try {
    $deliveriesToday = [int](Get-Scalar $conn @"
SELECT COUNT(*) FROM dbo.Transactions
WHERE DeliveryDate IS NOT NULL
  AND CAST(DeliveryDate AS date) = CAST(GETDATE() AS date)
  AND ISNULL(Archived,0)=0
  AND ISNULL(Cancelled,0)=0
"@)
    $returnsDueToday = [int](Get-Scalar $conn @"
SELECT COUNT(*) FROM dbo.Transactions
WHERE PickupDate IS NOT NULL
  AND CAST(PickupDate AS date) = CAST(GETDATE() AS date)
  AND ISNULL(Archived,0)=0
  AND ISNULL(Cancelled,0)=0
"@)
  } catch {
    Write-Log ("Transactions deliveries/returns today unavailable: {0}" -f $_.Exception.Message) "WARN"
  }

  # --- Sales pipeline + catalog for Mike ticket completion (best-effort; never fail sync) ---
  $openQuotes = 0
  $openReservations = 0
  $quotesWithin14 = 0
  try {
    $openQuotes = [int](Get-Scalar $conn @"
SELECT COUNT(*) FROM dbo.ContractFile
WHERE UPPER(LTRIM(RTRIM(CAST(Status AS nvarchar(10))))) IN (N'Q')
"@)
    $openReservations = [int](Get-Scalar $conn @"
SELECT COUNT(*) FROM dbo.ContractFile
WHERE UPPER(LTRIM(RTRIM(CAST(Status AS nvarchar(10))))) IN (N'R')
"@)
    $quotesWithin14 = [int](Get-Scalar $conn @"
SELECT COUNT(*) FROM dbo.ContractFile
WHERE UPPER(LTRIM(RTRIM(CAST(Status AS nvarchar(10))))) IN (N'Q')
  AND BegDate IS NOT NULL
  AND CAST(BegDate AS date) >= CAST(GETDATE() AS date)
  AND CAST(BegDate AS date) <= DATEADD(day, 14, CAST(GETDATE() AS date))
"@)
    Write-Log ("ContractFile quotes={0} reservations={1} quotes<=14d={2}" -f $openQuotes, $openReservations, $quotesWithin14)
  } catch {
    Write-Log ("ContractFile quote counts unavailable: {0}" -f $_.Exception.Message) "WARN"
  }

  $serviceItems = @()
  try {
    $serviceRows = Read-Rows $conn @"
SELECT TOP 40
  CAST([KEY] AS nvarchar(64)) AS ItemKey,
  CAST([Name] AS nvarchar(200)) AS ItemName,
  ISNULL(NULLIF(LTRIM(RTRIM(Category)), ''), N'Uncategorized') AS CategoryName,
  CASE WHEN ISNULL(QTY,0) > 100000 THEN 0 ELSE ISNULL(QTY,0) END AS Quantity,
  CASE WHEN ISNULL(QYOT,0) > 100000 THEN 0 ELSE ISNULL(QYOT,0) END AS QtyOut,
  ISNULL(RATE1, ISNULL(SELL, 0)) AS Rate
FROM dbo.ItemFile
WHERE ISNULL(Inactive,0)=0
  AND (
    [Name] LIKE N'%Delivery%'
    OR [Name] LIKE N'%Pick%Up%'
    OR [Name] LIKE N'%Pickup%'
    OR [Name] LIKE N'%Linen Bag%'
    OR [Name] LIKE N'%Room Flip%'
    OR [Name] LIKE N'%Flip%'
    OR [Name] LIKE N'%Labor%'
    OR [Name] LIKE N'%Convenience%'
    OR Category LIKE N'%Service%'
    OR Category LIKE N'%Fee%'
    OR Category LIKE N'%Labor%'
  )
ORDER BY [Name]
"@
    foreach ($row in $serviceRows) {
      $q = [double]$row.Quantity
      $o = [double]$row.QtyOut
      $a = [math]::Max(0, $q - $o)
      $serviceItems += @{
        id = "por-svc-$($row.ItemKey)"
        name = [string]$row.ItemName
        category = [string]$row.CategoryName
        quantity = [math]::Round($q, 2)
        available = [math]::Round($a, 2)
        pricePerDay = [math]::Round([double]$row.Rate, 2)
        kind = "service"
      }
    }
  } catch {
    Write-Log ("Service SKU pull failed: {0}" -f $_.Exception.Message) "WARN"
  }

  $catalogItems = @()
  try {
    $catalogRows = Read-Rows $conn @"
SELECT TOP 300
  CAST([KEY] AS nvarchar(64)) AS ItemKey,
  CAST([Name] AS nvarchar(200)) AS ItemName,
  ISNULL(NULLIF(LTRIM(RTRIM(Category)), ''), N'Uncategorized') AS CategoryName,
  CASE WHEN ISNULL(QTY,0) > 100000 THEN 0 ELSE ISNULL(QTY,0) END AS Quantity,
  CASE WHEN ISNULL(QYOT,0) > 100000 THEN 0 ELSE ISNULL(QYOT,0) END AS QtyOut,
  ISNULL(RATE1, ISNULL(SELL, 0)) AS Rate
FROM dbo.ItemFile
WHERE ISNULL(Inactive,0)=0
  AND LTRIM(RTRIM(ISNULL([Name], N''))) <> N''
ORDER BY CategoryName, [Name]
"@
    foreach ($row in $catalogRows) {
      $q = [double]$row.Quantity
      $o = [double]$row.QtyOut
      $a = [math]::Max(0, $q - $o)
      $catalogItems += @{
        id = "por-cat-$($row.ItemKey)"
        name = [string]$row.ItemName
        category = [string]$row.CategoryName
        quantity = [math]::Round($q, 2)
        available = [math]::Round($a, 2)
        pricePerDay = [math]::Round([double]$row.Rate, 2)
        kind = "product"
      }
    }
  } catch {
    Write-Log ("Catalog pull failed: {0}" -f $_.Exception.Message) "WARN"
  }

  # --- Full catalog (with NUM) + reservations for quoting / availability ---
  # Best-effort: never fail the main inventory snapshot if these tables differ.
  $fullCatalogItems = @()
  $reservationLines = @()
  $reservationsQueryOk = $false
  try {
    $fullRows = Read-Rows $conn @"
SELECT
  CAST([KEY] AS nvarchar(64)) AS Sku,
  CAST([Name] AS nvarchar(200)) AS ItemName,
  CAST(ISNULL(Category, N'') AS nvarchar(64)) AS CategoryCode,
  CAST(ISNULL(NUM, N'') AS nvarchar(64)) AS Num,
  CASE WHEN ISNULL(QTY,0) > 100000 THEN 0 ELSE ISNULL(QTY,0) END AS Quantity,
  CASE WHEN ISNULL(QYOT,0) > 100000 THEN 0 ELSE ISNULL(QYOT,0) END AS QtyOut,
  ISNULL(RATE1, ISNULL(SELL, 0)) AS Rate
FROM dbo.ItemFile
WHERE ISNULL(Inactive,0)=0
  AND LTRIM(RTRIM(ISNULL([Name], N''))) <> N''
ORDER BY [Name]
"@
    foreach ($row in $fullRows) {
      $q = [double]$row.Quantity
      $o = [double]$row.QtyOut
      $a = [math]::Max(0, $q - $o)
      $catCode = [string]$row.CategoryCode
      $fullCatalogItems += @{
        sku = [string]$row.Sku
        name = [string]$row.ItemName
        categoryCode = $catCode
        category = $catCode
        num = ([string]$row.Num).Trim()
        ratePerDay = [math]::Round([double]$row.Rate, 2)
        qty = [math]::Round($q, 2)
        available = [math]::Round($a, 2)
      }
    }
    Write-Log ("Full catalog rows={0} withNum={1}" -f $fullCatalogItems.Count, @($fullCatalogItems | Where-Object { $_.num }).Count)
  } catch {
    Write-Log ("Full catalog (NUM) pull failed: {0}" -f $_.Exception.Message) "WARN"
  }

  try {
    $resRows = Read-Rows $conn @"
SELECT
  CAST(ti.ITEM AS nvarchar(64)) AS ItemKey,
  CASE WHEN ISNULL(ti.QTY,0) > 100000 THEN 0 ELSE ISNULL(ti.QTY,0) END AS Qty,
  ti.CNTR AS ContractNumber,
  t.DeliveryDate,
  t.PickupDate,
  t.EventEndDate,
  CAST(ISNULL(t.STAT, N'') AS nvarchar(10)) AS Status
FROM dbo.TransactionItems ti
INNER JOIN dbo.Transactions t ON t.CNTR = ti.CNTR
WHERE ISNULL(ti.Archived,0)=0
  AND ISNULL(t.Archived,0)=0
  AND ISNULL(t.Cancelled,0)=0
  AND (t.PickupDate IS NULL OR CAST(t.PickupDate AS date) >= CAST(GETDATE() AS date))
  AND ISNULL(ti.QTY,0) BETWEEN 1 AND 100000
  AND UPPER(LEFT(LTRIM(RTRIM(CAST(ISNULL(t.STAT, N'') AS nvarchar(10)))), 1)) IN (N'R', N'O', N'Q')
"@
    $reservationsQueryOk = $true
    foreach ($row in $resRows) {
      $status = ([string]$row.Status).Trim().ToUpperInvariant()
      if (-not $status) { continue }
      $first = $status.Substring(0, 1)
      if ($first -notin @('R', 'O', 'Q')) { continue }
      $firm = ($first -eq 'R' -or $first -eq 'O')
      $delivery = $null
      $pickup = $null
      if ($null -ne $row.DeliveryDate -and $row.DeliveryDate -isnot [DBNull]) {
        $delivery = ([datetime]$row.DeliveryDate).ToString("yyyy-MM-dd")
      }
      if ($null -ne $row.PickupDate -and $row.PickupDate -isnot [DBNull]) {
        $pickup = ([datetime]$row.PickupDate).ToString("yyyy-MM-dd")
      }
      if (-not $delivery -and $null -ne $row.EventEndDate -and $row.EventEndDate -isnot [DBNull]) {
        $delivery = ([datetime]$row.EventEndDate).ToString("yyyy-MM-dd")
      }
      if (-not $delivery) { continue }
      if (-not $pickup) { $pickup = $delivery }
      $reservationLines += @{
        itemKey = ([string]$row.ItemKey).Trim()
        qty = [math]::Round([double]$row.Qty, 2)
        delivery = $delivery
        pickup = $pickup
        status = $status
        firm = [bool]$firm
      }
    }
    Write-Log ("Reservation lines={0} firm={1}" -f $reservationLines.Count, @($reservationLines | Where-Object { $_.firm }).Count)
  } catch {
    Write-Log ("Reservations pull failed: {0}" -f $_.Exception.Message) "WARN"
  }

  # Contract-level deliveries for the phone route. Best-effort: a missing
  # column logs a warning and the inventory snapshot still posts.
  $deliveryJobs = @()
  $deliveryPushOk = $false
  $deliveryWindowStart = (Get-Date).Date.AddDays(-1).ToString("yyyy-MM-dd")
  $deliveryWindowEnd = (Get-Date).Date.AddDays(21).ToString("yyyy-MM-dd")
  try {
    $tMap = Get-ColMap $conn "Transactions"
    $cMap = Get-ColMap $conn "CustomerFile"
    $tName = Select-Col $tMap @("CusName","CustomerName","CustName","BillName","BillToName","Name","Contact","ContactName")
    $tPhone = Select-Col $tMap @("Phone","Phone1","Tel","Telephone","Cell","Mobile","ContactPhone")
    $tAddr = Select-Col $tMap @("DelAddr1","DelAddress","DelAddr","DeliveryAddress","ShipAddress","ShipAddr1","Address1","Addr1","Address","Street")
    $tAddr2 = Select-Col $tMap @("DelAddr2","ShipAddr2","Address2","Addr2")
    $tCity = Select-Col $tMap @("DelCity","ShipCity","City")
    $tState = Select-Col $tMap @("DelState","ShipState","State")
    $tZip = Select-Col $tMap @("DelZip","ShipZip","Zip","Postal","ZipCode")
    $tNotes = Select-Col $tMap @("DelNotes","DeliveryNotes","Notes","Comment","Comments","Instructions","SpecialInstr","Directions")
    $cusLink = Select-Col $tMap @("CUSN","CustNo","CustomerNo","CustomerKey","CusKey")
    $cusKey = Select-Col $cMap @("CUSN","CustNo","CustomerNo","KEY")
    $cName = Select-Col $cMap @("Name","CustName","CustomerName","Company","BillName")
    $cPhone = Select-Col $cMap @("Phone","Phone1","Tel","Cell","Mobile")
    $cAddr = Select-Col $cMap @("Address1","Addr1","Address","Street")
    $cCity = Select-Col $cMap @("City")
    $cState = Select-Col $cMap @("State")
    $cZip = Select-Col $cMap @("Zip","Postal","ZipCode")
    $join = ""
    if ($cusLink -and $cusKey) {
      $join = "LEFT JOIN dbo.CustomerFile c ON CAST(c.[$cusKey] AS nvarchar(64)) = CAST(t.[$cusLink] AS nvarchar(64))"
    } else {
      $cName = $null
      $cPhone = $null
      $cAddr = $null
      $cCity = $null
      $cState = $null
      $cZip = $null
    }
    $nameSql = "COALESCE($(Sql-Text 't' $tName), $(Sql-Text 'c' $cName), N'')"
    $phoneSql = "COALESCE($(Sql-Text 't' $tPhone), $(Sql-Text 'c' $cPhone), N'')"
    $addrBits = @(
      (Sql-Text 't' $tAddr), (Sql-Text 't' $tAddr2), (Sql-Text 't' $tCity), (Sql-Text 't' $tState), (Sql-Text 't' $tZip),
      (Sql-Text 'c' $cAddr), (Sql-Text 'c' $cCity), (Sql-Text 'c' $cState), (Sql-Text 'c' $cZip)
    )
    $addrWrapped = @()
    foreach ($bit in $addrBits) { $addrWrapped += "ISNULL($bit, N'')" }
    $addrSql = "LTRIM(RTRIM(CONCAT($($addrWrapped -join ", N' ', "))))"
    $notesSql = Sql-Text 't' $tNotes
    if (-not $tNotes) { $notesSql = "N''" }
    $deliverySql = @"
SELECT TOP 6000
  CAST(t.CNTR AS nvarchar(64)) AS ContractNumber,
  t.DeliveryDate,
  t.PickupDate,
  CAST(ISNULL(t.STAT, N'') AS nvarchar(20)) AS Status,
  $nameSql AS CustomerName,
  $phoneSql AS Phone,
  $addrSql AS AddressLine,
  $notesSql AS Notes,
  CASE WHEN ISNULL(ti.QTY,0) > 100000 THEN 0 ELSE ISNULL(ti.QTY,0) END AS Qty,
  CAST(ti.ITEM AS nvarchar(64)) AS ItemKey,
  COALESCE(
    NULLIF(LTRIM(RTRIM(CAST(iNum.[Name] AS nvarchar(200)))), N''),
    NULLIF(LTRIM(RTRIM(CAST(iKey.[Name] AS nvarchar(200)))), N''),
    NULLIF(LTRIM(RTRIM(CAST(ti.ITEM AS nvarchar(200)))), N'')
  ) AS ItemName,
  CAST(ISNULL(COALESCE(iNum.Category, iKey.Category), N'') AS nvarchar(80)) AS CategoryName
FROM dbo.Transactions t
INNER JOIN dbo.TransactionItems ti ON t.CNTR = ti.CNTR
LEFT JOIN dbo.ItemFile iNum ON CAST(iNum.NUM AS nvarchar(64)) = LTRIM(RTRIM(CAST(ti.ITEM AS nvarchar(64))))
LEFT JOIN dbo.ItemFile iKey ON CAST(iKey.[KEY] AS nvarchar(64)) = LTRIM(RTRIM(CAST(ti.ITEM AS nvarchar(64))))
$join
WHERE ISNULL(ti.Archived,0)=0
  AND ISNULL(t.Archived,0)=0
  AND ISNULL(t.Cancelled,0)=0
  AND UPPER(LEFT(LTRIM(RTRIM(CAST(ISNULL(t.STAT, N'') AS nvarchar(10)))), 1)) IN (N'R', N'O')
  AND (
    (t.DeliveryDate IS NOT NULL AND CAST(t.DeliveryDate AS date) BETWEEN DATEADD(day, -1, CAST(GETDATE() AS date)) AND DATEADD(day, 21, CAST(GETDATE() AS date)))
    OR (t.PickupDate IS NOT NULL AND CAST(t.PickupDate AS date) BETWEEN DATEADD(day, -1, CAST(GETDATE() AS date)) AND DATEADD(day, 21, CAST(GETDATE() AS date)))
  )
"@
    $delRows = Read-Rows $conn $deliverySql
    $groups = @{}
    foreach ($row in $delRows) {
      $cat = ([string]$row.CategoryName).ToUpperInvariant()
      $itemName = ([string]$row.ItemName).Trim()
      if ($cat.StartsWith("FEE") -or $cat.StartsWith("DISCOUNT")) { continue }
      if ($itemName.ToUpperInvariant().StartsWith("FEE") -or $itemName.ToUpperInvariant().StartsWith("DISCOUNT")) { continue }
      $qty = 0
      if ($null -ne $row.Qty -and $row.Qty -isnot [DBNull]) { $qty = [double]$row.Qty }
      if ($qty -le 0 -or -not $itemName) { continue }
      $cntr = ([string]$row.ContractNumber).Trim()
      if (-not $cntr) { continue }
      if (-not $groups.ContainsKey($cntr)) {
        $delivery = $null
        $pickup = $null
        if ($null -ne $row.DeliveryDate -and $row.DeliveryDate -isnot [DBNull]) {
          $delivery = ([datetime]$row.DeliveryDate).ToString("yyyy-MM-dd")
        }
        if ($null -ne $row.PickupDate -and $row.PickupDate -isnot [DBNull]) {
          $pickup = ([datetime]$row.PickupDate).ToString("yyyy-MM-dd")
        }
        $address = ([string]$row.AddressLine).Trim() -replace '\s+', ' '
        $groups[$cntr] = @{
          contract = $cntr
          customerName = ([string]$row.CustomerName).Trim()
          phone = ([string]$row.Phone).Trim()
          address = $address
          notes = ([string]$row.Notes).Trim()
          deliveryDate = $delivery
          pickupDate = $pickup
          porStatus = ([string]$row.Status).Trim()
          items = New-Object System.Collections.Generic.List[object]
        }
      }
      [void]$groups[$cntr].items.Add(@{
        name = $itemName
        qty = [math]::Round($qty, 2)
        itemKey = ([string]$row.ItemKey).Trim()
      })
    }
    $jobList = New-Object System.Collections.Generic.List[object]
    foreach ($key in $groups.Keys) {
      $job = $groups[$key]
      if ($job.items.Count -gt 80) {
        $trimmed = New-Object System.Collections.Generic.List[object]
        $n = 0
        foreach ($item in $job.items) {
          if ($n -ge 80) { break }
          [void]$trimmed.Add($item)
          $n++
        }
        $job.items = $trimmed
      }
      $job.items = @($job.items.ToArray())
      [void]$jobList.Add($job)
    }
    $deliveryJobs = @($jobList.ToArray())
    $deliveryPushOk = $true
    Write-Log ("Delivery jobs={0} nameCol={1} addrCol={2} phoneCol={3}" -f $deliveryJobs.Count, $tName, $tAddr, $tPhone)
  } catch {
    Write-Log ("Delivery jobs pull failed: {0}" -f $_.Exception.Message) "WARN"
  }

  $snapshot = [ordered]@{
    version = 1
    syncedAt = (Get-Date).ToUniversalTime().ToString("o")
    sourceHost = [string]$config.SourceHost
    sourceDatabase = [string]$config.SqlDatabase
    inventory = [ordered]@{
      totalItems = $totalItems
      totalQuantity = [math]::Round($totalQty, 2)
      availableQuantity = [math]::Round($availQty, 2)
      outQuantity = [math]::Round($outQty, 2)
      categories = $categories
      items = $items
    }
    money = [ordered]@{
      arOpenBalance = [math]::Round($arOpen, 2)
      arCustomerCount = $arCount
      aging = [ordered]@{
        current = $aging.current
        days30 = $aging.days30
        days60 = $aging.days60
        days90 = $aging.days90
        days120Plus = $aging.days120Plus
      }
      paymentsLast24h = [ordered]@{
        count = $payCount
        volume = [math]::Round($payVolume, 2)
      }
      revenue = [ordered]@{
        last7Days = [math]::Round($revWeek, 2)
        monthToDate = [math]::Round($revMonthToDate, 2)
        last30Days = [math]::Round($rev30, 2)
        yearToDate = [math]::Round($revYearToDate, 2)
      }
    }
    ops = [ordered]@{
      openContracts = $openContracts
      deliveriesToday = $deliveriesToday
      returnsDueToday = $returnsDueToday
    }
    sales = [ordered]@{
      openQuotes = $openQuotes
      openReservations = $openReservations
      quotesEventWithin14Days = $quotesWithin14
      serviceItems = $serviceItems
      catalogItems = $catalogItems
    }
  }

  $json = $snapshot | ConvertTo-Json -Depth 8 -Compress
  $baseUrl = $config.CommandCenterUrl.TrimEnd('/')
  $headers = @{
    Authorization = "Bearer $($config.PorSyncSecret)"
    "Content-Type" = "application/json"
  }

  $response = Invoke-RestMethod -Method Post -Uri "$baseUrl/api/por/sync" -Headers $headers -Body $json -TimeoutSec 90
  Write-Log ("Push OK. items={0} AR={1} out={2} pay24h={3} catalog={4} services={5} quotes={6}" -f $totalItems, $arOpen, $outQty, $payCount, $catalogItems.Count, $serviceItems.Count, $openQuotes)
  ($response | ConvertTo-Json -Depth 4 -Compress) | ForEach-Object { Write-Log $_ }

  if ($fullCatalogItems.Count -gt 0) {
    try {
      $catalogPayload = [ordered]@{
        source = "ENTERPRISE Sync-PorSnapshot ItemFile"
        syncedAt = (Get-Date).ToUniversalTime().ToString("o")
        activeItems = $fullCatalogItems.Count
        items = $fullCatalogItems
      }
      $catalogJson = $catalogPayload | ConvertTo-Json -Depth 6 -Compress
      $catResp = Invoke-RestMethod -Method Post -Uri "$baseUrl/api/por/sync/catalog" -Headers $headers -Body $catalogJson -TimeoutSec 180
      Write-Log ("Full catalog push OK. items={0}" -f $fullCatalogItems.Count)
      ($catResp | ConvertTo-Json -Depth 4 -Compress) | ForEach-Object { Write-Log $_ }
    } catch {
      Write-Log ("Full catalog push failed: {0}" -f $_.Exception.Message) "WARN"
    }
  }

  if ($reservationsQueryOk) {
    try {
      # Push even when empty so Redis doesn't keep stale future holds forever.
      $resPayload = [ordered]@{
        source = "ENTERPRISE Sync-PorSnapshot Transactions+TransactionItems"
        syncedAt = (Get-Date).ToUniversalTime().ToString("o")
        reservations = @($reservationLines)
      }
      $resJson = $resPayload | ConvertTo-Json -Depth 6 -Compress
      $resResp = Invoke-RestMethod -Method Post -Uri "$baseUrl/api/por/sync/reservations" -Headers $headers -Body $resJson -TimeoutSec 180
      Write-Log ("Reservations push OK. lines={0}" -f $reservationLines.Count)
      ($resResp | ConvertTo-Json -Depth 4 -Compress) | ForEach-Object { Write-Log $_ }
    } catch {
      Write-Log ("Reservations push failed: {0}" -f $_.Exception.Message) "WARN"
    }
  }

  if ($deliveryPushOk) {
    try {
      $delPayload = [ordered]@{
        source = "ENTERPRISE Sync-PorSnapshot Transactions"
        syncedAt = (Get-Date).ToUniversalTime().ToString("o")
        windowStart = $deliveryWindowStart
        windowEnd = $deliveryWindowEnd
        jobs = @($deliveryJobs)
      }
      $delJson = $delPayload | ConvertTo-Json -Depth 6 -Compress
      $delResp = Invoke-RestMethod -Method Post -Uri "$baseUrl/api/por/sync/deliveries" -Headers $headers -Body $delJson -TimeoutSec 180
      Write-Log ("Deliveries push OK. jobs={0}" -f @($deliveryJobs).Count)
      ($delResp | ConvertTo-Json -Depth 4 -Compress) | ForEach-Object { Write-Log $_ }
    } catch {
      Write-Log ("Deliveries push failed: {0}" -f $_.Exception.Message) "WARN"
    }
  }
}
catch {
  Write-Log $_.Exception.Message "ERROR"
  throw
}
finally {
  if ($conn) { $conn.Close(); $conn.Dispose() }
}
