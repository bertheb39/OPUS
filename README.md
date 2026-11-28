# Tickets

Application de vente de tickets Wi-Fi pour hotspots MikroTik. L'administrateur
gère les routeurs, les forfaits, les revendeurs et leurs stocks ; les revendeurs
vendent des codes que l'app crée directement sur le routeur via l'API RouterOS.

## Plateformes

| Cible | Entrée | Comment ça marche |
|-------|--------|-------------------|
| Android (APK) | `npm run android:sync` puis `npm run android:apk` | Capacitor. Le WebView charge `public/`. Les appels routeur passent par le plugin natif `RouterOs` (`android/app/src/main/java/com/opus/tickets/`). |
| PC (exe portable) | `npm run pc` / `npm run pc:build` | Electron. `electron/main.mjs` démarre `src/pc-server.mjs` sur 127.0.0.1 : les appels routeur passent par `POST /api/router` → `src/mikrotik.js`. |
| Web (Firebase Hosting) | `firebase deploy` + `npm run web` sur le PC | `public/` hébergé en statique. `src/web-server.mjs` sert de pont local (token `data/web-access.txt`) pour les appels routeur et Google Drive. |
| Serveur LAN (legacy) | `npm start` | `src/server.js` (Express + `node:sqlite` dans `data/`). **Attention : le frontend n'appelle plus son API** — tout passe par `localApi()` côté client. Il ne sert plus que les fichiers statiques ; son API REST est historique et a divergé (codes par forfait, lots `assigned`, etc. absents). À ne pas maintenir en parallèle. |

## Logique métier

Toute la logique vit côté client dans `public/local-api.js` (IndexedDB) :
authentification (PBKDF2), routeurs, forfaits, revendeurs, stocks, ventes,
lots attribués, invitations (`OPUS1.` base64/gzip), recettes et rapports.

- `public/common.js` : utilitaires UI, sessions, mise à jour obligatoire
  (release GitHub `bertheb39/OPUS`, comparée à `APP_VERSION`).
- `public/license.js` : licences/quota via l'API REST Firestore.
- `public/drive.js` : sauvegarde Google Drive (OAuth PKCE).
- `src/hmp.js` : helpers partagés du serveur legacy (parsing des scripts
  RouterOS, formats de commentaires `vc-…`).
- `src/protocol.js` : encodage/décodage du protocole API RouterOS.
  `RouterOsClient.java` en est le port Java — **les deux doivent rester
  synchrones**.

## Commandes

```bash
npm test              # selfcheck : protocole RouterOS, parsing, timeouts
npm run web           # serveur pont local (lien affiché avec ?acces=token)
npm run pc            # Electron en dev
npm run pc:build      # exe portable dans dist/pc
npm run android:sync  # copie public/ vers android/app/src/main/assets/public
npm run android:apk   # gradlew assembleDebug
```

## Versioning

Trois endroits à garder synchrones lors d'une release :

- `package.json` → `version` (l'`artifactName` electron-builder lit `${version}`)
- `android/app/build.gradle` → `versionName` + `versionCode` (+1)
- `public/common.js` → `APP_VERSION` (comparé aux releases GitHub ; si une
  release plus récente existe, l'app force la mise à jour)

Pensez aussi à incrémenter les paramètres `?v=` des assets modifiés dans les
HTML — le cache Firebase laisse les assets 24 h.

## Sécurité — état des lieux

**Fait (février 2026) :**

- ✅ **Secret Google retiré.** `public/google-client.js` utilise désormais un
  client OAuth « application de bureau » — PKCE seul, `GOOGLE_CLIENT_SECRET`
  vide. L'ancien client Web (secret compromis) a été supprimé dans le projet
  Google Cloud `tickets-510322`. Effet : chaque utilisateur de la liaison
  Drive re-lie son Gmail une fois.
- ✅ **Règles Firestore déployées** (`firestore.rules`) : lecture des licences
  uniquement par code exact (énumération impossible), création de
  `password_resets` réservée à l'opérateur authentifié (Firebase Auth),
  `license_requests` et `workspaces.removed` restreints. Reste : un code
  licence connu reste lisible ; la sécurisation complète passerait par un
  backend (Cloud Functions).
- ✅ **Routeur de référence durci** : `admin` déplacé dans le groupe restreint
  `tickets-api` (`api`+`read`+`write`+`sensitive` — mêmes identifiants dans
  l'app, plus de Winbox/WebFig/SSH) ; compte propriétaire `full` séparé.
- ✅ **Bouton « Sécuriser »** dans l'écran routeur (`POST /api/admin/routers/
  {id}/securiser`) : fait la même chose en un clic chez n'importe quel client,
  sans ré-inviter les vendeurs — crée `tickets-owner` (full) + dégrade
  l'utilisateur API.
- ✅ Codes tickets/revendeurs générés via `crypto.getRandomValues`.

**Reste à faire :**

1. Restreindre le service API aux sous-réseaux connus
   (`/ip/service/set api address=…`) — facultatif, par routeur.
2. **API RouterOS en clair** (port 8728). Le support TLS (api-ssl, port 8729)
   nécessite `SSLSocket` dans `RouterOsClient` et `tls.connect` dans
   `src/mikrotik.js` + configuration côté routeur.
3. **Connexion Google dans un WebView** avec user-agent modifié — solution
   fragile ; la voie officielle est Custom Tabs (`RouterOsPlugin.googleLogin`).
4. L'authentification locale est un flag dans localStorage : elle protège
   l'interface, pas les données IndexedDB — modèle de menace assumé pour une
   app 100 % locale.

## Guide propriétaire WiFi — protéger votre routeur

> À lire si vous êtes **propriétaire d'un réseau WiFi** et que vous utilisez
> Tickets avec vos vendeurs.

**Pourquoi ?** Quand vous invitez un vendeur, le fichier d'invitation contient
l'utilisateur et le mot de passe du routeur. Si c'est un compte à pouvoir
total (`admin`), un vendeur curieux (ou un téléphone perdu) peut prendre le
**contrôle total de votre MikroTik** : changer les mots de passe, espionner le
réseau, tout effacer.

### Méthode automatique (recommandée) — bouton « Sécuriser »

Dans l'écran administrateur, sur votre routeur : bouton **« Sécuriser »**.
L'app fait tout elle-même, **sans ré-inviter vos vendeurs** :

- vous **choisissez vous-même** le nom d'utilisateur et le mot de passe du
  compte de secours (accès complet, pour Winbox/WebFig) — ils sont à vous,
  rien à noter ailleurs
- votre utilisateur API actuel est ensuite **limité aux ventes de tickets**
  (plus d'accès Winbox, WebFig, SSH ni réglages du routeur)
- vos vendeurs gardent leurs identifiants : **rien ne change pour eux**, leurs
  invitations restent valides

Si le routeur est déjà sécurisé, le bouton le détecte et ne fait rien.

### Méthode manuelle (Winbox ou WebFig), si vous préférez

Connecté en `admin` :

1. **System → Users → +** : créez `proprio`, groupe `full`, mot de passe fort
   unique → **testez la connexion Winbox avec `proprio` avant de continuer**
2. **System → Users → Groups → +** : groupe `tickets-api`, cochez uniquement
   `api`, `read`, `write`, `sensitive`
3. **System → Users** → double-cliquez `admin` → Group : `tickets-api`

Résultat identique : `admin` garde son mot de passe (les vendeurs continuent
de fonctionner) mais n'a plus que les droits API. Vous utilisez `proprio`
pour gérer le routeur.

**Optionnel (protection renforcée)** — limiter l'API à votre réseau WiFi :
menu **IP → Services → api** → champ *Address* → votre plage locale
(ex. `192.168.88.0/24`). L'API refusera alors toute connexion venue
d'ailleurs — même avec les bons identifiants.

## Fichiers secrets (jamais commités)

`public/firebase-client.js`, `public/google-client.js` (modèles `*.example.js`
dans le repo), `data/` (clé AES, SQLite, token web), `google-services.json`,
keystores.
