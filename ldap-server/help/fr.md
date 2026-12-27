## À quoi sert ce module
**Serveur LDAP** publie vos comptes et groupes OlogicOS dans un annuaire LDAPv3 **en lecture seule**, pour vous connecter à d'autres systèmes : applications web, équipements réseau, sessions Linux. Édition Enterprise. Il ne permet pas de joindre un PC Windows à un domaine.

## Mise en route
1. Dans **Utilisateurs**, créez un groupe et ajoutez-y les comptes concernés.
2. Ajoutez une instance : choisissez le ou les groupes publiés et un **mot de passe de recherche** (12 caractères minimum).
3. **Vérifier la configuration**, puis enregistrez.
4. Ouvrez les ports 389 et 636 (Docker, pare-feu).
5. Recopiez les valeurs de l'onglet **Brancher un client** dans le système à connecter, et faites-lui accepter le certificat.

## Quel mot de passe saisir ?
- Le mot de passe OlogicOS, pour un compte sans double authentification.
- Un **mot de passe d'application** pour un compte avec 2FA, un compte externe (LDAP/OIDC), ou si l'instance l'exige. Chacun le crée dans **Profil → Identifiants & mots de passe** ; il n'est affiché qu'une fois et peut être révoqué.

Un mot de passe d'application ne demande pas de second facteur. Un compte désactivé chez un fournisseur externe doit aussi être désactivé dans OlogicOS.

## Fonctionnalités
### État, Comptes publiés, Authentifications
Ports à l'écoute, comptes et groupes visibles, journal des connexions avec la raison des refus. Cinq échecs verrouillent temporairement le compte pour l'adresse concernée.

Le badge « Données datant de … » indique que l'actualisation de l'onglet État échoue : les dernières données reçues restent affichées jusqu'au retour du service.

### Widget
Connexions, comptes publiés et échecs.

## Configuration
- **Chiffrement exigé** (défaut) : LDAPS (636) ou StartTLS (389). En « facultatif », les mots de passe peuvent circuler en clair. Même lorsqu'il est exigé, un client mal réglé envoie son mot de passe avant d'être refusé : activez TLS dans chaque client.
- **Certificat** : auto-signé (à faire accepter par les clients) ou du coffre-fort.
- **Compte de recherche** : utilisé par les applications pour trouver les utilisateurs. Un utilisateur connecté ne lit que sa propre fiche.

## Exemples
- **Nextcloud** : application « LDAP user and group backend », hôte `ldaps://serveur`, port 636, DN et mot de passe de recherche, base DN, filtre de connexion avec `uid`.
- **Proxmox** : Datacenter → Permissions → Realms → LDAP ; Base DN = base des utilisateurs, attribut utilisateur `uid`, mode LDAPS.
- **OPNsense** : System → Access → Servers → LDAP ; transport SSL, portée « One Level », conteneur = base des utilisateurs, attribut `uid`.
- **Linux (SSSD)** : `id_provider = ldap`, `ldap_uri = ldaps://serveur`, `ldap_search_base`, `ldap_default_bind_dn`, `ldap_default_authtok`, `ldap_schema = rfc2307`, `ldap_tls_cacert`.
