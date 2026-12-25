# ldap-server (annuaire LDAPv3, lecture seule, Enterprise)

Publie les membres actifs des groupes choisis (`ldap-server` dans `ENTERPRISE_ONLY`, sans licence : aucun port). Maître seulement. Détail : `docs/serveur-ldap.md`.

- **Aucun socket ni dépendance ici** : écoutes `ctx.listeners.bindTcp` (`<id>` et `<id>:tls`), protocole en JS pur (`backend/ldap/`).
- **Authentification** : mot de passe d'application (`ctx.users.verifyAppPassword`, portée `ldap`) puis mot de passe portail (refusé si 2FA ; jamais si `requireAppPassword`). Groupe et compte actif revérifiés à chaque bind. Mot de passe jamais journalisé ; anonyme limité au RootDSE ; un utilisateur ne lit que sa fiche.
- **Numéros POSIX** (collection `ids`) : jamais réattribués, ne pas purger.
- **TLS** : exigé par défaut ; StartTLS coupe la connexion si des octets en clair suivent la demande.
- **Tests** : `test/ldap-server.test.js` (clients `ldapts` et `auth/external/ldap.js`). `ldapts` modifie l'objet `tlsOptions` reçu : en passer un neuf.
