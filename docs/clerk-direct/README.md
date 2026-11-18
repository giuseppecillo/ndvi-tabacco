# Connessione Clerk diretta — preparazione NON ATTIVATA

## Stato e limite di rilascio

La verifica tramite `checkClerkManagementStatus` ha restituito `managed` e
`dashboardAccess: authorized`. La consultazione della documentazione Replit non
ha individuato un opt-out supportato dall'iniezione automatica di
`CLERK_PROXY_URL` e `VITE_CLERK_PROXY_URL` per un'istanza Clerk gestita.
La guida dell'integrazione prescrive il proxy per il caricamento in Production.

Di conseguenza **il rilascio diretto mantenendo la stessa istanza gestita non è
confermato come supportato**. Non eliminare l'istanza e non crearne un'altra:
non rispetterebbe il requisito di preservare l'attuale Production.
Occorre una conferma del supporto Replit per questa specifica istanza prima
dell'attivazione. L'accesso autorizzato alla dashboard non prova tale supporto.

Non sono stati letti i valori delle chiavi né ispezionate le variabili private
del deployment. Non sono stati modificati Secret, DNS, Clerk, database o release.

## Codice candidato

`candidate-changes.mjs` descrive sostituzioni esatte, **non importate dall'app**:

1. `SecurityRoot.tsx`: uso diretto di `VITE_CLERK_PUBLISHABLE_KEY`, senza
   `publishableKeyFromHost`, `VITE_CLERK_PROXY_URL` o prop `proxyUrl`.
2. `app.ts`: uso diretto di `CLERK_PUBLISHABLE_KEY`, errore esplicito se assente;
   rimozione del montaggio del proxy e della derivazione dall'hostname.
3. Middleware Express con `proxyUrl: ""` per disattivare anche il fallback
   implicito a `CLERK_PROXY_URL` dell'SDK installato. Il semplice `undefined` non
   basta. `frontendApiProxy: { enabled: false }` disattiva il proxy integrato SDK.
4. Estrazione di `getPublicRequestHost` in `lib/public-request-host.ts`:
   identico comportamento per Host e X-Forwarded-Host, senza dipendenza dal proxy.
   Restano obbligatori l'allowlist e `safeBrowserOrigin`.
5. In `access.ts` cambiano soltanto l'import e il nome di questa utilità.
   Ruoli, utenti, sessioni, query, autorizzazioni e controlli di origine restano
   invariati. L'autenticazione web resta cookie-based.
6. Il vecchio file proxy rimane non importato, per il rollback; nessun suo endpoint
   viene montato dal candidato. Nessun fallback applicativo a `/api/__clerk`.

Le sostituzioni si arrestano se il sorgente cambia: nessuna applicazione parziale.
Lo script di verifica compone i file **solo in memoria**, senza attivarli o
scriverli. L'attivazione richiederà un intervento successivo autorizzato.

## Verifica offline

```sh
node docs/clerk-direct/verify.mjs
```

Controlla il cablaggio candidato, la conservazione byte-per-byte delle regole
di accesso, sei forme degli header host, il fallback dell'SDK realmente installato
e TypeScript dei due progetti con i sorgenti candidati in memoria.
Non effettua accessi a Clerk, autenticazioni, chiamate HTTP o query.

Questo non dimostra che l'istanza Production accetti richieste dirette, che i
CNAME/certificati siano corretti o che Replit mantenga questa configurazione.
Il collaudo autenticato completo deve avvenire dopo la risoluzione del blocco
di piattaforma e un rilascio esplicitamente autorizzato.

Esito della preparazione: controlli del candidato superati, sei casi Host
superati, override dell'SDK verificato, TypeScript dei due progetti candidato
superato e quattro test esistenti della policy di origine superati.
Nessun collaudo autenticato o pubblicazione è stato eseguito.

## Elenco esatto delle variabili per un futuro rilascio

| Variabile | Azione successiva, non eseguita |
| --- | --- |
| `VITE_CLERK_PUBLISHABLE_KEY` | Confermare la chiave ufficiale dell'attuale istanza Production e del dominio Clerk attuale; compilazione frontend. Non usare la chiave di sviluppo. |
| `CLERK_PUBLISHABLE_KEY` | Confermare la stessa publishable key ufficiale nel runtime backend. |
| `CLERK_SECRET_KEY` | Conservare la chiave della medesima istanza Production. Non ruotarla o mostrarla. |
| `VITE_CLERK_PROXY_URL` | Non consumata dal candidato; la sua rimozione persistente lato piattaforma è da confermare. |
| `CLERK_PROXY_URL` | Non usata per inoltrare richieste nel candidato, grazie all'override esplicito; la rimozione persistente lato piattaforma è da confermare. |

Nessuna nuova variabile obbligatoria. Non modificare `DATABASE_URL`,
`NITROCROP_RUNTIME_DATABASE_URL` o le variabili backend Supabase.
Le variabili `VITE_*` richiedono una nuova build: cambiare solo il runtime non
aggiorna il bundle già pubblicato. Non copiare chiavi live nello sviluppo.

## Sequenza di rilascio, solo dopo sblocco e autorizzazione

1. Ottenere conferma che la stessa istanza gestita supporti connessione diretta
   e come evitare una riconfigurazione automatica incompatibile.
2. Nella stessa istanza Clerk **Production**, confermare il dominio Clerk
   attuale e il suo stato DNS/TLS. Il dominio dell'app rimane
   `nitrocrop.taurusagsolution.com`. Non impostare ancora `taurusagsolution.com`
   come nuovo dominio Clerk; non inventare target DNS.
3. Confermare in canale sicuro la corrispondenza delle chiavi ufficiali con questa
   istanza. Non mostrare né registrare i valori. Applicare solo le modifiche
   alle variabili approvate nella tabella.
4. Applicare i sorgenti candidati; verificare TypeScript e build con le variabili
   Production corrette e senza rendere visibile alcuna chiave segreta.
5. Pubblicare manualmente soltanto dopo autorizzazione. Il candidato corrente
   non è una release pronta o raccomandata per la pubblicazione.
6. Verificare nelle richieste del browser il caricamento della Frontend API dal
   dominio Clerk attuale, non da `/api/__clerk`; nessun errore DNS/TLS.
7. Collaudare login email/password e Google se abilitato, logout, recupero
   password, accettazione invito, amministrazione, utente ordinario e API
   protette. Usare identità QA autorizzate, senza invii o modifiche reali
   non autorizzati. Verificare che gli identificativi Clerk restino invariati.
8. Confermare rifiuto di richieste non autenticate, ruoli non autorizzati e
   origini non ammesse. Verificare da desktop e smartphone.
9. In caso di problemi, ripristinare la release/configurazione proxy precedente
   concordata, senza cancellare utenti, chiavi, domini o dati.

Solo dopo questo collaudo si potrà valutare separatamente il cambio del dominio
Clerk a `taurusagsolution.com`. Nessun cambio dominio è incluso qui.
