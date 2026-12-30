## À quoi sert ce module
**Kubernetes** supervise et administre un cluster (k3s, RKE2 ou compatible) depuis OlogicOS : nœuds, charges, pods, réseau, stockage, événements, logs, console, YAML et Helm. Rien n'est installé dans le cluster.

## Mise en route
1. Récupérez le kubeconfig du serveur : `/etc/rancher/k3s/k3s.yaml` (k3s) ou `/etc/rancher/rke2/rke2.yaml` (RKE2).
2. Ajoutez une instance et collez-le dans **Kubeconfig (YAML)**.
3. Corrigez l'**URL de l'API Kubernetes** : remplacez `127.0.0.1` par l'adresse du serveur, par exemple `https://192.168.1.10:6443`.
4. Cliquez sur **Tester la connexion**, puis enregistrez.
5. Décochez **Lecture seule** quand vous voulez agir sur le cluster.

## Fonctionnalités
### Vue d'ensemble
Version, nœuds prêts, pods en échec, charges dégradées, CPU et mémoire (si metrics-server est présent, ce qui est le cas par défaut sur k3s).

### Nœuds
**Suspendre** empêche l'arrivée de nouveaux pods. **Vider** suspend le nœud puis déplace ses pods. Si des pods seraient perdus, ils sont listés et rien n'est fait sans votre accord. **Réactiver** remet le nœud en service.

### Charges et pods
Changer les réplicas, redémarrer progressivement, supprimer un pod. Pour chaque pod : logs (suivi en direct, exécution précédente) et console.

### Réseau, configuration, stockage
Services, Ingress, ConfigMaps, Secrets, volumes. Les valeurs des Secrets sont masquées ; un administrateur peut les révéler, et cet accès est audité.

### YAML
Ouvrez un objet pour le modifier, ou utilisez **Appliquer du YAML** pour en créer. **Simuler** montre ce qui changerait et est obligatoire avant **Appliquer**. Si un seul document est refusé, rien n'est écrit.

**Depuis un dépôt** (onglet de déploiement, administrateur) : si le module GitHub ou Gitea a une instance, choisissez instance, dépôt, branche et chemin du manifeste, puis **Charger**, **Simuler**, **Appliquer**. Après une application réussie la liaison est conservée : **Redéployer** réapplique sans autre confirmation la dernière version du fichier (les retouches faites dans l'éditeur ne sont pas reprises). Ne placez pas de secret en clair dans le dépôt.

### Helm
Toutes les releases sont listées. OlogicOS installe, met à jour et désinstalle par le contrôleur Helm de k3s et RKE2. Les releases créées avec la commande `helm` et les addons du cluster restent en lecture seule.

### Droits
| Rôle | Accès |
| --- | --- |
| Lecteur | Inventaire et état |
| Opérateur | Logs, réplicas, redémarrage, suppression de pod, maintenance des nœuds |
| Administrateur | Console, YAML, suppression d'objets, Helm, révélation des Secrets |

## Configuration
| Champ | Rôle |
| --- | --- |
| Kubeconfig (YAML) | Chiffré, jamais réaffiché. Seul le contexte courant est utilisé. |
| URL de l'API Kubernetes | Si elle change, le kubeconfig doit être collé de nouveau. |
| Ignorer les erreurs TLS | À éviter : le kubeconfig contient déjà le certificat de l'autorité. |
| Lecture seule | Activée par défaut : bloque toute modification. |
| Intervalle de collecte (s) | 30 par défaut. |
| Alerte avant expiration des identifiants (jours) | 30 par défaut. Le certificat de k3s dure un an. |

## Dépannage
- **Certificat refusé** : l'adresse n'est pas dans le certificat du serveur. Ajoutez `tls-san` à la configuration de k3s ou RKE2, puis redémarrez le service.
- **Identifiants refusés par le cluster** : le certificat a expiré ou a été renouvelé. Collez le kubeconfig actuel.
- **Le kubeconfig pointe vers des fichiers** : exportez-le avec `kubectl config view --raw --flatten`.
- **Pas de mesure CPU/mémoire** : metrics-server est absent.
- **Conflit** en appliquant du YAML : l'objet a changé ou un autre outil gère ce champ. Rechargez, ou cochez **Forcer en cas de conflit**.
- **Cette image ne contient pas de shell** : la console est impossible pour ce conteneur.
