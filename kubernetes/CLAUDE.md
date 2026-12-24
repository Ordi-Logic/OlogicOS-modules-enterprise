# CLAUDE.md — module `kubernetes`

Conventions locales (en plus du CLAUDE.md racine, qui prime). 1 instance = 1 cluster. Détails : `docs/modules/kubernetes.md`.

- **Accès** : API Kubernetes par `ctx.connectors.rest` et `websocket` (certificat client ou jeton) ; ni `kubectl`, ni `helm`, ni agent. `kubeconfig.js` n'accepte que des données intégrées (plugins `exec` et chemins de fichiers refusés).
- **Registres** : `resources.js` (`RESOURCES` : chemin + réduction en ligne) et `actions.js` (`ACTIONS` : rôle, cible d'audit, exécution), partagés par HTTP et MCP. Une action = une entrée + l'outil dans `module.json`.
- **Droits** : `act()` vérifie rôle puis `readOnlyMode` ; `admin: true` refuse aussi les clés API (rôle absent). Console, YAML, Helm, révélation = `admin`. Les messages temps réel ne passent pas par le filtre HTTP : `assertVisible` obligatoire.
- **Entrées** : tout segment de chemin passe par `validate.js` puis `pathOf`.
- **Secrets** : listes = clés seulement ; `yaml.present()` masque toujours (annotation `last-applied` retirée) sauf `reveal` audité ; via MCP, jamais de valeur. Un manifeste contenant `********` est refusé. Le `detail` d'erreur de l'API n'est jamais relayé pour un Secret.
- **YAML** : `apply` = Server-Side Apply ; `replace` (éditeur) = PUT de l'objet ouvert, car l'apply ne retire pas les champs d'un autre gestionnaire. Simulation de tous les documents avant toute écriture.
- **Helm** : lecture des Secrets de release, écriture par `HelmChart` dans `kube-system`. `managedBy` ≠ `helmchart` = lecture seule.
- **Codes HTTP** : une panne du cluster est un 502, jamais un 401 (le navigateur croirait sa session expirée).
- **Événements** sur transition (`collect.js`) : charge dégradée à la 2e collecte ; pod en boucle signalé une fois, jusqu'à ce qu'il soit prêt ou supprimé.
- **UI** : `YamlEditor` et `ConsolePane` chargés à la demande.
- **Tests** : `test/kubernetes.test.js` (vrais connecteurs, faux serveur mTLS), `ui/kubernetes.test.tsx`.
