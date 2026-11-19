# Unificazione utenti e piani

## Regola operativa

Tutti i moduli applicativi utilizzano lo stesso pool `@workspace/db`, verificato
all'avvio. L'importazione storica `src/lib/db.ts` è solo una riesportazione di
quel pool: non crea altre connessioni. In Production il backend resta selezionato
da `NITROCROP_DB_BACKEND=supabase`, con la credenziale runtime dedicata.
`DATABASE_URL` non viene modificata. La preview resta isolata sul database di
sviluppo: non riceve la credenziale runtime Production.

Non si tratta di una sincronizzazione permanente fra due archivi: dopo il
Republish utenti, autorizzazioni, piani, rilievi e sicurezza leggono e scrivono
esclusivamente nel backend selezionato. La sorgente Replit non viene cancellata.

## Riconciliazione autorizzata

Operazione manuale, mai collegata a startup, build o post-merge:

```sh
pnpm --filter @workspace/scripts exec tsx ../lib/db/migration-preparation/operational/reconcile-accounts.ts --inspect-account-reconciliation
pnpm --filter @workspace/scripts exec tsx ../lib/db/migration-preparation/operational/reconcile-accounts.ts --apply-approved-account-reconciliation
```

Il primo comando è in sola lettura. Il secondo richiede autorizzazione esplicita:
inserisce soltanto record mancanti in `app_users`, `app_plan_state`,
`security_events`. Non sovrascrive record, non cambia schema, privilegi o RLS,
non elimina dati. Qualsiasi conflitto o differenza nei rilievi, nelle richieste
privacy o nello stato di bootstrap arresta l'operazione.

Origine: connessione Production già identificata, credenziale dedicata,
identità del primario e TLS verificati; transazioni READ ONLY.
Destinazione: solo Agri Precision già identificato, CA e hostname verificati.
Una transazione SERIALIZABLE sulla destinazione, lock timeout 1 secondo,
colonne esplicite, verifiche prima del COMMIT e ROLLBACK in caso di errore.
La sorgente viene riletta in un nuovo snapshot prima del COMMIT.

### Risultato del 19 novembre 2026

- Aggiunti 2 utenti, 4 record di piani/contratti, 5 eventi amministrativi.
- Destinazione: 3 utenti, 4 record piani/contratti, 6 eventi amministrativi.
- Preservati i 22 rilievi, identici nei due archivi, e tutti i record esistenti.
- Nessuna scrittura sulla sorgente, modifica a Clerk o cambio credenziali.

La release pubblicata precedente può ancora scrivere sulla vecchia connessione.
Non creare/reinviare inviti o modificare piani durante il passaggio al nuovo
codice. Prima del Republish ricontrollare la riconciliazione: un conflitto non va
risolto sovrascrivendo alla cieca. Se vengono aggiunti altri record, ripetere
soltanto l'inserimento dei mancanti entro l'autorizzazione applicabile.

## Collaudo

`test:accounts` controlla inviti, cooldown, collegamento dell'email primaria
verificata all'account esistente e rifiuto degli utenti non autorizzati.
Include un controllo che vieta pool alternativi nei moduli runtime.
Piani e catalogo conservano i propri test; la riconciliazione ha test offline
per idempotenza, conflitti, identità duplicate e conservazione degli altri dati.

La password rimane esclusivamente in Clerk. Il record locale viene creato
dall'amministratore prima dell'invito e collegato a Clerk al primo accesso alle
API dell'app; non viene creato un secondo account alla registrazione.

## Test SMTP inviti monouso, Production

Non sono necessarie password in chat o nello sviluppo.
Riutilizza `SMTP_HOST`, `SMTP_PORT=465` e i Secret dedicati agli inviti:
`SMTP_USER_INVITO`, `SMTP_PASS_INVITO`, `MAIL_FROM_INVITO`.
Per il webhook serve inoltre `CLERK_INVITO_WEBHOOK_SIGNING_SECRET`.

Prima del Republish manuale configurare in Production:

- `NITROCROP_SMTP_TEST_ONCE=aruba-invito-v1`
- `NITROCROP_SMTP_INVITO_TEST_TO`: solo il destinatario autorizzato dal titolare.
- `NITROCROP_SMTP_TEST_DIAGNOSTIC_ONLY=0`

Il vecchio destinatario `NITROCROP_SMTP_TEST_TO` non viene riutilizzato.
Solo questa campagna attiva la nuova prova. Prenotazione persistente distinta
prima della connessione SMTP, TLS/hostname verificati, autenticazione e un solo
tentativo di invio. Nessun codice o link di accesso; nessun invito Clerk creato.
Il messaggio è il test SMTP ordinario, non una vera email di registrazione.
Non si ripete automaticamente neppure dopo errore o riavvio.
I log della nuova prova riportano `channel=invitation`, senza credenziali o email.

Il test parte dopo l'avvio della Production, non durante la build.
La Shell di sviluppo non attesta la presenza dei Deployment Secrets.
La consegna nella casella deve essere confermata dal destinatario.
Non disattivare Delivered by Clerk prima del collaudo firmato del webhook
e della successiva autorizzazione.

## Limiti del collaudo precedente al rilascio

I metadati confermano per `app_runtime` SELECT/INSERT/UPDATE/DELETE su utenti,
piani e rilievi; il registro sicurezza mantiene SELECT/INSERT e i privilegi
di colonna previsti, senza estendere UPDATE o DELETE a tutta la tabella.
Il tentativo QA di assumere temporaneamente `app_runtime` è stato respinto
con SQLSTATE 42501 prima di qualsiasi INSERT sintetico. Transazione annullata:
nessun record sintetico creato e nessuna modifica ai privilegi per aggirare
il limite. Non equivale a un errore di autenticazione della credenziale runtime.
Le scritture con la credenziale effettiva della Production restano da verificare
dopo il rilascio; la credenziale non viene copiata nello sviluppo.
