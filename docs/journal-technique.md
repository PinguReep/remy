# Journal technique

Les décisions techniques non triviales : quoi, et pourquoi. Rien de personnel
ici (le dépôt est public) — les choix de produit et leur contexte vivent dans les
notes privées, sur la tour.

## 2026-12-01 — Moteur de tâches, d'agenda et Studio de planification natifs sur SQLite + worker_thread

- **Calcul hors boucle principale sur deux workers (`lib/plan-worker.js`, `lib/plan.js`)** :
  `voieInteractive` (`planifier`, `simuler` avec réutilisation de `planActuel` en
  cache et `rechercheMax: 100`) est isolée de `voieAnalytique` (`quePourPasser`,
  `soulager` plafonné et mis en cache par empreinte), pour qu'un arbitrage lourd
  sur 200 tâches ne retarde jamais un `+15 min` ou un glisser-déposer (`< 400 ms`).
  Au repos, chaque worker est `unref()` ; en vol, les simulations intermédiaires
  portant la même clé de remplacement ainsi que les requêtes HTTP coupées
  (`res.on("close")`) sont annulées. Les 50 derniers plans sont gardés dans `plans`
  avec une empreinte d'entrée : deux lectures sans changement rendent immédiatement
  le même `calculeA`.
- **Stockage SQLite natif (migration v14, `lib/db.js`)** : tables `projets`,
  `horaires_nommes` (cinq catégories de vie semées par défaut : *Travail / Deep Work*,
  *Terrain & Appels*, *Musique & Studio*, *Perso & Quotidien*, *Investissements de bonheur*),
  `recurrences` (RRULE `DAILY|WEEKLY|MONTHLY`, matérialisation idempotente par clé
  `<recurrence_id>~<AAAA-MM-JJ>`, quotidiennes passées abandonnées sans empilement,
  hebdomadaires/mensuelles rattrapées), `taches` (durée, rappel, échéance ferme/souple/aucune,
  `pas_avant`, `libre_a`, épingle R0, heures sup, suppression douce), `surcharges_plan`,
  `evenements` (agenda natif avec fuseau IANA conservé à travers les changements d'heure
  et journées entières à fin exclusive), `imports`, `incubateur`, `listes_articles`,
  `sessions_focus` (Focus / Premier domino 5 min + ratios de calibration durée réelle / estimée)
  et `autonomie_regles` (niveaux `0|1|2`, `agenda_externe` verrouillé à `0` en `403`,
  compteurs de succès/annulations mis à jour par `ecriture.js`).
- **Studio, rituels et CI (`public/app/`, `ios-native/`, `lib/conseil.js`, `.github/workflows/`)** :
  dans le Studio Web et la frise iOS/Web, chaque tâche découpée en `chunks` émet un
  bloc visuel par morceau (`1/N`, `2/N`) sans couvrir les rendez-vous intermédiaires,
  et les créneaux courts (15–25 min) passent en mode compact sans débordement ; la
  palette `Ctrl+K` indexe les tâches actives. Le bilan du soir persiste systématiquement
  énergie, motivation et avancement (même accompagnés d'un texte libre) et `conseil.js`
  allège la pression en protégeant la récupération et les *Investissements de bonheur*
  lors d'une baisse prolongée d'énergie. En CI, `serveur.yml`, `ios-native.yml`,
  `ios-parcours.yml` et `ios-testflight.yml` accèdent à `PinguReep/cadence-moteur`
  via la clé de déploiement SSH lecture seule `CADENCE_MOTEUR_DEPLOY_KEY` nettoyée
  après `npm ci`.
- **Porte unique et rétrocompatibilité (`lib/sources.js`, `lib/ecriture.js`)** :
  les adaptateurs `versMotion` et `versGoogle` produisent la forme exacte attendue
  par `dashboard.js`, `semaine.js`, `rituel.js`, `conseil.js`, `a-trancher.js` et
  le chat, enrichie des motifs lisibles (`pourquoi`), morceaux (`chunks`), marges
  et états (`tient | juste | casse`). Toutes les mutations (`creer`, `modifier`,
  `terminer`, `place`, `soulager`, agenda) passent par `ecriture.js` avec détection
  de conflit à l'annulation (`undo` refusé si l'élément a été retouché depuis).
  Dans `carnet.js`, la purge des dépendances attendues ne lève jamais un lien vers
  une tâche `remy-*` lors d'une relecture Motion.
- **Bascule 100 % lecture seule et flux `.ics` (`lib/bascule.js`, `lib/agenda-remy.js`)** :
  `GET/POST /api/bascule/motion` et `/api/bascule/google` n'émettent strictement que
  des `GET` paginés vers les services externes, refusent en `409` toute liste tronquée
  ou interrompue, conservent les identifiants d'origine et proposent un `/defaire`
  doux qui préserve toute tâche ou tout rendez-vous modifié depuis l'import. L'option
  `relireGoogle` continue de bloquer les créneaux externes en lecture seule, et
  `GET /api/agenda.ics?cle=…` (jeton dédié rotatif, jamais le secret de session)
  publie l'agenda et les blocs planifiés sur 31 jours pour Calendrier iOS / Watch.
- **Routage intelligent capture & chat (`lib/analyses.js`, `lib/arbitrage.js`, `lib/providers.js`)** :
  les articles de courses ou listes sont routés vers `listes_articles` (jamais en
  tâche de 30 min dans l'agenda), les idées vagues vers `incubateur`, et le modèle
  dispose de `taches_proposer`, `agenda_proposer`, `plan_simuler`, `plan_soulager`
  et `incubateur_ajouter` (mode strict OpenAI opt-in via `REMY_GLM_STRICT_OPENAI=on`
  dans `lib/glm.js`).

## 2026-11-29 — Le planning de Rémy passe sur le paquet cadence-moteur 0.5.1

- **Fait** (INTEGRATION.md du paquet) : `npm install github:PinguReep/cadence-moteur#v0.5.1`
  (avec `.npmrc` `allow-git=root`, exigé par npm 12) ; `lib/planning-remy.js` importe
  `cadence-moteur` ; `lib/planificateur.js` (ancienne copie, 845 lignes) et
  `test/planificateur.test.mjs` supprimés. Profil `perso` (ordre cherché), règle `place`
  rallumée (coupée par défaut dans le paquet : rouvert, le planning ne bouge pas sans
  raison), `LIMITES` réécrites. Horizon : 31 jours au lieu de 14.
- **Section 0.5.0** : les phrases changent d'une version à l'autre ;
  `test/planning-remy.test.mjs` lit maintenant `raisons[].code` et `taches` au lieu
  des textes. Les phrases de `comparer` ne disent plus « Motion » mais
  « l'autre planning » / « ici ».
- **Mesuré sur les 142 vraies tâches** (instantané de la tour, lecture seule) : l'ancienne
  copie en plaçait 61 (81 « ne rentre pas »), la 0.5.1 en place 136. Mais la recherche
  d'ordre par défaut (3 000 ordres) prend 2,6 à 3,7 s, et ce calcul bloque le serveur.
  Plafonnée à 200 ordres (`rechercheMax`) : 0,9 à 1,1 s, mêmes échéances tenues (17
  fermes manquées dans les deux cas : un seul horaire pour toutes les tâches), 2 tâches
  bougées au calcul suivant.
- **Accès** : le paquet est privé, le dépôt de Rémy public. `npm ci` marche sur la tour
  (rejoué comme l'installeur, session de l'utilisateur), pas dans les contrôles GitHub
  sans accès en lecture au paquet.

## 2026-11-24 — Mémoire : plafond relevé à 40 000 caractères, condensation près du plafond

- **Constat** : la mémoire est un seul texte, relu en entier avant chaque
  réponse et réécrit en entier après chaque échange. À 97 % du plafond
  (25 000 caractères, chiffre de l'import initial, sans raison écrite), Rémy
  cessait de l'enrichir sans rien dire d'autre qu'une ligne du diagnostic. Et
  la consigne demandait « ~1500 mots » à un texte qui en faisait plus du double.
- **Ce qui borne vraiment la taille** : la réécriture complète, en un appel
  sans flux (290 s au plus). Mesuré sur le modèle local de la tour : 3,3
  caractères par jeton, 118 jetons par seconde. 40 000 caractères ≈ 12 200
  jetons ≈ deux minutes. `MEMORY_MAX_CHARS = 40_000` ; la réponse a droit à
  `MEMORY_MAX_CHARS / 2,5` jetons (16 000, contre 8 000 en dur : une mémoire de
  25 000 caractères en demandait déjà 7 800) et au délai le plus long
  (`MEMORY_DELAI_MS`). Le nombre de mots dit au modèle suit le plafond.
- **Condensation** (`condenserMemoire`, `lib/chat.js`, circuit « memoire ») :
  passé 85 % du plafond, l'échange suivant ne fait plus une mise à jour mais
  une réécriture plus courte (cible 60 %), qui intègre aussi cet échange — un
  seul appel. Elle n'est écrite que si elle est croyable
  (`condensationCredible` : entière, sections gardées, repassée sous le seuil,
  pas réduite à moins d'un tiers) et si la mémoire n'a pas changé entre-temps.
  L'ancienne version est gardée avant l'écriture (`archiverMemoire` : dans le
  coffre, dossier « Mémoire — anciennes versions », les cinq dernières ; sinon à
  côté de la base ; sur Redis, une clé) ; sans copie, pas de condensation. Un
  essai raté n'est pas refait avant 6 h, et la mise à jour ordinaire reprend.
- **Écarté** : couper la mémoire en un cœur court et des faits rangés à part,
  relus à la demande. C'est la vraie réponse à long terme (chaque échange
  réécrit aujourd'hui tout le texte : une à deux minutes de modèle local), mais
  c'est une refonte ; la demande était d'agrandir un peu et de condenser.
- **Vérifié** : `test/memoire-condensation.test.mjs` (faux modèle, coffre
  jetable) ; puis le vrai modèle local sur une copie jetable de la mémoire de la
  tour : mise à jour ordinaire en 71 s (7 790 jetons), condensation d'un texte
  de 34 687 caractères à 24 837 en 69 s, sections et mentions « [déclaré] »
  toutes retrouvées, ancienne version gardée à l'identique.
- **Limite** : l'iPhone n'affiche pas l'interrupteur du circuit (il ne liste
  que certains circuits) ; il est dans les Réglages du site.
- **Test instable corrigé en passant** : `test/outil-pieces.test.mjs` échouait
  au hasard (« fetch failed », Ubuntu de la CI et ici, environ une fois sur
  trois). Cause prouvée en instrumentant : la connexion se faisait par un
  `await` au niveau du module, entre deux `test()`. node:test finit les tests
  déjà déclarés pendant cet `await`, lance `test.after` (qui ferme le serveur),
  et les tests déclarés ensuite trouvent porte close (`ECONNREFUSED`). La
  connexion se fait maintenant dans les tests. Dix autres fichiers ont un
  `await` au niveau du module après un `test()` (`etapes`, `semaine`,
  `site-*`…) ; aucun n'a échoué, laissés tels quels.

## 2026-11-13 — Les projets de Motion se lisent espace par espace

Depuis le 14/10, le journal de la tour répétait « Motion GET /projects : 400 » :
Motion refuse la liste des projets demandée sans espace de travail (« Validation
failed »). Comme les projets sont « un plus, jamais une panne », l'échec était
avalé : Rémy ne connaissait que les projets portés par une tâche, perdait ceux
sans tâche ouverte, le nom de ceux rattachés par identifiant seul, et ne savait
plus qu'un projet était terminé.

- **Correction.** `projetsDesEspaces` lit `/projects?workspaceId=…` pour chaque
  espace, l'un après l'autre. Un espace illisible n'efface pas les autres ; tous
  illisibles, la dernière liste connue reste.
- **Le quota, compté au plus juste.** Deux essais ont fait échouer le test
  d'intégration de l'iPhone (une tâche créée à l'instant n'apparaissait plus
  dans la journée) : lire d'abord `/workspaces` ajoutait une requête dans la
  minute, et c'était une de trop pour la relecture qui suit la création — le
  même test passait sur `main` à la même heure. Donc aucune requête pour
  connaître les espaces : ce sont ceux des tâches déjà lues, plus la liste
  complète que `motionIds` lit à la première écriture (un espace sans tâche
  ouverte n'est couvert qu'à partir de là). Un seul espace : une requête, comme
  avant. Plusieurs : seulement s'il reste ensuite la réserve des gestes
  (`RESERVE_GESTES`), sinon au passage suivant (`projets-quota.test.mjs`).
- **Pourquoi les tests ne l'avaient pas vu.** Les faux Motion répondaient 200 à
  `/projects` sans espace. Ils refusent maintenant comme le vrai, et
  `projets.test.mjs` vérifie que la demande part espace par espace.
- **Preuve sur la tour**, en lecture seule contre le vrai compte : l'ancien code
  voit 0 projet et journalise le 400, le nouveau voit le projet ouvert, sans
  avertissement.

## 2026-11-12 — Assemblage du lot du soir, repris sur la tour

La session qui menait le lot s'est arrêtée avant l'assemblage ; il a été refait
depuis un clone de développement sur la tour (`claude/integration-novembre-3`).

- **Ce qui est assemblé.** L'intégration précédente, plus cinq branches : le
  cahier des charges du MVP sans Motion, Prochaines heures qui se parcourt, la
  passerelle pour outils de code, l'arbre des projets et son verrou, les
  priorités sur iPhone. Deux conflits seulement : ce journal (toutes les entrées
  gardées) et `lib/version.js` (union des capacités, aucun doublon).
- **Tests de l'arbre sous Windows.** Lire une conversation ouvre maintenant la
  base (`noeudDeConversation`). Quatre tests effaçaient leur dossier sans la
  refermer : `EPERM` sous Windows, invisible sous Linux. Ils appellent `fermer()`
  de `lib/db.js` avant d'effacer, comme `outil-pieces.test.mjs`. Le test du
  verrou acceptait seulement les fins de ligne Unix : `\r?\n`.
- **`navigateur.test.mjs` et un dossier personnel redirigé.** Lancée avec
  `USERPROFILE` pointé ailleurs (précaution pour ne rien lire de la vraie
  installation), la suite voit Chrome refuser de démarrer (« DevTools remote
  debugging requires a non-default data directory ») : deux faux échecs. Avec le
  dossier d'origine, les six tests passent. Ce n'est pas une régression.
- **Pas vérifié ici.** Le Swift (priorités iPhone) : compilé par les contrôles
  automatiques seulement.

## 2026-11-12 — Prochaines heures se parcourt (`heures-passe-v1`)

Deux manques à l'usage : la frise commençait à maintenant (le matin passé
invisible) et rien ne s'y touchait. Site et tour seulement.

- **La plage, honnête.** La frise va d'aujourd'hui 7 h (plus tôt si quelque
  chose y est, ou si on y est) à demain 22 h (plus tard si quelque chose y
  finit), à l'heure ronde ; jamais au-delà de demain minuit : c'est ce que
  `/api/semaine?jours=2` couvre. **Hier n'y est pas** : la tour ne lit la
  semaine qu'à partir de minuit (l'ajouter coûterait une lecture d'agenda de
  plus pour peu). La nuit vide reste resserrée à la place d'une heure.
- **Le passé de la journée.** Les rendez-vous passés étaient déjà dans la
  réponse ; une tâche finie, elle, sort de la liste Motion. La tour ajoute
  donc à chaque jour `faites` : les coches **par Rémy** (action `terminer` de
  la chaîne d'écriture), lues dans son journal (une requête SQLite, aucune
  requête Motion), sans les annulées. Pour la placer, le résultat d'une coche
  garde désormais `creneau` : le `scheduledStart/End` que Motion lui donnait,
  lu dans l'`avant` que la coche récupère déjà (aucune requête de plus, jamais
  renvoyé à Motion à l'annulation). Une coche plus ancienne n'a que son heure :
  elle est dessinée comme une marque à cette heure, pas comme une durée
  inventée. Une tâche dont le créneau est passé sans coche est dite « pas
  cochée : Motion la replacera » ; une activité de l'agenda pas cochée,
  « passée, pas cochée » ; un rendez-vous avec d'autres, « passé ». **Ce qui
  est coché dans Motion même n'apparaît pas** (Motion ne garde pas l'heure
  d'une tâche finie dans sa liste) : dit dans la feuille par son absence, et ici.
- **Les gestes.** Au doigt, le défilement natif du navigateur (son inertie,
  et il annule lui-même le clic d'un doigt qui a glissé) ; à la souris, un
  glisser au-delà de 6 px (10 au doigt) avec une inertie freinée (`pasInertie`,
  interrompue par tout autre geste, coupée sous « réduire les animations ») ;
  molette ou trackpad horizontal ; ← → (une heure, Maj : trois), Début/Fin ;
  ‹ › (trois heures) et « Maintenant ». Un glisser n'ouvre rien (le clic qui
  le suit est avalé) et ne ferme jamais la feuille (`avantFermeture` refuse
  « fond » dans les 450 ms qui suivent). La frise suit maintenant tant
  qu'elle y est centrée ; sinon un redessin (chaque minute, après un geste
  dans Gérer) garde l'heure qu'on regardait.
- **Cliquer.** Hors d'un bloc : ce moment au milieu, la ligne qui le couvre
  (ou la suivante) mise en avant et la liste qui y défile. Un bloc ou une
  ligne : « Gérer » **par-dessus** (deux `<dialog>` modales empilées, Échap
  ne ferme que la dernière), la frise reste où elle était et le focus revient
  au bloc. Une coche du journal n'est plus chez Motion : la ligne dit quand
  elle a été cochée et mène à l'Historique (qui l'annule). Zones de clic d'au
  moins 44 px, élargies du côté libre, jamais sur un voisin ; deux éléments
  qui se chevauchent sont l'un au-dessus de l'autre. 96 px par heure au doigt
  (une demi-heure fait 48 px), 124 à la souris.
- **La liste** est liée à la frise (survol, focus, sélection : les deux côtés
  s'éclairent) ; elle s'ouvre sur ce qui vient, le passé et le fait repliés
  sous « Passé ou fait » (déplié d'un clic, ou en visant un bloc passé). La
  frise reste collée en haut pendant que la liste défile. « Sur quel projet »
  et « Ne rentre pas avant demain midi » ne changent pas.
- **Les raisons du planning de Rémy ne sont pas reprises** dans la ligne de
  pourquoi : elles expliquent SON placement, pas celui de Motion qu'on affiche
  (ce serait présenter une raison qui n'est pas celle de l'ordre montré). Un
  bouton du pied y mène.
- Tout le calcul (plage, échelle et inverse, couloirs, zones de clic,
  étiquettes qui ne passent pas sous la pastille de maintenant, centrage,
  ligne à une heure, seuil, vitesse au lâcher, inertie) est dans
  `public/app/analyse/heures.js`, testé sous node à fuseau fixé.

## 2026-11-12 — Passerelle du modèle local pour les outils de code (`passerelle-v1`)

Les agents de code (dans T3 Code, sur la tour) parlaient directement au
modèle local : Rémy ne les voyait pas, une question posée à Rémy pouvait
attendre derrière un agent, et rien ne les mettait en pause.

- **Une porte « compatible OpenAI »** (`lib/passerelle.js`) : `GET /v1/models`,
  `GET /v1/models/{id}`, `POST /v1/chat/completions` (avec et sans flux).
  Servie par `server.js` sur la même écoute que Rémy (127.0.0.1, publiée au
  seul tailnet par Tailscale Serve), absente de `lib/routes.js` donc de
  Vercel. Coupée par défaut (Réglages › Outils de code).
- **Le même arbitre** (`lib/priorite.js`, `lib/jobs.js`), pas un second
  système. Clé « au clavier » : `jobs.inference` hors fond, nature `clavier`
  (« tu travailles dans ton outil de code ») — une demande : elle coupe le
  fond interruptible de Rémy et retient la mise à jour. Clé « agents de
  fond » : `jobs.enFond("agent-fond")` — ses appels prennent la file de la
  garde de charge (FIFO, partagée avec les jobs de Rémy), ne partent pas
  pendant une demande ni son répit. Classé `file: true` (cède en file) plutôt
  qu'`interruptible` : l'appel parti n'est pas coupé (un outil supporte mal
  une réponse tronquée) ; option « couper un appel sans flux » (refait en
  entier, rien n'ayant été envoyé), jamais pour un flux.
- **`jobs.inference`** gagne `nature`, `abandon` (un signal qui retire un appel
  de la file tant qu'il n'est pas parti : outil parti, attente dépassée) et
  `latence: false` (la durée d'un flux d'agent ne signale pas une surcharge).
- **Attente bornée** (Réglages, 2 min par défaut, 10 s à 10 min) et **file
  bornée** (8 par défaut) : au-delà, **503** avec `Retry-After` (fin du répit
  si connue, sinon 10 s). Pourquoi 503 : les SDK OpenAI officiels, le Vercel
  AI SDK (OpenCode) et Codex réessaient 408/409/429/5xx ; 429 est gardé pour
  le débit par clé (et certains clients lisent 429 comme un quota épuisé).
- **Sécurité** : clés `remy_clavier_…`/`remy_fond_…` (32 octets aléatoires),
  montrées une fois, gardées en SHA-256 (`store.getPasserelle`), comparées à
  temps constant (les deux empreintes, toujours) ; débit par clé (120/min),
  corps ≤ 8 Mo, `max_tokens` plafonné ; liste blanche des paramètres
  (messages, outils, température, stop, format de réponse…), le reste n'est
  pas relayé ; en-têtes : ceux de Rémy seulement (`glm.relaisModeleLocal`,
  jeton du relais, `redirect: "error"`) ; images en `data:` seulement (un
  moteur irait chercher une URL) ; refus si `REMY_GLM_URL` n'est pas « chez
  toi » ; jamais le secours cloud ; un 401/404 du moteur devient 502 (l'outil
  ne doit pas croire sa clé fausse).
- **Rien du contenu** n'est gardé ni journalisé : `logCost("outil de code")`
  avec la clé (son nom), la durée, l'attente et les jetons (demandés au
  moteur avec `include_usage` ; l'événement des jetons n'est rendu qu'à
  l'outil qui l'a demandé).
- **T3 Code** (dépôt `pingdotgg/t3code`, `docs/user/install.md` § Providers) :
  il pilote des agents et ne parle pas lui-même à un modèle ; chaque instance
  de fournisseur a ses variables d'environnement (clé, base URL). Claude Code
  parle l'API d'Anthropic (pas couvert) ; Codex récent l'API « responses » (non
  servie). Mode d'emploi : `docs/outils-de-code.md`.

### Relecture de sécurité de la passerelle (12/11)

- **Plafond de la clé « au clavier »** (`lib/priorite.js`, `recuperationClavier`) :
  45 min de priorité cumulée (appels en cours et leur répit, réunis) sur une
  heure glissante, puis 15 min où ses appels sont du fond (ils prennent la
  file, ceux en cours ne font plus céder le fond), puis le compte repart de
  zéro. Au moins 15 min par heure pour le fond, plus que l'intervalle du
  planificateur (10 min) : un job dû — la sauvegarde de nuit, testée —
  commence pendant la récupération. Les demandes faites dans Rémy ne sont pas
  concernées. Diagnostic le dit (« ton outil de code a eu la priorité 45 min
  dans l'heure… jusqu'à HH:MM »).
- **Durée et simultanéité** : un flux dure 30 min au plus ; 4 appels ouverts
  « au clavier », 2 agents de fond en vol par clé (au-delà : 429,
  `Retry-After: 5`). Les agents de fond qui attendent restent bornés par la
  file (503), pas par ce 429 : ils attendent sans erreur, comme convenu.
- **Contre-pression** : un `write` refusé suspend la lecture du modèle jusqu'à
  `drain` ; sans `drain` en 30 s, l'outil est coupé et le modèle libéré.
- **Porte fermée** : sans clé valide, même réponse que porte ouverte avec une
  clé fausse (401, même corps, les deux empreintes comparées). Avec une clé
  valide, « porte coupée » est dit.
- **Schémas** (`tools[].parameters`, `json_schema`) : 64 Ko, 32 niveaux,
  5 000 éléments au plus ; `/v1/models/%` mal encodé : 400.
- **Écoute** : `server.js` écoute `HOST || 127.0.0.1` ; l'installeur écrit
  `HOST=127.0.0.1` dans `remy.env` à sa création (jamais réécrit : la valeur
  réelle de la tour se lit dans la première ligne du journal, « Rémy démarré →
  http://… »). La passerelle n'accepte de toute façon que des connexions
  venues de 127.0.0.1 / ::1 (Tailscale Serve s'y connecte), même si `HOST`
  était élargi.
- **Délais HTTP de Node** (22, non modifiés par `server.js`, donc appliqués à
  `/v1`) : `headersTimeout` 60 s, `requestTimeout` 300 s pour RECEVOIR la
  requête (vérifiés toutes les 30 s par Node : `connectionsCheckingInterval`),
  `keepAliveTimeout` 5 s, pas de délai d'inactivité de socket. Ils ne
  bornent pas la réponse (vérifié : un flux de 3 s passe avec
  `requestTimeout` 1 s) — d'où le plafond de 30 min de la passerelle.

## 2026-11-12 — L'arbre des projets comme vue de ce que Rémy a compris (`arbre-v1`, `verrou-v1`)

Demande : voir d'un coup d'œil, pour chaque branche d'un projet, où on en est
et pourquoi on fait ça — rempli par Rémy, confirmé ou corrigé par Sam, jamais
un formulaire vide à remplir — et protéger la vue de ce que Rémy a compris par
un vrai mot de passe.

- **Le pivot** : un nœud est `motion:<id>` (un projet Motion, rien n'est écrit
  chez Motion) ou `dossier:<id>` (un dossier de Remy). Migration 13 (la 12 est
  au blocage entre projets) : `fiches_noeuds` (pourquoi, état, point ; pour
  chaque champ son texte, son **origine** — `confirme` ou `ecrit` —, la source
  d'une déduction confirmée et sa date ; les déductions écartées),
  `historique_noeuds` (chaque changement, 40 par nœud au plus),
  `conversations_noeuds` (une conversation → un nœud). En avant seulement,
  rien de déplacé. Un dossier supprimé garde sa fiche (suppression douce).
- **Une déduction n'est jamais rangée** : elle se recalcule à chaque lecture
  (`lib/arbre.js`, sans IA), avec sa source en clair. D'où elle vient : les
  tâches Motion ouvertes du nœud et de ses sous-branches (échéances, prochaine
  tâche, « bloquée par »), ce que Sam a dit d'un projet entier (« attend… »,
  « C'est fini » : `carnet.marquesNoeuds`), les coches faites depuis Rémy (le
  résultat de la chaîne d'écriture), le mouvement dans Rémy (dossier, idées,
  rangements), les conversations rattachées, le rang dans les priorités
  confirmées et les mots de Sam pour elles, et sa mémoire (lignes qui nomment
  le nœud). Ce qu'il **ne sait pas** : qu'une branche est finie sans que Sam
  l'ait dit, le pourquoi d'une branche que ni une priorité ni la mémoire ne
  nomment, ce qui avance hors de Motion et de Rémy (code, papier, téléphone).
- **Ce que Sam tient l'emporte** : Rémy ne propose autre chose pour l'état ou
  le point que si du nouveau est arrivé après (coche, mouvement, conversation,
  « C'est fini »), jamais pour le pourquoi, et jamais d'après un simple titre
  de conversation. « Pas ça » n'est plus reproposé tant que la déduction ne
  change pas.
- **Le modèle local** peut proposer « où on en est » d'après la dernière
  conversation rattachée (`POST /api/noeuds/:n/resume-local`) : d'un geste
  seulement, circuit « arbre » coupable (Réglages › Rémy), journalisé
  (`kind: "arbre"`), 20 par heure, jamais de secours cloud ; classé
  « demandé » dans `lib/priorite.js`. Rien n'est rangé avant « C'est ça ».
- **Le verrou** (`lib/verrou.js`) : `POST /api/verrou { password }` ouvre
  une fenêtre de 10 min (`REMY_VERROU_MIN`, 1 à 60) liée à LA session (cookie
  de session, ou appareil du jeton), gardée en mémoire de la tour (un
  redémarrage reverrouille), signée HMAC ; `DELETE` la referme, la
  déconnexion aussi. 5 essais par adresse et par quart d'heure, comptés avant
  la vérification, et dans le compteur global de la connexion. Le mot de passe
  en clair (`APP_PASSWORD`) est désormais comparé par empreintes de même
  taille (avant : la longueur sortait avant la comparaison à temps constant).
- **Derrière le verrou** (refus 423, vérifié à chaque appel, chemins
  imbriqués et variantes testés) : ce qui montre la **mémoire** —
  `GET /api/compris`, `GET`/`PUT /api/memory`, `GET /api/export`. **Pas
  derrière** : `GET /api/noeuds`, l'historique d'une fiche, `PUT` d'une fiche,
  le rattachement d'une conversation, les priorités — Projets, la conversation
  et Ce qui compte en ont besoin tout le temps ; verrouiller une copie de ce
  qui s'affiche déjà ne protégerait rien. Une ligne de mémoire confirmée dans
  une fiche y devient donc visible sans verrou (dit à l'écran).
- **Ce que le verrou ne protège pas**, dit à l'écran : le disque (la base de
  la tour n'est pas chiffrée au repos), l'app iPhone (qui ne sait pas encore
  déverrouiller : un appareil par jeton lit encore la mémoire, `appareilExempte`,
  mais pas `/api/compris`), ce que Rémy répond en conversation. Sans mot de
  passe sur la tour, il n'y a pas de verrou, et l'écran le dit.
- **Site** : l'arbre de Projets a un retrait par niveau, une pastille (forme
  et mot ; en pointillés avec « ? » quand Rémy la propose), une ligne « où on
  en est » (ou « pourquoi ») et son âge ; le détail d'un nœud a son chemin
  complet, sa fiche (chaque champ dit son origine ; « C'est ça », « Corriger »,
  « Pas ça »), son historique et ses conversations. Rémy : « Rattacher à… » et
  un bandeau en tête (chemin, pourquoi, où on en est) ; « En parler à Rémy »
  rattache la conversation qui en naît. Projets › Ce que Rémy a compris :
  derrière le verrou. Une tour d'avant (capacité absente) : rien ne change.
- **Laissé** : l'iPhone (bandeau, fiches, déverrouillage par l'en-tête
  `X-Remy-Deverrou`, déjà accepté par la tour), le lien avec T3 Code, le
  glisser-déposer, le repli des branches.

## 2026-11-12 — Le travail de fond cède la place (`fond-cede-v1`)

Règle posée par Sam (CLAUDE.md) : ce que Rémy fait sans qu'on le lui ait
demandé à l'instant se met en pause dès qu'arrive une demande ou une mise à
jour, puis reprend. C'était l'inverse par endroits : la mise à jour
automatique ATTENDAIT la fin de tout travail de fond (réflexion de nuit,
sauvegarde, « travaux de fond en attente du modèle »…), d'où l'état « occupé
depuis plus de 6 h ».

- **Un seul classement** : `lib/priorite.js` (`TRAVAUX`). *Demandé* (réponse
  du chat et sa suite immédiate — titre, mémoire —, dictée, capture, pièce
  jointe, écriture, « un autre conseil », compactage depuis la jauge,
  réflexion lancée à la main), *attendu* (briefing du matin, bilan du soir :
  calculés sans IA à la lecture), *fond* (réflexion de nuit, relecture de nuit
  des conversations d'ailleurs, conseil précalculé, compactage automatique,
  sauvegarde, commerces, indexation, règles, relevés, ménages). Chaque job le
  déclare par son type (testé : tous les jobs que la tour enregistre y sont) ;
  conseil et compactage automatiques passent par `jobs.enFond(id, fn)`. Un
  identifiant inconnu compte comme du fond (dans le doute, il cède).
- **Une demande**, c'est une requête d'écriture d'une session valide
  (`natureRequete` : question, dictée, capture, pièce, écriture ; le signe de
  vie, les lieux et l'appareil sont « passifs » et ne font rien céder), une
  réponse qui s'écrit, ou un appel au modèle hors fond. Pendant une demande et
  un **répit** de 5 s après (20 s au départ, ramené à 5 à la demande de l'utilisateur ; `REMY_FOND_REPIT_MS`, 0 en test : la question
  suivante arrive souvent dans la foulée), la garde de charge (`jobs.inference`)
  ne laisse partir **aucun** appel de fond (avant : 1 tap + 1 job en même
  temps), et `jobs.passer` ne commence aucun job.
- **Couper un appel en vol** : un `complete` du modèle local (et des cerveaux
  locaux de `lib/cerveau.js`) reçoit un signal d'abandon ; une demande le
  déclenche, la connexion se ferme, et l'appel est **refait en entier** quand
  la place se libère. Sûr parce qu'un appel au modèle n'écrit rien : ce qui le
  suit (briefing, résumé, conseil) ne s'exécute qu'avec sa réponse. Ce que
  fait le serveur du modèle d'une connexion fermée n'est pas vérifiable ici
  (vLLM et llama.cpp arrêtent le calcul ; le moteur des Sparks, à mesurer sur
  la tour) : s'il continue à calculer, la demande est quand même servie dès
  qu'il a de la place, et aucun nouvel appel de fond ne part. Un `stream` de
  fond n'est **pas** interruptible (ses outils agissent, son texte part au fur
  et à mesure) : aucun job n'en fait aujourd'hui ; il ne commencerait
  simplement pas pendant une demande. Mesuré contre un faux modèle lent à une
  seule place (`test/fond-cede.test.mjs`) : réponse à Sam en ~25 ms pendant un
  fond de 600 ms ; témoin non interruptible : ~620 ms.
- **Le délai d'un job** ne compte plus la pause (ni l'appel coupé) : céder ne
  le fait jamais échouer. Céder n'est pas un essai (`tentatives` inchangé).
- **Promotion** : Sam qui demande ce qu'un fond fait déjà (compacter le fil en
  cours de compactage automatique, « un autre conseil » pendant le calcul
  automatique) le **promeut** : il ne cède plus et sort de la file — sinon la
  demande attendrait un travail en pause… à cause d'elle.
- **La mise à jour** (`POST /api/maj-auto/ceder`, appelé par `maj-auto.mjs`
  avant de juger, et par `--occupe` que l'installeur lance juste avant
  d'arrêter node) : un **bail** de 20 min met le fond en pause (aucun job ne
  commence, les appels interruptibles sont coupés), puis l'occupation ne
  compte plus que ce qui est demandé ou attendu, et le fond **au milieu d'une
  étape qu'on ne coupe pas** (une sauvegarde qui écrit, un import des
  commerces, un relevé), jusqu'à son délai maximal (au-delà, déjà compté
  comme échoué et repris, il ne retient plus rien). Un travail en pause est
  ENTRE deux étapes : rien n'est à moitié écrit. Retenu seulement par Sam : le
  bail est levé tout de suite (ses demandes font déjà céder le fond) ; rien
  installé (code 3, arrêt avant changement) : `DELETE …/ceder`, le fond reprend.
  Le jeton de la tâche (portée « maj-auto ») ouvre ces deux routes, rien de
  plus. Aucune protection de la mise à jour n'a changé (droits, contrôles,
  retour arrière, verrou) ; `installer-tour.ps1` n'est pas modifié.
- **Plafonds (relecture de sécurité)** : la pause pour une mise à jour dure
  **45 min d'affilée au plus** (trois passages de la tâche, sauvegarde et
  installation comprises), même renouvelée par chaque `ceder`. Au-delà, le
  fond reprend d'office et `ceder` répond **409 `pause_plafonnee`** pendant
  **30 min** (le planificateur repasse en 10 min au plus, une sauvegarde de
  nuit tient en 15 min) : la tâche note « rattrapage » et remet la mise à
  jour au passage suivant, Réglages dit pourquoi. Une tâche coincée ou une
  session qui renouvellerait la pause sans fin n'arrête donc jamais la
  sauvegarde (testé : demandes toutes les 15 min, la sauvegarde part à
  +50 min). Une **demande** ouverte depuis plus de 10 min ne compte plus (ni
  pour faire céder le fond, ni pour retenir la mise à jour) ; une **réponse
  du chat** reste protégée par son registre (`lib/arret.js`, posé au début,
  retiré une fois tout écrit ; une réponse est bornée à ~6 min par le budget
  du modèle) jusqu'à 30 min — pas de signe de vie plus fin (les morceaux du
  flux ne sont pas suivis).
- **Aucune boucle planifiée n'appelle le modèle hors job** (inventaire : le
  planificateur ne lance que des jobs ; la relecture différée de Motion est
  sans IA ; la capture différée est la suite d'une capture) ; un test classe
  chaque fichier qui appelle le modèle et échoue sur un nouvel appelant.
- **Reprise après le redémarrage** : un job en pause pendant le bail est marqué
  dans la file (`erreur = « en pause : mise à jour »`) ; `reprendreInterrompus`
  le remet en attente **sans compter l'essai** et sans alerte. Un arrêt
  ordinaire compte toujours le sien. Prouvé par un vrai processus tué net
  pendant la pause : pas de fichier à moitié écrit, une seule écriture après
  la reprise (la lecture d'avant l'appel se refait : idempotente).
- **Non interruptible, et pourquoi** : la sauvegarde (archive chiffrée en
  cours d'écriture), l'import des commerces (il remplace la base), les jobs
  sans modèle de quelques secondes (indexation, règles, relevés, ménages) — ils
  ne concurrencent pas le modèle, ne commencent pas pendant une demande, et la
  mise à jour les attend ; la suite immédiate d'une réponse (titre, mémoire) :
  classée « demandée », car elle ne vit qu'en mémoire du processus (une mise à
  jour la perdrait) ; un appel au secours cloud d'un job (pas le modèle local,
  rien à lui céder ; la mise à jour l'attend).
- **« Occupé depuis plus de 6 h »** ne peut plus venir que de demandes
  continues ou d'un fond non interruptible bloqué avant son délai ; la vue dit
  maintenant ce qui retient (`occupePar`).
- **Visible sans bruit** : Réglages › Diagnostic › « Travail de fond »
  (`GET /api/fond`, `fond-cede-v1`) — « Réflexion de nuit en pause : tu viens
  de poser une question ». Pas de notification, pas de nouveauté.

## 2026-11-12 — Le planning de Rémy, à côté de celui de Motion (`planning-remy-v1`)

Étape 1 de l'étude « se passer du planificateur de Motion » : un planificateur
« fantôme » qui calcule son propre planning avec les mêmes tâches, le compare à
celui de Motion et laisse Sam juger les écarts. Il n'écrit RIEN chez Motion ni
dans un agenda. Site seulement dans ce lot.

- **Le calcul (`lib/planificateur.js`, pur).** Aucune entrée/sortie, aucune
  horloge implicite (`maintenant` et `tz` sont des paramètres) : même entrée,
  même sortie, quel que soit le fuseau de la machine. Temps libre = horaires de
  travail à l'heure de Sam (changements d'heure compris) moins l'agenda, sur une
  grille de 5 min. Chaque tâche est placée au plus tôt, dans l'ordre de règles
  NOMMÉES : R1 attend (après ce qu'elle attend ; un projet attendu = ses tâches
  ouvertes), R2 pas avant, R3 échéance ferme, R4 ASAP, R5 priorités confirmées
  (rang), R6 échéance (dépassée ou sous 48 h : avant les priorités), R7
  priorité Motion, R8 ne pas bouger. Plus d'une heure : en morceaux de 30 min
  au moins. Chaque placement porte la règle qui l'a décidé et sa phrase.
- **Les échéances fermes (R3).** Avant chaque placement, une simulation « la
  plus proche échéance d'abord » sur le temps libre restant vérifie que les
  échéances fermes encore à placer tiennent ; sinon celle qui ne tiendrait plus
  passe devant (« Avant X : son échéance est ferme… »). Sur une seule machine,
  c'est la meilleure façon de tenir des échéances quand on peut couper ; la
  simulation respecte aussi les tâches qu'on ne coupe pas (jusqu'à 1 h : un trou
  trop court ne compte pas — régression trouvée sur les données de démo). Une
  échéance déjà intenable est placée au plus tôt, et le manque est dit. Pas de
  solveur : le glouton suffit et s'explique (300 tâches < 2 s, testé).
- **La stabilité.** (1) Tris complets, aucun hasard. (2) À règles égales,
  l'ordre du calcul précédent. (3) R8 : une tâche garde le créneau du calcul
  d'avant s'il est encore libre, futur (ou en cours), après ce qu'elle attend
  et avant son échéance ; seules ASAP bougent d'office. (4) Au plus tôt dans
  l'ordre : un changement ne touche pas ce qui est placé avant lui. Testé : un
  rendez-vous ajouté mercredi ne bouge rien de lundi-mardi, et ce qui glisse le
  fait d'au plus sa durée ; une tâche finie ne fait rien remonter ; 20 min qui
  passent, une durée allongée, une ASAP nouvelle ne rebattent pas l'ordre.
- **La comparaison** (`comparer`) : bloquée et placée quand même par Motion (ou
  mise en attente), échéance ferme (puis souple) tenue par l'un et pas par
  l'autre — dit honnêtement dans les deux sens —, ordre inverse quand une règle
  de Rémy départage (jamais pour un simple ex æquo). Identifiants stables
  (`bloquee:t13`, `ordre:t12:t10`) : un jugement suit son écart d'un calcul à
  l'autre.
- **Par la tour (`lib/planning-remy.js`).** `GET /api/planning-remy` : la liste
  Motion et les horaires du CACHE (`tachesConnues`, `horairesConnus`, nouveau,
  sans requête) — aucune requête Motion de plus (testé) ; l'agenda comme la vue
  de la semaine. Rien en fond : calcul à l'ouverture seulement. Circuit
  « planificateur » (coupable dans Réglages › Rémy ; coupé : rien n'est calculé
  ni gardé). `POST /api/planning-remy/jugements` `{ ecart, verdict: remy |
  motion | null }`. Un fichier sur la tour, `planning-remy.json` dans la base
  (sauvegardé avec elle) : le dernier planning (pour R8) et les jugements datés.
  Pas de migration SQLite : deux autres lots prennent déjà la n° 12. Fichier
  illisible : le planning s'affiche, un jugement est refusé (503), rien n'est
  écrasé.
- **Ce qu'il ne sait pas faire** (dit à l'écran) : déborder des horaires pour
  une échéance ferme (Motion le fait), pauses, trajets, récurrences, deviner une
  durée ; les rendez-vous « toute la journée » ou « disponible » ne bloquent
  rien ; une tâche commencée n'est connue que par le calcul d'avant.
- **Démo** : t12 (banque) devient ferme, t13 (newsletter) attend t14 (photos) ;
  `faux-services.mjs` accepte `FAUX_PORTS_DECALAGE` pour une seconde série de
  faux services à côté de la première.

## 2026-11-12 — Pièces jointes : tout est lu sur la tour, et le modèle peut relire

Deux demandes de Sam sur les pièces jointes (`pieces-v1`) : que le texte d'une
image soit lu **sur la tour**, quel que soit l'appareil qui l'envoie ; et que le
modèle puisse aller **rechercher lui-même** une pièce de la conversation quand
l'extrait reçu à l'envoi ne suffit pas.

- **Une seule lecture, au même endroit.** L'iPhone ne reconnaît plus le texte
  d'une photo (Vision retiré de `PreparationPiece.image`, `texteLu` et
  `lecture` retirés de `PieceAEnvoyer` et du corps d'envoi) : il envoie la
  photo (JPEG 3 000 px) et son aperçu (1 344 px, pour le modèle de vision),
  la tour la lit comme celle du site (OCR de Windows, modèle de vision local).
  Côté tour, `texte` et `lecture: "iphone"` envoyés par une **ancienne** app
  sont ignorés : la tour lit quand même — jamais deux vérités. Choix du plus
  simple : pas de Vision « en secours » quand la tour ne sait pas lire. Une
  tour sans OCR (non Windows, langue absente) laisse l'image « non lue », avec
  la raison de la tour sous la pièce (« pas de lecture du texte des images sur
  cette tour… ») ; l'essai des Réglages le dit aussi (« le texte des images, du
  site comme de l'iPhone, n'est donc pas lu »). Les fiches d'avant
  (`par: "iphone"`) gardent leur mention, vraie à l'époque.
- **L'outil `lire_piece`** (`lib/outil-pieces.js`), pour le modèle LOCAL :
  sans argument, la liste des pièces du fil (nom, type, taille, pages, ce qui a
  été lu à l'envoi) ; avec `piece` (nom, morceau de nom sans ambiguïté, ou
  identifiant) : un PDF — `pages` (« 12-13 », « 4 », « p. 3 à 8 », sinon depuis
  la page 1), chaque page marquée `[page N]`, avec `pages_total` et la `suite`
  à demander ; un texte — la suite à partir de `depuis` ; une image — son texte
  relu par l'OCR de la tour (jusqu'à 16 000 caractères, au lieu des 8 000 de la
  fiche ; utile aussi pour une fiche d'avant, lue par l'iPhone, ou lue quand
  l'OCR manquait) ou, avec `question`, la réponse du modèle de vision local
  (`decrireImage` prend désormais une `question`, bornée à 300 caractères, et
  le `reqId` de la réponse).
- **Garde-fous.** Seulement les pièces de CE fil (prises dans ses messages au
  début de la réponse ; un nom ou un identifiant d'un autre fil est refusé ;
  la lecture passe par `pieces.lire`, identifiants vérifiés, jamais un chemin).
  Offert seulement quand le modèle local répond **et** qu'il est sur les
  machines de Sam (`modeleLocalChezToi`) : jamais à Claude — ni cerveau
  cloud, ni secours (le secours repart de la demande d'origine, sans `pieces`
  ni résultats d'outil) ; appelé sans ce contexte (Claude, salle blanche), il
  refuse et dit pourquoi. Bornes : 4 appels par message, 16 000 caractères par
  appel, 40 000 par message, 10 pages par appel ; les refus de budget
  commencent par « Budget » (lib/glm.js les compte comme un budget épuisé). Ce
  qui est relu est encadré (matière externe) et rejoint le lexique du filtre
  des requêtes sortantes, comme `motion_lister`. Conversations privées : rien
  ne change, l'outil est local. `REMY_OUTIL_PIECES=off` le coupe.
- **Le prompt** (seulement quand l'outil est offert) : s'en servir quand la
  question porte sur un détail ABSENT de l'extrait (pièce coupée, page non lue,
  image dont le texte ne dit pas ce qui est demandé), pas « pour voir » ; dire
  quand l'outil ne trouve pas, au lieu de deviner.
- **Ce qui se voit et se compte.** L'étape `piece` dans la barre du chat
  (« Rémy relit le PDF « rapport.pdf »… », « Rémy regarde l'image … (modèle
  local)… » ; icône trombone sur le site, `paperclip` sur l'iPhone). Chaque
  relecture laisse une ligne à 0 $ au panneau des coûts (`kind`
  « piece-relue », le nom de la pièce, jamais son contenu) ; la vision, qui
  consomme de l'inférence, garde sa ligne « piece-vision » avec ses jetons.
- **pdf.js** : `lirePdf` prend `debut` et `marquer` (le fil de travail lit une
  plage) et rend `premiere` ; une plage au-delà du PDF ou sans texte a sa
  raison.
- **L'essai des Réglages** a une quatrième ligne, « Le modèle relit une pièce
  (outil) » : un constat de réglages (coupé, pas de modèle local, modèle hors
  de tes machines), sans appel au modèle. Les apps lisent les lignes telles
  quelles : rien à changer pour l'iPhone.
- **Non vérifié ici** : le Swift (compilé par la CI seulement) ; un vrai
  modèle local qui choisit d'appeler `lire_piece` au bon moment (essayé contre
  un faux modèle scripté) ; l'OCR de Windows sur une photo de l'iPhone.


## 2026-11-12 — Un projet « bloqué par » une tâche ou un autre projet

Suite des dépendances entre tâches : un nœud — un projet Motion
(`motion:<id>`) ou un dossier de Remy (`dossier:<id>`), le pivot déjà retenu
ailleurs — peut attendre une tâche ou un autre nœud (« Carrosserie » ne
commence que quand « Garage » est fini). Capacité `projets-bloques-v1`,
migration 12.

- **La plus petite représentation.** La même table `dependances_taches` :
  `tache_id` et `bloquante_id` acceptent les identifiants préfixés (un
  identifiant de tâche Motion n'a jamais ce préfixe). La migration 12 ajoute
  seulement `bloquante_vue` (on a déjà vu des tâches ouvertes au nœud attendu).
  « C'est fini » se garde comme l'activité faite : `etats_taches.fait_a` sur
  l'identifiant du nœud. Aucune nouvelle route : `PUT /api/taches/:id/etat`
  (`bloqueePar`, `fait`) et `GET /api/dependances` (`noeuds`, et `dans` : ce
  qui contient chaque élément).
- **Pas de boucle, tâches et projets mêlés.** Le graphe d'attente distingue le
  DÉBUT et la FIN d'un nœud : une tâche attend ses bloquantes et le début de
  ses nœuds ; le début d'un nœud attend ses bloquantes et le début de son
  parent ; la fin d'un nœud attend son début, ses tâches et la fin de ses
  sous-dossiers. Un lien boucle si la fin de la bloquante attend (même de
  loin) le début de la cible : un projet ne peut attendre ni une de ses
  tâches, ni sa branche, ni l'inverse. L'appartenance vient des rattachements,
  des dossiers et de la liste Motion de la tour (le projet de chaque tâche).
  Un rangement fait APRÈS coup peut créer une attente circulaire : elle se
  voit (les deux bloqués) et se défait d'un « Retirer » ; non vérifié au rangement.
- **Les conséquences, sans un lien par tâche.** `annoterTaches` pose
  `projetBloque: { id, nom, par }` sur chaque tâche d'un nœud bloqué (ou d'un
  dossier dont un parent l'est), `bloquee: true` et, pour les apps d'avant,
  `raison: « projet « X » après « Y » »`. Tout ce qui écarte déjà une tâche
  bloquée l'écarte donc ; le conseil, les menaces, l'instantané du chat et À
  trancher disent ce qu'attend son projet. La menace d'échéance prend la fin
  prévue de ce qui est attendu : pour un projet, la plus tardive de ses
  tâches ouvertes.
- **« Fini », la règle dite à l'écran.** Rémy ne lit pas l'état des projets
  Motion de façon fiable (liste paginée, statuts propres à chaque espace) :
  un nœud attendu est fini quand Sam le dit (« C'est fini »), ou quand une
  liste Motion lue EN ENTIER n'a plus aucune de ses tâches ouvertes alors
  qu'on lui en a déjà vu — un projet tout neuf, encore vide, n'est jamais
  « fini ». Après une coche dans Rémy, la liste en mémoire (complète, moins
  la tâche finie) suffit ; « Annuler » rétablit, « Pas fini, finalement »
  aussi. Trace « Débloqué » dans l'Historique.
- **Rémy le propose.** Une action `attendre` dans `motion_proposer` : `cible`
  (projet, dossier, tâche, par identifiant ou nom exact, ou la ref d'une
  création) et `bloquee_par` ; rien n'est écrit chez Motion, le lien est posé
  après le « Oui », annulable depuis l'Historique. Les projets portent leur
  identifiant `[motion:…]` dans l'instantané du chat.

## 2026-11-12 — Une tâche « bloquée par » une autre

Une tâche peut attendre qu'une ou plusieurs autres soient finies (« faire
réparer la voiture au garage », puis « la porter chez le carrossier ») —
capacité `taches-dependances-v1`, migration 11 (`dependances_taches`).

- **Ce que Motion permet.** Lu dans la doc de l'API publique (Get / List /
  Create / Update task) : aucun champ de dépendance, ni en lecture ni en
  écriture (le seul lien entre tâches est `parentRecurringTaskId`). L'app
  Motion a des « blockers », l'API ne les expose pas. Le lien vit donc dans
  Remy, et **Motion continue de planifier la tâche bloquée** comme si de rien
  n'était. Remy ne la propose jamais « à faire maintenant », et le dit (Gérer,
  nouveautés, consigne du chat). Aucune écriture automatique chez Motion pour
  compenser (pas de `startDate` repoussée en douce) : c'est un choix à faire
  avec Sam.
- **Le modèle.** Une ligne = « `tache_id` attend `bloquante_id` », levée
  (`levee_a`, `levee_raison`) plutôt qu'effacée. Ni auto-blocage, ni boucle
  (parcours des bloquantes, même lointaines), 8 bloquantes au plus. L'ancien
  « en attente » (raison en texte) reste à part : on peut attendre « le bon de
  commande » sans dépendre d'une tâche, ou les deux (`attente: true`).
- **Le déblocage seul.** (1) Une coche dans Rémy (`/api/motion/apply`,
  `terminer`) lève les liens de la bloquante ; le résultat porte
  `debloquees` et l'app dit « Y est débloquée ». « Annuler » sur la coche les
  rétablit (et marque la trace annulée). (2) Chaque lecture **complète** de la
  liste Motion (`quandTachesLues`, jamais une liste tronquée, gardée ou vide)
  : une bloquante qui n'y est plus est finie ou supprimée dans Motion — sa
  tâche se débloque. Chaque déblocage laisse une entrée `source: "remy"`,
  origine « Automatisation », action « Débloquée » dans l'Historique.
- **Partout où Rémy choisit.** Les marques sont posées sur les tâches BRUTES
  (`carnet.annoterTaches`) avant tout calcul : journée, conseil, briefing du
  matin, bilan du soir, menaces, semaine, Projets, À trancher. Une tâche
  bloquée par une autre est `bloquee: true` (ce que toutes les apps, même
  anciennes, écartent déjà), avec `raison: « après « A » »` pour celles qui
  ne lisent pas `bloqueePar`. Effet de bord voulu : l'« en attente » manuel
  est désormais aussi écarté du briefing du matin (il ne l'était pas : le
  briefing partait des tâches brutes). Une échéance que le blocage menace
  (la bloquante finit après, ou elle est due sous 48 h) devient une menace
  `raison: "bloquee"`, avec « Repousser » après la bloquante.
- **Rémy le propose.** `motion_proposer` accepte `ref` et `bloquee_par` sur les
  créations ; vérifiés côté tour (sortie de modèle = non fiable) : ref d'une
  création de la proposition (le nom exact est ramené à sa ref) ou tâche
  Motion ouverte, ni boucle ni auto-blocage. Rangés en `bloquee_par` (refs) et
  `attend_ids` (Motion), plus `apres` (les noms) pour la carte. Les liens sont
  posés APRÈS l'écriture, avec les identifiants que Motion vient de rendre ;
  une étape décochée ou ratée ne lie à rien (`liensRates`). Rien n'est créé
  sans le « Oui » de Sam.
- **Contrat HTTP.** `PUT /api/taches/:id/etat` : `bloqueePar` (liste
  complète, `[]` pour tout retirer) ; clé absente = inchangé. `GET
  /api/dependances` : les liens et les tâches ouvertes (liste en cache, aucune
  requête Motion de plus).

## 2026-11-12 — Les pièces jointes du chat (`pieces-v1`)

On ne pouvait rien joindre dans la conversation. Désormais : le trombone, coller
(Ctrl+V) ou déposer sur le site et l'app Windows ; le trombone sur l'iPhone
(photothèque, appareil photo, Fichiers). Images (PNG, JPEG, HEIC, WebP), PDF,
texte (.txt, .md) ; tout autre type est refusé avec sa raison. **4 pièces de
10 Mo au plus par message**, 100 par conversation, 120 envois par heure.

- **Deux temps.** `POST /api/conversations/:id/pieces { nom, donnees (base64),
  texte?, lecture?, apercu? }` range la pièce et la lit, puis
  `POST …/messages { text, pieces: [id] }` la joint (texte vide permis). Une
  pièce jamais jointe est effacée au bout de 24 h ; `DELETE …/pieces/:pid` la
  retire avant l'envoi. `GET …/pieces/:pid[?telecharger=1]` sert l'original.
- **Le type se lit dans les octets** (signatures PNG, JPEG, RIFF/WEBP,
  `ftyp` HEIC, `%PDF-`, UTF-8 valide pour le texte), et doit être celui de
  l'extension : un `.png` qui contient du HTML, un `.md` qui est une image, un
  `.svg` : refusés (415). Le nom est assaini (dernier segment, sans caractère
  de contrôle ni de direction, 120 caractères) et ne sert **jamais** de chemin :
  le fichier s'appelle par son identifiant (24 hexadécimaux, vérifiés), dans le
  dossier de sa conversation (identifiant vérifié aussi).
- **Servi sans danger** : le type lu dans les octets (le texte, même Markdown,
  en `text/plain`), `nosniff`, `Cross-Origin-Resource-Policy: same-origin`,
  `no-store`, et une CSP `sandbox` (sauf le PDF, que le lecteur du navigateur
  doit pouvoir afficher) : rien d'envoyé ne s'exécute.
- **L'original est gardé, chiffré** : `<base>/pieces/<conversation>/<id>.piece`
  = AES-256-GCM (la clé des conversations, hors du coffre :
  `chiffrerOctets`, données associées liées au fichier) d'une fiche JSON et des
  octets. Le nom même n'est pas lisible sur le disque. La base partant dans la
  sauvegarde, les pièces aussi (avec la clé, dans l'archive chiffrée). La copie
  lisible d'Obsidian ne porte que « *Pièce jointe : nom — à revoir dans
  l'app.* ». Supprimer la conversation supprime son dossier.
- **Joindre ne rend pas le fil privé.** Le texte LU d'une pièce suit la règle du
  reste du message : dans un fil ordinaire, il peut partir chez Claude si le
  secours cloud est allumé (coupé par défaut) ; les **octets**, jamais.

**Ce qui est lu, et par qui** (tout reste sur les machines de Sam) :

| Pièce | Lue par | Comment |
|---|---|---|
| .txt, .md | la tour | UTF-8, 20 000 caractères au plus (au-delà : coupé, dit) |
| PDF | la tour | pdf.js (`pdfjs-dist` 6.4.299, build legacy) dans un fil de travail à part : 50 pages, 20 000 caractères, 20 s, 384 Mo ; texte seulement (ni eval, ni polices, ni XFA, ni scripts, ni réseau). Protégé, abîmé, trop long ou scanné : joint, non lu, raison dite |
| Image de l'iPhone | l'iPhone, puis la tour | Vision (hors ligne) sur l'aperçu à 1 344 px ; envoyé comme « peut se tromper ». **Remplacé le même jour** : la tour lit aussi les images de l'iPhone (voir « tout est lu sur la tour », plus haut) |
| Image du site / de Windows | la tour | OCR de Windows (`Windows.Media.Ocr`, PowerShell 5.1, l'image par l'entrée standard : aucun fichier temporaire ; 30 s ; français d'abord). Absent (Linux, langue non installée) : la raison est dite |
| Toute image | le modèle de vision **local** | `REMY_VISION_URL` (+ `_MODELE`, `_TOKEN`), sinon le modèle local principal ; partie `image_url` en `data:` ; image réduite à 1 344 px par le client (site : canvas ; iPhone : ImageIO), sinon l'original s'il fait 4 Mo au plus ; description de 1 500 caractères au plus |

- **Le garde-fou de la vision** (`lib/vision.js`) ne dépend d'aucun réglage :
  l'appel part en direct vers l'adresse du cerveau, jamais par les fournisseurs
  (aucun secours possible), et seulement si elle est sur les machines de Sam
  (`modeleLocalChezToi`). Testé avec le secours cloud allumé : aucun octet
  d'image n'arrive au faux Anthropic.
- **Une épreuve avant de croire un modèle** : une image d'une couleur tirée au
  hasard, dont il doit dire la couleur. Un moteur qui ignore l'image (et
  inventerait une description) ou qui la refuse est écarté, et son verdict
  retenu 6 h — comme `formatRefuse` pour `response_format`. Chaque appel passe
  par la garde de charge (`inference`) et entre dans les coûts (`kind`
  « piece-vision », 0 $). Le modèle que servent les Sparks est annoncé
  multimodal par son éditeur ; son moteur, lui, **n'a pas été essayé ici**.
- **Ce que reçoit le modèle de conversation** : du texte seulement
  (`contenuPourModele` → `texteAvecPieces`). Une pièce lue : une ligne
  `[pièce jointe lue : nom, type, taille …]` puis son texte encadré
  (`encadrer`, matière externe) ; une image : le texte reconnu et la
  description, encadrés, « lecture automatique qui peut se tromper » ; sinon
  `[pièce jointe non lue : nom, type, taille — raison]` et une consigne : ne
  pas prétendre l'avoir vue. Le compactage relit le même texte, borné à 16 000
  caractères par message ; l'original jamais.
- **Ce que voit Sam** : sous chaque pièce, la phrase de la tour (« lue par
  Rémy », « texte reconnu sur la tour — peut se tromper », « décrite par le
  modèle local », « non lue par Rémy : PDF protégé par un mot de passe »…). Le
  fil relu ne reçoit pas le texte lu (l'original se rouvre).
- **L'essai, sans terminal** : Réglages › Diagnostic › « Essayer la lecture des
  pièces » (`POST /api/pieces/essai`, sur ce seul geste, 75 s au plus) essaie
  l'OCR, le modèle local (l'épreuve) et un PDF d'essai, fichiers fictifs
  fabriqués par `lib/fichiers-essai.js` ; même chose en ligne de commande :
  `node --no-warnings --env-file=%USERPROFILE%\.remy\remy.env %USERPROFILE%\.remy\app\scripts\essai-pieces.mjs`.
  Ni adresse ni jeton dans le résultat.
- **Dépendance** : `pdfjs-dist` (Mozilla, Apache-2.0, une bibliothèque, aucun
  service). Son option `@napi-rs/canvas` (dessiner les pages) n'est pas
  installée sur la tour (`npm ci --omit=optional` dans l'installeur).
- **iPhone** : `NSCameraUsageDescription` ajoutée (appareil photo). Une photo
  part en JPEG réduit à 3 000 px (l'original gardé), avec l'aperçu de 1 344 px
  et le texte de Vision ; ouverte en grand par Coup d'œil, depuis une copie
  temporaire effacée à la fermeture.
- **Limites connues** : « Réessayer » une réponse ratée renvoie le texte, pas
  les pièces ; l'OCR des PDF scannés n'existe pas ; l'OCR de Windows et le
  modèle de vision n'ont pu être essayés ici (pas de Windows, pas de Sparks) :
  l'essai des Réglages est fait pour ça.

## 2026-11-12 — Le suivi des tutoriels, et plus de vieux tutoriels au lancement

Une mise à jour a présenté un tutoriel vieux de plusieurs semaines, sur une
fonction en train de changer, et rien ne disait ce qui avait été ouvert ou
suivi. Mêmes règles des deux côtés (`RemyCore/Nouveautes.swift`,
`public/app/nouveautes.js`, mêmes cas de test).

- **Trois états, gardés sur l'appareil** : à découvrir (jamais ouvert),
  commencé (ouvert, dernière page pas atteinte), suivi (dernière page
  atteinte), avec la date et la page la plus loin. Une page affichée est
  notée tout de suite (ouverture comprise), jamais en arrière ; un tutoriel
  commencé rouvert reprend à sa page, un suivi repart du début. Clé
  `nouveautes.suivi` (iPhone, JSON) / `remy-nouveautes-suivi` (site).
- **La reprise des « vus »** : ils deviennent **commencés**, datés du jour de
  la reprise (« ouvert avant le 12 nov. »), pas « suivis ». Un « vu » disait
  qu'une page au moins avait été affichée — ou rien, pour l'historique marqué
  vu au premier lancement : l'appeler « suivi » affirmerait ce qu'on ne sait
  pas. Rien ne redevient « à découvrir », rien ne revient au lancement, et
  « Tout marquer comme suivi » (avec « Annuler ») range le reste d'un geste.
  L'ancienne clé n'est lue qu'une fois ; la reprise du build 37 passe avant.
- **Présenté d'office : les deux dernières séries** (`seriesPresentees` /
  `SERIES_PRESENTEES`), à découvrir, la tour connaissant la fonction, jamais
  par-dessus une saisie, 6 pages au plus par feuille. Plus ancien (mise à jour
  sautée, tour à jour plus tard) : il attend dans Réglages › Nouveautés. Une
  installation neuve garde sa règle : rien d'avant la série du premier
  lancement (`nouveautes.depart`).
- **Retirer, remplacer.** Retirer : l'id dans `retirees` / `RETIREES` (avec la
  raison), l'entrée hors du catalogue ; un état gardé sous cet id est ignoré.
  Remplacer : la nouvelle entrée, avec **son propre id** (elle part « à
  découvrir » pour qui avait suivi l'ancienne), porte `remplace: "<ancienne>"` ;
  l'ancienne sort du suivi dès que la tour connaît la nouvelle (avant, c'est
  encore elle qui décrit la fonction). `aRemplacer` : plus présentée d'office,
  « bientôt remplacé » dans le suivi — c'est l'état de « priorites » (Ce qui
  compte), dont la remplaçante viendra avec le classement proposé par Rémy.
- **L'audit du catalogue** contre le code : retirées `jauge` (la vitesse
  « s'affiche pendant qu'il écrit » : masquée par défaut depuis le 27/10),
  `compactage` (doublon de la deuxième page de `jauge-retour`) et
  `bilan-coucher` (annonce passée d'une heure par défaut) ; corrigés le menu du
  titre (« Rendre cette conversation privée »), les reports d'un rappel
  (« Ce soir 19:00 », « Demain 9:00 »), le chemin des idées (« Une pensée sans
  action claire » › « Dans Motion », pas de « Capture » dans Réglages), le nom
  du modèle (dans la jauge, plus sous chaque réponse sur l'iPhone), le titre
  « de retour » de la jauge ; sur le site, « Réglages › À trancher et revue ».
- **L'écran** : « N à découvrir · M commencés · K suivis », puis les rubriques
  À découvrir, Commencés, Suivis, Avec la mise à jour de ta tour ; l'état se
  lit en mots (« Commencé le 3 nov. · page 2 sur 3 ») et en forme (cercle vide,
  à moitié, coché ; sur le site étincelles, horloge, coche), jamais par la
  couleur seule. Capture CI `6e2-nouveautes-suivi-clair` (`REMY_DEMO_ECRAN=nouveautes-suivi`).

## 2026-11-12 (soir) — Mise à jour automatique : revue de sécurité

- **Plus d'élévation.** La tâche « Rémy - mise à jour » tournait en RunLevel
  Highest, sans invite, toutes les 15 min, sur des fichiers que tout programme
  du compte peut modifier (son lanceur, la copie de production, `remy.env` lu
  par `--env-file` — `NODE_OPTIONS` compris —, la config git, `.npmrc`) : un
  logiciel sans droits devenait administrateur. Elle tourne désormais en
  Limited. L'élévation ne servait qu'à remplacer la tâche « Rémy » : `-Auto`
  n'y touche plus, il arrête node, et le lanceur de « Rémy » est devenu une
  boucle qui le relance (3 s ; 5 chutes en 2 min : 5 min d'attente, notée
  dans `remy.log` ; un seul lanceur à la fois, mutex de session).
  `-MiseAJourAuto` (administrateur, une fois) réécrit ce lanceur, réenregistre
  « Rémy », pose la tâche. `-Auto` ne fait plus `tailscale serve` ni
  `tailscale status`.
- **Durcissements gardés** : conhost, PowerShell et git par leur chemin
  complet (Node et le Planificateur cherchent un nom dans le dossier courant
  avant le PATH) ; git sans hooks, fsmonitor ni `refs/replace` ;
  `npm ci --ignore-scripts` (aucun paquet du lockfile n'a de script
  d'installation) ; `REMY_MAJ_*` ignorées hors `REMY_ENV=test` ; seule l'API
  `https://api.github.com` ; jeton de **portée** `maj-auto`, 60 s, accepté par
  `lib/auth.js` pour `GET /api/maj-auto` et `GET /api/version` seulement.
- **Les contrôles** : la requête demande `branch=main&event=push`, et
  `evaluerControles` n'accepte que `event: push` avec `repository` ET
  `head_repository` = le dépôt attendu. Avant, une PR d'un fork (branche
  nommée `main`, même commit) pouvait bloquer indéfiniment, et une PR verte
  pouvait valider un envoi rouge.
- **Occupé** : une écriture ne compte que d'une session valide (un corps
  lent sans session sur `/api/login` retenait les mises à jour) ; occupé plus
  de 6 h d'affilée : signalé dans Réglages. L'installeur vérifie avant la
  sauvegarde (plus de sauvegarde toutes les 15 min pour rien), après, puis
  attend jusqu'à 10 min juste avant d'arrêter node.
- **Retour raté** : `retourEchoue` est gardé et redit à chaque passage
  (jamais « à jour », jamais une autre installation) tant que Rémy n'annonce
  pas le commit de la copie.
- Aussi : verrou de l'installeur à la main en création exclusive
  (`FileMode.CreateNew`) ; minuterie de 45 min qui tue tout l'arbre
  (`taskkill /T /F`) ; `If-None-Match` sur `/commits/main` (un 304 ne compte
  pas dans la limite).

## 2026-11-12 — La tour se met à jour seule (si on l'active)

Après chaque fusion, il fallait coller `installer-tour.ps1 -Ref <commit>` sur
la tour. `installer-tour.ps1 -MiseAJourAuto` pose une fois une seconde tâche,
« Rémy - mise à jour » (15 min, ouverture de session + 5 min), qui lance
`scripts/maj-auto.mjs`. Choix :

- **La décision en Node, testée** (`lib/maj-auto.js`, `passer()` avec tout
  injecté) ; PowerShell ne fait que poser la tâche et installer. Le script ne
  dépend d'aucun paquet : `npm ci` peut remplacer `node_modules` sous lui.
- **Les contrôles = GitHub Actions sur `main`** (`/actions/runs?head_sha=`,
  `head_branch` = `main`, la dernière exécution par workflow). « Serveur —
  tests » est exigé et doit avoir réussi — c'est lui qui passe `npm test` et
  les scripts de la tour sous Windows ; le reste doit être fini, réussi ou
  sauté. Pas de « Serveur » une heure après le commit : pas d'installation.
  Les statuts d'autres services (une ancienne intégration Vercel) ne comptent
  pas. API publique sans jeton : 1 à 2 requêtes par passage, la limite de
  60/h respectée jusqu'à sa levée.
- **Jamais en arrière** : `merge-base --is-ancestor installé candidat`. Un
  commit de branche installé à la main suspend donc l'automatique (dit en
  clair) plutôt que d'être écrasé.
- **« Rémy travaille »** = une génération en cours (`lib/arret.js`), un job
  qui tourne (`lib/jobs.js`, en mémoire : la sauvegarde et la réflexion de la
  nuit en sont), un appel au modèle (garde de charge) ou une écriture HTTP en
  cours (POST/PUT/PATCH/DELETE, comptées dans `routeApi`). Exposé par
  `GET /api/maj-auto`, avec un jeton de session que le script signe avec
  `SESSION_SECRET` (même format que `lib/auth.js`, vérifié par un test). La
  sauvegarde « avant-maj » de l'installeur peut durer : `-Auto` revérifie
  juste après elle, avant de toucher à la copie (code 3, rien de changé).
  Rémy injoignable deux passages de suite : on installe (il ne sert personne,
  la version suivante le répare peut-être).
- **Vérifier puis revenir** : `/api/version` doit annoncer le candidat. Sinon,
  `git checkout` de la version d'avant PUIS son installeur (`-Retour`) : le
  retour passe par l'installeur éprouvé, pas par celui qu'on vient d'installer.
  Le candidat est « refusé » à vie ; un arrêt AVANT tout changement
  (sauvegarde impossible) n'est pas un refus : réessais espacés (15 min → 6 h).
- **La sauvegarde n'est jamais contournée** : la tâche n'a pas `-SansSauvegarde`.
- **Un verrou pour tout le monde** (`maj-auto\verrou.json`, création
  exclusive, périmé à la mort de son processus ou après 2 h) : l'installeur à
  la main le prend aussi et refuse de démarrer pendant un passage.
- **La raison d'un arrêt de l'installeur** lui est écrite en UTF-8 (`-Auto`) :
  relayée par PowerShell 5.1, la sortie perd les accents. D'abord par un `trap`
  de portée script — erreur : son `continue` (mode `Continue`) reprend après le
  bloc englobant, pas après l'instruction ; la CI Windows l'a pris en défaut
  (`-Uninstall` sans tailscale sautait son `return`, puis le `throw` « Indique
  la version », et déroulait une installation). Remplacé par un
  `try/catch/finally` autour du seul chemin d'installation, après les sorties
  anticipées : le catch écrit la raison et relance la même erreur, le finally
  rend le verrou. Chaque passage en `Continue` (tailscale, Node deux fois)
  vérifie sa commande par `Get-Command` : aucune erreur terminale n'y reste
  possible, et une qui surviendrait arrêterait l'installation avant tout
  changement. La CI vérifie qu'un `-Uninstall` (sans tailscale, puis sans
  node, git ni tailscale dans le PATH) rend 0, se dit désinstallé et ne lance
  rien d'autre.
- **La pause est un fichier** (`pause.json`), pas un réglage de la base : la
  tâche la lit même quand Rémy ne répond pas. Réglages › Diagnostic la pose
  (`PUT /api/maj-auto`), capacité `maj-auto-v1`. `REMY_MAJ_AUTO=off` coupe côté tour.
- L'installeur appelé par la tâche ne reçoit pas les variables de `remy.env`
  par l'environnement : il le relit lui-même, exactement comme à la main.

## 2026-11-12 — Prochaines heures, et « Ce que Rémy a compris »

Deux questions de Sam : « qu'est-ce que je fais là, ce soir, demain matin, et
pourquoi ceci avant cela ? » et « quels projets comptent, dans quel ordre ? ».
Livré par la tour et le site seulement (pas d'IA, pas de table, pas de tiers).

- **Motion dit plus sur chaque tâche.** `normTache` garde `projetId`,
  `deadlineType` (HARD/SOFT/NONE) et `startOn` (une date), **seulement s'ils
  sont donnés et lisibles** ; la journée et la semaine les transmettent.
  L'iPhone décode ces objets par clés connues (Codable synthétisé) : les
  champs en plus sont ignorés.
- **Le classement est une liste confirmée, pas un ordre de saisie.** Une
  priorité `classee` a été confirmée par Sam ; son rang est sa place parmi
  les confirmées (la n°1 passe devant). `classeA` date le dernier changement
  du classement. Chaque priorité peut se relier à un projet Motion
  **par identifiant** (`projetMotion`, et `projetNom` pour l'afficher quand
  Motion ne répond pas). Capacité `priorites-v2`.
- **Clé absente = inchangé** (comme `declencheursDe` des rappels) : l'app
  iPhone d'avant écrit sans `projetMotion`, sans `confirmee`, sans
  `ecartees` et ne réordonne pas ; son enregistrement ne défait rien (on se
  raccroche à l'`id` de chaque priorité). Une priorité qu'elle ajoute n'est
  pas classée. Versionnement et 409 inchangés.
- **Rémy propose, Sam confirme.** `GET /api/priorites/proposition` calcule
  sans IA une proposition (`lib/proposition-priorites.js`, pur) : par projet
  Motion, le temps planifié sur 14 jours, les échéances fermes, les tâches
  ouvertes ou en retard ; l'activité dans Rémy (dossiers rangés sous le
  projet, leurs idées, tâches rangées, tâches cochées) ; ce que Sam a écrit
  (relié, ou « qui ressemble » au nom d'un projet, dit comme tel). Chaque
  candidat porte ses indices en clair ; les poids restent sur la tour.
  Rien n'est gardé : c'est une hypothèse. Les « pas une priorité » sont
  gardés (`ecartees`) pour ne pas revenir. Les sources d'indices sont une
  liste (`SOURCES_INDICES`) : un lot suivant y ajoute le modèle local
  (mémoire, conversations, préparé de nuit) ou les fils T3 Code.
- **Ce que la proposition ne voit pas** : ce qui avance hors de Motion et de
  Rémy (code, papier, appels), l'importance d'une chose courte, un projet
  sans projet Motion. L'écran le dit sous la proposition. Les rappels ne sont
  rattachés à aucun projet : ils ne comptent pas (pas de devinette par mots).
- **« Prochaines heures » (H, ou Ctrl+K)** : la feuille large d'« À
  l'échelle », de maintenant à demain midi, en lecture seule. Elle lit
  `/api/semaine?jours=2` et `/api/priorites` (jamais `/api/dashboard`, qui
  peut relancer le conseil), au plus une fois par minute à l'ouverture.
  Calculs dans `public/app/analyse/heures.js` (pur, testé sous node) : les
  lignes dans l'ordre de Motion, une phrase de pourquoi faite des **seuls
  faits** (rendez-vous fixe, échéance ferme ou proche, priorité Motion,
  « pas avant » du jour, menacée, en retard, en attente, « sert ta priorité
  n°k »), et « Rien ne la distingue : Motion l'a mise là » sinon ; les
  minutes par projet et par tranche (au prorata d'une tâche étalée) ; ce qui
  ne rentre pas avant demain midi d'après Motion (pas placé, ou fini après
  l'échéance). La nuit vide est resserrée dans la frise.
- **Limites.** Motion ne dit pas pourquoi il place A avant B : on dit ce que
  ses données montrent, pas son calcul. « Morceau n/m » (les `chunks`) et
  `schedulingIssue` ne sont pas lus : jamais vus dans les données réelles.
  « Sert ta priorité n°k » n'existe que pour un classement confirmé et un
  projet relié par identifiant. Les projets s'arrêtent au niveau Motion (pas
  les sous-dossiers de Rémy). La touche H n'agit que fenêtre Rémy au premier
  plan (pas de raccourci global Windows dans ce lot).

## 2026-11-12 — Chercher dans Projets

Le champ de Projets (site) ne filtrait que les noms de la colonne ; l'iPhone n'en
avait pas. Les deux cherchent désormais aussi tâches Motion, idées des dossiers,
articles des listes et rappels (et leur note), **dans ce que l'écran a déjà lu** :
pas de nouvelle route, pas d'IA, rien ne part à la frappe. Même logique pure des
deux côtés (`RemyCore/RechercheProjets.swift`, `public/app/analyse/recherche-projets.js`,
mêmes cas de test) : début de mot, sans accents ni casse, tous les mots requis,
avec la normalisation de la recherche des réglages ; chaque résultat porte
l'écran qu'il ouvre et ses morceaux surlignés, la vue ne fait qu'afficher.

## 2026-11-11 — Des rappels qui préviennent avant, et sur place

Un rappel n'avait qu'un texte et une date. Il gagne une **note**, des
**alertes avant l'échéance** et un **lieu qui le déclenche** — capacité
`rappels-declencheurs-v1`, migration 10 (trois colonnes sur `rappels`).

- **Le contrat.** `note` (1000 caractères) ; `alertes` : au plus 6
  `{ type, minutes }` — `veille` et `matin` portent la minute du jour (1200 =
  20:00), `avant` un nombre de minutes (jusqu'à deux semaines) ; `lieu` :
  `{ id?, nom, lat, lon, rayon, sens }`, `sens` valant `arrivee` ou `depart`.
- **Clé absente = inchangé, clé présente = remplacé** (`null`, `""`, `[]` :
  retiré). Une app d'avant et le site n'envoient pas ces clés : ils ne peuvent
  rien effacer en cochant « fait » ou en reportant. L'iPhone à jour les envoie
  toujours (encodage explicite de `Rappel`), donc ce qu'il retire l'est.
- **Les alertes sont relatives** à la date : reporter le rappel les déplace
  avec lui, rien à recalculer ni à stocker. Une alerte qui ne tombe pas avant
  l'heure du rappel (« le matin à 8 h » pour un rappel de 7 h) ne sonne pas, et
  la fiche le dit avant d'enregistrer.
- **Qui sonne.** L'iPhone, en notifications locales : `rappel-<id>` à l'heure
  dite, `rappel-<id>~a<rang>` pour une alerte, `rappel-<id>~lieu` pour le lieu
  (`UNLocationNotificationTrigger`, répété à chaque passage jusqu'à « Fait »).
  iOS surveille 20 lieux et garde 64 notifications : les lieux d'abord, puis
  les sonneries les plus proches. Une alerte n'offre que « Fait » : « Dans
  1 h » y déplacerait le rendez-vous lui-même. L'app Windows dit aussi les
  alertes (clé `alerte:<id>@<quand>~<rang>`), dans les 2 h et tant que le
  rappel est à venir.
- **Le lieu ne quitte pas la tour** : iOS compare la position sur l'appareil ;
  la permission « pendant l'utilisation » suffit, et elle est demandée à
  l'enregistrement d'un rappel de lieu, jamais au lancement.
- **« Quand j'envoie un message à quelqu'un »** n'existe pas pour une app
  tierce : iOS ne dit à personne qu'un message part. Pas simulé.
- **Le réveil.** Le bilan du soir ajoute une ligne quand le premier
  rendez-vous du lendemain commence avant midi (`premierRendezVous`,
  `lib/rituel.js`) — sans IA, sur l'agenda déjà lu.
- Un rappel sans date mais avec un lieu est **rangé** : il sort de « Sans
  date », des rappels à traiter et d'« À trancher », sous « Dans un lieu ».

## 2026-10-30 — La clé des conversations voyage dans la sauvegarde

`conversations.cle` vit hors du coffre (`%USERPROFILE%\.remy`) : elle ne
partait dans aucune sauvegarde, et une tour perdue rendait illisible la base
des conversations restaurée. Il fallait en garder une seconde copie à la main.

- `sauvegarderRemy` ajoute `cles/conversations.cle` à l'archive (la clé dont
  Rémy se sert : `REMY_CONVERSATIONS_CLE`, sinon le fichier ; jamais créée pour
  l'occasion). L'archive est chiffrée par `REMY_SAUVEGARDE_CLE`, qui n'y est
  jamais : quiconque lit l'archive lit déjà tout le coffre, la clé n'ouvre rien
  de plus. Une seule clé reste à garder hors de la tour.
- `lireArchive` n'admet sous `cles/` que ce chemin exact.
- Restauration en place (`scripts/restaurer.mjs`) : la clé va avec la base
  qu'elle sait lire ; une autre clé déjà sur la tour est mise de côté
  (`.avant-restauration-<horodatage>`), comme la base, jamais effacée.

## 2026-10-29 (après-midi) — Un moteur qui refuse le format imposé

Le moteur qui sert DeepSeek-V4.1-Flash sur les Sparks répond **400**
« structured output (response_format and the guided_* fields) is not supported
by this engine yet » dès qu'on lui demande un format JSON. Tout ce qui passait
un `schema` à `glmProvider.complete` tombait : le conseil du moment (l'iPhone
affichait le JSON brut de l'erreur), l'analyse des captures, les rappels
déduits, les sujets de la nuit, le résumé des conversations externes.

- `formatRefuse(status, detail)` (`lib/glm.js`) reconnaît ce refus ; `complete`
  repart **une fois** sans `response_format`, le schéma dit en clair à la fin de
  la consigne système. Les appelants lisaient déjà le JSON avec tolérance (bloc
  `json`, texte autour) : rien à changer chez eux.
- Le refus est retenu **par modèle**, 6 h : les appels suivants ne repaient pas
  l'aller-retour en 400 ; au-delà, un moteur mis à jour retrouve le format imposé.
- Même chose pour les cerveaux déclarés à côté (`lib/cerveau.js`, Hermès, Qwen),
  dont `analyser` reprend en plus l'objet au milieu d'un texte.
- Les autres erreurs du modèle se lisent en clair (`detailLisible` : le
  `error.message` d'un corps OpenAI), jamais un JSON brut sous les yeux de Sam.

## 2026-10-30 (soir) — Revue finale, tour 2 : les constats confirmés

- **Taille 0xFFFFFFFF sans champ ZIP64** : c'est une taille INCONNUE, pas
  « pas jugée ». `entrees()` la rend `Infinity`, `invraisemblable()` l'écarte
  sur l'annuaire, et `verifie()` n'est plus jamais sans borne (TAILLE_MAX au
  pire). Les lectures faites AVANT le geste de Sam (reconnaître un export,
  lire son compte) s'arrêtent à 64 Mo et 1 Mo décompressés (`PLAFOND`) : un
  .zip quelconque de Téléchargements n'occupe jamais la tour des minutes.
- **Un export trouvé, sur l'iPhone** : la tour ne tait plus le rappel
  (`rappel.aMontrer`) quand une proposition attend — un iPhone plus ancien
  n'a pas la carte de l'export trouvé, et sans le rappel il ne lui restait
  rien. Le site et l'iPhone à jour cachent eux-mêmes le rappel. Sans
  conversation ChatGPT, l'`aide` de la source (affichée telle quelle par
  tous les iPhone) dit qu'un export attend ton accord, et où le donner.
  L'iPhone à jour a la carte (`telechargements-accord-v1`, Nouveautés série 7).
- **« Pas celui-là » après « Importer »** : la tour répond 409 `deja-importe`
  (et dit comment effacer) au lieu de « Pas importé » ; le site occupe les
  deux boutons de la carte, l'iPhone passe par `geste` (un à la fois).
- **Coche défaite dans l'Historique** : la cochée locale (`remy-cochees`)
  porte le `ledgerId` de son écriture ; l'Historique l'oublie
  (`oublierCocheeAnnulee`) et Aujourd'hui la remontre ouverte. Un 409 « déjà
  annulé » sur l'« Annuler » d'une cochée vaut « fait ». Pas de garde « la
  tâche est ouverte dans un tableau lu après la coche » : Motion montre
  encore ouverte une tâche cochée pendant quelques secondes (c'est la raison
  d'être des cochées), elle ferait réapparaître des coches justes.
- **App Windows et dépôt de fichier** : `disable_drag_drop_handler()` sur les
  deux fenêtres ; le site garde son dépôt HTML5. Non vérifié sur Windows ici.
- **Provenance d'un partage** : `depuis` (iphone, ordinateur) dans le corps
  de POST /api/capture/image ; inconnu, rien n'est deviné (« Image partagée
  par Sam »). Un texte « partage » de /api/capture vient de la feuille de
  partage de l'iPhone. La lecture du texte de l'image sur l'ordinateur (OCR
  Windows, WinRT) reste à faire : l'aperçu le dit en attendant.

## 2026-10-30 — Téléchargements : rien n'entre dans la mémoire sans un geste

- **Le constat** (revue finale) : un site peut ranger un .zip dans
  Téléchargements sans rien demander ; s'il imitait un export ChatGPT, il
  était importé au passage suivant, cherchable, relu par le chat et la nuit,
  et « Tout effacer » le réimportait.
- **La décision** : la détection reste automatique, l'import devient un
  geste. Un export trouvé est proposé (carte « Un export ChatGPT trouvé
  dans Téléchargements : « nom.zip » (12 Mo, du 30/10). L'importer ? »,
  `POST /api/conversations-externes/chatgpt/telechargements`). Pour garder le
  « sans y penser » : au premier import fait d'un geste (la carte, l'envoi
  depuis l'app, le dossier Imports), la tour garde un HMAC de l'identifiant
  du compte lu dans `user.json` (`cleChemin`, meta `chatgpt_comptes`) ; un
  export suivant du même compte s'importe seul. Sans `user.json` ou d'un
  autre compte : la carte. Effacer ChatGPT ou tout oublie ces comptes.
- **Bombes de décompression** : écartées sur l'annuaire (plus de 8 Go, ou un
  rapport décompressé/compressé au-delà de 100 : un vrai export tourne
  autour de 5 à 20), et une entrée plus longue que ce qu'annonce l'annuaire
  est coupée au dépassement. « Effacer » et « Tout effacer » n'attendent
  plus un import : un compteur d'abandons, vérifié à chaque morceau.
- **Erreurs** : seul le code d'une erreur de CONTENU est gardé (un message
  de Node cite le chemin, nom d'utilisateur Windows compris) ; une erreur
  d'accès (`EBUSY`, `EPERM`…) n'est pas gardée, le fichier est relu au
  passage suivant. Les .zip sont lus du plus ancien au plus récent, et une
  conversation n'est réécrite que par une version plus récente.
- **Pas fait ici** : la carte côté iPhone (`ConversationsExternes.swift`) —
  l'iPhone voit l'état, la proposition attend un geste sur le site.

## 2026-10-30 — Conversations externes : contre-relecture du lot (curseurs, Téléchargements, carte)

- **Curseurs Claude Code d'avant la mise à jour** : ils ne portent pas les
  compteurs (`passages`, `dialogue`) ; lue à la suite, une session gardée
  repartait de zéro, et un ajout sans texte (un `/rename`, des appels
  d'outils) la classait « vide » et l'effaçait — son début perdu. Plutôt que
  de tout relire à la mise à jour (rechiffrer et réindexer chaque session),
  une session **déjà gardée et lue à la suite de son curseur** (`aLaSuite`)
  n'est jamais jugée vide ni illisible : seule une lecture depuis le début en
  décide. Gardée, elle a eu au moins un passage ; ajouter ne peut pas l'ôter.
- **Un .zip abîmé dans Téléchargements** : relancé en erreur à chaque passage,
  il masquait 90 jours un bon export plus récent. Il n'est l'erreur de la
  source que s'il est **plus récent que le dernier export importé** (imports
  d'avant le passage, ou date du fichier d'un export de Téléchargements
  importé ou déjà vu) ; sinon il est seulement signalé. Il est nommé à
  l'écran, mais son nom est rangé **chiffré** dans le bilan (la règle « aucun
  nom de fichier en clair » de Téléchargements tient) et n'est mis en clair
  que par `etat()`.
- **La carte « Exporter ChatGPT »** dit où cliquer le lien (sur la tour : Rémy
  ne voit que ses Téléchargements) et importe le .zip reçu ailleurs ; sur le
  site, elle suit le filtre et la recherche comme l'iPhone, redessinée
  seulement quand elle apparaît ou disparaît (un import en cours garde sa
  progression pendant la frappe).
- **L'index des Réglages du site** : une entrée peut porter sa capacité
  (4ᵉ élément) ; `indexVisible` la cache sur une tour qui ne l'a pas.

## 2026-10-30 — Site : une coche en route, et ce que la file a envoyé

- **La file d'envoi note ce qui est parti** (`public/app/file-envoi.js`,
  clé locale `remy-file-envoyes`, deux jours, 50 au plus) avec le `ledgerId`
  rendu par la tour, avant de retirer l'envoi de la file. Le suivi des coches
  (`gerer.js`, `suivreFileCochees`) en déduit le sort d'une coche sortie de
  la file : partie (« Envoyé », ou rouverte si Sam l'avait annulée en
  route), ou retirée à la main (absente de la file ET du registre). Avant, il
  relançait une vidange pour lire son bilan : une coche partie pendant
  qu'Aujourd'hui n'était pas monté (fenêtre rechargée sur Rémy) passait pour
  retirée, et « sera rouverte » n'était pas tenu.
- **Le suivi part au démarrage** (`main.js`, avant la première vidange), plus
  au montage d'Aujourd'hui seulement.
- **Un envoi en vol est marqué** (`enEnvoi`) : « Annuler » ne peut plus le
  retenir, il le marque à défaire ; la ligne tourne comme sur l'iPhone. La
  vidange relit la file à chaque envoi : une commande retirée pendant qu'une
  autre est en vol ne part plus.
- `h()` (`ui.js`) pose les propriétés « --… » par `setProperty` :
  `Object.assign(el.style, …)` les ignorait, la couleur de projet des blocs
  n'était jamais appliquée.

## 2026-10-30 (intégration) — Parité du site avec l'iPhone : sept lots, une branche

Le détail écran par écran, et ce qui reste volontairement absent sur
ordinateur : `docs/bureau.md` 1.10.

- **Sept lots aux fichiers disjoints, liés par des contrats** (A à H, cités
  par leur lettre dans le code et décrits en 1.10) plutôt que par des
  fichiers partagés : chaque lot a avancé seul, et les fusions n'ont eu que
  trois conflits (deux entrées de ce journal, deux en-têtes de
  `file-envoi.js`, l'index de Réglages). Les fichiers communs (`ui.js`,
  `atelier.css`, `sw.js`) ne recevaient que des ajouts, chacun à son ancre.
- **Un module d'un autre lot se charge par `import()` d'un chemin en
  variable** (`MODULES_ACCUEIL`, `MODULES` du chat), jamais par un import
  littéral : un module absent (lot pas encore fusionné, tour pas à jour)
  laisse sa zone vide et le dit, sans casser la vue, et
  `test/site-statique` (qui résout les imports littéraux) reste vrai.
- **Une icône par nom** : dix noms étaient définis plusieurs fois dans
  `ui.js` (la dernière définition l'emportait partout : le bouton de la
  boîte montrait le plateau de Réglages). Le plateau de l'iPhone est
  devenu quatre noms (`plateau`, `plateauPlein`, `plateauEnvoi`,
  `plateauRanger`), un par symbole de l'iPhone.
- **`menu.js` (le clic droit) copié à l'identique** dans les trois lots qui
  en avaient besoin, vérifié par son empreinte avant chaque fusion : une
  seule version, listée une fois dans `sw.js`.
- **La file d'envoi a deux notions de « en vol »** : `enVol()` (l'envoi qui
  part, pour « Part en ce moment… » de Réglages) et `enEnvoi(id)` (la coche
  qui tourne d'Aujourd'hui). Le `Set` interne qui portait le même nom que
  l'export est devenu `idsEnVol`.
- **Nouveautés du site** : un catalogue à lui, de la forme de
  `Nouveautes.swift`, avec les seules entrées utiles sur un ordinateur.
  « ChatGPT, sans y penser » y est en série 5, dernière, pour que la
  première feuille garde le bilan à 22 h 45 ; au premier lancement, seule
  la dernière série est nouvelle.
- **Fusions** : `--no-ff`, `npm test` complet après chacune ; `--cleanup=strip`
  pour qu'un bloc « # Conflicts » ne reste pas dans le message.

## 2026-10-30 (parité) — Boîte, briefing, À trancher : le rituel sans IA

- **Le rituel se calcule sur le site** (`public/app/analyse/rituel.js`, port
  de `Rituel.swift`, `ATrancher.swift`, `Nuit.estRecente`) : quel briefing
  est celui du jour, sa fraîcheur, les sujets ouverts d'abord, la semaine.
  `/api/rituel` est lu au plus une fois par minute, sauf Rafraîchir ; jamais
  `/api/dashboard` (Aujourd'hui le passe).
- **`nuitRecente(null)` vaut `false`**, comme `Nuit.estRecente` dans les tests
  Swift : une nuit sans date n'est pas « récente ». La phrase d'un sujet
  dit « cette nuit » ou la date (« le 27 oct. »), jamais une heure de nuit
  pour une nuit ancienne.
- **Réglages des notifications de l'app Windows** : seuls les choix sont
  écrits (`v: 2`), un défaut qui change suit donc. Un ancien objet sans `v`
  avec 21:30 est lu comme l'ancien défaut (le bilan passe à 22:45) ; toute
  autre heure reste. L'ancien stockage ne distingue pas un 21:30 choisi.
- **Propositions de Rémy notifiées** (`GET /api/propositions/attente`, au plus
  chaque minute, seulement si la tour sait `propositions-attente-v1`) : une
  notification par proposition jamais dite, la plus ancienne d'abord,
  regroupées au-delà de 3 comme les rappels, marquée « dite » seulement une
  fois prise par Windows. Le clic ouvre la conversation (une règle) ou le
  sujet de nuit, jamais l'action : rien ne part sans un geste.
- **Sans confirmation, avec Annuler** (comme l'iPhone) : « Abandonner » un
  retard, « Laisser tomber » un sujet, supprimer un fil (qui ne part
  qu'après 6 s). Un geste optimiste revient en arrière sur tout échec (500,
  réseau coupé, non JSON, 401).
- **Retards au retour** : seulement après une lecture réussie, jamais
  par-dessus une feuille ouverte ; la visite n'est pas notée si la tour ne
  répond pas (sinon un retour hors ligne ferait perdre la proposition).
- **« Ton briefing chaque matin ? »** : seulement dans l'app Windows, jamais à
  la première visite (la feuille d'accueil passe d'abord), et plus jamais
  après « Non merci ». Si Windows refuse la notification d'essai, le réglage
  est remis et le message dit où autoriser.
- **Une carte ancienne d'À trancher** (plus de 7 jours, 409 de péremption) :
  la boîte « Proposition ancienne » de la conversation (« Appliquer quand
  même » renvoie avec `confirmer`) ; tout autre 409 dit sa raison avec
  « Voir », jamais un « Réessayer » qui renverrait le même refus.

## 2026-10-30 (parité) — Aujourd'hui : le conseil calculé ici, les cochées, les 7 jours

- **Le conseil du moment se calcule sur le site** (`analyse/conseil.js`, port
  de `Conseil.pour`) ; celui du modèle local n'est montré que s'il est à
  jour ou a moins de 20 min, et la ligne source le dit. « Un autre
  conseil » : POST puis lectures toutes les 1,5 s, 30 au plus ; un 202 ne
  remplace jamais l'ancien conseil, chaque échec a sa phrase.
- **Une coche attend 2 s avant d'écrire** (la fenêtre d'Annuler, comme
  l'iPhone). Compromis assumé : fermer la page pendant ces 2 s perd la coche.
  Ensuite, une **cochée locale** (`remy-cochees`, avec le `ledgerId` de son
  écriture) la garde barrée : Motion montre encore ouverte une tâche cochée
  pendant quelques secondes, et la journée relue la ferait réapparaître.
- **Coche sans tour** : elle part dans la file d'envoi (genre « terminer ») ;
  rejouée par son `idCommande`, elle retrouve son `ledgerId` pour Annuler.
  Le bandeau dit la vraie raison (Motion limite, base indisponible, tour qui
  répond mal) ; « Pas de réseau » seulement quand la tour ne répond pas.
- **Relecture ~35 s après un geste** (comme `relireBientot` de l'iPhone) : la
  tour relit Motion en tâche de fond, une seule lecture à 600 ms laissait
  une tâche « de retour » invisible jusqu'aux 5 min.
- **« Et maintenant ? »** suit la coche qui l'a ouverte (annulée, la carte
  part) ; son délai de 15 s s'arrête tant qu'elle a le focus ou la souris.
- **« À l'échelle »** : blocs d'au moins 44 px cliquables (une tâche de 5 min
  reste cliquable), `/api/semaine` lu au plus une fois par minute ; un jour
  hors des 7 jours lus n'est pas dit « rien de prévu ».
- **Prolonger en deux gestes** (durée, puis la boîte d'impact avec le conflit
  éventuel) : un « +15 » ne décale plus la journée sans qu'on voie ce qu'il
  pousse.

## 2026-10-30 (parité) — Rémy, la conversation : rien ne se perd

- **Brouillons par fil** ; « nouvelle » et « nouvelle-privee » sont deux clés.
  Le brouillon d'une privée quittée pour un fil ordinaire reste **en
  mémoire seulement**, jamais dans `localStorage`. La file « Envoyer après »
  d'un fil quitté rejoint son brouillon, et un bandeau le dit au retour.
- **Contrat C** : une demande préparée (`remy-envoi`) n'est valable que
  2 min : ouverte plus tard, elle ne part pas seule. Une question préparée
  (`remy-question`) va dans le champ, jamais envoyée ; elle ne remplace un
  brouillon qu'après « Le remplacer ».
- **Reprise d'une réponse en cours** : relecture toutes les 4 s, 37 fois au
  plus (≈ 2 min 30), arrêtée au changement de fil ; 5 échecs réseau de suite
  le disent.
- **Un seul menu du clic droit** (`menu.js`) : clic droit, `Maj+F10` et
  touche Menu, sur une bulle, un tableau ou une ligne de la liste ; c'est
  l'appui long de l'iPhone. « Copier » sur une réponse donne le texte en
  clair et réduit un lien à son texte (l'iPhone garde « texte (url) ») :
  écart choisi, à revoir à l'usage.
- **Compactage** : relu 5 s après une réponse seulement si le panneau est
  visible (pas de lecture pour rien).
- **Erreur à code** : « Copier le diagnostic » lit `GET /api/incidents` ; tour
  muette, il copie quand même le message et son code.

## 2026-10-30 (parité) — Noter, dictée, appel

- **Ranger le récapitulatif par lots de 6 écritures**, comme
  `Rangement.swift` ; en échec partiel, seul ce qui a raté reste coché et le
  texte reste. Le bilan et l'attente de Motion sont dans le pied fixe du
  récapitulatif (un bandeau les cachait à 1440 px).
- **Dictée** : un vocal qui ne part pas reste en attente **en mémoire
  seulement** (Renvoyer ou Jeter), jamais écrit sur disque ; délai de
  transcription selon la longueur ; 15 min au plus.
- **Appel** : seulement les voix locales du système (`speechSynthesis`),
  aucun service de voix ajouté ; la conversation n'est créée qu'à la
  première phrase ; Espace « J'ai fini de parler », Échap raccroche.
- **Image collée ou déposée** : `POST /api/capture/image` (la route de la
  feuille de partage), PNG ou JPEG léger tel quel, sinon redessinée en JPEG
  sous les 3 Mo de la tour. Pas de lecture du texte dans le navigateur ;
  sans mot, l'image est seulement rangée (aucun appel IA). `depuis`
  (`ordinateur`) dit l'appareil réel au modèle.
- **Indices d'étiquette** (`analyse/etiquettes.js`) : la table de
  `EtiquetteDevinee` (Rangement.swift) telle quelle, sans ses variantes
  accentuées (la comparaison plie les accents et « œ ») : un même texte
  reçoit la même étiquette sur l'iPhone et sur le site.

## 2026-10-30 (parité) — Projets : rappels, tri, dossiers annulables

- **Noms d'étiquettes** : la ligne de rappel les retrouve seule (cache relu
  au plus une fois par minute) ; une étiquette inconnue n'est pas affichée,
  jamais son identifiant.
- **Supprimer un dossier s'annule** : avant le DELETE, le site copie le
  dossier, tous ses descendants (jusqu'au point fixe), leurs notes et leurs
  tâches rangées. La tour retire aussi les rattachements et n'a pas de
  route pour défaire : cette copie est ce qui permet à Annuler de tout
  remettre (PUT des dossiers, POST des notes, PUT des rattachements), puis
  de relire.
- **Tri des rappels** : l'analyse (`POST /api/rappels/analyser`, modèle local)
  part à l'ouverture de la feuille, comme sur l'iPhone, et ne s'applique
  qu'aux lignes que Sam n'a pas touchées. Les tâches partent par lots de 6
  (`/api/motion/apply`, `idCommande`), puis les rappels convertis sont
  retirés.
- **Filtre des rappels** gardé sur ce poste (`filtreRappels`), appliqué avant
  le groupement ; les compteurs du maître restent les totaux.

## 2026-10-30 (parité) — Réglages : une recherche qui va droit à la ligne

- **Index par ligne** (`analyse/recherche-reglages.js`, port de
  `RechercheReglages.swift`, testé avec ses cas) : une entrée par ligne
  avec sa capacité, au lieu de l'ancien index plat par section ; `Ctrl+K`
  classe son groupe Réglages de la même façon.
- **« Ce que tu utilises vraiment »** (`usage.js`) : des compteurs par jour,
  gardés 60 jours sur ce poste, sans aucun contenu (méthode, chemin, type
  d'action).
- **Signe de vie** (`POST /api/activite/ping`) : tout de suite puis chaque
  minute, page visible et session ouverte seulement ; jamais dans la
  fenêtre Noter ; silencieux en cas d'échec.
- **Mémoire** : relue juste avant d'écrire ; si Rémy l'a changée entre-temps,
  le conflit est dit (« Garder ma version » ou « Voir la sienne »). **Ce qui
  compte** : un 409 recharge la liste. Dans les deux, quitter avec des
  changements demande confirmation.
- **Nouveautés au lancement** : une fois, jamais par-dessus une feuille ni
  pendant une saisie.

## 2026-10-29 (parité) — Conversations externes : pourquoi 0, et ChatGPT sans y penser

- **Pas de `CLAUDE_CODE_ENTRYPOINT` posé par Rémy** : le CLI la respecte, mais
  l'envoie dans l'en-tête de facturation de chaque appel ; une valeur
  inconnue pourrait faire compter les appels autrement. Les appels de Rémy
  se reconnaissent à leur dossier (`remy-claude-*/vide`), et
  `--no-session-persistence` n'en laisse pas de trace.
- **Une règle d'exclusion versionnée** (`REGLE = 2`) : la changer fait relire
  une fois, depuis le début, ce qui avait été écarté ou lu sans rien donner.
  Les curseurs posés par l'ancienne règle gardaient ces sessions
  « inchangées » pour toujours.
- **T3** : « la base V2 l'emporte » jugé par dossier (une base de dev vide ne
  cache plus l'ancienne) ; balayage borné (4 niveaux, 2000 dossiers, sans
  worktrees ni caches). Les distributions WSL ne sont pas balayées : lister
  `\\wsl.localhost` depuis la tâche planifiée peut démarrer la machine
  virtuelle ; `REMY_T3_DIRS` le permet à la main.
- **Téléchargements** : seulement les .zip du premier niveau, de moins de
  90 jours ; l'annuaire central est lu avant tout. Jamais rien de déplacé
  ni effacé ; les .zip déjà vus sont reconnus par des empreintes HMAC,
  aucun nom gardé en clair. (L'import après un geste : entrée du 30/10.)
- **La carte « Exporter ChatGPT »** n'existe que sur le site et le nouvel
  iPhone : la tour ne sert aucune carte qu'un iPhone déjà installé sache
  rendre avec un bouton qui ouvre un lien. Celui-ci voit l'`aide` de la
  source, affichée telle quelle.

## 2026-10-29 (intégration) — #26 dans la branche de la nuit : trois rencontres

- **Le planificateur demande chaque job à part** (`lib/planif.js`,
  `demander`). Les conversations d'ailleurs sont allumées par défaut : chaque
  passage demande `connaissances-sync`. Un type non enregistré (un test qui
  n'en enregistre qu'une partie) levait « Type de job inconnu » et le `catch`
  commun sautait tout le reste du passage — la mise à jour des commerces (#22)
  ne partait plus. Désormais un type absent n'est pas demandé, les autres
  suivent ; l'ancien `catch` reste pour ce qui n'est pas une demande.
- **Les messages « matière privée » nomment le modèle** (#22) : les tests de
  #26 vérifient la nature de l'erreur (`code: "prive"`) et sa promesse
  (« Rien n'est parti chez Claude »), plus sa formulation exacte.
- **Réglages (iPhone)** : la ligne « Sources des conversations » de #26 entre
  dans l'index de la recherche de #24 (un écran `EcranReglages`, quatre lignes
  repérées dedans). Nouveautés : la série 5 réunit les trois entrées des deux
  branches (5 pages, une feuille) ; le parcours des conversations devient P26.
- **Site** : la vue Conversations (#25) est branchée sur les routes de #26.
  Les chemins et les phrases vivent dans un module pur
  (`public/app/analyse/conversations.js`) testé contre les vraies routes ;
  l'identifiant d'une conversation est encodé deux fois dans l'adresse
  (`main.js` décode tout le fragment avant de le couper aux « / »). La
  section Réglages › Sources des conversations et Ctrl+K se cachent sur une
  tour sans la capacité (`indexVisible`).

## 2026-10-29 — Sparks et nuit : « reflexion-nuit abandonné · Sparks 0/2 », la vraie cause

Constat sur la tour après la mise à jour : `/api/health` disait « reflexion-nuit
abandonné : Le modèle local (GLM, sur la tour) ne répond pas… · Sparks 0/2 »,
alors que l'installeur venait d'écrire « GLM : ✅ joignable (DeepSeek-…) » et
que le chat répondait. Rejoué contre de faux serveurs compatibles OpenAI
(`test/sparks-nuit.test.mjs`), avant et après.

- **L'alerte venait d'une version d'avant.** Son texte (« GLM, sur la tour »)
  n'existe plus depuis le 23/10. L'ancienne version envoyait toujours
  `REMY_GLM_MODEL` (GLM-5.3) : les Sparks passées à DeepSeek répondaient 404
  `model_not_found`, et `fournisseurDeFond` traduisait TOUTE erreur du modèle
  par « ne répond pas ». Puis `etatJobs` montrait chaque abandon pour
  toujours. Désormais : une alerte est datée (« abandonné le 29/10 à 05:10 »),
  disparaît quand une tâche du même type réussit ensuite, et au bout de 48 h
  (`REMY_ALERTE_JOBS_H`).
- **« Sparks 0/2 » ne comptait pas les Sparks** mais les inférences en cours de
  la garde de charge (`taps + fond` sur `REMY_SPARKS_MAX`) : 0 la nuit, lu
  « aucune Spark ne répond ». Renommé « inférences en cours : 0 (fond : 2 à la
  fois au plus) ». La nouvelle ligne `sparks` (`lib/sparks.js`) sonde chaque
  serveur déclaré dans `REMY_SPARKS` (`/models`, 3 s, au plus toutes les 30 s,
  seulement quand on demande l'état) : « Sparks 1/2 répond — spark-1 (Rémy) :
  DeepSeek-… · spark-2 : ❌ injoignable ». En tensor parallèle, seule la
  Spark de tête a un serveur HTTP : l'autre se déclare par un port qu'elle
  ouvre (`spark-2=tcp://<ip>:22`), « allumée (tensor parallèle, sans serveur
  de modèle) » — sinon fausse alerte « Sparks 1/2 ». Sans `REMY_SPARKS`, une seule
  adresse est connue : la ligne ne prétend pas compter (deux Sparks en tensor
  parallèle derrière une adresse, ou une seule ? la tour ne peut pas le
  savoir). Les adresses n'en sortent jamais (des noms) ; le jeton du relais ne
  part que vers `REMY_GLM_URL`. Même chose dans `/api/modeles` (`sparks`) et
  dans `GET /api/incidents/:code` (« Copier le diagnostic » : ce que chaque
  Spark sert au moment de la copie).
- **Mêmes symptômes, d'autres causes, corrigées aussi :**
  - modèle changé ou renommé entre deux lectures de `/models` (cache d'une
    minute) : un 404 (ou 400 qui le dit) relit la liste et repart une fois
    avec le modèle servi ; s'il n'y en a pas d'autre, « Les Sparks ne servent
    pas le modèle demandé (« X », réponse 404) » ; une adresse fausse (404 sur
    `/models` aussi) reste une erreur de réponse ;
  - premier jeton lent : les en-têtes au-delà de 8 s, le silence au-delà de
    60 s ne coupent plus si `/models` répond (le serveur lit un long contexte
    ou fait la queue) ; en-têtes : jusqu'à 2 min (`REMY_GLM_ENTETES_MAX_MS`),
    puis « occupé » ; silence après le premier mot : trois fois, puis « délai »
    (« n'écrit plus rien depuis 3 min »). Éteint pour de bon : coupé aussitôt ;
  - réflexion longue : une tâche sans flux en job a 4 min 50
    (`REMY_FOND_DELAI_MS`, plafonné ; 3 min pour un tap), et un délai dépassé
    avec `/models` vivant est « délai », plus « injoignable » : le modèle n'est
    pas noté en panne pour la minute suivante (le routeur à 10 s le faisait).
    Pas plus de 5 min SANS FLUX : le fetch de Node (undici) abandonne de
    lui-même une réponse sans en-têtes à 300 s (`headersTimeout`), en
    « fetch failed » (cause `UND_ERR_HEADERS_TIMEOUT`). Rejoué contre un faux
    serveur (réponse à 310 s) avec un plafond à 15 min : « ne répond pas
    (fetch failed) », essai NON compté, repris toutes les 20 min jusqu'à 8 h
    (5 min de calcul jetées à chaque fois) et modèle noté en panne une minute
    pour le chat. Les délais d'undici sont maintenant des « délai » ; au-delà
    de 5 min, il faudra streamer ;
  - 429 (Sparks saturées) : « occupé », plus « ne répond pas ».
- **La nuit réessaie.** Une erreur `indisponible` (modèle éteint ou saturé)
  ne compte pas d'échec pour un type qui déclare `repriseJusqua` : nouvel
  essai toutes les 20 min (`REMY_REPRISE_LOCAL_MIN`), un dernier à l'heure
  limite, puis la règle commune (10, 20, 40 min, abandon). La réflexion de la
  nuit : jusqu'à 8 h, heure de Paris, le jour de la réflexion
  (`REMY_REFLEXION_LIMITE`, au moins 2 h après son heure). Un essai sur des
  Sparks éteintes = une sonde `/models`, aucune inférence. Un « délai », lui,
  compte : on ne relance pas 5 min de calcul toutes les 20 min.
- **Les messages nomment le modèle servi** (`nomModeleLocal()` : vu sur
  `/models`, jamais l'ancien réglage ni le défaut ; « le modèle local » tant
  qu'on ne sait pas) et disent quoi faire selon la cause (`ErreurLocal`,
  `code` « secours_coupe » ou « prive », `nature`). `SECOURS_COUPE` et
  `PRIVE_DE_FOND` restent exportés pour qui les compare ; `estSecoursCoupe` /
  `estPriveDeFond` reconnaissent les deux. Le verdict de `verifierGlm` ne dit
  plus « Rémy passe par Claude » (faux quand le secours est coupé).
- **Commerces : mise à jour mensuelle** (`lib/commerces-maj.js`, job
  `commerces-maj`, circuit « socle », sans IA). Il n'y en avait pas : l'import
  ne se faisait qu'à la main. Demandée la nuit (1 h–3 h, `REMY_COMMERCES_HEURE`)
  quand le dernier import a 30 jours (`REMY_COMMERCES_JOURS`) ou que son format
  est dépassé, seulement si une base existe (le premier import reste un
  geste) ; `REMY_COMMERCES_AUTO=off` ou `REMY_LIEUX=off` la coupent. Le même
  importeur, dans un processus à part (75 min au plus) : la mémoire du serveur
  n'est pas touchée, un import interrompu garde l'ancienne base. Échec : 3
  essais dans la nuit (30 min, 1 h), puis la nuit suivante (clé du jour).
  Jamais au-delà de la fenêtre (3 h) : la file des jobs est séquentielle, et
  un Overpass qui traîne (75 min par essai) retardait la sauvegarde de 3 h et
  la réflexion de 4 h (rejoué : réflexion due à 0,3 s, lancée à 3,1 s, à la
  fin de l'import). Chaque essai est borné par la fin de la fenêtre (`avant`
  dans l'entrée du job) ; un essai qui tombe après ne lance rien.
  Affichée : ligne `commerces` de `/api/health` (date, prochaine, dernier
  échec daté) et `commerces.maj` dans la vue des lieux.
- **Capacités** : `sparks-v1` (`sparks` dans `/api/modeles` et dans un
  incident) et `commerces-maj-v1` (`commerces.maj` dans `/api/lieux`), pour
  que l'app ne les cherche que sur une tour qui les sert.
- **Écartés à la contre-relecture (et pourquoi).** (1) Chaque reprise de la
  réflexion relit le contexte, Motion compris, avant de sonder le modèle :
  au plus 3 requêtes Motion toutes les 20 min (quota : 12 par minute ;
  instantané en cache une minute), aucune IA — sonder d'abord dupliquerait
  la décision privé / secours de `fournisseurDeFond`. (2) Après 8 h, les 4
  essais comptés courent jusque vers 9 h 10 : sur Sparks éteintes, une sonde
  `/models` chacun ; revenues, le briefing sort quand même le matin, et la
  garde de charge laisse passer le chat d'abord (comme sur main, de 4 h à
  5 h 10).

## 2026-10-29 — Recherche rapide : la tour cherche, le modèle répond en un appel

- **Le problème.** Une question sur l'ACRE prenait plus d'une minute. Ce n'est
  pas le web : moteur et pages, c'est 1 à 3 s (mesuré ci-dessous). C'est le
  nombre d'appels au modèle local, chacun avec sa réflexion : le modèle
  principal écrit la question (réflexion « high »), la salle blanche choisit
  une page, la lit, en choisit une autre, rédige sa synthèse, puis le modèle
  principal répond — 4 à 5 appels en série, ~2 000 jetons écrits (estimés),
  plus la lecture de ~7 000 jetons de pages. Le débit du modèle n'est mesuré
  nulle part dans le dépôt (la jauge et ses tests n'ont que des exemples
  d'affichage) : l'estimation ci-dessous le suppose, et le banc de la tour
  (vrai modèle) le mesure.
- **Les stratégies** (`lib/recherche-rapide.js`, `REMY_RECHERCHE_MODE`) :
  `salle` (le 25/10, inchangé) ; `direct` — pour une question classée « web »
  (`indiceWeb`, sans routeur), la TOUR cherche avec la question de Sam, classe
  les résultats (sites officiels, puis le site de la ville de la question, puis
  l'ordre du moteur ; une page par site d'abord), lit 3 pages EN PARALLÈLE,
  en extrait les passages utiles sans IA (mots de la question pondérés par
  leur rareté sur la page, chiffres — montants, pourcentages, heures, dates,
  durées —, lignes de tableau chiffrées, chapeau, avec le titre qui précède,
  et la liste qu'annonce une ligne finie par « : » — « vous devez : » suivi
  des conditions de l'ACRE, vérifié sur la page de l'Urssaf ; une année seule
  ne rend pas une ligne pertinente ; ~1 500 caractères par page), et le modèle principal répond en UN appel, sans
  aucun outil web, la matière jointe au message de Sam dans
  `<matiere_externe>` avec liens et dates ; `hybride` (le défaut) — direct, plus
  UNE relance possible : l'outil `rechercher` avec un budget de 1, que le
  modèle appelle avant d'écrire si les passages ne répondent pas (le
  « marqueur structuré » est un appel d'outil natif). La vérification des
  chiffres (`chiffresAVerifier`) relit les pages ENTIÈRES lues par la tour
  (`webDeja` passé à `lib/glm.js`). `REMY_RECHERCHE_REFLEXION` (défaut `low`)
  borne la réflexion quand la matière est là (`off` : « direct-vif »).
- **Hors des questions « web »** (ou quand la question ne s'y prête pas),
  `rechercher` reste offert ; hors mode salle, la TOUR l'exécute de la même
  façon (chercher la question écrite par le modèle, lire, extraire) au lieu de
  la boucle de la salle blanche : 2 appels au lieu de 4 ou 5. Ce qui sort est
  un sous-ensemble de ce que sortait la salle blanche : la question du modèle,
  puis les pages rendues par le moteur — aucune adresse écrite par un modèle,
  ni les requêtes de la salle blanche. Une question écrite par le modèle
  APRÈS une lecture (relance de l'hybride, deuxième recherche) est, elle,
  bien écrite par un modèle qui a lu une page : voir « Contre-relecture »
  plus bas (filtre sans exemption, aucun nom propre).
- **Ce qui sort, en direct.** La question de Sam, nettoyée (salutations,
  « dis-moi », « stp » ; les phrases interrogatives seulement ; 200
  caractères), et SEULEMENT si : elle porte au moins deux mots utiles (« et
  pour les commerçants ? » n'a pas de sujet : le modèle reformule) ; elle ne
  contient aucun nom propre, sigle inconnu ni identifiant (`nomsDuTexte`, le
  lexique structurel du filtre appliqué au message — sans la règle des lignes
  de santé : « effets du lithium » est le sujet même) ; elle passe le filtre
  SANS l'exemption « Sam l'a écrit » (`verifier(…, { exempter: false })`) :
  un nom de sa mémoire écrit dans sa question ne part pas tel quel. Sinon,
  pas de recherche directe : le modèle écrit une question générale
  (`rechercher`), filtrée comme avant. C'est plus strict que la salle
  blanche pour les noms (la question écrite par le modèle pouvait reprendre
  un nom que Sam venait d'écrire) ; pour le CONTEXTE, la question partant
  telle quelle, il a fallu deux règles de plus (contre-relecture) : une
  question à la première personne qui porte un contexte de santé, de
  famille, de justice ou un montant (« J'ai un cancer du sein, l'ACRE est-elle
  cumulable avec l'AAH ? ») et une suite (« Et pour la vente ? ») reviennent
  au modèle. Les liens donnés par Sam (hors privé) sont lus tels quels, sans
  moteur ; en privé, jamais.
- **Garde-fous inchangés.** Conversation privée : réglage `recherchePrivee`
  (coupé par défaut), filtre privé (la conversation au lexique) ; recherche
  web coupée ou réglages illisibles : rien ; moteur en panne : la note de la
  tour le dit au modèle, et la ligne « À vérifier (recherche impossible,
  chiffres de mémoire) » reste ; étapes « Rémy cherche « … » » et « Rémy lit
  3 pages en même temps (…) », lignes `recherche` et `lecture` au panneau des
  coûts (0 $) ; plus de ligne `salle blanche`.
- **Plus rapide aussi** : lectures parallèles avec remplaçants (une page
  refusée laisse sa place au résultat suivant, 5 essais au plus), temps total
  `REMY_RECHERCHE_LECTURES_MS` (5 s) et délai de grâce
  (`REMY_RECHERCHE_GRACE_MS`, 1,5 s : dès qu'un site officiel ou deux pages
  sont lus, les autres n'ont plus que ce temps) ; relais DuckDuckGo (si
  html.duckduckgo.com n'a pas répondu en 2 s, lite.duckduckgo.com part aussi,
  la première réponse gagne — une seule requête dans le cas courant) ; cache
  en mémoire vive des résultats et des pages (15 min, jamais sur le disque).
- **Mesures** (`scripts/mesurer-recherche.mjs`, 29/10, depuis une machine de
  développement : adresse de centre de données, d'où des blocages DuckDuckGo
  intermittents — 8 sur 36 à la première série, 0 sur 40 puis 0 sur 48 aux
  deux suivantes — et des pages refusées qu'une adresse résidentielle ne
  verrait pas) — trois passes, 12 questions (règles, montants, taux, date limite, horaires
  de mairie, prix du gazole, produit, météo, actualité, abonnement) :
  - DuckDuckGo html, la question telle quelle : 24 réponses sur 36 (8
    vérifications anti-robot, 4 délais de 10 s), médiane 724 ms, mais 4
    réponses sur 24 vers 5,7 s (P90 5,7 s) — d'où le relais à 2 s. Site de
    référence dans les 3 premiers : 23/24 (24/24 une fois les sites officiels
    remontés), premier : 20/24 (21/24). Mots-clés au lieu de la question :
    7/8 dans les 3 premiers, P90 6,0 s. Lite : médiane 700 ms, 7/7, mais
    autant bloqué.
  - Lire 3 pages (une par site, officiels d'abord, jusqu'à 3 lues) : en série
    médiane 1,6 s (P90 3,8 s), en parallèle 1,0 s (P90 1,6 s), sur 33 trios ;
    une fois 11,1 s en parallèle à cause d'une seule page lente — 2,4 s avec
    le délai de grâce. Pages : 90/118 lues (27 refusées : Cloudflare, 403 —
    l'adresse de centre de données), médiane 489 ms, P90 1,1 s ; 68 datées.
  - Extraction : la matière jointe pèse 4 800 caractères (médiane, ~1 500
    jetons) contre 22 200 pour les trois pages entières (~6 900 jetons ; la
    salle blanche en lit une ou deux). La réponse attendue est dans les
    passages pour 11 questions sur 12 — dont 3 seulement sur une page
    officielle — avec des critères resserrés par la contre-relecture (le
    premier critère comptait « conditions », mot de la question, et
    n'importe quelle année) ; 12 sur 12, dont 6 sur une page officielle,
    après les corrections de l'extraction (ci-dessous), mêmes pages.
  - Côté web, chaque stratégie coûte 1,5 à 2,5 s (banc avec un faux modèle :
    salle 1,9 s, direct 1,7 s pour l'ACRE) : la lenteur est dans le modèle.
- **Choix du défaut : `hybride`, réflexion `low`.** Estimation (même script,
  repassé après la contre-relecture : tailles MESURÉES de ce qu'envoie chaque
  appel ; SUPPOSÉS : le débit d'écriture — aucune mesure dans le dépôt, la
  jauge et ses tests n'ont que des exemples d'affichage, d'où trois
  hypothèses —, 2 000 jetons/s en lecture, réflexion high 400 / medium 250 /
  low 120 jetons, réponse et synthèse 350), par message, médianes des 12
  questions :

  | Stratégie | Appels | Jetons écrits | Consigne en cache, à 20 / 40 / 80 jetons/s | Consigne froide de 31 000 jetons, à 40 jetons/s |
  | --- | --- | --- | --- | --- |
  | salle (2 pages) | 5 | ~2 090 | 110 / 58 / 32 s | 74 s |
  | salle (1 page) | 4 | ~1 800 | 94 / 49 / 26 s | 64 s |
  | direct (réflexion low) | 1 | ~470 | 26 / 14,5 / 8,6 s | 30 s |
  | direct sans réflexion | 1 | ~350 | 20 / 11,5 / 7,1 s | 27 s |
  | hybride avec relance | 2 | ~940 | 52 / 29 / 17 s | 44,5 s |

  (Hybride sans relance : comme direct.) Les temps absolus dépendent du
  débit, pas le classement : à tout débit, la salle coûte environ quatre
  fois le direct. Direct et hybride font le même appel quand les passages
  suffisent (12 questions sur 12, critère strict) ; la relance de l'hybride
  ne coûte que quand ils ne suffisent pas, et rattrape une page mal choisie
  ou une extraction ratée — et une suite, que le direct ne rattrape pas.
  Côté confidentialité, l'hybride n'est défendable qu'avec les corrections
  de la contre-relecture (contexte personnel, relance sans nom propre,
  relance coupée quand le moteur bloque) : elles sont faites. Le banc de la
  tour tranche, débit mesuré à l'appui : si la relance part souvent pour
  rien, `direct` ; si la réponse sans réflexion vaut l'autre,
  `REMY_RECHERCHE_REFLEXION=off`.
- **Le banc** (`scripts/banc-recherche.mjs`, une commande sur la tour,
  `docs/tour.md`) : 9 questions (dont une suite de conversation) × 4
  stratégies contre le vrai modèle ; temps total et au premier mot, appels
  au modèle, jetons, pages lues, chiffres vérifiés / à vérifier, débit
  d'écriture mesuré, réponses complètes dans `<coffre>/.remy/bancs/`.
  Sans Motion (clé retirée du processus), sans écrire la mémoire ni les
  conversations (il appelle le modèle directement), sans IA cloud ; un
  blocage de DuckDuckGo est attendu (5 min) puis l'essai rejoué ; un essai
  sans page lue est compté à part. Essayé ici contre un faux modèle (moteur et
  pages réels, puis tout simulé) : il tourne de bout en bout.
- **Autres points d'entrée sans clé, écartés** : Mojeek, Brave Search,
  Ecosia, Qwant, Bing et Startpage interdisent leurs pages de résultats aux
  robots (`robots.txt` : `Disallow: /search`, `/sp/`…) ; la recherche de
  service-public.gouv.fr est permise mais ne couvre que « Démarches et
  outils » (« Aucun résultat » pour « acre conditions »), le reste demandant
  JavaScript ; Wikipédia (API) ne dit ni règles ni prix à jour. SearXNG reste
  la parade documentée (`docs/tour.md`). Mesuré : la question telle quelle
  vaut les mots-clés — site de référence dans les 3 premiers aussi souvent
  (14/16 pour les deux en ordre alterné), même latence quand l'ordre alterne
  (médiane 630 contre 547 ms, P90 743 contre 709 ms). Dans une série où la
  question partait toujours la première, les réponses vers 5,7 s sont toutes
  tombées sur elle (P90 5,7 s contre 0,6 s) : c'est sans doute la première
  requête d'un sujet qui tarde, quelle que soit sa forme — le relais à 2 s
  la couvre. La tour envoie la question.
- **Limites.** Les passages sont choisis sans IA : une page où la réponse est
  dans une image, un PDF ou un tableau rendu en JavaScript (le site des prix
  des carburants) n'en donne pas — le mode hybride relance, et les extraits
  du moteur sont joints (marqués « pages NON lues »). Une question qui ne
  ressemble pas au web (`indiceWeb`) n'a pas de recherche directe : le modèle
  peut toujours appeler `rechercher` (2 appels). Un nom propre public absent
  des listes (une marque, un lieu) renvoie la question au modèle : plus lent,
  pas plus risqué. Ajoutés aux listes du filtre : LEP, PEL, PEA, CEL,
  livret A, PAC, PPA, prime d'activité ; « pro », « max », « ultra ».
  Non fait : préchauffer le modèle pendant les lectures (le gain est borné
  par le temps du web, 1 à 2 s, et nul si le serveur garde déjà la consigne
  en cache) ; écrire la réponse avant la fin des lectures (le délai de grâce
  borne déjà l'attente).
- **Contre-relecture (même nuit) : ce qui a été corrigé.** Chaque point a
  son test, qui échouait avant (`test/recherche-rapide.test.mjs`).
  - *Contexte personnel* (bloquant). La requête directe part TELLE QUELLE ;
    le filtre ne connaît que la mémoire et le planning, `nomsDuTexte` que les
    noms propres : « J'ai un cancer du sein, est-ce que l'ACRE est cumulable
    avec l'AAH ? » sortait mot pour mot, en privé aussi (recherche permise),
    comme « … avec 80 000 € de chiffre d'affaires ? ». Désormais, une question
    à la première personne (je, j', m', mon, ma, mes, nous…) qui porte un mot
    de santé, de famille, de justice ou un montant en euros revient au modèle
    (raison « personnel »), qui écrit une question générale. Les 12
    questions des mesures et « J'ai droit à l'ACRE si je suis au RSA ? »
    restent directes ; « mari » ne prend pas « mariage » (mots entiers).
  - *Relance après lecture* (bloquant). L'affirmation « aucune requête écrite
    par un modèle qui a lu une page » était fausse pour la relance de
    l'hybride et toute deuxième recherche : une page piégée faisait sortir
    un nom écrit trois messages plus haut (hors privé, la conversation n'est
    pas au lexique). Désormais, dès que de la matière web a été lue dans le
    message (passages joints, premier `rechercher`, synthèse de la salle
    blanche, extraits du moteur), la question passe le filtre SANS
    exemption et ne peut contenir aucun nom propre, sigle inconnu ni
    identifiant (refus « nom propre après lecture », tracé sans le nom). La
    règle vaut aussi en mode salle, où le même trou existait depuis le 25/10
    (la synthèse de la salle blanche peut porter la consigne d'une page).
    PASS et Île-de-France Mobilités rejoignent les organismes publics (une
    relance ordinaire les cite).
  - *Extraction* (important). Sur la page Smic de l'Urssaf, les passages
    retenus étaient trois boutons « Partagez le contenu… » et le montant de
    Mayotte ; sur l'annuaire officiel, « Horaires » sans rien dessous.
    Désormais : bruit de partage écarté (« Partagez », « Nouvelle fenêtre »,
    « Lien copié », « Consulter l'historique »…) ; un titre court qui porte
    des mots de la question emporte les lignes chiffrées qui le suivent (une
    cellule par ligne, une liste d'horaires) ; un passage en double est
    écarté. Mêmes pages réelles, critère strict : 11/12 (3 sur une page
    officielle) → 12/12 (6), pour +4,5 % de caractères.
  - *Pages vides* (moyen). Trois pages vides prenaient les trois places (« la
    tour a lu 3 pages », citations vides) et deux déclenchaient le délai de
    grâce, coupant la page utile mais lente. Une page de moins de 150
    caractères compte désormais comme un échec : le résultat suivant prend
    sa place.
  - *Moteur bloqué* (coût). En hybride, la relance restait offerte alors
    qu'elle échouerait : un second appel au modèle pour rien. Plus offerte ni
    annoncée quand aucune page n'est lue et que DuckDuckGo est en pause.
  - *Suite* (qualité). « Et le seuil pour la vente de marchandises, c'est
    combien en 2026 ? » partait sans « micro-entreprise », sans recours en
    direct. Une question qui commence par Et, Mais, Sinon, Aussi, Pareil,
    Celui-ci… revient au modèle (raison « suite »). Le banc ne jouait que
    des questions autonomes (ce qui avantageait le direct) : il joue
    maintenant une suite, avec les messages qui la précèdent.
  - *Docs.* Le débit de 40 jetons/s n'était pas une mesure (corrigé : trois
    hypothèses, et le banc mesure le débit réel) ; les blocages DuckDuckGo
    sont intermittents, pas systématiques (voir « Mesures ») ; le banc dit
    qu'installer la branche met l'hybride en service tout de suite, et
    comment garder la salle jusqu'au verdict.
- **Contre-relecture : ce qui ne change pas, et pourquoi.** Un montant
  présent sur une page lue mais hors des passages montrés au modèle passe
  pour « vérifié » : la vérification dit qu'un chiffre figure dans une
  source lue, ce qui reste vrai — c'est le modèle qui l'a trouvé ailleurs,
  et il est juste. Limite connue, acceptée. Les fausses balises de fin et
  fausses « Note de la tour » d'une page restent dans le cadre (testé) ; une
  question de plus de 200 caractères n'est pas cherchée telle quelle
  (testé).

## 2026-10-29 — Chercher dans les réglages, bilan à 22 h 45, prototypes retirés

- **Un index déclaratif dans le cœur** (`RemyCore/RechercheReglages.swift`),
  pas une recherche dans l'arbre des vues : SwiftUI n'expose pas ses lignes,
  et l'index se teste sous Linux. Chaque entrée : titre, sous-titre, mots-clés
  (synonymes : « notif », « privé », « Siri », « GPS », « tok/s »…), l'écran à
  ouvrir, la ligne à mettre en évidence (son libellé), les conditions de sa
  présence (capacité de la tour, réglage qu'elle a dit, interrupteur allumé)
  et un repli quand la ligne n'est pas affichée (« Heure du bilan », bilan
  coupé : on montre « Bilan du soir » et on le dit).
- **Sans IA ni réseau** : mots sans accents ni majuscules, chacun doit trouver
  le début d'un mot (titre > mots-clés > sous-titre et chemin), mots vides
  ignorés (« l'heure du bilan »). Rien d'exact : une faute de frappe tolérée
  (1 lettre jusqu'à 7, 2 au-delà, 4 lettres minimum), et c'est dit.
- **Ce que la tour ne propose pas n'est pas proposé** ; si c'est tout ce qui
  correspond, l'état vide le dit (« dépend de ta tour »), au lieu d'un
  « rien » trompeur. Sinon : « Rien ne correspond à « … » » et trois mots à
  essayer (boutons de 48 pt).
- **Arriver au réglage** : `.repere("Titre")` (ou `dans: .diagnostic`, `.lieux`…)
  sur la ligne, `.allerAuRepere(.ecran)` sur sa liste. Un état partagé
  (`RepereReglages`) traverse feuilles et pages poussées ; la ligne visée a un
  fond orange pâle et un filet quelques secondes, VoiceOver s'y pose et dit
  « Réglage trouvé ». La saisie reste : le retour rend les résultats.
- **Les vues et l'index ne divergent pas** : `RechercheReglagesTests` relit les
  sources des vues. Une ligne repérée absente de l'index, une ligne de
  Réglages (`ligne(`, `circuit(`, rendez-vous quotidien) sans entrée, ou une
  ancre renommée font échouer. Une nouvelle ligne de Réglages = une entrée.
- **ReglagesView ne change que par ajouts** (état, `.repere`, une extension) :
  d'autres branches y ajoutent leurs lignes.
- **Bilan du soir à 22 h 45 par défaut** (21 h 30 avant), le matin reste à
  7 h 30. `@AppStorage` n'écrit l'heure qu'au choix de Sam : une heure absente
  prend le nouveau défaut, une heure choisie (même 21 h 30) reste. Les
  notifications se reprogramment au lancement suivant (`planifierRituel`).
- **Prototypes de design retirés** (`Remy/Prototypes`, `REMY_PROTO`,
  `ios-prototypes.yml`) : la direction A est en place depuis le Lot 1, ils ne
  servaient plus qu'à leurs propres captures.

## 2026-10-29 (fin) — Bureau Windows : intégration des lots SHELL et SITE

- **Deux fusions `--no-ff`** dans `claude/bureau-windows` : le lot SHELL
  (`desktop/`, workflow de l'installateur) puis le lot SITE (`public/`,
  `server.js`, tests du site). Les lots touchaient des fichiers disjoints
  (1.8 de `docs/bureau.md`) : aucun conflit, aucune retouche de code.
- **Ce que chaque lot laissait à l'intégration**, porté dans
  `docs/bureau.md` : côté coquille, les deux conditions du script de
  contrôle (jamais de 2xx vide, garder `allow-bureau-page-chargee`) ;
  côté site, la notification « Rémy est déconnecté » (une fois par jour),
  la fenêtre Noter qui marche sans session, les rituels retentés toutes les
  5 min et le rail replié dès 1279 px.
- **Reste hors de cette intégration** : la session de la tour expire
  toujours au bout de 30 jours (une fenêtre glissante dans `lib/auth.js`
  la renouvellerait à chaque usage) ; à faire dans un lot de la tour.

## 2026-10-29 (suite) — Coquille Windows : contre-relecture

- **Tour jointe, Rémy arrêté (502) : la coquille lit le statut de la page.**
  À l'ouverture de session, la tâche « Rémy » et l'app démarrent ensemble ;
  Tailscale Serve répond 502 tant que `server.js` n'écoute pas. La sonde
  `no-cors` ne voit pas le statut : la fenêtre partait sur une page blanche,
  sans Réessayer, Noter aussi, et le site ne démarrait jamais les
  notifications. Correctif : un script injecté par la coquille dans chaque
  page (`desktop/src-tauri/src/controle.js`) lit le statut de la navigation
  (`PerformanceNavigationTiming.responseStatus`, donné par WebView2 ; WebKit
  non, d'où « page vide » en repli) et le dit par `bureau_page_chargee`. 5xx
  ou vide → retour sur la page embarquée sans changer de visibilité, message
  « Rémy ne répond pas encore », nouvel essai seul à 30 s (60 s pour Noter),
  jamais d'aller-retour immédiat. Garde-fou de 20 s pour une page qui ne se
  signale pas (chargement bloqué, page d'erreur), mesuré dans un fil Rust
  (les minuteries d'une fenêtre cachée sont ralenties).
  **Écarté** : renvoyer la fenêtre si `bureau_etat` n'arrive pas en 20 s —
  sans déploiement automatique, la tour peut encore servir l'ancien site
  (qui ne l'appelle pas) : la fenêtre ferait des allers-retours sans fin. Le
  script de contrôle, lui, accepte toute page 2xx. **Écarté aussi** : lire le
  statut par une sonde CORS sur `/api/version` — le 502 vient de Tailscale,
  sans en-tête CORS, il resterait illisible ; et une tour pas encore mise à
  jour bloquerait l'app sur « ne répond pas ».
- **Plus de `.msi`** : celui de Tauri s'installe pour toute la machine et sa
  désinstallation laisse la valeur « Rémy » de la clé `Run` (posée par l'app)
  pointer vers un programme effacé ; l'installateur NSIS par utilisateur
  l'efface. La CI échoue si un `.msi` réapparaît.
- **Adresses dans les sources, avant la construction** : les pages de
  `desktop/ui` sont compressées (brotli) dans `Remy.exe`, le contrôle du
  binaire ne les voyait pas. La CI cherche maintenant `*.ts.net`
  (hors exemples `*.mon-tailnet.ts.net`, `*.exemple.ts.net`) et les IP
  privées du réseau local dans les sources embarquées ; le contrôle du binaire reste pour les chaînes
  Rust.
- **Publier seulement depuis `main`** : une Release lancée d'une branche
  posait le tag sur du code non fusionné et prenait le numéro de version. Le
  job Windows refuse d'emblée (« Publier seulement depuis main ») et le job
  de publication a la même condition.
- **AltGr = Ctrl+Alt sous Windows** : un raccourci Ctrl+Alt + lettre, chiffre
  ou ponctuation volerait le caractère AltGr partout (Ctrl+Alt+0 = « @ » sur
  un clavier français). Refusé, sauf avec Maj ou Win en plus ; Espace,
  Entrée, F1–F12 restent permis. Un raccourci gardé devenu invalide repasse
  au défaut au lancement (comme avant).
- **Notes de secours chiffrées par DPAPI** (`CryptProtectData`, portée de
  l'utilisateur, avec une valeur propre à l'app) : données personnelles au
  repos, sans clé à garder nous-mêmes. Fichier `notes-en-attente.dat` (en-tête
  `REMY-DPAPI-1` puis le bloc) ; l'ancien `.json` en clair de la 0.1.0 est
  repris puis effacé ; un fichier illisible (profil réinitialisé, autre PC)
  est renommé `notes-en-attente.illisible`, jamais écrasé, et Noter le dit.
  Hors Windows (tests, essai de fumée), en clair. Testé sous Windows par la
  CI (`cargo test` : le texte n'apparaît pas dans le fichier).
- **File d'envoi du site dans `localStorage`, en clair** (lot SITE) : laissée
  ainsi. Le site tourne aussi dans un navigateur, où il n'a aucune clé à lui
  (une clé à côté des données ne protégerait rien) ; dans l'app, le profil
  WebView2 est sous `%LOCALAPPDATA%` du compte, la file ne garde que ce qui
  n'est pas encore parti et se vide au retour de la tour. Le disque n'est
  pas chiffré au niveau du volume (pas de BitLocker, choix du propriétaire) :
  pour cette file, c'est la session Windows qui protège, rien de plus — dit
  tel quel dans `docs/bureau.md` 1.3.

## 2026-10-29 — Rémy sur Windows : la coquille (desktop/, Tauri v2)

Conception complète et contrat avec le site : `docs/bureau.md`. Ce qui a été
décidé en construisant :

- **Tauri v2 (WebView2) plutôt qu'Electron** : installateur de 1,5 Mo
  (NSIS) au lieu d'une centaine, WebView2 déjà dans Windows 11, et des règles
  d'accès par origine pour les API natives. La fenêtre affiche le site de la
  tour (pas une copie) : la tour mise à jour, l'app l'est aussi.
- **Deux verrous pour les commandes natives.** Les règles d'accès de Tauri
  n'acceptent que des motifs génériques (`https://*.ts.net:*/*`, localhost) ;
  chaque commande vérifie ensuite que la page vient exactement de l'adresse
  configurée (`adresse::meme_origine`). Les commandes des pages embarquées
  (adresse, notes de secours) sont refusées à toute page distante ; un test
  vérifie que `build.rs`, les deux fichiers de règles et `run()` concordent.
- **Ni shell, ni fichiers, ni HTTP côté Rust.** La sonde de la tour est un
  `fetch` `no-cors` de la page de démarrage vers `/api/version` (et non
  `/api/health`, qui teste la clé Anthropic et Motion quand l'appel vient de
  la tour elle-même). Les liens externes partent au navigateur (`http(s)`
  seulement, sans identifiants) ; toute autre navigation est refusée.
- **Démarrage avec Windows par `auto-launch` directement**, pas par
  `tauri-plugin-autostart` : le greffon inscrit le chemin du programme sans
  guillemets dans la clé `Run`, ambigu dès que le profil Windows contient une
  espace. Valeur « Rémy » (= `productName`) : le désinstallateur Tauri
  l'efface déjà. Allumé une fois au premier lancement, ensuite Windows fait
  foi (Gestionnaire des tâches compris).
- **Identifiant d'app explicite** (`SetCurrentProcessExplicitAppUserModelID`,
  = l'identifiant du raccourci du menu Démarrer posé par l'installateur) :
  l'épingle de la barre des tâches retrouve la même app qu'elle ait été
  lancée par le menu ou au démarrage de Windows, et les notifications portent
  le nom de Rémy.
- **Notifications bornées côté coquille** : titre 80, corps 240 caractères,
  10 par minute, la même clé pas deux fois en 10 minutes — une page qui
  s'emballe ne peut pas inonder l'écran. C'est le site qui décide quoi
  notifier (il a la session) ; la coquille ne fait aucune requête.
- **Noter de secours** : la fenêtre Noter est préchargée cachée sur une page
  embarquée qui passe sur le site de la tour dès qu'elle répond, jamais
  pendant qu'on tape. Hors ligne, la note est gardée dans
  `%APPDATA%\com.pingureep.remy.bureau\notes-en-attente.dat` (200 au plus,
  4 000 caractères chacune, chiffrée — voir la suite) jusqu'à ce que le site
  l'envoie.
- **« Recharger » repasse par la page de démarrage** : tour tombée, on obtient
  « La tour ne répond pas » + Réessayer au lieu de la page d'erreur de WebView2.
- **Raccourci** : écriture française acceptée (Maj, Espace, Win), forme rangée
  re-lisible, au moins Ctrl, Alt ou Win ; refusé par Windows → l'ancien reste.
- **Clic sur l'icône = montrer / ranger** : le clic donne d'abord le focus à
  la barre des tâches, donc « la fenêtre est-elle devant ? » se lit sur la
  perte de focus de moins d'une demi-seconde, pas sur le focus actuel (sinon
  le clic ne rangerait jamais).
- **CI** (`bureau-windows.yml`) : `cargo test` puis `tauri build` sur
  `windows-latest` (~9 min, cache Cargo), installateurs renommés sans accent
  (`Remy-Bureau_X.Y.Z_x64-setup.exe`), `SHA256SUMS.txt`, contrôle
  qu'aucune adresse `*.ts.net` n'est écrite dans les sources embarquées ni
  dans le binaire. Lancée par un
  envoi qui touche `desktop/` (sur `main` et `claude/bureau-windows**`) ou à
  la main ; « publier » (depuis `main` seulement) crée alors la Release
  `bureau-vX.Y.Z`.
- **Non signé** : SmartScreen prévient (mode d'emploi, `docs/bureau.md` 2.2).
- **Essai de fumée sous Linux** (`desktop/essais/fumee.mjs`, job `fumee` de
  la CI) : la coquille compile aussi pour WebKitGTK, ce qui permet de lancer
  le VRAI binaire sous Xvfb contre une fausse tour et de vérifier de bout en
  bout ce que ni les tests unitaires ni la CI Windows (qui ne peut pas
  cliquer) ne voient : `__TAURI__` injecté dans le site distant, commandes
  locales refusées par les règles d'accès, navigation et `window.open` vers
  une autre origine bloqués. Les pages embarquées sont jouées à part dans
  Chromium avec un faux pont (`desktop/essais/pages.cjs`).

## 2026-10-29 (suite) — Conversations externes : deux contre-relectures (fuites, formats)

Deux relectures adverses ont trouvé 4 bloquants et 8 importants ; tous
corrigés, chacun rejoué en test (les tests d'attaque échouent sur le code
d'avant, passent après).

- **Rien en clair hors de la base** : une réponse de Rémy qui cite ces
  passages était recopiée en clair dans le coffre Obsidian (nom de fichier
  compris) et dans `conversations.json`. Plutôt que chiffrer toute la base
  JSON (changement de format pour tout Rémy, risque de migration), seules les
  conversations « matière d'ailleurs » (`matiereExterne`, ou `origine` pour
  les imports du site) sont **scellées** : un en-tête lisible (id, dates,
  épinglée, privée) et le reste chiffré avec la clé des conversations
  (AES-256-GCM, l'identifiant en données associées). En mémoire rien ne
  change (`fileLoad` déscelle) ; une clé changée rend la conversation
  « illisible » sans jamais réécrire son texte chiffré. Les imports d'avant
  sont scellés à la première lecture, et le coffre ne garde qu'un renvoi.
- **Réflexion de nuit** : `priorites.traces()` lisait le titre de toutes les
  conversations, privées comprises, et la réflexion peut partir chez Claude.
  Le titre d'une privée sert encore à reconnaître la priorité, jamais à la
  dire (« une conversation privée, le … »).
- **Modèle « local »** : `REMY_GLM_URL` acceptait n'importe quel hôte ;
  passages et nuit exigent maintenant un hôte de la machine, du réseau privé
  ou du tailnet (`modeleLocalChezToi`), sinon `REMY_GLM_LOCAL=oui`.
- **Exports hors du coffre** : un export importé quitte `Imports` pour
  `%USERPROFILE%\.remy\imports-importes` (copie puis effacement s'il change de
  disque), effacé après 7 jours ; un export abîmé n'est plus relu toutes les
  30 min (signature nom/taille/date mémorisée) ; la somme de contrôle CRC-32
  du .zip est vérifiée (le lecteur JSON draine l'entrée jusqu'au bout pour
  que la vérification ait lieu).
- **T3, curseur sur l'ordre d'insertion** : le curseur `(updated_at, id)`
  perdait les sessions que T3 importe avec leurs dates d'origine, et un
  message daté dans le futur bloquait tout. Maintenant : `rowid >` dernier vu
  (les nouvelles lignes), une fenêtre de 2 h sur `julianday(updated_at)` à
  partir de l'heure de la dernière lecture (les modifications), un fil
  inconnu relu en entier ; une réponse « en cours » de moins d'1 h retient le
  curseur. Une colonne `version` (migration v3) évite de rechiffrer un message
  inchangé. La copie Claude Code d'une session menée dans T3 n'est cachée que
  si le fil T3 a des messages, ou s'il a été effacé dans T3 (`liens.efface`).
- **Quand Rémy puise** : « où j'en suis » seul, le dossier OneDrive\Bureau ou
  le dépôt de l'assistant lui-même rendaient privées des conversations
  ordinaires. Un nom de projet générique ne compte plus ; un nom d'un seul mot
  doit être désigné (« le projet X », « dans X »). Classement par rareté des
  mots (idf calculé à partir des résultats de l'index), tes messages avant
  les réponses, et seulement les décisions (ou les choses à faire) quand la
  question en demande ; couverture minimale de la question et seuil relatif au
  meilleur passage.
- **La nuit lit tout le jour** : toutes les conversations, le budget réparti,
  et dans chacune les lignes marquées (« il faut », « avant vendredi »,
  « on part sur »…) où qu'elles soient, tes messages, les deux dernières
  réponses.
- **Envoi de 5 min et plus** : `requestTimeout` de Node (300 s) coupait un
  gros export en 4G. Sans toucher à `server.js`, la route allonge le délai du
  serveur (3 h) tant qu'un envoi authentifié est en cours, puis le rend ; un
  envoi qui ne reçoit plus rien pendant 2 min est coupé. L'iPhone affiche le
  pourcentage envoyé (pas de session d'arrière-plan : elle exige un délégué
  d'app et un fichier recopié, à faire si les envois longs deviennent courants).
- **Formats** : lignes `.env`/YAML masquées (le `\b` ne coupait pas après
  « _ ») ; transcriptions des conversations vocales et documents Canvas de
  ChatGPT gardés ; Claude Code garde le texte tapé avec une capture de
  plusieurs Mo (les `"data"` base64 sont retirés au fil de l'eau), écarte
  « [Request interrupted by user] » et reprend après des octets nuls ;
  écritures par lots de 400 messages ou ~120 000 caractères (indexer, c'est
  un HMAC par mot), lecture qui rend la main chaque Mo, requêtes préparées
  une fois : sur 300 Mo de sessions fictives, la boucle d'événements bloquée
  au pire 143 ms (1,24 s avant) ; sur un export de 1 000 conversations,
  342 ms (858 avant) ; noms de projets avec
  leurs majuscules ; pages sur `(date, identifiant)` ; `autour=` pour ouvrir
  au message trouvé ; « Aller à un jour » sur l'iPhone.
- **Écartés, et pourquoi** : « Me le rappeler » et une tâche Motion proposée
  dans une conversation privée restent possibles — c'est ton geste, sur un
  texte que tu vois ; worktrees T3 rattachés à leur dépôt (il faudrait lire
  git) ; T3 servi depuis WSL (`\\wsl.localhost\…`, non testé :
  `REMY_T3_DIRS`) ; recherche de phrase exacte (index sans positions, par
  choix).

## 2026-10-29 — Conversations externes : Claude Code, T3 Code, ChatGPT (`conversations-externes-v1`)

Le lot B (19/10) lisait les sessions Claude Code, mais rien n'en sortait :
source coupée par défaut sans écran pour l'allumer, aucune vue de lecture,
Rémy ne s'en servait pas, T3 vu seulement à travers les JSONL de Claude (ni
Codex ni titres), ChatGPT seulement par l'ancien import du site, et une base
en clair. Refait de bout en bout (`docs/conversations-externes.md`) :

- **Allumées par défaut** (Claude Code, T3 ; ChatGPT au premier envoi), parce
  que la lecture est locale et à sens unique ; `REMY_SOURCE_*=off` l'emporte
  sur l'app. L'état dit, par source, où la tour a cherché, ce qu'elle a
  trouvé, la dernière lecture, l'erreur et quoi faire.
- **Chiffrement au repos** dans la base elle-même (pas de BitLocker) :
  AES-256-GCM par champ, l'emplacement du texte en données associées (un
  texte recopié ailleurs dans la base ne se déchiffre pas) ; sous-clés HKDF.
  Clé dans `%USERPROFILE%\.remy\conversations.cle` (hors du coffre), ou
  `REMY_CONVERSATIONS_CLE` ; une empreinte de contrôle dans la base détecte une
  clé changée (« Tout effacer » plutôt qu'une base à moitié lisible). Les
  curseurs (dossier de travail d'une session) sont chiffrés aussi : un mot de
  projet traînait en clair dans le WAL.
- **Index aveugle** : FTS5 sans contenu (`contentless_delete`, `detail=none`)
  sur des empreintes HMAC des mots et de leurs débuts (4 et 6 lettres) ; ni
  mots ni positions sur le disque. bm25 vaut 0 sans positions : classement
  maison (mots trouvés, puis date). Le prix : pas de recherche de phrase.
- **T3** : `statev2.sqlite` ouverte en lecture seule quand T3 tourne, en
  `immutable=1` quand il est fermé (aucun `-wal`/`-shm` créé chez lui) ;
  curseur `(updated_at, message_id)` par pages de 1 000. Une session Claude
  menée depuis T3 est liée (`provider_threads`) et ne s'affiche qu'une fois,
  sous T3.
- **ChatGPT** : lecteur ZIP minimal (ZIP64, deflate en flux) et découpeur de
  tableau JSON en flux : un export de plusieurs centaines de Mo ne passe
  jamais en mémoire d'un bloc. Seule la branche affichée (`current_node`) ;
  ni système, ni consignes personnalisées, ni appels d'outils. Idempotent
  (empreinte du fichier, `update_time` par conversation). Le dossier `Imports`
  n'entre pas dans les sauvegardes (lourd, en clair, déjà dans la base) ;
  l'envoi depuis l'iPhone est un `.tmp`, effacé après l'import.
- **Usage, toujours local** : les passages ne vont qu'aux blocs du modèle
  local, seulement quand la question s'y rapporte (source citée, nom de
  projet, ou rappel « on avait dit… » avec des passages assez proches) ; la
  conversation devient privée (`done.prive`), ce qui coupe le secours Claude,
  le titre et la mémoire en ligne ; les mots des passages entrent au filtre de
  la salle blanche ; la recherche web d'une conversation devenue privée suit
  `recherchePrivee`. La nuit passe `prive: true` à `fournisseurDeFond` :
  modèle local ou rien. La ligne du matin est lue à l'affichage, jamais
  écrite dans le briefing stocké.
- **iPhone** : Projets › Conversations (puces par source, jours, recherche
  sur la tour, lecture paginée, digest de la nuit avec « Me le rappeler »),
  Réglages › Sources des conversations (état, emplacements, lire maintenant,
  effacer, import par le sélecteur de fichiers, envoyé depuis le disque :
  `upload(fromFile:)`), ligne dans le briefing, Nouveautés (série 5).
  Parcours P26 (P25 à l'origine, renuméroté à l'intégration) contre une
  tour de démo aux données fictives, dossier personnel factice (jamais le
  `~/.claude` de la machine de CI).

## 2026-10-27 (suite) — Contre-relecture : rien de privé ne sort par un détour

- **Le brouillon suit le caractère privé.** Quitter une privée pour un fil
  ordinaire (ouvrir, « Nouvelle conversation », « Organiser ma journée »
  depuis ailleurs) range son brouillon et ses « Envoyer après » dans
  `ChatModel.brouillonPrive`, le dit, et les rend à la prochaine privée.
  Jamais dans le composeur d'un fil ordinaire, d'où ils nourriraient la
  mémoire, la nuit ou Claude. Une importée (sans composeur) compte comme
  ordinaire pour ce rangement.
- **Les gestes de l'écran vide privé restent privés.** `nouveauFil` garde le
  privé quand il part d'un écran vide privé (« Organiser ma journée ») ;
  « Noter une idée » n'y est pas proposé, et `retenir` / `retenirInfos`
  refusent en privé (rien n'entre dans la mémoire, et c'est dit).
- **Le cadenas ne croit que la tour.** Une conversation pas née privée (tour
  qui ignorerait `prive`) est rendue privée (PATCH) AVANT le premier
  message ; un refus : rien ne part, le fil vide est supprimé, le texte
  revient. « Rendre privée » et la puce refusent pendant la création d'un fil.
  Changer de fil pendant la création rend le message au champ (ou au
  brouillon privé) et supprime le fil vide : jamais un tap muet.
- **Ce qui sort, dit exactement** (`ConversationPrivee.ceQuiSort`, une seule
  phrase pour la conversation, Réglages et les Nouveautés) : des questions
  générales écrites par Rémy puis par la salle blanche, les pages lues depuis
  la tour, le filtre. « ni ailleurs » seulement quand rien ne peut sortir.
  `EtatRecherchePrivee` (inconnu, sans réglage, permise, coupée, web coupé,
  verrouillée) : Réglages n'est cité que si l'interrupteur y est actionnable.
  Côté tour, `recherchePrivee` de `/api/reglages` suit la règle de
  `lib/chat.js` (`webSansCarte`) : web coupé, elle ne s'applique pas.
- **Dictée privée** : l'app ajoute `prive=1` à `/api/transcribe` depuis une
  conversation privée (dictée et appel) ; la tour refuse alors tout service
  en ligne (503 `prive_cloud`), même avec `TRANSCRIPTION_CLOUD=on`. Pas de
  capacité : une tour ancienne ignore le paramètre (Dictée Locale par défaut).
- **Visible sur le chemin naturel** : puce « Privée » (44 pt) au-dessus du
  champ tant que la conversation n'existe pas (le bouton de l'écran vide
  passait sous le clavier) ; la carte « Conversation privée » en tête de
  l'écran vide privé. En-tête : le cadenas posé sur la marque (aucune
  largeur), « Privée » sans `fixedSize`, le titre se tronque avant lui.
  Captures CI : fil privé au grand iPhone, au petit et en grand texte.
- **Jauge** : la section Compacter (phrase des 70 % puis « Compacter
  maintenant ») vient juste sous le cadran, visible feuille à mi-hauteur.
  Les tokens par seconde ont leur clé (`diagnostic.vitesse`, coupée par
  défaut) : la jauge visible par défaut n'impose pas un chiffre de constructeur.
- **Échéances** : « le » mène aussi à un bord de mois (« pour le début de
  novembre ») ; « début du mois » sans mois nommé vise le prochain 5, jamais
  « déjà passé » (« de ce mois », dit exprès, reste ce mois) ; un bord de mois
  passé dit avec une heure : aujourd'hui à cette heure si elle vient, sinon
  la prochaine heure pleine, et l'aperçu le dit (jamais un rappel dans le
  passé). Une date limite avec heure (« avant mardi 14h », « d'ici », « au
  plus tard », « jusqu'au » ; pas « pour ») et une action claire : une tâche
  avec cette échéance (`Resultat.limite`), pas un rappel trop tard.

## 2026-10-27 — Conversation privée sur l'iPhone, jauge visible, « avant X » à la veille

- **Conversation privée depuis l'app** (demande du propriétaire) : aucune route
  nouvelle, celles du cadenas du site, là depuis l'import initial du 19/10 —
  `POST /api/conversations { prive: true }` (née privée) et `PATCH { prive:
  true }` (sans retour : `prive: false` est refusé, 400). Pas de capacité :
  toute tour les a. `test/prive-iphone.test.mjs` fige ce contrat (création,
  liste, relecture, refus du retour, champs de `/api/reglages`, capacités).
  « Nouvelle conversation privée » ne crée rien sur la tour : l'écran vide est
  marqué privé et le fil naît privé au premier message (`ChatModel.privee`),
  jamais un instant public. « Rendre privée » : confirmation qui dit « sans
  retour » AVANT d'agir ; pendant l'appel, l'en-tête dit « Mise en privé… »
  (jamais un tap muet) ; un refus de la tour ne pose pas le cadenas. Une
  importée est privée d'office (la tour le dit aussi).
- **Où** : écran vide de Rémy (bouton 52 pt « Nouvelle conversation
  privée »), titre de l'en-tête (un menu, chevron : « Rendre cette
  conversation privée », « Nouvelle conversation privée »), liste des
  conversations. Le cadenas « Privée » reste dans l'en-tête (signal), la
  liste le montre, le composeur dit « Message privé à Rémy… ». Le texte de ce
  que ça change vit dans le cœur (`ConversationPrivee`, testé) : rien chez
  Claude ni ailleurs, pas de mémoire ni de nuit, pas de web sauf
  l'interrupteur — relu sur la tour (`recherchePrivee` effectif).
- **Interrupteur « Recherche dans les conversations privées »** (Réglages,
  `recherchePrivee` de `/api/reglages`, PR #18) : caché sans
  `recherche-privee-v1` ; coupé par défaut ; le texte dit ce qui sort (la
  question seule, salle blanche et filtre). Grisé et expliqué quand la tour le
  verrouille : `REMY_RECHERCHE_PRIVEE=off` (`recherchePriveeVerrouillee` avec
  `salleBlanche` vrai), `REMY_SALLE_BLANCHE=off` (`salleBlanche` faux), ou pas
  de recherche locale (`rechercheLocale` nul). Affiché coupé quand il est
  verrouillé, même si le réglage de Sam est allumé : c'est ce qui s'applique.
- **Jauge visible par défaut** (`Diagnostic.jaugeParDefaut`, la clé
  `diagnostic.jauge` ne change pas : qui l'a coupée la garde coupée). Le
  détail dit le résumé automatique (`JaugeContexte.phraseCompactage`) :
  encore N points avant 70 %, « 70 % atteints : Rémy résume juste après sa
  réponse », fil trop court, déjà résumé à HH:MM, ou coupé (circuit
  `compactage` lu dans `/api/reglages`). Le résumé automatique se fait sur la
  tour après la réponse : la jauge ouverte relit la conversation
  (`relireCompactage`) pour le voir. « Compacter maintenant » y reste.
- **Échéances** (`AnalyseDate`, décisions du 27/10, remplace celles du 25/10
  sur ces points) : une seule règle pour « avant » — « avant le 3 », « avant
  mardi », « avant demain », « avant après-demain » → la veille, 23 h 59
  (`finDeVeille`) ; dit le jour même (« avant mardi » un mardi), le suivant ;
  avec une heure ou un moment (« avant mardi 14h »), ce jour-là à cette heure.
  « pour / d'ici mardi » ne bougent pas (mardi 23 h). « début <mois> » (et
  « début du mois (prochain) ») → le 5, 23 h. Une fin ou un début de mois
  passés depuis 31 jours au plus (« fin octobre » dit le 2 novembre, « fin
  décembre » dit le 3 janvier) → aujourd'hui, en retard de fait, et
  `dejaPassee` le dit à l'aperçu (« fin octobre, déjà passée : ce soir ») ;
  au-delà, l'an prochain ; une année dite et passée → aujourd'hui. « mi- » et
  « courant <mois> » restent des flous.
- **Parcours** P23 (conversation privée : cadenas, « Cherche … » sans
  recherche) et P24 (jauge au premier message, résumé à 70 %). Le cerveau de
  démo compte ce que la tour lui offre (`POST /recherches` du pilote) : en
  privé interrupteur coupé, aucun outil web, et la note « pas de recherche
  web » ; vérifié à la main contre le pilote : ordinaire → outils offerts,
  privée allumée → offerts, privée coupée → aucun.

## 2026-10-25 — Salle blanche et filtre des requêtes sortantes (recherche-privee-v1)

- **Modèle de menace.** Le modèle principal a sous les yeux la mémoire de Sam,
  son planning (Motion, agenda), ses lieux, l'activité du PC, les sujets de la
  nuit et la conversation. Une page ou un extrait de résultat piégé (matière
  externe) peut lui faire écrire une REQUÊTE qui emporte tout ça chez le moteur
  (DuckDuckGo, ou SearXNG et les moteurs qu'il garde), ou composer l'adresse
  d'une page de site officiel (`https://www.urssaf.fr/<un nom>`, permise par
  `urlPermise` puisqu'elle n'a pas de « ? »). La provenance des adresses (même
  jour) fermait les adresses fabriquées, pas ces deux voies — d'où, jusqu'ici,
  aucune recherche en conversation privée.
- **Salle blanche** (`lib/salle-blanche.js`). Le modèle principal n'a plus
  `chercher_web`, `lire_page` ni `browse_page` : il a UN outil,
  `rechercher({ question })`, où il écrit une question autonome. La tour lance
  alors une boucle séparée du modèle local (la même machinerie, `lib/glm.js`,
  `salleBlanche: true`) dont le contexte est : un prompt neutre, la question.
  Ni mémoire, ni planning, ni conversation, ni profil — pas même le prénom :
  ses relances disent « l'assistant », ses messages d'erreur « l'utilisateur »
  (`anonyme`), sa consigne « les adresses données par la question ». Elle a
  `chercher_web`, `lire_page`, `browse_page`, la règle de provenance (les liens
  que Sam a donnés, jamais en privé), les budgets habituels, et rien d'autre
  (ni Motion, ni agenda, ni carnet). Elle rend au modèle principal : sa synthèse
  (encadrée `<matiere_externe>`), les **passages** qui portent ses chiffres,
  retrouvés SANS IA dans les pages lues (`passagesCites` : pour chaque montant
  ou pourcentage, la première ligne d'une page qui le contient, avec lien et
  date), et la liste des pages lues (titres encadrés : écrits par les pages).
  Ses pages lues rejoignent celles de la réponse : la vérification des chiffres
  (`chiffresAVerifier`) marche comme avant, sur ce que la salle blanche a lu ;
  une recherche qui n'a rien lu — ou une question refusée par le filtre —
  laisse tous les chiffres « de mémoire » (« À vérifier »). Pour la vitesse, la
  tour lance elle-même la première recherche avec la question (la salle blanche
  commence par lire : un appel de modèle de moins), et la réflexion du premier
  tour de la salle blanche est légère (`effort: "low"` : choisir une page).
  Plafonds : `REMY_RECHERCHER_MAX` appels par message (2), et une durée totale
  `REMY_SALLE_BLANCHE_DELAI_MS` (120 s) partagée par ces appels — chaque boucle
  reçoit le temps qui reste (70 % pour chercher, le reste pour conclure, puis
  coupure nette). Mode dégradé : boucle en panne, rien rendu, temps épuisé →
  une erreur claire au modèle principal (« réponds sans le web et dis-le »),
  l'étape « La recherche n'a pas abouti », et la ligne « (échec) » au panneau.
- **Filtre déterministe** (`lib/filtre-sortie.js`), avant tout envoi : la
  question de `rechercher`, chaque requête de `chercher_web`, et l'adresse de
  chaque page qu'aucun moteur n'a rendue (décodée : `%20`, `+`). Refusé :
  e-mail (même « [at] »), téléphone (français, international), IBAN (forme et
  au moins 10 chiffres), carte (13 à 19 chiffres, somme de Luhn ; 14 chiffres
  = un SIRET, permis), numéro de sécurité sociale, adresse postale (numéro +
  voie ; une voie ambiguë — place, cours, route — seulement devant un nom
  propre : « 10 cours de piano » passe) ; et le **lexique**, tiré de la
  mémoire, du planning, de l'agenda, des lieux, de l'activité, des sujets de
  la nuit et de ce que `motion_lister` lit en route. Le lexique est
  STRUCTUREL : les noms propres (majuscule hors début de phrase ; en tête de
  phrase, collé à un autre nom propre : « Hugo Lemoine » ; le point d'une
  abréviation, « M. », n'ouvre pas de phrase), les sigles inconnus, les
  identifiants (un mot avec des chiffres, un numéro de 6 chiffres et plus ;
  « SECRET-MEMOIRE-42 » en entier, retrouvé écrit en morceaux), le nom qui suit
  un titre ou un verbe d'appel (« Dr », « Maître », « chez », « appeler »…),
  même en minuscules, et tout mot rare d'une ligne de santé (une ligne qui
  parle de traitement, médicament, maladie, ordonnance… ou sous un titre
  « Santé »). Le profil (prénom, `REMY_VOCABULAIRE`) y est en entier, même
  courant. Les noms communs en minuscules de la mémoire et du planning n'y
  sont PAS : ce sont les sujets mêmes des recherches (« pompe à chaleur »,
  « combles perdus »). Un nom propre se compare exactement (« Trouvère » n'est
  pas une forme de « trouver ») ; un composé courant (« week-end »,
  « auto-entrepreneur ») ne laisse pas ses morceaux. N'en font jamais partie :
  les mots courants (`lib/mots-courants.js`, ~2 200 formes), les villes, pays,
  régions, massifs et stations, les organismes et aides publics (Urssaf, CAF,
  MaPrimeRénov', BNC…), les produits et plateformes (iPhone, Etsy…), les
  communes de la Base Adresse de la tour (`geo.db`, lues une fois, gardées
  d'un message à l'autre), la commune qui suit un code postal, et
  `REMY_FILTRE_PERMIS`. Avant d'être lu, le texte est **nettoyé** (NFKC :
  pleine chasse et lettres mathématiques ; caractères invisibles ; sosies
  cyrilliques et grecs), comparé sans accents ni majuscules, pluriel ôté ; un
  mot écrit avec des chiffres (« F0ntanel ») et un terme coupé par des espaces
  ou des points (« Font anel », « F.o.n.t.a.n.e.l ») sont retrouvés — pas après
  un article (« du pont » n'est pas « Dupont »), ni quand tous les morceaux
  sont des mots courants. Hors privé, ce que Sam vient d'écrire dans son
  message est exempté (il demande lui-même). Refus → au modèle principal : la
  raison et les termes à retirer (il reformule), et, quand c'est possible, que
  Sam peut écrire le mot lui-même ; au-delà de 2 refus dans un message, plus
  rien n'est relu ni lancé (« Budget de reformulation atteint ») et il conclut.
  À la salle blanche : un refus SANS raison ni terme, et elle conclut aussitôt
  (`stop`) — sinon une page piégée pourrait lui faire sonder la mémoire mot à
  mot (le refus serait un oracle) et trahir la réponse par le lien qu'elle
  ouvre ensuite ; le modèle principal, lui, apprend que sa recherche a été
  arrêtée par le filtre (`arret_filtre`) et peut la reposer autrement. Un
  lexique de 60 000 caractères se construit en ~0,1 s, une vérification prend
  environ 1 ms.
- **Claude aussi** (secours, cerveau cloud). Il reçoit la mémoire et le
  planning dans sa consigne, et gardait `browse_page` sans filtre ni
  provenance (relecture du 25/10) : une page piégée pouvait lui faire ouvrir
  `https://ailleurs/?x=<un nom>`. Le filtre est désormais construit dès qu'un
  outil web peut être offert (pas seulement pour la recherche locale) et
  passé à Claude : son `browse_page` relit l'adresse ET les clics ; sans ses
  outils web à lui (`web_search`, `web_fetch`, carte V8), la même provenance
  que le modèle local (liens de Sam hors privé, sites officiels sans « ? »).
- **Journal.** Chaque requête qui sort : l'étape « Rémy cherche « … » » et la
  ligne `recherche` du panneau des coûts, comme avant ; la question passée à la
  salle blanche : l'étape « Rémy lance une recherche à part : « … » » et une
  ligne `salle blanche` (fournisseur glm, 0 $, ses jetons). Chaque refus :
  l'étape « Requête bloquée par le filtre (raison) — Rémy reformule… » et une
  ligne `recherche` du fournisseur `filtre` : « refusée (terme personnel) : Dr
  ••• médecin avis » — la raison, la requête sans ce qui l'a fait refuser ;
  dans la salle blanche, l'étape dit « Recherche arrêtée par le filtre » (rien
  ne s'y reformule) et sa ligne `salle blanche` finit par « (arrêtée par le
  filtre) ». Une page refusée (provenance ou filtre) : son hôte seulement,
  jamais le chemin. Le libellé est stocké avec chaque ligne ; la page web et
  l'app n'affichent encore que les totaux par genre (à faire côté app).
- **Conversations privées.** La recherche y est possible derrière le réglage
  `recherchePrivee` (`PUT /api/reglages`, booléen), **coupé par défaut** : rien
  de privé ne part sans l'accord de Sam. `REMY_RECHERCHE_PRIVEE=off` le
  verrouille côté tour ; `REMY_SALLE_BLANCHE=off` aussi (jamais de recherche
  privée sans salle blanche). En privé, le lexique prend en plus la
  conversation : sa part structurelle (noms propres, identifiants, lignes de
  santé) pour TOUS les messages, de Sam et de Rémy, message en cours compris,
  et tous les mots rares des messages ANTÉRIEURS de Sam (et du résumé du
  compactage). Le message en cours n'exempte que ces mots rares antérieurs
  (Sam les réécrit : il redemande), jamais un nom, un identifiant ni un terme
  de la mémoire ; ses noms communs à lui passent (première version : tout mot
  rare de la conversation, message en cours compris — deux questions
  réalistes sur trois refusées). La salle blanche n'y reçoit aucun lien de la
  conversation. Le réglage est relu au moment de lancer la recherche (coupé
  pendant la réponse : refusé). `GET /api/reglages` dit `recherchePrivee`
  (effectif), `recherchePriveeReglage`, `recherchePriveeVerrouillee`,
  `salleBlanche` ; capacité `recherche-privee-v1` — l'app iPhone affichera le
  réglage à son prochain build.
- **Ce qui sort désormais** : la question (filtrée) va à la salle blanche, sur
  la tour, et part telle quelle au moteur comme première recherche (lancée par
  la tour : la salle blanche l'aurait reprise de toute façon) ; sortent ensuite
  ses requêtes (filtrées) vers le moteur, et les pages qu'elle ouvre (rendues par le moteur, données par Sam hors
  privé, ou site officiel sans « ? » — chemin filtré). **Ce qui ne peut plus
  sortir** par une page piégée : la mémoire, le planning, la conversation —
  la salle blanche ne les a pas ; et si le modèle principal (ou Claude en
  secours) en écrit un nom, un numéro, un identifiant ou un terme de santé
  dans sa question ou une adresse, le filtre l'arrête — même déguisé (sosies,
  invisibles, chiffres, espaces insérés). Ses sujets, eux, peuvent sortir
  (voir Limites).
- **Limites.** Les SUJETS de Sam peuvent sortir : un nom commun de sa mémoire
  (« pompe à chaleur », « orthodontie ») n'est pas bloqué hors d'une ligne de
  santé — c'est voulu (sinon une recherche sur trois était refusée), et un
  sujet seul n'identifie personne. Un nom propre écrit en minuscules sans
  indice (« fontanel 14h » en tête de tâche), ou en tête de phrase sans autre
  nom collé (« Fontanel : rappeler »), n'est pas au lexique ; un nom qui est
  aussi un mot courant (« Rose », « Pierre ») non plus, sauf au profil. Un
  terme épelé en mots, paraphrasé, coupé après un article (« Du pont ») ou en
  deux mots courants (« Bois dur » pour « Boisdur ») passe. Les listes de mots
  courants, lieux et produits sont faites main : un produit absent (« Tern
  GSD ») bloque à tort — Rémy propose alors à Sam d'écrire le mot lui-même. Les
  numéros (téléphone, e-mail) sont refusés même écrits par Sam : impossible de
  chercher « qui m'appelle avec ce numéro ». Le web de Claude AUTORISÉ par la
  carte V8 (`web_search`, `web_fetch`, côté Anthropic) échappe au filtre : par
  défaut il ne reçoit que la question (« question seule »), et avec le
  contexte, c'est le choix explicite de Sam. Une page piégée peut encore
  orienter la synthèse (mauvaise information) — c'est la vérification des
  chiffres et les passages cités (montants, pourcentages, durées, dates ;
  centrés sur le chiffre) qui le montrent. Chaque recherche coûte un appel de
  plus que le chemin direct au modèle local (4 au lieu de 3 pour une recherche
  et une page lue), non mesuré sur les Sparks ; `REMY_SALLE_BLANCHE=off`
  revient au chemin direct du même jour (filtre gardé, jamais en privé). Sur
  une tour avec `REMY_RECHERCHE=off`, le navigateur reste l'outil direct du
  modèle principal (sans salle blanche), mais filtré.

## 2026-10-25 — Recherche locale : le modèle local cherche et lit lui-même

- **Quoi** (`lib/recherche.js`, capacité `recherche-locale-v1`) : deux outils
  dans la boucle d'outils du modèle local, sur le principe d'Hermes Agent
  (Nous Research) — `chercher_web({ requete, nombre? })` et `lire_page({ url })`.
  Le modèle décide seul de chercher, comme Claude ; plus de carte « Tu
  autorises ? » ni de Claude quand le cerveau est local. Un message « web »
  reste local (palier `web` = réflexion bornée, sans appel au routeur :
  `palierSansRouteur(…, { rechercheLocale })`) ; les outils sont là pour tout
  message, le modèle juge. Le chemin Claude (V8) reste pour `REMY_CERVEAU=cloud`
  et pour une tour sans recherche locale (`REMY_RECHERCHE=off`). Une ancienne
  carte à laquelle Sam répond « non » est respectée (réponse locale sans web).
  « Règles et montants » (seuil, plafond, cotisation, impôts, Urssaf, Acre…)
  ne rendent un message « web » que pour une vraie question (« ? », « quel… »,
  « combien… ») et jamais pour une action (« Ajoute payer les impôts à ma
  liste ») : classé « web », un message ordinaire réveillait la réflexion, et
  en privé la note « pas de recherche web ».
- **Moteurs** (`REMY_RECHERCHE`) : `duckduckgo` par défaut, sans clé — POST sur
  `html.duckduckgo.com/html/` avec des en-têtes de navigateur (sans eux :
  202/503), puis `lite.duckduckgo.com/lite/` si le premier bloque ; une seule
  lecture pour les deux mises en page (liens `result__a` / `result-link`,
  extrait entre un lien et le suivant, redirection `/l/?uddg=` décodée,
  publicités `y.js` écartées). La vérification anti-robot (202, `anomaly-modal`)
  est reconnue : bloqué partout, une erreur claire, et 5 min sans réessayer
  (chaque essai prolonge le blocage). `searxng` : l'API JSON
  (`REMY_SEARXNG_URL`), 403 → « ajoute json à search.formats », moteurs muets
  dits. Toute panne remonte au modèle en message clair, jamais muette.
- **lire_page** : `telechargerSur` du navigateur (même garde anti-SSRF, chaque
  redirection revérifiée), avec un délai total (`signal`) et deux plafonds
  ajoutés en options : 3 Mo reçus (`maxOctets`) et 3 Mo une fois décompressés
  (`maxDecompresse`, au lieu de 4 × pour le navigateur). Le HTML est analysé
  sur 1,5 Mo au plus, et en temps LINÉAIRE : jamais `[^>]*` (une page de « < »
  sans « > » se relisait à chaque « < » — 250 Ko = 56 s de tour gelée, boucle
  d'événements comprise : un `setTimeout` de 15 s n'y peut rien, le calcul est
  synchrone) mais `[^<>]*` ; scripts, commentaires, menus, lignes de tableau
  retirés en un passage (`blocs`, `sansCommentaires`). 1,5 Mo hostiles : moins
  de 250 ms. Texte de `<main>` ou `<article>` s'il porte le contenu, sinon
  `<body>` ; une ligne de tableau reste une ligne (« Prestations de services |
  83 600 € | 77 700 € »), le séparateur posé à l'OUVERTURE de chaque cellule
  (un `<th>` non fermé est du HTML valide : la page officielle des seuils en a).
  Lignes de gabarit (`${…}`, `{{…}}`) écartées ; page presque vide ou pleine de
  gabarits → conseil `browse_page`. 403/429/503 de Cloudflare, DataDome ou
  Akamai → « page protégée anti-robot » (beaucoup de sites, dont legifrance,
  economie.gouv.fr et ameli.fr, refusent un client sans navigateur). Le titre,
  écrit par la page, va DANS le cadre `<matiere_externe>`. 10 000 caractères.
  Date : métadonnées de mise à jour, puis « mis à jour / vérifié le … » dans
  les 1 500 premiers ou les 600 derniers caractères du texte (au milieu d'une
  page d'accueil, c'est la date d'une carte d'article), puis la publication.
  PDF : refus clair.
- **Consigne** (`consigneRecherche`, ajoutée par `lib/glm.js` quand les outils
  sont là ; sinon « dis que tu ne peux pas chercher d'ici ») : chercher sans
  demander dès que c'est récent, chiffré, réglementaire, local ou incertain ;
  sources officielles d'abord (service-public.gouv.fr — l'ancien
  service-public.fr redirige —, urssaf.fr, impots.gouv.fr…) ; un chiffre vient
  d'une page lue dans CETTE réponse ; citer site, lien, date ; « pas trouvé »
  plutôt qu'inventer ; n'ouvrir que des adresses trouvées ou données ; budget
  (`REMY_RECHERCHE_MAX`, `REMY_LECTURE_MAX`). Le paragraphe des outils de
  Claude (`web_search`, `web_fetch`) est retiré du prompt du modèle local
  (`pourModeleLocal`) : il les appelait, l'appel était ignoré, réponse vide.
- **La boucle conclut toujours** (`lib/glm.js`) : autant de tours d'outils que
  le budget d'appels web (recherches + lectures + navigateur, + 2), puis un
  tour SANS outil avec « conclus maintenant » — aussi dès que tous les appels
  d'un tour sont refusés faute de budget. Un appel à un outil non offert (nom
  inventé, conversation privée, tour de conclusion) reçoit une erreur qui
  oriente (« pour chercher : chercher_web »), jamais une exécution : seuls les
  outils OFFERTS à ce tour s'exécutent. Rien d'écrit → une relance sans outil ;
  toujours rien → un message clair (`REPONSE_VIDE`), jamais une bulle vide.
- **Fiabilité sans IA** (`chiffresAVerifier`) : après la réponse, les montants
  (€, k€, %) et années qu'elle avance mais qu'aucune PAGE lue pendant ce tour
  (`lire_page` ou `browse_page`) ne contient sont signalés en une ligne
  (« _À vérifier (absent des pages lues) : …_ »), enregistrée avec la réponse.
  Un chiffre vu seulement dans un extrait de résultat l'est à part (« Vu
  seulement dans un extrait de recherche, page non lue »). Recherche tentée
  mais rien lu (moteur bloqué…) : tous les chiffres sont signalés (« recherche
  impossible, chiffres de mémoire ») — le cas même qui a motivé la demande.
  Aucune recherche tentée : rien n'est contrôlé. Prudent : nombres comparés
  par valeur (1 000 € = 1000 € = 1.000 €, 12,5 % = 12.5%, 77,7 k€ = 77 700 €),
  généreux pour les montants côté sources (« 77 700 » vaut aussi 77 et 700),
  mais un pourcentage doit retrouver un pourcentage (« 50 % » ne passe pas sur
  « plus de 50 salariés », ni « 26 % » sur « 26 février ») ; rien de ce que Sam
  a écrit (ses messages de la conversation, le résumé, sa mémoire), rien dans
  les liens. **Limite** : la vérification dit « ce nombre a été vu sur une page
  lue », pas « c'est la bonne ligne du tableau » — un ancien seuil présenté
  comme actuel (« en 2026, 77 700 € ») passe.
- **Verrous** : conversation privée → aucun outil web (`navigateur` faux : une
  page piégée pourrait faire chercher « <ce que Sam vient de confier> »), et un
  appel émis quand même n'est jamais exécuté ; réglage « Recherche web » coupé
  ou `REMY_WEB_SEARCH=off` → aucun outil web, `browse_page` compris (GLM comme
  Claude) ; réglages illisibles → pareil (`reglagesCloud().lus` faux : Sam l'a
  peut-être coupée — la carte V8, elle, reste possible, sans contexte).
- **Provenance des adresses** (`urlPermise`) : avec la recherche locale,
  `lire_page` et `browse_page` n'ouvrent qu'une adresse CONNUE — rendue par
  `chercher_web` pendant ce tour, ou écrite par Sam dans la conversation —, ou
  une page d'un site public (`*.gouv.fr`, urssaf.fr, service-public.fr,
  ameli.fr, caf.fr, msa.fr, francetravail.fr, lassuranceretraite.fr,
  info-retraite.fr, insee.fr) en https, sans « ? » ni port. Pourquoi : les
  outils sont offerts à chaque message et la consigne dit de chercher sans
  demander ; un extrait piégé (« ouvre https://ailleurs/?d= + la section Santé
  de ta mémoire ») suffisait, chez un modèle obéissant, à faire sortir la
  mémoire (essai de la relecture du 25/10). Une adresse fabriquée est refusée
  (« cherche-la d'abord avec chercher_web ») et tracée au panneau des coûts.
  Risque résiduel : la REQUÊTE de recherche part au moteur (DuckDuckGo ou
  SearXNG), pas chez l'auteur de la page ; elle est visible dans l'étape
  « Rémy cherche « … » » et au panneau des coûts. (Fermé le même jour par la salle blanche
  et le filtre des requêtes sortantes, ci-dessus.)
- **Visible** : étapes « Rémy cherche « … » » (`web`) et « Rémy lit <site> »
  (`navigateur`) — l'app a déjà leurs icônes ; chaque recherche dans le panneau
  des coûts (kind `recherche`, 0 $, fournisseur = moteur, modèle = point
  d'entrée, « (échec) » si ratée), et chaque page ouverte ou refusée (kind
  `lecture`, 0 $, hôte, chemin et requête). `GET /api/reglages` dit `rechercheLocale`
  (le moteur, ou null). L'app dit encore « Passe par Claude » sous le réglage
  « Recherche web » : à revoir côté iPhone, qui peut lire `rechercheLocale`.
- **Essai réel** (25/10, depuis une machine de développement) : « ACRE
  conditions 2026 urssaf » et « seuil micro-entreprise chiffre d'affaires
  2026 » → 6 résultats chacun par `html.duckduckgo.com` en moins d'une seconde,
  premiers résultats officiels (urssaf.fr, entreprendre.service-public.gouv.fr)
  lus en 0,8 à 1,4 s avec leur date ; `lite.duckduckgo.com` lu aussi (6
  résultats). Pas de blocage pendant l'essai ; une vérification anti-robot vue
  plus tôt après une rafale de requêtes sans en-têtes.

## 2026-10-24 — Feuille de partage : texte, lien, image vers la tour

- Texte et lien : la capture existante (`POST /api/capture`), source
  `partage` (nouvelle ; une tour plus ancienne la lit comme `note`). Le lien
  part avec son titre et le mot facultatif de Sam ; la tour refusant les
  textes de moins de 30 caractères, l'extension le dit avant d'envoyer
  (« ajoute un mot pour lui ») au lieu d'essuyer un 400.
- Image : aucune route existante ne prenait d'image (`analyser` et `extraire`
  lisent du texte), d'où `POST /api/capture/image` (capacité `partage-v1`).
  L'iPhone réduit l'image (ImageIO, 1600 px, JPEG sous 1,5 Mo) et lit son
  texte lui-même (Vision, hors ligne) : la tour ne voit jamais d'appel à un
  service d'image. Elle vérifie le format dans les octets (JPEG/PNG, 3 Mo au
  plus), range l'image dans le coffre (`Captures/Images`, affichée dans la
  note de capture, nommée comme l'image pour que deux images du même jour ne
  s'écrasent pas) et distille le texte lu + le mot de Sam comme une capture,
  avec le **modèle local seulement** (`prive`) : une capture d'écran peut
  montrer n'importe quoi. La capture garde `prive` : la réflexion de la nuit
  qui la relit passe alors au modèle local seulement. Sans texte, l'image est
  rangée sans appel au modèle. Le lien et le texte partagés avec l'image
  (`lien`, `joint`) partent avec elle.
- Tour pas encore à jour (404 sur la route d'image) : rien ne part (la capture
  ordinaire ne garantit pas le modèle local) ; « mets ta tour à jour », et
  « Copier ». L'iPhone attend 200 s, plus que les 180 s laissées au modèle
  local : pas de faux « vérifie Tailscale » ni de doublon au « Réessayer ».
- Erreurs (`EchecPartage`) : pas connecté (« Ouvre Rémy une fois »), 401
  (« reconnecte-toi »), tour injoignable (« vérifie Tailscale »), refus de la
  tour (son message). Toujours « Copier » (texte et image au presse-papiers).
  Le reçu : « J'ai compris. Classé. » si la mémoire a bougé, « Image rangée. »
  pour une photo sans texte (« Image reçue. » si la tour ne garde pas les
  images), « Gardé, pas encore classé. » sinon ; + le détail.

## 2026-10-24 — Rémy hors de l'app : activité en direct, widgets, Siri

- **Un seul choix, dans le cœur** : `ApercuMaintenant` (tâche en cours, sinon
  la suivante, sinon « à faire » ; copie datée si la tour ne répond pas, et
  « injoignable » si la copie est d'un autre jour) sert au widget
  « Maintenant » et à Siri ; `SuiviActivite` décide démarrer / mettre à jour /
  terminer pour l'activité en direct. Testés sous Linux (`HorsAppTests`).
- **Activité en direct sans push** : l'app la démarre (« Commencer », où que
  ce soit, via `TableauModel.surCommencee` ; ou seule quand une tâche commence,
  réglable), la suit toutes les 15 s tant qu'elle est ouverte, et la ferme
  quand la tâche est cochée ou finie. `staleDate` = fin prévue : app fermée,
  iOS affiche « Temps écoulé ». Les boutons sont des `LiveActivityIntent` :
  exécutés dans l'app (lancée en arrière-plan au besoin), ils appellent les
  mêmes gestes que l'app (`terminer` avec sa file d'envoi et son délai,
  `prolonger` en durée absolue, annulables depuis l'historique). Pour que
  l'extension puisse construire les boutons et l'app les exécuter, les
  intentions sont dans `ios-native/Intentions/`, compilé dans les deux cibles ;
  l'app s'y branche par `Raccourcis` (RemyCore), nil dans l'extension.
- **Widget « Maintenant »** : une lecture de la tour prépare une entrée par
  borne (débuts et fins des 6 h suivantes) et relit au bout de 15 min. Sa copie
  hors ligne vit dans le conteneur du widget (pas de groupe d'app).
- **Siri « Noter dans Rémy »** : Siri n'attend que quelques secondes, la
  distillation peut prendre une minute. La tour accepte `differe: true` : elle
  répond 202 dès la capture validée, puis l'absorbe (même code qu'avant,
  `absorberCapture`, texte gardé dans tous les cas). Source « siri » : 3
  caractères suffisent (30 pour les autres). Capacité `capture-siri-v1`.
- **Contrôle iOS 18** : le point d'entrée des widgets choisit le paquet selon
  la version (`WidgetsRemy18` avec le contrôle, `WidgetsRemy` sinon).
- **Relecture** : un bouton de l'activité touché deux fois n'agit qu'une fois
  (tâches « occupées » ; sinon « +15 min » doublé affichait 30 min quand
  Motion n'en recevait que 15 de plus), et le suivi de l'app ne touche pas à
  l'activité pendant qu'un bouton agit (il fermait « Fait » sous les doigts).
  Le suivi ignore aussi la copie du dernier lancement tant que la tour n'a pas
  été relue : elle ignore un « Commencer » fait depuis, et fermait l'activité.
  L'app ouverte recharge le widget « Maintenant » quand son aperçu change
  (`WidgetsAJour`, 5 s après, gratuit au premier plan) et tous les widgets à
  la connexion ou à la déconnexion. `Raccourcis.app` est une référence forte :
  lancée en arrière-plan pour une intention, l'app n'a pas de scène.

## 2026-10-24 — Extensions iPhone : un trousseau partagé, pas de groupe d'app

- Deux extensions embarquées dans l'app : `RemyWidgets` (WidgetKit,
  `com.pingureep.remy.widgets`) et `RemyPartage` (feuille de partage,
  `com.pingureep.remy.partage`). Même version que l'app (TestFlight l'exige),
  même signature automatique ; `scripts/asc-register-bundle.mjs` enregistre les
  trois identifiants (idempotent).
- Pas de groupe d'app (App Groups) : Apple ne permet pas d'enregistrer la
  capacité par l'API, et le build TestFlight de nuit échouerait. Le partage
  passe par un **trousseau partagé** : `keychain-access-groups =
  $(AppIdentifierPrefix)com.pingureep.remy`, couvert par tout profil de
  l'équipe. C'est aussi le groupe par défaut de l'app avant ce changement : le
  jeton d'appareil déjà rangé reste lisible, rien à refaire sur l'iPhone.
- L'app recopie l'adresse de la tour dans le trousseau (service
  `remy.adresse-tour`, `AfterFirstUnlockThisDeviceOnly`) au démarrage et à la
  connexion, l'efface à la déconnexion (`TrousseauPartage.publier`). Les
  extensions **lisent seulement** : `TrousseauPartage.systeme.client()` rend un
  `ClientAPI` (adresse + jeton, coffre en lecture seule : un 401 n'efface pas
  le jeton de l'app) ou « Ouvre Rémy une fois pour te connecter ».
- Liens `remy://capture` (la capture), `remy://aujourdhui|remy|projets`
  (l'onglet) : `LienRemy` dans le cœur, `.onOpenURL` dans l'app. La capture
  attend les onglets et ferme d'abord la feuille ouverte.
- `NSSupportsLiveActivities` posé dans l'app (les activités en direct viennent
  ensuite).
## 2026-10-24 — Parcours joués sur le simulateur (RemyParcours)

Les captures de `ios-native.yml` montrent des écrans figés, ouverts par des
variables de démo ; rien n'y prouve qu'un geste mène au bon écran. La cible
`RemyParcours` (XCUITest) joue de vrais parcours : se connecter, terminer ou
prolonger la tâche en cours, capturer, ajuster puis accepter une proposition de
Rémy, la tour qui s'éteint en plein usage… Chaque étape attend ce que l'écran
doit montrer, le capture (« P03-02-et-maintenant ») et note gestes et temps.

- **Tour pilotée** (`tour-pilote.mjs`) : faux services + `server.js`, remis à
  zéro avant chaque parcours (données de démo, journée recalée sur maintenant),
  coupés ou relancés par le test lui-même — en TCP brut (Network) : l'ATS du
  lanceur de tests ne s'en mêle pas. Un petit cerveau de conversation répond en
  flux et propose une tâche (outil `motion_proposer`) ; le reste va au faux
  modèle de la CI.
- **Un défaut vu n'est pas corrigé par le parcours** : il reste un échec attendu
  (`XCTExpectFailure`) avec sa note, repris dans le résumé. Le test reste vert ;
  le jour où l'app change, la note se relit.
- **Identifiants d'accessibilité** seulement là où le libellé ne suffit pas
  (onglets, « + », Terminer / Gérer, champ et genres du « + ») : rien ne change
  à l'écran ni pour VoiceOver.
- **Schéma « Remy » écrit en clair** dans `project.yml` : déclarer le schéma
  `RemyParcours` suffit à empêcher Xcode de créer les autres tout seul, et
  `ios-native.yml`, les prototypes et l'archive TestFlight appellent
  `-scheme Remy`. `ios-parcours.yml` échoue s'il disparaît.
- `workflow_dispatch` seulement : une minute macOS compte pour dix.

## 2026-10-25 — Quatre défauts relevés par les parcours, corrigés

- **Confirmation après une feuille** : chaque copie de `ToastView` (l'écran et
  ses feuilles) efface le message à son heure. La feuille refermée annulait sa
  tâche, `try?` avalait l'annulation et effaçait aussitôt. Une tâche annulée
  n'efface plus rien : la copie de l'écran dessous garde le message et son
  « Annuler » toute leur durée. Rappel daté : l'autorisation d'iOS est demandée
  avant la confirmation, qui ne s'use plus derrière la question du système.
- **Un jour sans heure n'est pas un créneau** : `AnalyseDate` dit si une heure
  a été dite (`heureDite`). Une action claire avec un jour seul devient une
  tâche à échéance (ce jour-là à 23 h, comme `Format.echeanceDans` : Motion la
  place avant) ; un rappel, c'est une heure dite ou « rappelle-moi ». Changer
  le genre à la main garde la date : le « + » envoie l'échéance avec la tâche.
- **Proposition sous le clavier** : la carte arrive sans nouveau mot ni
  nouvelle ligne, donc rien ne faisait descendre le fil. À son arrivée, le
  clavier se range (le brouillon reste) et le fil descend au bas de la carte,
  sauf si Sam est remonté lire.
- **Nouveautés** : une feuille prend des entrées entières tant qu'elles tiennent
  en 6 pages (au moins une), ne marque vues que celles-là, et ne revient pas
  dans le même lancement : la suite attend le lancement suivant.
- Dans `RemyParcours`, un constat corrigé devient `verifier(…)` : un échec
  rouge, avec sa capture, s'il revient (`auditerCibles(…, strict: true)` pour
  un écran déjà à 44 pt).
- **Parcours indépendants de l'heure** : la journée de démo a des rendez-vous à
  heure fixe, la tâche en cours suit l'heure du run. Joués vers 17 h, « Point
  hebdo » prenait la carte « Maintenant » (plus de « Terminer » : six parcours
  rouges) et le déjeuner était passé (P12). Les faux services décalent ce qui
  chevauche la tâche en cours juste après elle ; P12 part de la ligne « Toute la
  journée », présente à toute heure.
- **La carte « Maintenant » sous le pli** (build 37) : l'échéance menacée et
  l'offre du briefing passaient au-dessus. Le défilement automatique de XCUITest
  ratait « Terminer » (toucher pendant l'élan) : `amenerDoucement` défile sans
  élan avant de toucher.

## 2026-10-25 — Contre-relecture des quatre correctifs, et la carte « Maintenant »

- **Aujourd'hui** (validé par le propriétaire) : le conseil du moment et la
  carte « Maintenant » d'abord, comme avant le build 37 ; l'échéance menacée,
  l'offre du briefing et le bilan du soir juste en dessous, aucun retiré. Le
  conseil reste collé à la carte : il parle de la tâche en cours. P02 vérifie
  que la carte et « Terminer » tiennent au-dessus des onglets sans défiler.
- **Confirmation du « + » (Tâche)** : `noterTache` attendait la relecture de la
  journée (jusqu'à 30 s sur la tour) avant que la feuille se ferme ; les 6 s
  du message s'usaient dessous. Elle rend la main tout de suite, la journée se
  relit derrière (`apresGesteSansAttendre`). Prouvé par un test du cœur (tableau
  de bord retardé de 3 s) : la tour de démo, elle, répond depuis son cache
  après une écriture, la retarder dans les faux services ne prouverait rien.
- **Échéance d'un jour sans heure** : calculée sur le jour dit (23 h), plus sur
  le 9 h posé pour un rappel. « vendredi », dit un vendredi à 10 h, c'est ce
  soir ; il ne vise la semaine suivante qu'après 23 h. « aujourd'hui » dit à
  23 h 30 : jusqu'à 23 h 59, jamais une échéance passée. Le rappel sans heure
  garde son comportement (vendredi suivant à 9 h).
- **Le titre d'une tâche** (`GenreCapture.texte`) : la date ne s'en retire que
  si elle était au bout de la phrase, et si ce qui reste ne finit pas sur un
  mot de liaison (« Relire le compte rendu de »). Sinon la phrase entière part,
  et l'échéance avec. Une tâche forcée qui avait une heure garde cette heure
  dans son titre. L'aperçu montre le titre exact avant l'envoi. Choix prudent :
  une date au milieu reste dans le titre plutôt que de risquer une phrase cassée.
- **L'analyseur de dates** : l'action se lit aussi sans la date (« Demain,
  appeler le plombier » est une tâche) ; « à 14 heures », « demain soir »,
  « lundi après-midi », « à 3h de l'après-midi », « dans 1h30 », « dans une
  heure », « dans 2 semaines », « dans 3 jours à 14h », « le 30 oct »,
  « lundi 2 novembre » ; une durée n'est pas une heure (« 2h de studio »,
  « Hugo a 2h de route ») ; « idée : » et « projet » passent avant la date ;
  dictée sans apostrophe (« rappelle moi d appeler »).
- **Hors ligne** : une création de tâche n'a pas de file d'envoi. Une phrase
  datée qui ne part pas propose « Garder en rappel » dans le message (le
  libellé du bouton d'un `MessageBas` n'est plus toujours « Annuler ») : le
  rappel du carnet, gardé sur l'iPhone, comme avant le 25/10.
- **Nouveautés** : « Plus tard » ou la feuille balayée ne marquent vues que les
  entrées dont une page a été affichée (`pageVue`). Reprise unique
  (`nouveautes.reprise37`) : le build 37 coupait sa feuille à 6 pages
  (« partage », « hors-app ») mais marquait vue toute la série 3 ; le reste
  de la série redevient nouveau une fois. Revoir un tutoriel coûte moins qu'en
  perdre un.
- **Proposition de Rémy** : le clavier ne se range plus si Sam a commencé à
  écrire (ni sa dictée) ; le fil descend seulement. Le second défilement ne
  ramène plus en bas un Sam qui a posé le doigt pour remonter.

## 2026-10-25 — Capture hors ligne : une vraie file d'envoi, et des échéances larges

- **File d'envoi des captures** (`RemyCore/EnvoiCaptures.swift`, décision du
  propriétaire) : remplace « Garder en rappel ». Une tâche, une idée,
  « Retenir » ou un dossier noté avec le « + » devient une `Commande`
  (`.capture(CaptureFigee)`) : genre, titre, échéance figés au moment de la
  capture, écrite sur le disque AVANT de partir. Feuille ouverte : envoi tout
  de suite ; réseau coupé → « Pas de réseau : … partira dès que Rémy sera
  joignable » avec « Annuler », la feuille se ferme. iPhone sans aucun réseau
  (`horsLigne`) : rien n'est tenté. Elle repart au retour du réseau, au premier
  plan, au lancement, et chaque minute (`TableauModel.envoyerEnAttente`) ;
  plusieurs envoyées d'un coup : un seul message « Envoyé : N captures… ».
- **Fichier à part** (`captures.json`, pas `envoi.json`) : un build plus
  ancien réinstallé (TestFlight › Builds précédents) ne sait pas décoder le
  nouveau cas ; dans le même fichier, il perdait toute sa file, coches comprises.
- **Jamais deux fois** : l'identifiant de la capture part avec elle. Tâche :
  `idCommande` (chaîne d'écriture du Lot 0, `propositions-v1`) — vérifié contre
  la tour de démo, un renvoi après un redémarrage rend le même résultat et le
  faux Motion n'a qu'une tâche. Idée et dossier : écrits par leur identifiant
  (`PUT /api/dossiers/<id>`, note `id`), un renvoi réécrit la même ligne.
  Retenir : nouveau `idCapture` (capacité `capture-idempotente-v1`) — la tour
  garde la réponse dans la table `commandes` (source `capture`, aucune
  migration) et la rend telle quelle (`rejoue: true`), sans rappeler le
  modèle ; deux envois simultanés attendent la même absorption ; un refus
  (400, 502) n'est pas retenu, il se retente. Tour sans la capacité : envoi
  unique — la tentative est notée AVANT de partir ; coupée en route, la
  capture est « peut-être déjà reçue » et attend Sam (« Renvoyer »), jamais
  renvoyée à l'aveugle.
- **Refus** (la tour ou Motion) : feuille ouverte, le texte reste dans le champ
  et rien n'attend ; partie plus tard, elle reste dans la liste avec sa raison
  (`raison`), ne repart pas seule, « Renvoyer » ou « Retirer » (avec
  « Annuler »).
- **Visible** : en tête d'Aujourd'hui, « N en attente d'envoi » (ou « à
  revoir »), toucher = la liste (`FileEnvoiVue`) : texte, échéance ou endroit,
  état, « Envoyer maintenant », « Retirer », « Renvoyer ». Dans le « + »,
  quand Rémy est déjà su injoignable : « ce sera gardé sur l'iPhone ». Les
  rappels et les listes, déjà locaux, ne changent pas. Parcours P21 : tâche
  notée tour coupée, ligne « 1 en attente d'envoi », tour rallumée, retour au
  premier plan, « Envoyé : … », une seule tâche dans le faux Motion
  (`POST /compter` du pilote).
- **Échéances larges** (`AnalyseDate`, décisions du 25/10) : « cette
  semaine », « avant / d'ici la fin de la semaine », « dans la semaine » →
  dimanche 23 h (semaine lundi → dimanche ; dimanche soir passé 23 h : 23 h 59) ;
  « la semaine prochaine » → le dimanche suivant. « fin octobre », « fin du
  mois », « avant la fin du mois (prochain) » → dernier jour du mois, 23 h ;
  mois passé → l'an prochain. « avant le 3 (novembre, /11) » → la veille,
  23 h (« avant » est strict ; la veille déjà passée → ce soir) ; « pour / d'ici
  le 3 », « jusqu'au 3 », « le 3 » → le 3. Sans mois : le prochain 3, ce mois-ci
  compris (« le 31 » saute les mois sans 31). « le 3 » seul ne se lit qu'en fin
  de phrase ou devant une heure : « Visiter le 2 pièces », « Appeler le 06… »
  ne sont pas des dates. Un jour de la semaine dit en plus l'emporte (plus tôt,
  jamais raté). « début / mi- / courant novembre », « en novembre » : rien, le
  flou reste dans le titre. Le titre suit la règle du 25/10 (la date ne part
  que si elle était au bout) ; « Avant vendredi, … » perd aussi son lien en tête.
- **Recherche web** : `GET /api/reglages` dit `rechercheLocale` (le moteur, PR
  #17) ; présent, Réglages dit « Rémy cherche lui-même sur le web
  (DuckDuckGo), sans passer par Claude. », cache « Envoi de contexte au
  cloud » (sans objet), et Réglages › Modèle ne dit plus que Claude sert aux
  recherches (capacité `recherche-locale-v1`). Absent : les anciens textes.
  Nouveautés série 3 : « Rémy cherche sur le web » (`recherche-locale-v1`) et
  « Noté sans réseau, envoyé ensuite ».

## 2026-10-25 — Contre-relecture de la capture hors ligne

- **Panne passagère ≠ refus** (`NatureEchec`, `EnvoiCaptures.swift`) : 502
  (Rémy arrêté derrière Tailscale Serve), 503 (base indisponible), 429, 408,
  et un résultat Motion `ok:false` de nature quota / serveur / délai / réseau
  (nouveau champ `nature` du résultat, `lib/motion.js` ; une tour plus ancienne
  est lue à son « réessaie ») : la capture reste, sans raison, et repart seule
  à 1, 2, 5 puis 15 min (`reports`, `partApres`) ; la liste dit « Dernier
  essai : … ». Feuille ouverte : gardée, la feuille se ferme. « Envoyer
  maintenant » n'attend pas l'heure. Sans réponse nette (coupure, 500, 504,
  réponse illisible) : comme une coupure. Seul un vrai refus (400, 404, 409…)
  attend Sam. Côté tour, renvoyer la même clé après un échec la refait une
  fois (`test/capture-passagere.test.mjs`).
- **Retirée pendant la vidange** : la boucle relit la file avant chaque
  envoi, `envoyerCapture` vérifie que la capture y est encore.
- **401** : la session refusée n'efface plus les captures
  (`vider(garderCaptures:)`), la vidange s'arrête au premier refus, le
  message le dit et l'écran de connexion compte les captures (le nombre, pas
  le texte). Seule la déconnexion voulue les efface.
- **« ne partira pas »** n'est dit que si aucun envoi n'est resté sans
  réponse ; sinon « Retirée de la file… peut-être déjà arrivée : vérifie
  dans Motion ». Une réponse nette de la tour (même clé) lève le doute.
- **Tour ancienne** (Retenir sans `capture-idempotente-v1`) : le doute
  (`peutEtreRecue`) est écrit AVANT l'envoi avec la tentative ; l'app tuée en
  route, la capture propose « Renvoyer ».
- **Rémy déjà su injoignable** : le « + » garde la capture sans essayer, la
  feuille se ferme, la file l'essaie derrière. Sinon un seul essai court
  (30 s, sans rejeu), puis la file avec la même clé — plus 2 × 150 s
  feuille ouverte.
- **Échéance déjà passée à l'envoi** : envoyée telle quelle, et dit (« son
  échéance … était déjà passée : elle y est en retard »), dans la liste aussi.
- **captures.json relu élément par élément** : un illisible est mis de côté
  (`captures-illisibles.json`, ajouté, jamais écrasé) et compté.
- **Dates** : ponctuation après le numéro (« avant le 3. », « Avant le 3,
  … » : Whisper ponctue) ; « vendredi de la semaine prochaine » ; « début /
  milieu / mi- (de la) semaine prochaine » restent des flous ; « le 20 du
  mois prochain » ; « avant le 3 à 14h » vise le 3 à 14 h (la veille seulement
  sans heure) ; « d ici », « jusqu a », « au plus tard » ; « Avant la réunion,
  … » garde son « Avant » (le lien part avec la date, pas en tête) ; « Appeler
  le 15 », « pour le 10 km », « pour le 5 à 7 » ne sont pas des dates ;
  « Rappelle-moi le 3 d'appeler… », « le 3 dans la matinée » le sont. Un
  rappel du jour, 9 h passé, sonne à l'heure pleine suivante. L'aperçu montre
  l'année quand ce n'est pas celle-ci (« fin octobre » dit le 1er novembre).
  « Nouveau rappel » (Carnet) prend le texte comme le « + ». « avant mardi »
  reste mardi (veille stricte : dates chiffrées seulement, à trancher).
- **Parcours P22** : `POST /panne` du pilote (502 à tout sur le port de la
  tour) ; tâche gardée, « Dernier essai : Erreur 502 », pas de « Renvoyer »,
  « Envoyer maintenant », une seule tâche dans le faux Motion.

## 2026-10-18 — Dépôt public, rien de personnel dedans

- **Pourquoi** : CI macOS gratuite sur un dépôt public. Le code ne doit
  identifier personne : l'ancien dépôt privé a été repris avec un historique
  neuf, sans la constitution, les décisions, les specs ni les docs de déploiement.
- **Le prénom** de la personne accompagnée vient de `REMY_PRENOM` (`lib/profil.js`,
  « Sam » par défaut, fictif). Dans les chaînes envoyées aux modèles : `${PRENOM}`.
  La tour lance `node --env-file=remy.env`, donc les consignes construites au
  chargement des modules le voient. Test : `test/profil.test.mjs`.
- **Le vocabulaire de dictée** (`REMY_VOCABULAIRE`) s'ajoute à une liste générique.
- **La roadmap** est lue dans `REMY_PRIVE` (`.remy\prive`), plus dans le dépôt.
- **L'adresse de la tour** n'est plus une constante de l'app : saisie une fois
  (écran « L'adresse de ta tour », vérifiée par `/api/version`) puis gardée dans
  les `UserDefaults`, ou inscrite à la compilation (`RemyAdresseTour`, depuis le
  secret `REMY_ADRESSE_TOUR`). Le jeton d'appareil et les cookies sont rangés par
  nom d'hôte : retaper la même adresse garde la session.
- **Vérifier l'adresse sans session** (19/10) : une tour avec mot de passe ne
  rend à `/api/version` que `{api, appMin}`. L'écran décodait la version complète
  et prenait cette réponse pour « pas de réponse » ; la CI ne le voyait pas (serveur
  de démo sans mot de passe). `ClientAPI.tourRepond()` ne demande que `api`.
- **Tests et démo** : personnes, lieux et projets fictifs, cohérents entre la
  démo (`ios-native/ci/`) et les tests.
- **Numéros de build** : l'ancien dépôt s'est arrêté au build 15 ; le workflow
  TestFlight ajoute 15 au numéro d'exécution.

## 2026-10-19 — Corriger la dictée depuis l'app

- Surligner des mots dans le champ de saisie → « Corriger la dictée » (menu de
  sélection du `UITextView`) → une bulle demande le bon mot → la tour transmet à
  Dictée Locale (`POST /api/dictee/correction` → `127.0.0.1:8771/v1/vocabulaire/corrections`),
  qui crée une règle « entendu → voulu » **active tout de suite** (une correction
  tapée exprès n'est pas un accident, contrairement à la fenêtre de relecture qui
  attend de la voir deux fois). Un nom propre rejoint aussi les termes favorisés.
- Dictée Locale compare désormais les règles sans accents : une règle apprise sur
  « Rémi » s'applique aussi à « rémi ».
- Capacité `dictee-correction-v1` ; une Dictée Locale trop ancienne répond 404 et
  l'app le dit (« mets-la à jour »). Rien ne sort de la tour.

## 2026-10-19 — Vocaux longs : plus rien ne se perd

- **Constat** : un vocal de ~2 min parti tout seul puis perdu. Trois causes :
  plafond de 3 min qui envoyait d'office (vieille limite Vercel de 4,5 Mo),
  écran non maintenu allumé pendant la dictée (verrouillage = micro coupé),
  et 90 s pour transcrire quelle que soit la longueur (Dictée Locale transcrit
  puis relit : un vocal long dépasse).
- **Maintenant** : plafond 15 min, dernière minute affichée ; écran allumé tant
  que la dictée tourne ; délai tour = 90 s + la durée du vocal, iPhone = 120 s +
  la durée (la tour répond d'abord, avec la vraie raison) ; corps accepté jusqu'à
  24 Mo sur la tour (4,5 Mo sur Vercel).
- **Vocal qui ne part pas** : gardé **en mémoire** (jamais sur le disque, oublié
  à la déconnexion ou app fermée), au-dessus du champ : « Renvoyer » ou la
  poubelle. Micro coupé par le système ou app quittée en pleine dictée : même
  chose, rien ne part tout seul.

## 2026-10-19 — Plantage du micro (retour TestFlight, build 19)

- **Journal** : `EXC_BAD_ACCESS (SIGSEGV)` sur un fil d'AudioToolbox,
  `objc_loadWeak` ← `AudioRecorderAQInputCallback` : la file audio d'un
  `AVAudioRecorder` livrait encore un tampon après `stop()`, alors que l'app
  venait de libérer l'enregistreur (dictée validée, annulée, ou tour d'appel).
- **Correctif** : `MicroiPhone.retirer` arrête l'enregistreur et le garde en vie
  3 s avant de le lâcher (dictée, appel, interruption, plafond).
- **Relevé des retours** : job `retours` de `ios-testflight.yml` (voir
  `docs/ios.md`), désormais fait avant chaque envoi.

## 2026-10-19 — La barre d'étapes du chat (etapes-v1)

- Pendant une réponse, la tour envoie ses étapes en `status` (compatible avec
  les apps qui ne lisent que `text`) : `cle` (contexte, choix, modele,
  reflexion, motion, web, navigateur, proposition, budget, secours, ecrit), `t`
  (ms depuis le début) et, pour la réflexion du modèle local, un `detail` : un
  extrait d'une ligne, au plus toutes les 1,5 s (`lib/etapes.js`). Jusqu'ici la
  réflexion n'était jamais montrée ; l'extrait n'est ni enregistré ni envoyé
  ailleurs que dans l'app de la personne.
- L'app : une barre sous la réponse (étape en cours, chrono à la seconde) ; un
  appui déroule les étapes, leur durée et l'extrait. La dernière réponse garde
  « Réponse en 14 s » pour savoir pourquoi elle a pris du temps.

## 2026-10-19 — Conversations importées : privées d'office

- **Faille** : une conversation importée (ChatGPT, Claude) n'était pas privée :
  elle entrait dans la réflexion de nuit, et « Continuer avec Rémy » pouvait la
  faire passer par Claude quand le secours est activé.
- **Correctif** : import marqué `prive` ; les imports antérieurs le deviennent à
  la lecture (`store.getConversation` / `listConversations` : `origine` ⇒ privée).
  La réflexion de nuit garde les imports (encadrés) mais passe alors `prive` à
  `fournisseurDeFond`, qui refuse tout repli sur Claude (`PRIVE_DE_FOND`) :
  modèle local ou rien. Les conversations rendues privées par l'utilisateur
  restent hors de la réflexion, comme avant.

## Sessions Claude Code gardées (claude-retention.ps1)

- Claude Code efface ses sessions au bout de 30 jours (`cleanupPeriodDays`).
  `scripts/claude-retention.ps1` (lancé par l'installeur de la tour) pose 3650
  jours, ne touche qu'à cette clé, copie le fichier avant, ne réécrit jamais un
  JSON illisible. `scripts/audit-sources-tour.ps1` : audit en lecture seule des
  sources de sessions (rien que des structures et des hachages).

## 2026-10-19 — Mémoire de projets, lot B : lire les sessions Claude Code

- `lib/connaissances/` : lecture **seule** des sessions (`~/.claude/projects`,
  `CLAUDE_CONFIG_DIR`), curseur par fichier (inode, octet lu, empreinte des
  4 derniers Ko : un fichier réécrit est relu, une ligne en cours d'écriture
  attend), lignes de plus de 4 Mo sautées, pause tous les 500 enregistrements.
- Ne devient « passage » que le dialogue : texte tapé (fil principal, ni méta,
  ni commande, ni résultat d'outil, ni notification), un long collage marqué
  `colle`, le texte de l'assistant (jamais sa réflexion ni ses outils), les
  résumés de compaction (`resume`). Sous-agents et sessions `sdk-cli`
  (« claude -p » : Rémy, titres de T3…) exclus ; Rémy coupe en plus son propre
  historique (`CLAUDE_CODE_SKIP_PROMPT_HISTORY`).
- Secrets masqués en mémoire avant toute écriture (`masquage.js` : préfixes de
  clés, JWT, PEM, URL avec identifiants, « mot de passe : … », valeurs de
  remy.env).
- `connaissances.db` (à côté de remy.db, séparée) : sources, fichiers,
  projets (dossier normalisé, worktree T3 ramené au dépôt), conversations,
  passages + FTS5 sans accents, journal des lectures. **En clair sur le disque**
  (pas de BitLocker, choix du propriétaire) : dit dans l'état, jamais simulé.
- Source **coupée par défaut** (accord dans l'app ou `REMY_SOURCE_CLAUDE_CODE=on`,
  `=off` l'emporte) ; `REMY_CONNAISSANCES_PROJETS` limite aux projets dont le
  dossier contient l'un des mots (réglé sur la tour seulement). Lecture toutes
  les 30 min (job `connaissances-sync`, circuit « projets »), sans IA.
- Routes : `GET /api/connaissances`, `PUT …/sources`, `POST …/synchroniser`,
  `GET …/chercher?q=` (extraits + session + uuid pour citer), `DELETE
  …/sources/claude-code` (purge). `scripts/connaissances-etat.mjs` : l'état vu
  de la tour, `--lire` pour lire tout de suite.
- Lot C (à venir) : extraction des connaissances par GLM local, fiches
  `Projets/` dans le coffre, bloc « Projets » dans le chat (conversation passée
  en privé).

## 2026-10-24 — Ce qui casse à J+30 (usage intensif simulé)

Une tour de démo isolée a rejoué 30 jours d'usage intensif (669 captures, 457
articles, 169 rappels). La tour tient (ni fuite ni dérive) ; c'est
l'accumulation qui casse. Corrigé :

- **Plafonds du carnet** : ils ne comptent que ce qui reste à faire (articles à
  prendre, rappels pas faits). Une coche n'est jamais refusée (avant : 409 à
  500 lignes, dont 405 « pris »). Purge **douce** (récupérable) des pris de
  plus de 7 jours et des rappels faits de plus de 30 jours : job `carnet-purge`
  la nuit, et quand une liste grossit. « Retirer les pris » en une requête
  (`POST /api/listes/:id/retirer`, `carnet-lot-v1`).
- **Doublons à l'entrée** : même clé que l'anti-doublon de Motion (sans
  accents ni casse, lettres et chiffres seulement), même liste, pas fait →
  rien de recréé. L'iPhone vérifie sur sa copie ; la tour aussi (copie pas à
  jour, deuxième appareil) et rend `dejaLa: [{id, existant}]`. L'iPhone fond
  alors le fantôme dans l'existant, et les écritures encore en file visent
  l'existant (cocher le doublon coche l'original).
- **« Déjà dans Motion »** : `ok: true, dejaLa: true`, état `deja_la`, plus
  jamais compté comme échec. Les cartes rouges et lignes d'historique d'avant
  sont relues ainsi (texte « existe déjà dans Motion »), côté tour comme côté app.
- **Propositions périmées** (`propositions-perimees-v1`) : plus vieilles que
  `peremptionJours` (réglage, 7 par défaut) ou dont une date est passée (un
  rendez-vous dès son heure, une échéance les jours d'avant). La carte le dit ;
  « Oui » rend 409 `perimee` tant que Sam n'a pas confirmé (`confirmer: true`).
  L'âge vient de `creeA` (nouvelles cartes) ou, à défaut, du dernier message du
  fil (une borne sûre). Un ajustement remet la carte à neuf.
- **Règles** : une règle identique (même tâche, un mot en commun) est rendue
  telle quelle ou complétée de ses mots nouveaux ; une seule action par
  événement et par tâche, même avec des doublons d'avant.
- **Historique** (`historique-v2`) : `?avant=<ts>&filtre=echouee|annulee|deja_la`,
  réponse `{ entrees, suite }` ; une page lit au plus 5 000 lignes.
- **Rangement des rappels** : les 60 plus récents (avant : les 60 premiers par
  date), un exemplaire par texte.
- **Brouillon du « + »** : gardé sur l'iPhone (UserDefaults, une semaine),
  effacé dès que la capture est rangée.
- **Tâches rangées par lots** : une capture de 5 tâches (ou des rappels
  devenus tâches) part en UNE écriture par lot de 6. La tour relit Motion une
  fois par lot au lieu d'une fois par tâche : 6 requêtes Motion au lieu de 10
  pour 5 tâches, sous le quota (12/min) au lieu d'une attente d'une minute.

Revue contradictoire, corrigé dans la foulée :

- **Rappels** : même texte ET même jour (heure de Sam), ou l'un des deux sans
  date, font le même rappel. Le loyer du 1er novembre et celui du 1er décembre
  en font deux (avant : le second disparaissait, notification comprise) ;
  « Ranger en rappel » dit « déjà là » au lieu d'une fausse date.
- **Annuler un ajout fondu** : la suppression d'un doublon que la tour a fondu
  sort de la file ; elle n'efface plus l'article ou le rappel d'origine.
- **Règle redemandée avec un autre délai ou une autre durée** : la carte validée
  l'emporte (délai, durée, priorité). L'app dit « existait déjà » ou « mise à
  jour », plus jamais « créée » à tort.
- **« Déjà là » ne s'annule pas** : 409 `rien` (avant : journal passé en
  « annulée » sans rien défaire) ; le site n'affiche plus « Annuler » sur une
  carte où tout existait déjà.
- **Historique** : un filtre touché pendant une lecture relance une lecture, la
  dernière gagne. **Carte ajustée** : plus marquée périmée dans l'app.
  **Annuler « Retirer les pris »** : les articles reviennent par lots de 100
  (la tour n'en écrit que 100 par envoi).
## 2026-10-24 — Le rendez-vous quotidien (rituel-v1)

Constat des usages simulés : Rémy ne venait jamais à Sam (seuls les rappels
sonnaient). MVP à comparer à la version d'avant (captures `11-…` de la CI).

- **Calculé sur la tour, sans IA** (`lib/rituel.js`, `GET /api/rituel`) : le
  briefing d'aujourd'hui ET de demain (trois lignes : ce qui compte, pourquoi,
  ce qui est menacé), le bilan du soir, les tâches menacées. Les mêmes données
  donnent les mêmes phrases ; la réflexion de nuit n'entre que par ses sujets
  encore ouverts. Aucun appel automatique de plus.
- **« Menacée »** (déterministe, avant le retard) : placée par Motion après son
  échéance (`scheduledEnd > dueDate`) ; due sous 24 h sans créneau ; due
  aujourd'hui sans créneau et plus de temps libre jusqu'à 21 h (rendez-vous et
  tâches placées comptés une fois). Action : repousser l'échéance (chaîne
  d'écriture, annulable) ou préparer la question à Rémy (jamais envoyée seule).
  Aussi dans `/api/dashboard` (`menacees`) : le bandeau d'Aujourd'hui sans
  appel de plus.
- **Notifications locales** (pas d'APNs) : coupées par défaut, proposées une
  fois sur l'accueil. Chaque notification porte le briefing de SON jour
  (aujourd'hui ou demain, vu par la tour) ; sans contenu pour ce jour, elle
  invite à ouvrir Rémy. Préparée depuis plus de 3 h : le sous-titre le dit
  (et une source muette reste dite). Le soir, les chiffres (« 2 faits, 3
  restent ») seulement s'ils ont moins de 3 h : relus le matin, ils seraient
  faux ; sinon la notification reste générique.
  4 jours programmés d'avance (les rappels gardent 54 places sur les 64 d'iOS).
- **Arrière-plan** : `BGAppRefreshTask` `com.pingureep.remy.rituel`, demandé une
  heure avant le prochain rendez-vous allumé (briefing ou bilan) ; iOS choisit
  le moment (ou pas). Le jeton du trousseau est lisible après le premier
  déverrouillage. Notifications refusées dans iOS : Réglages le dit.
- **Bilan** : « tout ce qui reste → demain » = UNE proposition Motion (une
  écriture, un « Annuler ») ; même heure demain, bornée à 9 h–20 h. La ligne
  « comment ça s'est passé » est rangée comme une capture `source: bilan`
  (avec les faits du jour) : la réflexion de nuit lit déjà les captures.
- **Capture** : une pensée sans action claire (verbe d'action en tête, à
  l'infinitif ou à l'impératif, « il faut », une durée) va dans le dossier
  « Idées », plus dans Motion. Réglable (`capture.parDefaut`) ; une tour sans
  dossiers garde l'ancien comportement.
- **Réglages** : Diagnostic (temps de réponse, jauge et tok/s du chat masqués
  par défaut, appui du planning) ; les prototypes de design ne sont plus
  proposés (le code reste pour `ios-prototypes.yml`).
## 2026-10-24 — Demain et les 7 jours, sans IA (semaine-v1)

- **Constat** : l'app ne montrait que la journée en cours, et la vue à
  l'échelle n'était atteignable que par un appui long. « Qu'ai-je demain ? »
  passait par le modèle (latence, coût).
- **Tour** : `GET /api/semaine?jours=7` (`lib/semaine.js`, pur, testé à l'heure
  de Paris, changement d'heure compris). Par jour : la frise, les rendez-vous
  « journée entière », les échéances (menacée = placée après l'échéance ou pas
  placée), la charge (minutes de tâches placées contre les plages de l'horaire
  Motion moins les rendez-vous qui les recouvrent) et ce que Motion place après
  l'échéance. Une tâche que Motion étale sur plusieurs jours compte sa durée au
  prorata de chaque jour (une seule fois en tout) ; la frise n'en dessine que le
  bout du jour affiché.
- **Quota Motion** : aucune requête de plus. `GET /tasks` rend déjà les créneaux
  des jours suivants : la liste en cache de l'accueil sert telle quelle. Les
  horaires (`/schedules`) passent par le même cache de 10 min que l'instantané
  (`horairesMotion`, même choix d'horaire que `nomHoraire`).
- **Agenda** : une requête pour toute la période (250 événements au plus), dans
  un cache par période (4 au plus, 2 min, lectures simultanées partagées) : ouvrir
  les 7 jours ne chasse plus la journée de l'accueil. Une écriture vide tout.
- **iPhone** : bouton « À l'échelle » à côté de LA SUITE ; segment Aujourd'hui |
  Demain | 7 jours (boutons de 44 pt, pas le segment système). Toucher un jour
  l'ouvre à l'échelle ; toucher une tâche ouvre « Gérer », dont l'estimation de
  prolongation lit les voisins du bon jour (`SemaineModel.journee(contenant:)`).
  La dernière vue est gardée dans `semaine.json` (comme la journée), datée,
  relue au lancement et effacée à la déconnexion. Chargée avec le reste au
  lancement : sans IA ni Motion de plus, seulement l'agenda.
- **Tests** : `test/semaine.test.mjs` (faux Motion à quota, faux agenda qui
  compte ses lectures), `SemaineTests` (décodage tolérant, charge en mots),
  intégration contre `server.js` avec les horaires du faux Motion de la CI.
## 2026-10-24 — Le cerveau relié à la vie (priorites-v1, carnet-outils-v1, propositions-attente-v1)

- **Priorités déclarées** (`lib/priorites.js`, `GET/PUT /api/priorites`) : 5 au
  plus, chacune avec son pourquoi et, au choix, les mots qui la reconnaissent.
  Rangées dans l'instantané `priorites` de `remy.db` (pas de migration : la
  liste des versions tient dans une ligne), **versionnées** : chaque
  enregistrement ajoute une version (200 gardées, la première toujours) ; un
  `PUT` doit donner la version qu'il avait sous les yeux (`base`), sinon 409 —
  un autre appareil ne voit jamais son travail écrasé en silence.
- **« Négligée depuis N jours »**, sans IA : la dernière trace qui reprend les
  mots de la priorité (mot entier, sans accents, au pluriel près) parmi les
  écritures validées du journal, les rappels faits, les notes de dossiers et
  les titres de conversations (90 jours) ; sans trace, on compte depuis la
  déclaration. Seuil : 7 jours. Le conseil et la nuit reçoivent un constat daté
  (« rien depuis 12 jours, dernière trace : … »), jamais une supposition.
- **Conseil du moment** : la situation porte les priorités ; GLM rend
  `priorite` (titre exact) quand le conseil en sert une. Une priorité citée qui
  n'existe pas est retirée, avec le « pourquoi » qui la citait (`lireReponse`).
  **Nuit** : réflexion et pré-réflexion reçoivent le bloc des priorités, et les
  dossiers du carnet aux idées encore ouvertes sans mouvement depuis 14 jours
  (`dossiersSansMouvement`) ; un seul « négligé » relevé par nuit.
- **Outils du carnet** (`liste_ajouter`, `rappel_creer`, `lib/providers.js`) :
  même contrat que `motion_proposer`, une carte `source: "carnet"` par réponse.
  Offerts sans Motion (le carnet vit sur la tour), jamais pour une recherche
  « question seule », coupables (`REMY_OUTILS_CARNET=off`). Validation :
  `POST /api/conversations/:id/propositions/:pid/carnet` (`validerCarnet`) lit
  la conversation stockée ; identifiants dérivés de la proposition, donc un
  second « Oui » ne double rien. La liste est retrouvée par son nom (sans casse
  ni accents), créée sinon. Une app d'avant qui montrerait la carte en Motion
  est refusée proprement (« concerne le carnet, pas Motion »).
- **Propositions hors du chat** (`GET /api/propositions/attente`) : celles des
  fils de Rémy (règles) encore en attente et pas périmées, et les sujets « de
  plus » de la pré-réflexion pas encore retenus (`POST /api/propositions/nuit`,
  seulement un sujet que Rémy a proposé). L'iPhone en fait des notifications
  de catégorie `remy.proposition` (« Oui » demande l'appareil déverrouillé ;
  « Plus tard » = 3 h), relues au retour au premier plan (pas de push). La
  catégorie s'**ajoute** aux catégories existantes ; le délégué
  (`DeleguePropositions`) passe devant celui qui est déjà posé (reposé au
  retour au premier plan) et lui transmet tout ce qui n'est pas une proposition.
## 2026-10-24 — Correctifs du site (28 parcours joués au pouce)

- **Règles sur le site** : une proposition `source: "regle"` a sa carte
  (« Nouvelle règle », « Créer la règle » → `POST …/propositions/:pid/regle`) ;
  elle passait pour une proposition Motion et l'erreur disait « undefined »
  (`NOMS` de `lib/ecriture.js` connaît maintenant les règles).
- **Coût des réponses locales** : `lib/chat.js` ne mettait 0 $ que pour
  `claude-code` ; un modèle local au nom inconnu de la grille (« DeepSeek-… »)
  prenait le prix d'Opus. Même règle que le panneau des coûts (`estLocal`) ; les
  réponses déjà enregistrées sont remises à 0 $ à la lecture (`corrigerCoutsLocaux` :
  seul un modèle `claude…` est facturé).
- **Tour injoignable pendant un envoi** (site) : le flux SSE s'ouvre tout de
  suite, donc 20 s sans en-têtes = tour muette (Tailscale, PC éteint). Sans flux
  reçu, le message n'est pas sur la tour : arrêt vers 20 s, texte remis dans le
  champ, « Réessayer ». Flux reçu puis coupé : la tour a le message, on récupère
  la réponse (jamais « échoué côté serveur » pour un message jamais arrivé).
- **File du quota Motion** (`motion-file-v1`, `GET /api/motion/file`) : la
  fenêtre glissante de `lib/motion.js` dit combien de requêtes attendent et quand
  la dernière partira (`estimerFile`, pur), plus la pause d'un 429. Le site et
  l'iPhone l'affichent sur la carte pendant l'écriture. Aucun appel à Motion.
- **Capture courte** (site, < 30 caractères) : « Tâche Motion » (même chemin que
  « Noter » sur l'iPhone : `/api/motion/apply` + `idCommande`, sans IA,
  annulable) ou « Retenir » (`choisis: [texte]` : Sam a choisi ce qui est gardé).

## Chaîne d'écriture (Motion, Google Agenda)

- Rémy **propose**, rien n'est écrit sans « Oui ». Les actions appliquées sont
  toujours lues dans la conversation **enregistrée** sur la tour, jamais dans la
  requête du client (une page web hostile ne peut pas glisser une action).
- Idempotence : `propositionId` ou `idCommande` ; une coupure réseau peut être
  rejouée sans double effet (`propositions-v1`). Chaque écriture est journalisée
  et annulable (« Annuler » relit l'état réel avant de défaire).
- **Propositions ajustables** (`propositions-ajustables-v1`, migration v5) : la
  tour garde la version ajustée (table `ajustements`), ligne par ligne via son
  `rang` d'origine. Seuls des champs listés et nettoyés changent ; le type et la
  cible viennent toujours de l'originale. Une ligne peut devenir un rappel ; si
  toutes le deviennent, la proposition passe `converti` et ne s'applique plus.
  Refus (409) une fois appliquée, refusée, rangée ou en cours.
- **Catégories des tâches** (`categories-taches-v1`) : les mêmes étiquettes que
  les rappels, gardées par la tour (table `categories_taches`), pas dans Motion.
  Posées à la création comme à la modification (identifiant Motion).

## Serveur

- **Capacités** (`lib/version.js`, `CAPACITES`) : l'app cache ce que la tour ne
  sait pas encore faire au lieu d'échouer. Toute nouveauté côté tour en ajoute une.
- **SQLite**, migrations en avant seulement : une version précédente du code lit
  une base plus récente (tables ajoutées, jamais retirées) — le retour arrière marche.
- **Cerveau local** d'abord (`REMY_GLM_URL`). Claude seulement sur autorisation
  explicite (recherche web : la carte dit ce qui partirait), ou en secours activé
  à la main. Aucun appel automatique non désactivable ; chaque appel a un `kind`
  dans le panneau coûts.
- **Non-lus** (`non-lus-v1`) : comptés en messages, pas en heures (pas de décalage
  d'horloge entre la tour et l'iPhone).
- **« Retenir » au choix** (`retenir-choix-v1`) : le modèle local propose les
  informations, l'utilisateur coche, seules les cochées entrent en mémoire.
- **Jauge du chat** (`jauge-v1`, 19/10) : pendant la réponse, un événement
  `debit` `{ tps, jetons }` au plus une fois par seconde, estimé d'après les
  caractères reçus (réflexion, texte, arguments d'outils) avec un rapport
  caractères/jeton appris sur les vraies réponses. À la fin, `mesures` (dans
  `done` et sur le message enregistré) : jetons exacts du modèle, débit sur le
  seul temps d'écriture (ni lecture du contexte, ni outils), premier jeton,
  contexte du dernier appel (`prompt_tokens + completion_tokens`) et sa
  répartition ≈ par part de caractères (consigne, conversation, outils,
  réponse). Taille maximale : `REMY_GLM_CONTEXTE`, sinon déclarée par
  `/v1/models` (`max_model_len`, `parameters.max_seq_len`…), sinon inconnue —
  jamais supposée. Des compteurs, jamais de contenu (`lib/debit.js`).
  Chaque réponse dit aussi son modèle et sa machine (`REMY_GLM_MACHINE`,
  défaut « DGX Spark » ; Claude : « Anthropic (cloud) »).
- **Réponses trop longues** (19/10 : une dictée de ~8 min restait sans
  réponse) : passé le budget (`REMY_BUDGET_MS`, 4 min sur la tour), une
  réflexion qui n'a encore rien écrit est arrêtée et GLM conclut sans
  réfléchir à partir de ses notes ; coupée en pleine écriture à l'échéance
  (budget + 90 s), la réponse est gardée avec « *(coupée : réponse trop
  longue)* ». L'échéance n'est plus une panne (`nature: "delai"`) : GLM n'est
  pas marqué injoignable, et le message ne dit plus « ne répond pas ».
- **Codes d'erreur** (`lib/incidents.js`) : chaque erreur du chat (et chaque
  500 d'une route) reçoit un code `R-XXXXX` et un incident dans
  `<base>/incidents.jsonl` (300 derniers) : étapes, durées, tailles, modèle,
  débit, erreur technique bornée — jamais le contenu. `GET /api/incidents[/:code]`,
  et sur la tour `node scripts/incident.mjs [code]`.
- **Compactage** (`compactage-v1`, `lib/compactage.js`) : le début d'un long
  fil est résumé par GLM (jamais Claude) dans `conv.compactage` `{ jusqua,
  resume }` ; le modèle relit le résumé (dans la consigne) puis les messages
  depuis `jusqua` (toujours un message de l'utilisateur ; les 6 derniers sont
  gardés en entier). Rien n'est effacé. Automatique après une réponse qui a
  rempli 70 % du contexte (90 k jetons si la taille est inconnue), circuit
  `compactage` coupable ; à la demande : `POST /api/conversations/:id/compacter`.
  Coût journalisé (`kind: "compaction"`).
- **Règles de Rémy** (`regles-v1`, `lib/regles.js`, migration 6) : des tâches
  conditionnelles que Motion ne sait pas faire (« avant une sortie, me
  raser »). Une règle = des mots-clés + la tâche + « au plus tard N min
  avant ». Créée par l'outil `regle_proposer` (carte « Nouvelle règle »),
  validée par l'utilisateur (`POST …/propositions/:pid/regle`, lue dans la
  conversation stockée). Toutes les 3 h de 7 h à 22 h (job `regles-verifier`,
  circuit `regles`, sans IA) : agenda + Motion sur 7 jours ; un événement qui
  correspond (mots entiers, sans accents), sans la tâche déjà prévue dans les
  3 jours avant → une proposition Motion ordinaire dans le fil « Règles de
  Rémy » (`systeme: "regles"`), une seule fois par événement (`regles_vues`).
  `GET/PATCH/DELETE /api/regles`, `POST /api/regles/verifier`.
- **Localisation** (`lieux-v1`, `lib/lieux.js`, migration 7) : l'iPhone envoie
  des visites (arrivée puis départ, même identifiant) et des trajets en
  voiture — jamais de trace continue. Chaque visite est rattachée à un lieu :
  nommé par l'utilisateur, nommé d'après un rendez-vous de l'agenda dont le
  lieu cite la rue de la visite, ou créé avec son adresse. Adresses traduites
  sur la tour (`lib/geocodage.js`, `<base>/geo.db`, R*Tree) à partir de la Base
  Adresse Nationale (`scripts/geo-importer.mjs`, départements de
  `REMY_GEO_DEPARTEMENTS`, dans remy.env). 90 jours (`REMY_LIEUX_JOURS`) puis
  effacé (job `lieux-purge`) ; `DELETE /api/lieux/historique` efface tout sauf
  les lieux nommés. La consigne « Où est … » (lieu actuel, journée, tâches
  Motion liées au lieu) n'est donnée qu'à GLM, jamais à Claude (ni en secours,
  ni pour une recherche avec contexte). `REMY_LIEUX=off` coupe tout.
- **Commerces** (`lib/commerces.js`, `<base>/commerces.db`) : un lieu sans nom
  près d'un commerce connu devient « sans doute Salon Lumière (coiffeur) », pour
  Rémy comme dans l'app — une supposition, jusqu'à ce que l'utilisateur le nomme.
  Données d'OpenStreetMap (ODbL) importées par `scripts/commerces-importer.mjs` :
  une requête Overpass par département de `REMY_GEO_DEPARTEMENTS` (seuls les
  numéros partent, jamais une position ; ni les lieux privés ni les piscines
  sans nom ne sont téléchargés), `out geom` (les surfaces gardent leur vrai
  contour, trous et multipolygones compris : on est « dans » le supermarché
  sans être en son centre, pas dans l'école voisine parce qu'elle est en biais),
  `out center` si le serveur refuse (des points, jamais « dedans »). Tout est
  téléchargé avant de remplacer la base, en une transaction (tables refaites à
  neuf) : un import interrompu garde l'ancienne. Rapprochement à la lecture
  (R*Tree, puis contour) : un nouvel import vaut tout de suite.
  Prudence (23/10, premier import réel) : plutôt rien qu'un faux « sans doute ».
  Le plus proche doit être nommé, à 20 m au plus et 8 m plus près que le
  suivant, nommé ou non — ou seul à 35 m avec 15 m d'avance ; dans une grande
  surface, seuls comptent ceux qui y sont, et on n'y est « à coup sûr » que si
  la boutique mitoyenne n'est pas plus près que l'avance demandée. Une surface
  compte à la précision de son mur (5 à 15 m), jamais de l'extérieur pour une
  école, un hôpital ou un lieu de culte ; un petit commerce en point, à 8 m +
  1,5 × la précision au plus. La précision de la visite iOS élargit l'avance
  demandée ; inconnue ou au-delà de 50 m, rien. Plusieurs étages sous les pieds
  (centre commercial cartographié niveau par niveau) : seulement le bâtiment.
  Le centre de la boîte d'un site, d'une surface immense ou d'un contour cassé
  n'est jamais la réponse. Un lieu où l'on a dormi (3 h du matin) ou passé 4 h
  dans la journée (bureau, chez un proche) n'est pas un commerce ; une visite
  au départ perdu s'arrête à l'arrivée suivante ; un lieu d'agenda couvre 30 m.
  Une réponse Overpass coupée (HTTP 200 + « runtime error ») n'est jamais
  importée. Une base d'un format antérieur ne donne rien tant que l'import
  n'est pas refait (l'app le signale). Mesuré sur un vrai centre-ville (4 300
  éléments) : un « sans doute » (faux) pour 13 % des habitations à position
  exacte (33 % avant), 13 % à 10 m près, 5 % à 30 m près ; un commerce d'en
  face pris pour la grande
  surface où l'on est : 1 % (15 % avant) ; devant un commerce à 10 m près, le
  bon dans 35 % des cas, un autre dans 2 %. Sirene (INSEE) écarté pour
  l'instant : ~4 Go de fichiers nationaux à croiser chaque mois, positions à
  l'adresse seulement.
- **Modèle local** (`lib/glm.js`, 20/10) : les Sparks changent de modèle. Rémy
  envoie le modèle choisi dans l'app (`PUT /api/modeles`), sinon
  `REMY_GLM_MODEL`, chacun tant que `/v1/models` le sert, sinon le premier servi.
  La réflexion est demandée sous ses deux noms (`enable_thinking` pour GLM et
  Qwen, `thinking` pour DeepSeek) ; un serveur qui ne la range pas à part la
  rend dans le texte, close par `</think>` : le texte attend alors la fin de la
  réflexion (mémorisé par modèle), et `nettoyerSortie` la retire de toute façon
  à la fin, avec les jetons `<｜…｜>` de DeepSeek. Ses appels d'outils écrits en
  texte sont exécutés comme ceux de GLM (des propositions).
- **Activité du PC** (`activite-pc-v1`, `lib/activite-pc.js`, migration 9,
  24/10) : ActivityWatch tourne sur la tour (`REMY_ACTIVITYWATCH_URL`, défaut
  `http://127.0.0.1:5600`, API REST `/api/0`) ; Rémy le LIT seulement. Job
  `activite-pc-releve` toutes les 20 min (sans IA, dès que l'app l'a allumée) :
  ce qui est nouveau depuis le curseur, jusqu'à 5 min avant maintenant (l'absence
  n'est décidée qu'après 3 min d'inactivité, datée en arrière), une tranche par
  jour (heure de la tour), totaux et curseur écrits dans la même transaction —
  une coupure ne compte jamais deux fois. Temps actif = fenêtre au premier plan
  ∩ « not-afk », moins « afk » (l'absence l'emporte sur un chevauchement) ;
  segments qui se chevauchent : le plus récent l'emporte. Gardé (table
  `activite_pc`) : secondes par jour × application (exécutable sans `.exe`) et
  par domaine pour le navigateur (extension aw-watcher-web, domaine seul, jamais
  le chemin, onglets privés ignorés). **Les titres de fenêtres ne sont jamais
  écrits** (test : absents du fichier de la base). Catégories par table
  (`CATEGORIES`, sans IA), réglables (`REMY_ACTIVITE_CATEGORIES=appli=jeux,…` ou
  `categories` depuis l'API) ; `REMY_ACTIVITE_EXCLURE` + exclusions de l'app
  (applis ou domaines ; « .app » n'est pas retiré, agenda.app reste un domaine) :
  jamais comptées, et ce qui l'était s'efface (pour la tour, au relevé suivant).
  Exclure un navigateur efface tous les sites relevés (un domaine gardé ne dit
  pas quel navigateur l'a vu) et ignore les onglets de son seau web
  (`navigateurDuSeau`), écrits même quand il est derrière. Premier allumage : depuis minuit ;
  rallumée après une coupure voulue, ou après « tout effacer » : à partir de
  maintenant (le passé d'ActivityWatch n'est pas relu) ; après une panne de la
  tour, 7 jours rattrapés au plus. ActivityWatch absent : `joignable: false` et
  un message avec quoi faire, un seul avertissement au journal, réessai au
  relevé suivant. Un guetteur arrêté garde son seau : si sa dernière écriture
  (`last_updated`, ou `metadata.end` d'aw-server-rust) date de plus de 10 min
  avant le relevé d'avant, `fenetre`/`afk` passent à false avec « … n'écrit plus
  depuis HH:MM ». Pas d'alerte au réveil de la tour ni après un redémarrage
  d'ActivityWatch (relevé d'avant injoignable), ni pour une fenêtre muette
  pendant que Sam est absent (écran verrouillé) : il faut 2 min de présence
  (aw-watcher-afk) depuis son dernier événement. 90 jours (`REMY_ACTIVITE_PC_JOURS`, job `activite-pc-purge`).
  `GET/PUT/DELETE /api/activite-pc`, `POST /api/activite-pc/collecte`.
  La note « Activité du PC » (aujourd'hui et 7 jours par catégorie, présentée
  comme des repères) n'entre que dans la consigne de GLM, jamais chez Claude ;
  avec le secours Claude, ce que GLM en a dit dans la conversation peut lui
  être relu (historique, réflexion de nuit), comme le reste de la conversation.
  `REMY_ACTIVITE_PC=off` coupe tout. Il n'existe pas encore d'analyse
  hebdomadaire où les ranger : `bilanSemaine()` rend les totaux par catégorie
  des 7 derniers jours et des 7 d'avant (sans IA), repris dans la vue
  (`semaine`, `parJour`, `semainePrecedente`), dans l'app et dans la note.

## App iPhone

- Cœur `RemyCore` sans SwiftUI, testé sous Linux, y compris contre le vrai
  `server.js` de démo (`IntegrationTests`).
- Composeur sur `UITextView` (`ChampTexte`) : mesuré en CI dans le vrai écran
  (fil de 60 messages, dictée de 2 min dans le champ) : 96,6 ms par image avec
  `TextField(axis: .vertical)`, 17 ms avec le champ UIKit. L'écran « perf-remy »
  reste en CI comme garde-fou.
- Hors ligne : la journée et les gestes non envoyés restent sur l'iPhone (outbox),
  partent au retour du réseau.
- Rappels « à traiter » : sans date, ou sans catégorie dès qu'il en existe.
- Jauge du chat : un cadran dans l'en-tête (arc ouvert en bas, aiguille,
  pourcentage), la feuille « Contexte » (place prise, d'où elle vient, vitesse
  de la dernière réponse, moyenne du fil pondérée par le temps d'écriture) et
  les jetons par seconde en direct dans la barre d'étapes. Calculs dans
  `RemyCore/Jauge.swift` (tests du cœur).
- Sélection : l'appui long d'une bulle (la tienne, celle de Rémy, une
  erreur) propose « Sélectionner le texte » — le message dans un `UITextView`
  en lecture seule, la vraie sélection d'iOS. Une erreur montre son code et
  « Copier le diagnostic » (l'incident de la tour, en JSON).
- Localisation (`RemyCore/Lieux.swift`, `App/Localisation.swift`) : coupée
  par défaut. Les visites d'iOS (`startMonitoringVisits`, presque sans
  batterie, l'app est réveillée) et les trajets en voiture relus dans
  l'historique des mouvements (segments « automotive » ≥ 3 min, arrêts de
  moins de 3 min fusionnés) partent vers `POST /api/lieux/evenements`. Pas de
  GPS continu, pas de géocodage sur l'iPhone. File persistée (UserDefaults,
  500 au plus) : hors ligne, tout attend la tour. « Pause 2 h » n'enregistre
  rien. La feuille Réglages › Localisation lit `GET /api/lieux`.
- Nouveautés (`RemyCore/Nouveautes.swift`, `NouveautesVue`, 21/10) : un
  catalogue d'entrées par « série » (une par mise à jour, pas le numéro de
  build, que les collectes de retours consomment). Au premier lancement du
  système, seules celles de la dernière série sont nouvelles. Une entrée ne
  s'ouvre que si la tour a sa capacité ; vue = fermée (finie, « Plus tard » ou
  balayée), gardée dans les UserDefaults. Jamais en démo, jamais par-dessus une
  dictée, un appel ou les réglages.
- « À trancher », revue du dimanche, tri des retards (`lib/a-trancher.js`,
  `RemyCore/ATrancher.swift`, `ATrancherVues.swift`, 24/10). La tour
  rassemble (`GET /api/a-trancher`) en lisant toutes les conversations d'UNE
  seule lecture (`store.toutesLesConversations`, sinon un fichier relu par fil) ;
  un fil qui porte une carte en attente n'est pas proposé à la suppression.
  Les gestes passent par les chemins existants : « Oui » = chaîne d'écriture
  (la proposition est relue dans la conversation stockée), « Non » = refus
  enregistré, défait par `POST /api/a-trancher/rouvrir` (seul un refus se
  rouvre) ; rappels, doublons, articles = carnet de l'iPhone (hors ligne,
  avec son « Annuler ») ; un fil supprimé attend les 6 s du bandeau avant de
  partir (la suppression d'un fil est définitive). « Plus tard » = report daté
  de 7 jours dans `meta` (pas de migration : plusieurs branches en ajoutaient
  en parallèle). La revue (`GET /api/revue`) est déterministe : coches
  « terminer » du journal sur 7 jours (le projet est maintenant noté dans le
  résultat Motion), échéances passées encore ouvertes (cache Motion), rappels
  faits, et les puces « … (70 %) » déjà écrites par la nuit — aucun nouvel
  appel. Les trois décisions vivent dans `meta`, pour la semaine qui suit
  quand elles sont prises un dimanche. Côté iPhone, la revue est proposée le
  dimanche (Réglages › Revue du dimanche pour la couper) ; après plus de 3
  jours sans ouvrir l'app, « On trie tes retards ? » (tâches Motion en retard
  et rappels datés passés). « Abandonner » une tâche la clôt dans Motion
  (pas d'état « abandonné » côté Motion), annulable par le journal. Dans la
  revue, l'étape « À trancher » montre aussi ces retards (ce qui a glissé se
  règle là) ; les décisions tapées partent en quittant l'étape, sans bouton.
  L'absence n'est notée qu'une fois la tour jointe : un retour sans réseau
  ne la fait pas oublier.
- Réglages › Modèle (`RemyCore/ModelesLocaux.swift`, `ModelesVue`) :
  « Automatique » ou un modèle chargé sur les Sparks, vérifié par la tour.
  Claude n'est pas dans la liste, exprès (V8).
- Réglages › Activité du PC (`RemyCore/ActivitePC.swift`, `ActivitePCVue`,
  24/10) : visible si la tour a `activite-pc-v1`. Interrupteur (le premier
  relevé se fait pendant la requête, 8 s au plus), état d'ActivityWatch avec
  quoi faire, aujourd'hui et 7 jours par catégorie (barres), applis de la
  semaine (glisser = ne plus compter), sites par domaine, exclusions, « Tout
  effacer » confirmé. Tirer pour rafraîchir = relever maintenant.
- Ergonomie au pouce (24/10, `RemyCore/Ergonomie.swift`) : les choix « en un
  toucher » sont calculés dans le cœur, sans réseau, testés sous Linux.
  « Décaler » une tâche Motion ne change QUE son échéance (Motion choisit
  l'heure ; « Aujourd'hui » dès que l'échéance est passée) et ne la rapproche
  jamais : seuls les choix après l'échéance actuelle sont offerts (sinon
  « +1 sem. » à partir d'elle). Une activité de l'agenda se décale à l'heure
  (+15 min, +1 h, ce soir, demain), arrondie au quart d'heure SUPÉRIEUR : le
  décalage n'est jamais plus court qu'annoncé (de même « Dans 1 h » d'un rappel). Le même
  panneau « Gérer » sert toutes les tâches : une tâche à faire ou en retard y
  entre en `ElementJour` de type `sans-creneau` (ni horaire ni « prolonger »).
  La feuille système de 9 boutons (`ActionsTache`) a disparu.
- Rappels : « Quand ? » au toucher, glisser (fait / plus tard) dans la liste,
  et une catégorie de notification `rappel` (Fait, Dans 1 h, Demain 9:00). Les
  actions s'exécutent sans ouvrir l'app (iOS la lance en arrière-plan) : le
  carnet de l'iPhone change, les notifications sont reprogrammées, et le
  délégué attend l'envoi de la file vers la tour avant de rendre la main à
  iOS (`depuisNotification` n'envoie pas en tâche détachée). Le délégué (`DelegueNotifications`) montre aussi les
  rappels au premier plan, ce qu'iOS taisait sans lui.
- Une partie d'une proposition (`propositions-partielles-v1`) : l'iPhone envoie
  les `rangs` gardés avec `propositionId` ; la tour filtre sa version STOCKÉE
  (jamais celle de la requête), garde la même clé d'idempotence (`prop:id`),
  et dit les lignes écartées dans le bilan (`ecartees`). L'annulation ne
  défait que ce qui a été fait. Un second « Oui » ne rajoute pas les lignes
  écartées : pour elles, redemander à Rémy. Après un échec, les cases restent
  et « Réessayer » renvoie les mêmes `rangs` (relus du bilan `ecartees` si
  l'app a été relancée) : une tentative échouée est rejouée telle que la
  requête la décrit, la tour ne retient pas les rangs du premier essai.
- Noter : « Ajouter » et le micro sont collés au clavier (`safeAreaInset`) ;
  la touche Retour reste un saut de ligne, car « tomates⏎lait » fait deux
  articles et deux lignes deux intentions.
- Panneaux (`Surimpression`) : glisser vers le bas pour fermer, « Fermer » en
  haut à droite, modaux pour VoiceOver, et ils défilent quand ils dépassent
  l'écran (petit iPhone, grand texte). Les titres serif suivent Dynamic Type
  (`UIFontMetrics`, plafonné au double), relu au rendu : un changement de
  taille en cours de route s'applique au prochain affichage.

## Alléger et mesurer (nuit du 24/10)

- Modèle local (`lib/allegement.js`) : ~4 appels par message (routeur,
  réponse, relance après outil, mémoire, titre), même pour « acheter des
  ampoules ». Le routeur n'est appelé que si un AUTRE cerveau peut répondre à
  ce message : recherche web autorisée et message qui y ressemble (expression
  large : un faux positif coûte l'appel d'avant, un oubli ferait répondre le
  local sans proposer la recherche), ou conseil confié à Claude
  (`REMY_CONSEIL_CLOUD=on` : une expression régulière ne décide jamais seule
  d'envoyer une conversation chez un tiers). Sinon le palier se décide sans
  IA : réflexe (court et simple), raisonnement (organiser, rédiger, long),
  conseil (décision). Web coupé ou conversation privée + message « web » :
  palier `web` sans appel, pour garder la note « je ne peux pas chercher ».
  Recherche locale (25/10) : palier `web` sans appel aussi — le modèle cherche.
  La mémoire n'est réécrite que si l'échange apprend quelque chose sur Sam
  (préférence, habitude, fait de sa vie, état, « retiens que », y compris
  à la forme négative, un rejet comme « ne me propose plus », une correction)
  ou s'il répond à une question de Rémy sur lui (« Tu te lèves à quelle
  heure ? » → « vers 7 h » ; « oui » à une offre d'agir n'apprend rien) ; une
  étape « Faire connaissance » la nourrit toujours. `REMY_ALLEGEMENT=off` rend
  l'ancien comportement. Mesure (`test/allegement.test.mjs`, faux modèle qui
  compte, 7 messages types, délais des Sparks ÷ 100) : 22 appels → 10
  (3,1 → 1,4 par message), temps modèle divisé par 2,9 (aux délais réels,
  ~234 s → ~82 s pour la journée), attente de Sam jusqu'à « done » divisée
  par 2 (lancer avec `REMY_MESURE=1`).
- File du quota Motion (`GET /api/motion/file`, `motion-file-v1`) : la tour
  calcule, d'après sa fenêtre glissante et le nombre de requêtes en attente,
  quand partira la dernière (aucun appel à Motion). Pendant une écriture,
  l'app la lit toutes les 2 s après 1,5 s (`ClientAPI.avecSuiviFile`) et la
  carte, comme la feuille de capture, dit « En file chez Motion : ~N s ».
  Délais de l'app alignés (`DelaisMotion`) : écriture et annulation 150 s
  (deux fenêtres d'une minute + le délai de Motion), Projets 75 s (mesuré :
  58 s). Avant, l'iPhone abandonnait à 60 s et 20 s pendant que la tour écrivait.
- Fil du jour : l'onglet Rémy referme un fil laissé ouvert depuis un autre
  jour (jamais pendant une réponse, ni avec un brouillon ou un message en
  file) ; « Reprendre » le rouvre d'un geste. Le site ouvre le fil touché
  aujourd'hui, sinon un écran neuf (avant : le premier de la liste, souvent
  l'épinglé). Listes iPhone et site : les échanges d'un seul aller-retour de
  plus de 14 jours sont repliés (jamais supprimés).
- Compteurs d'usage (`RemyCore/Usage.swift`, Réglages › Ce que tu utilises
  vraiment) : par fonction et par jour, sur l'iPhone seulement, 60 jours.
  Comptés : les onglets, l'ouverture, et les écritures vers la tour reconnues
  (`FonctionUsage.de`, dans `ClientAPI.requete`) ; du corps, seul le TYPE
  d'action est lu. Ni lectures, ni envois automatiques (lieux, signe de vie).

## CI

- `ios-native.yml` : build, tests du cœur, intégration contre `server.js` avec de
  faux services (Motion, Google, GLM, dictée, ActivityWatch sur :9993), captures
  (dont iPhone SE).
- `ios-testflight.yml` : n'envoie qu'après tous les tests verts ; nettoie avant
  chaque archive les certificats de développement créés par l'API (plafond Apple).
- `serveur.yml` : `npm test` sur Ubuntu et Windows, et syntaxe des scripts
  PowerShell sous 5.1, comme la tour.
- `ios-parcours.yml` (à la demande) : les parcours du quotidien joués sur le
  simulateur (XCUITest, `ios-native/RemyParcours/`) contre une tour de démo
  pilotée ; captures par étape, gestes et durées, résumé dans la page du run.
- `bureau-windows.yml` : l'app Windows (`desktop/`) — `cargo test`, puis
  l'installateur NSIS en artefact sur `windows-latest` ; lancé à la main
  depuis `main` avec « publier », la Release `bureau-vX.Y.Z`.
- Configuration Antigravity (`AGENTS.md`, `.agents/`) : `AGENTS.md` inclut
  `CLAUDE.md` sans copie pour éviter toute dérive ; `.agents/skills.json`
  réutilise `.claude/skills/` en direct sauf `ui-ux-pro-max`, réécrit dans
  `.agents/skills/ui-ux-pro-max/SKILL.md` sans `${CLAUDE_PLUGIN_ROOT}` et sans
  dupliquer ses tables CSV ; les cinq sous-agents vivent dans `.agents/agents/`
  avec leurs outils natifs.

