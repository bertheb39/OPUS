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
- ✅ **Compte routeur restreint** créé sur le routeur de référence :
  `tickets-api` (groupe `api`+`read`+`write`+`sensitive` uniquement — pas de
  Winbox, WebFig, SSH ni gestion des utilisateurs). Voir le guide ci-dessous.
- ✅ Codes tickets/revendeurs générés via `crypto.getRandomValues`.

**Reste à faire :**

1. **Couper `admin`** côté routeur une fois les revendeurs ré-invités
   (changer son mot de passe) + restreindre le service API aux sous-réseaux
   connus (`/ip/service/set api address=…`).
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
l'utilisateur et le mot de passe du routeur. Si c'est le compte `admin`, un
vendeur curieux (ou un téléphone perdu) peut prendre le **contrôle total de
votre MikroTik**. La solution : créer sur le routeur un compte limité, qui ne
sert qu'à l'app. Même dévoilé, il ne permet ni Winbox, ni WebFig, ni SSH —
impossible de changer les mots de passe ou les réglages du routeur.

**Étape 1 — créer le compte limité sur votre MikroTik** (via Winbox ou WebFig,
connecté en `admin`) :

1. Menu **System → Users → Groups** → bouton **+** (Ajouter) :
   - Name : `tickets-api`
   - Policy : cochez uniquement `api`, `read`, `write`, `sensitive`
     (décochez tout le reste : pas `full`, pas `password`, pas `policy`)
   - OK
2. Menu **System → Users** → bouton **+** (Ajouter) :
   - Name : `tickets-api`
   - Group : `tickets-api`
   - Password : choisissez un mot de passe long et unique, notez-le
   - OK

**Étape 2 — dans Tickets (écran administrateur)** :

3. Routeur → modifier → remplacez l'utilisateur et le mot de passe par ceux de
   `tickets-api` → **Test** (doit passer) → **Enregistrer**.
4. **Ré-invitez vos vendeurs** (bouton Inviter → nouveau fichier). Chaque
   vendeur ré-importe le fichier : son app reçoit les identifiants limités.
5. Quand tous vos vendeurs ont ré-importé : changez le mot de passe du compte
   `admin` dans Winbox. Les anciennes invitations deviennent inutilisables.

**Optionnel (protection renforcée)** — limiter l'API à votre réseau WiFi :
menu **IP → Services → api** → champ *Address* → votre plage locale
(ex. `192.168.88.0/24`). L'API refusera alors toute connexion venue
d'ailleurs — même avec les bons identifiants.

## Fichiers secrets (jamais commités)

`public/firebase-client.js`, `public/google-client.js` (modèles `*.example.js`
dans le repo), `data/` (clé AES, SQLite, token web), `google-services.json`,
keystores.
