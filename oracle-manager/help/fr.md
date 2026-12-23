## À quoi sert ce module
**Oracle Manager** supervise des bases Oracle Database (sessions, tablespaces, blocages, SQL coûteux), offre une console SQL et sert de source de données.

## Mise en route
1. Créez un compte avec `CREATE SESSION` et `SELECT_CATALOG_ROLE`.
2. Ajoutez une instance avec le nom de service **ou** le SID, puis **Tester la connexion**.

## Fonctionnalités
### Vue d'ensemble
Version, rôle, sessions, CPU, transactions, buffer cache et alertes.

### Tablespaces
Occupation de chaque tablespace.

### Sessions
Sessions, chaînes de blocage et **Terminer** avec confirmation.

### SQL coûteux
Requêtes classées par temps écoulé cumulé.

### Console SQL
Requêtes avec export CSV ou JSON.

### Widget
Sessions, tx/s, tablespace le plus plein et blocages.

## Configuration
| Champ | Rôle |
| --- | --- |
| Hôte, port | 1521. |
| Nom de service ou SID | Un seul des deux. |
| Compte et mot de passe | Chiffrés. |
| Connexion TLS (TCPS) | Vérifie le certificat. |
| Mode lecture seule | Activé : bloque KILL SESSION et les modifications. |
| Intervalle de collecte (s) | 30. |
| Seuils tablespace, sessions, blocage | 90 %, 85 % et 10 s. |

En écriture, la console est réservée aux administrateurs : une instruction par exécution, sans PL/SQL.

## Dépannage
| Message | Que faire |
| --- | --- |
| Métriques ou sections indisponibles | Ajoutez les droits sur les vues `v$` et `dba_`. |
| Pilote Oracle indisponible | Vérifiez l'installation du serveur. |
| Droits insuffisants | Complétez le compte. |
| Ressource verrouillée | Consultez les blocages. |
