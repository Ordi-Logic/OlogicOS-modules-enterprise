## À quoi sert ce module
**Ceph** supervise et administre un cluster Ceph via l'API REST du Manager : santé, OSD, pools, RBD, CephFS, RGW et démons.

## Mise en route
1. Activez le module dashboard du Manager et créez un utilisateur dédié.
2. Ajoutez une instance : hôte, port, utilisateur, mot de passe et, au besoin, certificat CA.
3. Gardez la **Lecture seule** tant que vous n'avez pas à modifier.

## Fonctionnalités
### Vue d'ensemble
Santé, OSD, MON, PG, capacité, débits et alertes de santé.

### OSD
Sortir ou réintégrer un OSD, scrub.

### Pools, RBD, CephFS, RGW
Listes des pools, images, systèmes de fichiers et buckets, avec suppression confirmée.

### Démons
Hôtes et démons, redémarrage.

### Flags et clés cephx
Flags du cluster et utilisateurs d'authentification.

### Widget
Santé, capacité et débits.

Les suppressions demandent de retaper le nom et peuvent détruire des données définitivement. D'autres opérations (snapshots, comptes RGW) sont accessibles par le Co-Pilote et les outils MCP.

## Configuration
| Champ | Rôle |
| --- | --- |
| Hôte du Manager, port | 8443. |
| Utilisateur et mot de passe | Compte du dashboard. |
| Ignorer les erreurs TLS, certificat CA | Préférez le certificat CA. |
| Lecture seule | Activée : bloque toute modification. |
| Intervalle de collecte (s) | 30. |
| Seuil d'alerte de capacité (%) | 80. |

## Dépannage
- **Instance en lecture seule** : désactivez l'option pour agir.
- **Chargement impossible** : vérifiez que l'adresse désigne le Manager actif, le port et le compte.
- **Erreur TLS** : fournissez le certificat CA.
- **Nom différent** : retapez exactement le nom demandé.
