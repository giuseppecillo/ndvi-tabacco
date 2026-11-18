# Email di autenticazione Clerk tramite SMTP Aruba

## Stato e limiti

Implementato nel backend esistente; non attivato nel dashboard Clerk.
Dominio, proxy, chiavi, sessioni, ruoli utente e logica di autenticazione restano invariati.
**Delivered by Clerk deve rimanere attivo durante la preparazione e il collaudo iniziale.**
Nessuna migrazione SQL viene eseguita da avvio, build, post-merge o pubblicazione.
La migrazione del registro persistente è stata **applicata su Supabase Agri Precision**
con autorizzazione del titolare. Non rieseguirla: il registro esiste già.

### Evento verificato, non presunto

Fonti ufficiali consultate:

- [Schema webhook ufficiale Clerk](https://github.com/clerk/openapi-specs/blob/main/webhooks/2025-04-15.yml):
  `x-webhooks.email.created`, payload `EmailEventPayload`.
- SDK realmente installato `@clerk/backend` 3.26.3:
  `EmailWebhookEvent = Webhook<'email.created', EmailJSON>`.

Entrambe indicano **`email.created`**, non `emails.created`.
Campi usati: `data.id`, `object`, `delivered_by_clerk`,
`to_email_address`, `subject`, `body` (HTML), `body_plain` (testo opzionale).
Destinatario, oggetto e contenuto rimangono quelli di Clerk. Mittente ed envelope
SMTP utilizzano `MAIL_FROM`. Non generiamo codici, link o template alternativi.
I campi facoltativi dello schema Clerk diventano obbligatori solo quando
necessari per spedire: messaggio non inviato da Clerk, destinatario valido,
oggetto e almeno un contenuto non vuoto.

Questa verifica riguarda lo schema pubblico ufficiale e l'SDK in uso, **non**
una consegna reale della specifica istanza Production. Confermare l'evento nel
dashboard e collaudare una consegna firmata prima di cambiare i template.

## Endpoint e sicurezza

`POST https://nitrocrop.taurusagsolution.com/api/webhooks/clerk-email`

- Corpo JSON originale, limite 256 KiB, compressione non ammessa.
- Prima di parser JSON, sessioni Clerk, gate di manutenzione e controllo
  same-origin. L'eccezione riguarda soltanto questo POST; le altre API non cambiano.
- Firma Svix con `CLERK_EMAIL_WEBHOOK_SIGNING_SECRET` e header
  `svix-id`, `svix-timestamp`, `svix-signature`, inclusa tolleranza temporale
  dell'SDK. Nessuna opzione per saltare la verifica.
- Nessuna firma valida: 401; Secret mancante: 503; payload firmato inutilizzabile: 400.
- Eventi firmati non pertinenti e `delivered_by_clerk=true`: 204 senza SMTP
  né registrazioni nel database. Flag mancante: 400, mai assunto falso.
- Errori SMTP/DB o invio concorrente: 503 e `Retry-After: 30`.
  Svix deve mantenere i retry attivi; monitorare e riprocessare i tentativi
  falliti nel dashboard prima della scadenza dei codici/link.
- Log applicativi: solo esito HTTP e categoria statica di errore. Non vengono
  registrati header Svix, credenziali SMTP, destinatario, oggetto, link, codici,
  payload, contenuto email o risposta/errore originale del server SMTP.
  Eventuali log del provider SMTP/Clerk restano gestiti dai rispettivi servizi.
- Diagnostica dei 503: il codice `CLERK_EMAIL_DELIVERY_RETRY` include
  `deliveryStage` e `deliveryReason`, scelti da categorie fisse. Per SMTP può
  includere solo un `smtpStatus` numerico ammesso (ad esempio 535), mai la
  risposta testuale del server. Esempi: `smtp_config/invalid_configuration`,
  `smtp_send/authentication_failed`, `receipt_insert/table_missing`,
  `receipt_sent/insufficient_privilege`, `db_commit/connection_failed`.
  I codici non riconosciuti diventano `unclassified`; nessuna eccezione
  originale viene allegata al log. La fase `db_commit` o `receipt_sent` dopo
  un invio può indicare un esito SMTP già positivo: non ripetere invii manuali
  senza riconciliare l'esito. Questa diagnostica non cambia risposta HTTP,
  retry, privilegi o consegna e richiede una pubblicazione manuale per
  comparire nei nuovi tentativi Production.
- Nodemailer: TLS implicito obbligatorio, porta **465**, verifica certificato
  e hostname attiva, TLS >=1.2, debug e logger SMTP disabilitati, accesso
  a file/URL remoti disabilitato.

## Persistenza e retry

Il backend usa il pool applicativo di `@workspace/db`, quindi il backend
operativo scelto dalla configurazione esistente, **non una nuova connessione**
che ripieghi su `DATABASE_URL`.

Tabella dedicata `clerk_mail.deliveries`, schema non esposto tramite Data API.
Registra solo ID email Clerk, SHA-256 dei campi di invio, stato, conteggio tentativi
e timestamp. Nessun contenuto email da recuperare dal database.

Una transazione e un lock di riga serializzano le consegne dello stesso ID
anche fra più processi. Dopo SMTP accettato, stato `sent` e COMMIT devono riuscire
prima del 204. I duplicati già completati non vengono rispediti. Un fallimento
SMTP registra il tentativo ma restituisce 503: il payload originale resta
responsabilità del retry Svix, **non** di una coda locale in memoria.
Nessun 202 per un semplice inserimento `pending`.

**Limite importante di SMTP:** accettazione SMTP e COMMIT PostgreSQL non formano
una transazione distribuita. Un crash dopo l'accettazione e prima del COMMIT,
oppure una risposta SMTP finale persa, può causare un duplicato al retry.
Il Message-ID stabile facilita la riconciliazione ma non impone la deduplicazione
al destinatario. Non viene promessa una consegna “exactly once”. Un 204 attesta
accettazione SMTP/registrazione, non l'arrivo certo in posta in entrata.
Svix ha un numero/finestra di retry finiti: necessaria supervisione dei fallimenti.

Non cancellare ricevute senza una politica di conservazione approvata:
riabiliterebbe gli invii di webhook vecchi riprodotti dal dashboard.

## Preparazione necessaria prima dell'attivazione

1. **Completato: migrazione SQL autorizzata** sul database operativo Supabase esistente:
   `lib/db/migration-preparation/migrations/clerk-email-receipts.sql`.
   Crea soltanto schema/registro e privilegi circoscritti ad `app_runtime`.
   Non modifica tabelle esistenti, dati utente, privilegi globali o ruoli gestiti.
   Non è idempotente per scelta: in presenza di oggetti omonimi si interrompe
   invece di riutilizzare oggetti non verificati.
   Prima del COMMIT operativo controllare le ACL e RLS effettive, incluso
   l'effetto dei default privileges del proprietario. Non esporre `clerk_mail`
   nelle impostazioni Data API. Nessun accesso SQL ordinario allo sviluppo
   viene introdotto. Non eseguire lo script sul database Replit per questa feature.
2. Nei **Production app secrets / Deployment secrets** inserire in sicurezza:

   | Nome | Contenuto |
   |---|---|
   | `SMTP_HOST` | Host ufficiale SMTP della specifica casella Aruba |
   | `SMTP_PORT` | `465` |
   | `SMTP_USER` | Utente della casella mittente |
   | `SMTP_PASS` | Password SMTP dedicata, se disponibile |
   | `MAIL_FROM` | Indirizzo mittente autorizzato da Aruba |
   | `CLERK_EMAIL_WEBHOOK_SIGNING_SECRET` | Signing secret dell'endpoint nella stessa istanza Clerk Production |

   Non utilizzare chiavi Clerk come signing secret. Non inserire valori in chat,
   file, repository, comandi shell, screenshot o variabili `VITE_*`.
   Non copiare credenziali Production nello sviluppo ordinario.
   Gli host Aruba possono differire secondo il servizio/casella: usare quelli
   indicati dal pannello ufficiale della casella, non un hostname dedotto.
   Per test in sviluppo utilizzare solo casella/endpoint/segreti dedicati di test.
3. Creare l'endpoint webhook nella **stessa istanza Clerk Production**, selezionare
   soltanto `email.created`, conservare attivi i retry, copiare il suo signing
   secret direttamente nei Secrets. Lasciare **Delivered by Clerk attivo**.
   Creare/configurare l'endpoint non viene effettuato automaticamente dal codice.
4. Pubblicazione **manuale**, dopo i controlli build e la configurazione persistente.
   Non servono modifiche al proxy, al dominio Clerk, alle sue chiavi o a `DATABASE_URL`.
   L'assenza del nuovo schema/SMTP non impedisce l'avvio dell'app: l'endpoint
   fallisce con 503 quando necessario, senza fingere una consegna riuscita.

## Collaudo SMTP riservato

Preparato il comando locale, **non eseguito**:

```sh
pnpm --filter @workspace/api-server run smtp:test --to DESTINATARIO_AUTORIZZATO --send
```

Eseguirlo solo dopo che il titolare indica il destinatario e autorizza l'invio.
Utilizza gli stessi Secrets del mailer e un testo di test fisso privo di codici
o link. Non caricare per questo le credenziali Production nello sviluppo:
usare un contesto operativo autorizzato che abbia già i Secrets corretti,
oppure una casella SMTP di collaudo separata. Non esiste un endpoint HTTP di test
o di invio libero.

Un test SMTP non sostituisce quello end-to-end: dopo la pubblicazione verificare
anche che la route sia raggiungibile senza sessione, respinga firme non valide,
riconosca i webhook reali firmati e ignori quelli ancora gestiti da Clerk.
Solo dopo questi esiti e un'ulteriore decisione esplicita del titolare,
disattivare Delivered by Clerk **su un solo template di prova per un account QA**
e verificare email reale, codice/link originale, retry e deduplicazione.
Non usare utenti reali senza consenso. Se il messaggio non arriva, riattivare
subito Delivered by Clerk per quel template; controllare prima eventuali retry
in attesa per evitare doppi invii. Nessun template viene cambiato da questa feature.

## Verifiche offline

```sh
pnpm --filter @workspace/api-server run test:clerk-email
pnpm --filter @workspace/api-server run typecheck
pnpm --filter @workspace/api-server run build
```

Le prove usano firme Svix vere con chiave sintetica, richieste HTTP locali,
SMTP simulato e modello di transazione/lock SQL. Non collegano Supabase/Replit,
non inviano email e non certificano che una migrazione o i privilegi reali siano
già stati applicati. La persistenza reale e il recapito Aruba richiedono collaudo
nell'ambiente autorizzato dopo configurazione.

### Esito della preparazione

- **14 test offline superati**, controllo TypeScript e build API superati.
- Workflow API riavviato correttamente con verifiche schema in sola lettura.
- Health della preview HTTP 200; webhook senza configurazione HTTP 503,
  senza richiedere sessione né fingere un invio riuscito.
- Le sei nuove voci **non risultano presenti come Secrets Production**
  nel controllo di sola esistenza eseguito durante la preparazione.
- Nessuna email reale inviata, nessuna modifica ai Secrets o pubblicazione effettuata.

### Migrazione autorizzata e rilascio preparato — 18 novembre 2026

- Applicato il file SQL revisionato, SHA-256
  `23f841f4d86060a9acadbd0763fc4e1d932526c47a83d5aff15bf68ab617e4ba`.
- Collegamento limitato al Supabase già approvato, con verifica CA ufficiale,
  hostname e TLS; identità amministrativa/primario verificata prima delle scritture.
- Unica transazione di scrittura: creati schema `clerk_mail`, tabella
  `clerk_mail.deliveries`, tre policy runtime, ACL circoscritte e RLS forzata.
- Prima del COMMIT: tabella vuota, permessi runtime richiesti presenti, accessi
  effettivi negati ad `anon`, `authenticated`, `service_role`, `app_readonly`
  e `app_migrator`; confrontati identici i metadati degli oggetti preesistenti in
  `public` e `agronomy_catalogue`. Nessuna DML sui dati preesistenti.
- Runner manuale isolato:
  `lib/db/migration-preparation/operational/apply-clerk-email.ts`.
  Non è richiamato da build, avvio, post-merge o Publish; rifiuta destinazioni
  diverse e uno schema `clerk_mail` già esistente.
- Rapporto tecnico privo di credenziali:
  `generated-artifacts/clerk-email-migration.json` (escluso da Git/pubblicazione).
- TypeScript e build API nuovamente superati; health preview HTTP 200.
  I 14 test offline dell'implementazione restano validi: nessuna modifica al mailer.
- Configurazione di pubblicazione esistente verificata: build API senza SQL,
  avvio API esistente e health `/api/healthz`; nessun cambio di connessioni,
  variabili o configurazione di pubblicazione.
- Il deployment attuale risulta pubblico con build riuscita. URL di produzione
  confermato dal servizio di deployment:
  `https://nitrocrop.taurusagsolution.com`.
- Endpoint da configurare per il prossimo rilascio:
  `https://nitrocrop.taurusagsolution.com/api/webhooks/clerk-email`.
  Selezionare **`email.created`** nella stessa istanza Clerk **Production**.
  La pubblicazione del nuovo codice non è stata avviata.
- Nuovo controllo di sola esistenza: tutti e sei i Secrets Production risultano
  assenti. Inserirli in Publishing → Adjust settings → Production app secrets.
  Eventuali valori presenti soltanto nella bozza dell'interfaccia non sono stati
  verificati. Non chiedere o condividere valori in chat.
- Nessuna modifica alla dashboard Clerk: **Delivered by Clerk non è stato disattivato**.
  Per considerare Aruba operativo servono ancora configurazione dei Secrets,
  pubblicazione manuale e collaudo SMTP verso un destinatario autorizzato.
