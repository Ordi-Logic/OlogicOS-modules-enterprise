## What this module is for
**Oracle Manager** monitors Oracle Database instances (sessions, tablespaces, blocking, costly SQL), offers a SQL console and serves as a data source.

## Getting started
1. Create an account with `CREATE SESSION` and `SELECT_CATALOG_ROLE`.
2. Add an instance with the service name **or** the SID, then **Test connection**.

## Features
### Overview
Version, role, sessions, CPU, transactions, buffer cache and alerts.

### Tablespaces
Usage of each tablespace.

### Sessions
Sessions, blocking chains and **Terminate** with confirmation.

### Costly SQL
Statements ranked by cumulative elapsed time.

### SQL console
Queries with CSV or JSON export.

### Widget
Sessions, tx/s, fullest tablespace and blocking.

## Configuration
| Field | Purpose |
| --- | --- |
| Host, port | 1521. |
| Service name or SID | Only one of them. |
| Account and password | Encrypted. |
| TLS connection (TCPS) | Verifies the certificate. |
| Read-only mode | On: blocks KILL SESSION and changes. |
| Collection interval (s) | 30. |
| Tablespace, session, blocking thresholds | 90 %, 85 % and 10 s. |

In write mode, the console is reserved for administrators: one statement per run, no PL/SQL.

## Troubleshooting
| Message | What to do |
| --- | --- |
| Metrics or sections unavailable | Grant rights on the `v$` and `dba_` views. |
| Oracle driver unavailable | Check the server installation. |
| Insufficient rights | Complete the account. |
| Locked resource | Check the blocking chains. |
