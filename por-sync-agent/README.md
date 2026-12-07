# POR sync agent (ENTERPRISE)

Read-only SQL snapshot → Party Perfect Command Center.

## Install

1. Copy this folder to `C:\PartyPerfect\por-sync-agent\` on ENTERPRISE.
2. Copy `config.example.json` → `config.json` and fill in:
   - `CommandCenterUrl` = `https://partyperfect.app`
   - `PorSyncSecret` = same as Vercel `POR_SYNC_SECRET`
   - SQL connection (Windows auth or SQL login with **db_datareader only**)
3. Test once:

```powershell
cd C:\PartyPerfect\por-sync-agent
powershell -ExecutionPolicy Bypass -File .\Sync-PorSnapshot.ps1
```

4. Install scheduled task (every 10 minutes):

```powershell
powershell -ExecutionPolicy Bypass -File .\Install-PorSyncTask.ps1
```

## What it pushes

1. **Ops snapshot** → `/api/por/sync`  
   Inventory + AR + ops proxies, plus optional **sales** for Mike (open quotes / reservations / ~300-item sample).

2. **Full catalog** → `/api/por/sync/catalog`  
   All active `ItemFile` rows including **`NUM`** (required for availability join).

3. **Reservations** → `/api/por/sync/reservations`  
   Future `TransactionItems` + `Transactions` (status R/O firm, Q soft). Feeds `/api/quote/availability`.

4. **Deliveries** → `/api/por/sync/deliveries`  
   Firm contracts (status R/O) with a delivery or pickup in the last day through the next 21 days. The script looks up name, phone, and address columns that actually exist, then the Command Center delivery board keeps driver status, truck, and photos when the next sync arrives. A failed column lookup logs a warning and does not block inventory sync. Copy this folder to ENTERPRISE again so the new push runs.

If `ContractFile` / `Transactions` columns differ, those blocks log a WARN and the main inventory sync still works.

## Safety

- Script uses **SELECT only**
- Do not run as `sa` for day-to-day sync
- Logs: `C:\PartyPerfect\por-sync-agent\logs\`
