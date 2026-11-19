---
name: Clerk email delivery boundaries
description: Preserve the current Clerk integration when adding SMTP; verify before parsing and distinguish durable receipts from exactly-once SMTP.
---

Mantenere dominio, proxy, chiavi e logica di autenticazione esistenti quando si
lavora sull'invio SMTP. Non disattivare Delivered by Clerk senza autorizzazione
successiva al collaudo.

**Why:** il titolare richiede un trasporto email aggiuntivo, non una migrazione
dell'autenticazione; un errore nell'invio può impedire il recupero account.

**How to apply:** verificare l'evento nello schema ufficiale e nell'SDK corrente,
senza presumere il plurale. Non leggere né registrare payload reali per fare
diagnostica e non usare credenziali Production nello sviluppo ordinario.

Verificare la firma sul corpo originale, quindi effettuare esplicitamente il
parsing JSON. Non dipendere dal valore restituito da Svix `verify`.

**Why:** Svix 2.x installato valida la firma ma restituisce `undefined`, a
differenza degli esempi che assumono un payload restituito; quei webhook validi
verrebbero erroneamente respinti.

**How to apply:** conservare un test HTTP con firma reale sintetica e JSON
formattato con spazi; controllare nuovamente il contratto SDK agli aggiornamenti.

Distinguere deduplicazione persistente, accettazione SMTP e recapito in inbox.

**Why:** SMTP e PostgreSQL non condividono una transazione; un crash dopo
accettazione e prima della ricevuta persistente può produrre duplicati al retry.

**How to apply:** non promettere “exactly once”, non confermare webhook prima
dell'accettazione SMTP e del COMMIT, e mantenere supervisione dei retry falliti.

Nei test SMTP diretti monouso, privilegiare l'assenza di invii ripetuti rispetto
alla garanzia che il messaggio parta: una prenotazione durevole deve precedere
qualsiasi tentativo e non essere riutilizzata dopo un errore o un crash.

**Why:** il titolare ha richiesto una sola email di prova, senza tentativi
automatici ripetuti; la normale politica di retry dei webhook non è adatta.

**How to apply:** tenere distinta la semantica del test da quella dei messaggi di
autenticazione e richiedere una nuova decisione prima di ripetere un test incerto.

Il titolare richiede una casella distinta per gli inviti, con credenziali
`SMTP_USER_INVITO` e `SMTP_PASS_INVITO`, separata dalle email di autenticazione.
Il mittente degli inviti deve essere configurabile separatamente con
`MAIL_FROM_INVITO`, non imposto uguale al nome utente SMTP.

**Why:** gli inviti devono essere inviati da un'altra casella di posta, come
richiesto esplicitamente dal titolare.

**How to apply:** non ripiegare sulle credenziali ordinarie quando quelle
dedicate agli inviti mancano; mantenere distinti i messaggi dei due canali.
