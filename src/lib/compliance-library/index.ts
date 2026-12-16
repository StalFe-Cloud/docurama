/**
 * The compliance document library (Admin > Compliance, and /docs/legal for the
 * public ones), synced into the database by scripts/sync-compliance-library.ts.
 *
 * Every statement here must be true of the running service and checkable in
 * the code: an auditor or a customer reads these as commitments. No
 * certification, hardware module, region or named role the service does not
 * have. When a fact changes in the code (hosting, retention, authentication),
 * change it here in the same commit, bump the version and re-run the sync.
 *
 * Sources: hosting and subprocessors /privacy §5; retention /privacy §6 and
 * src/lib/lifecycle.ts; key storage src/lib/key-vault.ts; sealing
 * src/lib/seal.ts, src/lib/ltv.ts, src/lib/rekor.ts; signer links
 * src/lib/route-send.ts; admin console scope adminEnvelopeMeta in
 * src/lib/serializers.ts; backups scripts/backup.sh and
 * scripts/deploy-over-ssh.sh.
 */
export interface ComplianceDocumentSeed {
  key: string;
  title: string;
  category: "Policy" | "Agreement" | "Register" | "Plan" | "Notice";
  owner: string;
  status: "APPROVED" | "IN_REVIEW" | "DRAFT" | "RETIRED";
  version: string;
  locale: string;
  summary: string;
  isPublic: boolean;
  controlRefs: string;
  bodyMarkdown: string;
}

const OWNER = "VOIRIA SAS (direction)";

export const COMPLIANCE_DOCUMENTS_SEED: ComplianceDocumentSeed[] = [
  {
    key: "pssi-socle",
    title: "Politique de Sécurité des Systèmes d'Information (PSSI)",
    category: "Policy",
    owner: OWNER,
    status: "APPROVED",
    version: "3.0.0",
    locale: "fr",
    summary: "Principes de sécurité appliqués par VOIRIA SAS à Docurama : hébergement dans l'UE, cloisonnement des espaces, chiffrement en transit, moindre privilège et traçabilité.",
    isPublic: true,
    controlRefs: "ISO-27001-A.5.1|GDPR-32",
    bodyMarkdown: `# POLITIQUE DE SÉCURITÉ DES SYSTÈMES D'INFORMATION (PSSI)

### 1. Objet
Cette politique décrit les mesures de sécurité que VOIRIA SAS (Paris), éditeur de Docurama, applique au service. Elle s'applique à toute personne qui administre la plateforme.

### 2. Mesures en place
- **Hébergement dans l'UE :** l'application, sa base de données et les documents sont hébergés sur des serveurs gérés par VOIRIA SAS dans un centre de données de l'Union européenne (Contabo GmbH).
- **Chiffrement en transit :** tout accès se fait en HTTPS (TLS).
- **Clés privées chiffrées au repos :** les clés de scellement des espaces sont chiffrées en AES-256-GCM avec une clé d'opérateur conservée hors de la base de données.
- **Cloisonnement :** chaque espace (workspace) ne voit que ses propres documents ; chaque signataire accède au document par un lien personnel aléatoire (32 octets).
- **Moindre privilège :** la console d'administration de la plateforme ne montre que des métadonnées (code de vérification, espace, statut, dates, nombre de signataires). Les titres, les documents et l'identité des personnes restent privés à chaque espace.
- **Traçabilité :** les actions d'administration sont enregistrées dans un journal d'audit.
- **Pas de suivi :** aucun outil d'analyse d'audience, de publicité ni de traceur tiers.

### 3. Revue
Cette politique est revue au moins une fois par an et à chaque changement d'hébergement ou de sous-traitant.
`,
  },
  {
    key: "rgpd-protection-donnees",
    title: "Politique Générale de Protection des Données Personnelles (RGPD)",
    category: "Policy",
    owner: OWNER,
    status: "APPROVED",
    version: "3.0.0",
    locale: "fr",
    summary: "Comment Docurama applique le RGPD : rôles, minimisation, absence de suivi, durées de conservation et droits des personnes.",
    isPublic: true,
    controlRefs: "GDPR-5|GDPR-24|GDPR-25|GDPR-28|GDPR-32",
    bodyMarkdown: `# POLITIQUE GÉNÉRALE DE PROTECTION DES DONNÉES (RGPD)

### 1. Rôles
- Pour les documents envoyés à la signature, l'espace client est **responsable de traitement** et VOIRIA SAS agit en **sous-traitant** (art. 28 RGPD).
- Pour les comptes, la facturation et la sécurité du service, VOIRIA SAS est responsable de traitement.

### 2. Principes appliqués
- **Minimisation :** seules les données nécessaires à l'envoi, à la signature et à la preuve sont traitées. L'équipe de la plateforme ne consulte ni le contenu des documents, ni leurs titres, ni l'identité des signataires.
- **Aucun suivi :** pas d'outil d'analyse d'audience, pas de publicité, pas de traceur tiers ; seuls des cookies essentiels et fonctionnels sont déposés.
- **Conservation limitée :** les fichiers sont supprimés peu après la signature (7 jours par défaut), et le dossier de preuve est anonymisé à l'échéance choisie par l'espace (voir la politique de rétention).
- **Hébergement dans l'UE :** aucune donnée de document n'est transférée hors de l'Union européenne.

### 3. Droits des personnes
Accès, rectification, effacement, limitation, portabilité et opposition : écrire à privacy@docurama.eu. Les demandes sont suivies avec leur échéance légale (un mois).
`,
  },
  {
    key: "eidas-cp-cps",
    title: "Politique de Signature Électronique et de Scellement",
    category: "Policy",
    owner: OWNER,
    status: "APPROVED",
    version: "2.0.0",
    locale: "fr",
    summary: "Ce que Docurama produit : signatures électroniques avec dossier de preuve scellé, horodatage RFC 3161 et PAdES jusqu'au niveau B-LTA. Docurama n'est pas un prestataire de services de confiance qualifié.",
    isPublic: true,
    controlRefs: "eIDAS-Art25|eIDAS-Art26|ETSI-EN-319-142",
    bodyMarkdown: `# POLITIQUE DE SIGNATURE ÉLECTRONIQUE ET DE SCELLEMENT

### 1. Niveau de service
Docurama produit des signatures électroniques au sens du règlement eIDAS (UE) 910/2014, art. 25. VOIRIA SAS n'est **pas** un prestataire de services de confiance qualifié et ne délivre pas de signature qualifiée.

### 2. Lien avec le signataire
- Chaque signataire reçoit un lien personnel aléatoire (32 octets).
- L'espace peut exiger en plus un code à usage unique par e-mail, ou par SMS via la passerelle SMS que l'espace configure lui-même.

### 3. Intégrité et preuve
- Le document signé est scellé (empreinte SHA-256) et horodaté par une autorité d'horodatage RFC 3161.
- Le PDF signé suit ETSI EN 319 142 (PAdES), du niveau B-T au niveau B-LTA lorsque les preuves de révocation sont disponibles.
- L'empreinte du dossier scellé est inscrite dans le journal de transparence public Sigstore Rekor (aucun contenu n'y est envoyé).
- Un certificat de signature accompagne chaque document ; il reste vérifiable sur la page de vérification, même après la suppression des fichiers.
`,
  },
  {
    key: "pca-pra-resilience",
    title: "Plan de Continuité et de Reprise d'Activité (PCA / PRA)",
    category: "Plan",
    owner: OWNER,
    status: "IN_REVIEW",
    version: "4.2.0",
    locale: "fr",
    summary: "Sauvegarde nocturne vérifiée de la base et des documents, conservée 14 jours ; aucune copie au-delà de 30 jours ; copie avant chaque déploiement. RTO 4 h et RPO 24 h pour un incident sur le serveur ; exercice de restauration chaque trimestre.",
    isPublic: false,
    controlRefs: "ISO-27001-A.8.13|ISO-27001-A.8.14",
    bodyMarkdown: `# PLAN DE CONTINUITÉ ET DE REPRISE D'ACTIVITÉ (PCA/PRA)

### 1. Sauvegardes en place
- **Chaque nuit (03:15 UTC), pour chaque site :** copie cohérente de la base de données (VACUUM INTO sur une connexion en lecture seule), vérifiée par \`integrity_check\`, et archive des documents stockés. Conservation : 14 jours (scripts/vps/docurama-backup.sh, minuteur docurama-backup.timer).
- **Avant chaque déploiement :** copie de la base ; le déploiement s'arrête si le contrôle de santé échoue.
- **Plafond de 30 jours :** aucune copie (nocturne, avant déploiement ou manuelle) n'est conservée plus de 30 jours. C'est ce qui permet d'affirmer que les données supprimées sortent des sauvegardes sous 30 jours.
- Les secrets (fichier .env, clé DOCURAMA_KEY_ENCRYPTION_KEY) ne sont pas dans ces copies : ils sont conservés à part.

### 2. Limites connues
- Les copies restent sur le même serveur : pas encore de copie hors site.
- Les copies ne sont pas chiffrées au repos.

### 3. Restauration
Arrêt du conteneur, remplacement de db/custom.db par la copie décompressée, restauration de storage/, redémarrage, contrôle de santé.

### 4. Objectifs (décidés le 16 décembre 2026)
| Situation | Reprise (RTO) | Perte de données maximale (RPO) |
|---|---|---|
| Incident sur le serveur (déploiement raté, base corrompue, erreur d'exploitation) | 4 heures | 24 heures (dernière sauvegarde nocturne ; copie avant déploiement pour un déploiement raté) |
| Perte du serveur | 24 heures (nouveau serveur, déploiement, restauration) | Tant qu'aucune copie hors site n'existe, les données du serveur sont perdues |

### 5. Exercices de restauration
- Une fois par trimestre, et après tout changement de la procédure de sauvegarde.
- Procédure : décompresser la dernière sauvegarde dans un répertoire de travail, puis \`bun scripts/restore-drill.ts <copie> --files <n> --seconds <s> --record\`. Le résultat est consigné dans le registre « Exercices de restauration ». Aucune instance de l'application n'est démarrée sur la copie (elle enverrait des e-mails à de vrais signataires).
- Premier exercice : 16 décembre 2026, réussi sur les deux sites.

### 6. Reste à faire
- Copie hors site chiffrée, conservée 30 jours au plus.
`,
  },
  {
    key: "kms-chiffrement-cles",
    title: "Politique de Gestion des Clés et Chiffrement",
    category: "Policy",
    owner: OWNER,
    status: "APPROVED",
    version: "3.0.0",
    locale: "fr",
    summary: "Clés de scellement chiffrées en AES-256-GCM sous une clé d'opérateur conservée hors de la base ; certificats importés jamais stockés en clair ; TLS en transit.",
    isPublic: false,
    controlRefs: "ISO-27001-A.8.24|GDPR-32",
    bodyMarkdown: `# GESTION DES CLÉS ET CHIFFREMENT

### 1. Clés de scellement
- Les clés privées que le serveur doit utiliser (certificats de scellement des espaces, émis par Docurama ou importés d'une autorité de certification) sont chiffrées en **AES-256-GCM** sous une clé d'opérateur (DOCURAMA_KEY_ENCRYPTION_KEY) conservée hors de la base de données : une copie de la base seule ne donne pas de clé utilisable.
- Une clé importée d'une autorité tierce n'est jamais stockée en clair : l'import exige la clé d'opérateur.
- Les clés ne sont pas conservées dans un module matériel (HSM).

### 2. En transit
Tout accès au service se fait en HTTPS (TLS).

### 3. Rotation
La clé d'opérateur est changée en cas de soupçon de compromission, et lors du départ d'une personne qui y avait accès.
`,
  },
  {
    key: "gestion-incidents-cnil",
    title: "Procédure de Gestion des Incidents et Notification de Violation CNIL",
    category: "Plan",
    owner: OWNER,
    status: "APPROVED",
    version: "3.0.0",
    locale: "fr",
    summary: "Qualification d'un incident, confinement, notification à la CNIL sous 72 heures (art. 33 RGPD) et information des espaces concernés (art. 28 et 34).",
    isPublic: false,
    controlRefs: "GDPR-33|GDPR-34|ISO-27001-A.5.24",
    bodyMarkdown: `# GESTION DES INCIDENTS ET NOTIFICATION CNIL

### 1. Signalement
Tout incident de sécurité est signalé à security@docurama.eu et consigné dans le registre « Incidents » de la console.

### 2. Traitement
1. Qualifier : données concernées, espaces touchés, gravité.
2. Confiner : couper l'accès en cause, changer les secrets exposés.
3. Corriger et vérifier.

### 3. Notification
- Une violation de données personnelles présentant un risque est notifiée à la CNIL au plus tard **72 heures** après sa constatation (art. 33 RGPD).
- Les espaces clients concernés sont informés sans délai, pour les données dont ils sont responsables de traitement (art. 28 et 33.2).
- Les personnes concernées sont informées lorsque le risque est élevé (art. 34).
`,
  },
  {
    key: "registre-traitements-art30",
    title: "Registre des Activités de Traitement (Article 30 RGPD)",
    category: "Register",
    owner: OWNER,
    status: "APPROVED",
    version: "3.0.0",
    locale: "fr",
    summary: "Traitements opérés par Docurama : signature électronique (sous-traitant), comptes et facturation, sécurité du service (responsable de traitement).",
    isPublic: false,
    controlRefs: "GDPR-30",
    bodyMarkdown: `# REGISTRE DES ACTIVITÉS DE TRAITEMENT (ART. 30 RGPD)

### 1. Signature électronique (VOIRIA SAS sous-traitant de l'espace client)
- **Finalité :** envoi de documents, recueil des signatures, scellement et preuve.
- **Données :** nom et e-mail des participants, numéro de téléphone si l'espace exige un code SMS, valeurs saisies, dates et adresses IP des actions, le document.
- **Conservation :** fichiers supprimés 7 jours après la signature par défaut (réglable par l'espace) ; dossier de preuve anonymisé après 10 ans par défaut (5 ou 10 ans), 1 an pour un document non signé.

### 2. Comptes et facturation (VOIRIA SAS responsable de traitement)
- **Données :** nom, e-mail, espace, rôle ; contact et données de paiement chez Stripe.
- **Base légale :** exécution du contrat ; obligations comptables.

### 3. Sécurité du service (VOIRIA SAS responsable de traitement)
- **Données :** journaux d'audit et de connexion (adresse IP, date, action).
- **Base légale :** intérêt légitime (art. 6.1.f) et obligation de sécurité (art. 32).

### Sous-traitants ultérieurs
Contabo GmbH (hébergement, UE), Hostinger (e-mail, UE), Cloudflare (DNS, protection réseau, Turnstile), Stripe (paiements), Sigstore Rekor et l'autorité d'horodatage (empreintes uniquement).
`,
  },
  {
    key: "iam-controle-acces",
    title: "Politique de Contrôle d'Accès et d'Authentification",
    category: "Policy",
    owner: OWNER,
    status: "APPROVED",
    version: "2.0.0",
    locale: "fr",
    summary: "Mots de passe de 10 caractères minimum, double authentification TOTP, limitation des tentatives de connexion, rôles séparés entre espace et plateforme.",
    isPublic: false,
    controlRefs: "ISO-27001-A.5.15|ISO-27001-A.5.17|ISO-27001-A.8.5",
    bodyMarkdown: `# CONTRÔLE D'ACCÈS ET AUTHENTIFICATION

### 1. Authentification
- Mots de passe d'au moins 10 caractères, avec au moins une lettre et un chiffre.
- Double authentification par application (TOTP), avec codes de récupération ; un espace peut l'imposer à tous ses membres.
- Les tentatives de connexion répétées sont ralenties puis refusées temporairement.

### 2. Rôles
- Dans un espace : propriétaire, administrateur, membre.
- La plateforme : un rôle d'administrateur distinct, qui ne voit que les métadonnées des documents (code, statut, dates, nombres).

### 3. Revue
Les comptes d'administration de la plateforme sont revus chaque trimestre et consignés dans le registre « Revues d'accès ».
`,
  },
  {
    key: "retention-purge-donnees",
    title: "Politique de Rétention, Conservation et Purge",
    category: "Policy",
    owner: OWNER,
    status: "APPROVED",
    version: "2.0.0",
    locale: "fr",
    summary: "Fichiers supprimés peu après la signature, dossier de preuve anonymisé à échéance, téléversements orphelins purgés après 24 heures, gel juridique possible.",
    isPublic: false,
    controlRefs: "GDPR-5.1.e|GDPR-17|ISO-27001-A.8.10",
    bodyMarkdown: `# POLITIQUE DE CONSERVATION ET DE PURGE

### 1. Fichiers (document, aperçus, document signé, certificat, signatures dessinées)
- Supprimés **7 jours** après la signature par tous, par défaut ; de 1 jour à 90 jours, 1 an ou 10 ans selon l'offre (Enterprise : jusqu'à suppression).
- Supprimés 7 jours après un refus, une annulation ou une expiration (1 à 30 jours).
- Chaque participant reçoit le document signé et son certificat par e-mail.

### 2. Dossier de preuve (titre, participants, piste d'audit, valeurs saisies, sceau)
- Conservé 10 ans après la signature par défaut (5 ou 10 ans), 1 an pour un document non signé (1 à 5 ans), puis **anonymisé** : noms, e-mails, adresses IP, valeurs saisies et titre sont effacés ; le code de vérification, les dates, les empreintes et le sceau restent, pour que le document signé reste vérifiable.

### 3. Autres
- Téléversements jamais envoyés : supprimés après 24 heures.
- Codes de signature à usage unique : supprimés 30 jours après la fin du document.
- Contenu des e-mails dans le journal d'envoi : effacé 90 jours après l'envoi.
- Un gel juridique (legal hold) suspend la suppression dans son périmètre.
- Les données supprimées sortent des sauvegardes au plus tard 30 jours après.
`,
  },
  {
    key: "procedure-dsar-droits",
    title: "Procédure de Traitement des Demandes d'Exercice de Droits (DSAR)",
    category: "Plan",
    owner: OWNER,
    status: "APPROVED",
    version: "2.0.0",
    locale: "fr",
    summary: "Réception, vérification d'identité, export JSON des données de la personne et clôture dans le délai légal d'un mois.",
    isPublic: false,
    controlRefs: "GDPR-12|GDPR-15|GDPR-17|GDPR-20",
    bodyMarkdown: `# PROCÉDURE DSAR (DROITS DES PERSONNES)

### 1. Réception
Les demandes arrivent à privacy@docurama.eu. Chaque demande est enregistrée dans la console avec son échéance légale (un mois, art. 12.3).

### 2. Vérification d'identité
La réponse n'est envoyée qu'à l'adresse e-mail concernée, ou après une vérification proportionnée de l'identité.

### 3. Export
L'export JSON contient : le profil du compte, les espaces et rôles, les documents où la personne est participante (code, titre, statut, dates), ses consentements et les extraits du journal d'audit la concernant.
C'est le seul cas où un titre de document sort de son espace : il s'agit des données de la personne elle-même.

### 4. Données d'un espace client
Pour les documents dont un espace est responsable de traitement, la demande est transmise à cet espace, qui y répond ; VOIRIA SAS l'assiste (art. 28.3.e).
`,
  },
  {
    key: "securite-fournisseurs-st",
    title: "Politique de Sécurité des Fournisseurs et Sous-Traitants",
    category: "Policy",
    owner: OWNER,
    status: "APPROVED",
    version: "3.0.0",
    locale: "fr",
    summary: "Liste des sous-traitants ultérieurs, accords de traitement (art. 28), hébergement dans l'UE et information préalable des espaces avant tout ajout.",
    isPublic: true,
    controlRefs: "GDPR-28.2|GDPR-28.4|ISO-27001-A.5.19",
    bodyMarkdown: `# SÉCURITÉ DES FOURNISSEURS ET SOUS-TRAITANTS

### 1. Sous-traitants ultérieurs
| Prestataire | Service | Données |
| --- | --- | --- |
| Contabo GmbH (UE) | Hébergement de l'application, de la base et des documents | Toutes les données du service |
| Hostinger (UE) | E-mail sortant et entrant | Adresses et contenu des e-mails |
| Cloudflare | DNS, protection réseau, Turnstile | Adresses IP, métadonnées de requête |
| Stripe | Paiements et factures | Contact de facturation, paiement |
| Sigstore Rekor, autorité d'horodatage | Transparence, horodatage | Empreintes uniquement |

### 2. Exigences
- Un accord de traitement conforme à l'article 28 est en place avec chaque sous-traitant qui reçoit des données personnelles.
- Les documents restent hébergés dans l'Union européenne.
- Les espaces propriétaires sont informés avant l'ajout d'un sous-traitant qui reçoit des données personnelles.
- Une passerelle SMS configurée par un espace est un prestataire de cet espace, pas de VOIRIA SAS.
`,
  },
  {
    key: "rapport-audit-isms-anssi",
    title: "Déclaration de Sécurité : état des lieux",
    category: "Notice",
    owner: OWNER,
    status: "APPROVED",
    version: "2.0.0",
    locale: "fr",
    summary: "Ce que Docurama met en œuvre et ce qu'il n'a pas : pas de certification ISO 27001 ni SOC 2 à ce jour.",
    isPublic: true,
    controlRefs: "ISO-27001-SoA",
    bodyMarkdown: `# DÉCLARATION DE SÉCURITÉ : ÉTAT DES LIEUX

### 1. Certifications
Docurama n'est, à ce jour, ni certifié ISO/IEC 27001, ni audité SOC 2, ni qualifié SecNumCloud. VOIRIA SAS n'est pas un prestataire de services de confiance qualifié eIDAS. Nos mesures s'inspirent de l'ISO/IEC 27001:2022 ; aucune n'est présentée comme certifiée.

### 2. Mesures en place
- Hébergement dans l'Union européenne ; HTTPS partout.
- Clés de scellement chiffrées au repos (AES-256-GCM).
- Documents scellés, horodatés (RFC 3161), PAdES jusqu'au niveau B-LTA, empreintes publiées dans Sigstore Rekor.
- Console d'administration limitée aux métadonnées : l'équipe ne voit ni les documents, ni leurs titres, ni les signataires.
- Aucun outil d'analyse d'audience ni traceur tiers.
- Suppression des fichiers peu après la signature, anonymisation du dossier de preuve à échéance.
- Journal d'audit des actions d'administration.

### 3. Signaler une vulnérabilité
security@docurama.eu, et /.well-known/security.txt.
`,
  },
];
