## What this module is for
**Ceph** monitors and administers a Ceph cluster through the Manager REST API: health, OSDs, pools, RBD, CephFS, RGW and daemons.

## Getting started
1. Enable the Manager dashboard module and create a dedicated user.
2. Add an instance: host, port, user, password and, if needed, CA certificate.
3. Keep **Read-only** until you need to change things.

## Features
### Overview
Health, OSD, MON, PG, capacity, throughput and health checks.

### OSD
Mark an OSD out or back in, scrub.

### Pools, RBD, CephFS, RGW
Lists of pools, images, file systems and buckets, with confirmed deletion.

### Daemons
Hosts and daemons, restart.

### Flags and cephx keys
Cluster flags and authentication users.

### Widget
Health, capacity and throughput.

Deletions ask you to retype the name and can destroy data for good. Other operations (snapshots, RGW accounts) are available through the Co-Pilot and MCP tools.

## Configuration
| Field | Purpose |
| --- | --- |
| Manager host, port | 8443. |
| User and password | Dashboard account. |
| Ignore TLS errors, CA certificate | Prefer the CA certificate. |
| Read-only | On: blocks any change. |
| Polling interval (s) | 30. |
| Capacity warning threshold (%) | 80. |

## Troubleshooting
- **Read-only instance**: disable the option to act.
- **Unable to load**: check the address points to the active Manager, the port and account.
- **TLS error**: provide the CA certificate.
- **Name mismatch**: retype exactly the requested name.
