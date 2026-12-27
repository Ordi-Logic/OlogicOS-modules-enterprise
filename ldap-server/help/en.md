## What this module does
**LDAP server** publishes your OlogicOS accounts and groups in a **read-only** LDAPv3 directory, to sign in to other systems: web applications, network devices, Linux sessions. Enterprise edition. It cannot join a Windows PC to a domain.

## Getting started
1. In **Users**, create a group and add the accounts concerned.
2. Add an instance: pick the published group(s) and a **search password** (at least 12 characters).
3. **Check configuration**, then save.
4. Open ports 389 and 636 (Docker, firewall).
5. Copy the values of the **Connect a client** tab into the system you connect, and have it trust the certificate.

## Which password to type?
- The OlogicOS password, for an account without two-factor authentication.
- An **application password** for a 2FA account, an external account (LDAP/OIDC), or when the instance requires it. Each user creates it in **Profile → Credentials & passwords**; it is shown once and can be revoked.

An application password asks for no second factor. An account disabled at an external provider must also be disabled in OlogicOS.

## Features
### Status, Published accounts, Sign-ins
Listening ports, visible accounts and groups, sign-in log with the reason of refusals. Five failures lock the account for a while for the address concerned.

The “Data as of …” badge means refreshing the Status tab is failing: the last data received stays on screen until the service is back.

### Widget
Connections, published accounts and failures.

## Configuration
- **Encryption required** (default): LDAPS (636) or StartTLS (389). With "optional", passwords may travel in clear text. Even when required, a misconfigured client sends its password before being refused: enable TLS in every client.
- **Certificate**: self-signed (clients must trust it) or from the vault.
- **Search account**: used by applications to find users. A signed-in user only reads their own entry.

## Examples
- **Nextcloud**: "LDAP user and group backend" app, host `ldaps://server`, port 636, search DN and password, base DN, login filter on `uid`.
- **Proxmox**: Datacenter → Permissions → Realms → LDAP; Base DN = user base, user attribute `uid`, LDAPS mode.
- **OPNsense**: System → Access → Servers → LDAP; SSL transport, "One Level" scope, container = user base, attribute `uid`.
- **Linux (SSSD)**: `id_provider = ldap`, `ldap_uri = ldaps://server`, `ldap_search_base`, `ldap_default_bind_dn`, `ldap_default_authtok`, `ldap_schema = rfc2307`, `ldap_tls_cacert`.
