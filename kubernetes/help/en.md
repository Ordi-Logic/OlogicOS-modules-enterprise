## What this module is for
**Kubernetes** monitors and manages a cluster (k3s, RKE2 or compatible) from OlogicOS: nodes, workloads, pods, networking, storage, events, logs, console, YAML and Helm. Nothing is installed in the cluster.

## Getting started
1. Get the server's kubeconfig: `/etc/rancher/k3s/k3s.yaml` (k3s) or `/etc/rancher/rke2/rke2.yaml` (RKE2).
2. Add an instance and paste it into **Kubeconfig (YAML)**.
3. Fix the **Kubernetes API URL**: replace `127.0.0.1` with the server address, for example `https://192.168.1.10:6443`.
4. Click **Test connection**, then save.
5. Untick **Read only** when you want to act on the cluster.

## Features
### Overview
Version, nodes ready, failing pods, degraded workloads, CPU and memory (when metrics-server is present, which is the default on k3s).

### Nodes
**Cordon** stops new pods from arriving. **Drain** cordons the node and then moves its pods. If pods would be lost, they are listed and nothing is done without your approval. **Uncordon** puts the node back in service.

### Workloads and pods
Change replicas, restart progressively, delete a pod. For each pod: logs (follow, previous run) and console.

### Network, configuration, storage
Services, Ingresses, ConfigMaps, Secrets, volumes. Secret values are masked; an administrator can reveal them, and that access is audited.

### YAML
Open an object to edit it, or use **Apply YAML** to create some. **Preview** shows what would change and is required before **Apply**. If a single document is rejected, nothing is written.

**From a repository** (deploy tab, administrator): when the GitHub or Gitea module has an instance, pick the instance, repository, branch and manifest path, then **Load**, **Preview**, **Apply**. After a successful apply the link is kept: **Redeploy** applies the latest version of the file with no further confirmation (edits made in the editor are not reused). Do not commit plaintext secrets.

### Helm
All releases are listed. OlogicOS installs, upgrades and uninstalls through the Helm controller of k3s and RKE2. Releases created with the `helm` command and cluster addons stay read only.

### Permissions
| Role | Access |
| --- | --- |
| Viewer | Inventory and status |
| Operator | Logs, replicas, restart, pod deletion, node maintenance |
| Administrator | Console, YAML, object deletion, Helm, revealing Secrets |

## Configuration
| Field | Purpose |
| --- | --- |
| Kubeconfig (YAML) | Encrypted, never shown again. Only the current context is used. |
| Kubernetes API URL | If it changes, the kubeconfig must be pasted again. |
| Ignore TLS errors | Avoid it: the kubeconfig already contains the authority certificate. |
| Read only | On by default: blocks every change. |
| Polling interval (s) | 30 by default. |
| Warn before credentials expire (days) | 30 by default. The k3s certificate lasts one year. |

## Troubleshooting
- **Certificate rejected**: the address is not in the server certificate. Add `tls-san` to the k3s or RKE2 configuration, then restart the service.
- **Credentials rejected by the cluster**: the certificate expired or was renewed. Paste the current kubeconfig.
- **The kubeconfig points to files**: export it with `kubectl config view --raw --flatten`.
- **No CPU/memory usage**: metrics-server is missing.
- **Conflict** when applying YAML: the object changed or another tool manages this field. Reload, or tick **Force on conflict**.
- **This image has no shell**: the console is not possible for this container.
