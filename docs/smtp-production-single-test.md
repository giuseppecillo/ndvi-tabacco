# Test SMTP Aruba diretto: preparazione, non esecuzione

Il codice è inattivo per impostazione predefinita. La preparazione e i test
offline non inviano messaggi, non accedono a Production e non cambiano Secrets.
Nessun endpoint HTTP viene aggiunto. Clerk, il webhook email e Delivered by Clerk
restano invariati.

## Attivazione futura, solo dopo autorizzazione del titolare

Nella configurazione **Production** di Publishing, senza copiare credenziali
nello sviluppo e senza modificare DATABASE_URL:

| Variabile | Valore |
| --- | --- |
| `NITROCROP_SMTP_TEST_ONCE` | `aruba-direct-v1` |
| `NITROCROP_SMTP_TEST_TO` | indirizzo espressamente autorizzato dal titolare |

Non aggiungere queste variabili all'ambiente condiviso o Development. I cinque
Secrets SMTP già configurati restano esclusivamente in Production. Richiesti:
SMTP_HOST, SMTP_PORT=465, SMTP_USER, SMTP_PASS, MAIL_FROM. La sola pubblicazione
del codice, senza attivazione, non avvia il test.

Dopo l'autorizzazione all'esecuzione, il titolare effettua manualmente Republish.
Il test viene richiamato dopo che l'API ha iniziato ad ascoltare; non rende
inaccessibile l'app se fallisce. Le verifiche iniziali già presenti impongono
l'identità runtime e il TLS della connessione operativa. Il test richiede inoltre
NODE_ENV=production e NITROCROP_DB_BACKEND=supabase.

## Sequenza e protezione dalle ripetizioni

Il titolare ha richiesto un quinto tentativo dopo il rifiuto SMTP 550 del quarto,
che aveva superato TLS e autenticazione.
Questo rilascio usa la nuova ricevuta fissa `ema_direct_smtp_aruba_v5`, senza
cancellare o modificare le ricevute `ema_direct_smtp_aruba_v1`,
`ema_direct_smtp_aruba_v2`, `ema_direct_smtp_aruba_v3` e `ema_direct_smtp_aruba_v4`.
Il flag di attivazione resta
`aruba-direct-v1`: se è ancora attivo e la modalità diagnostica è `0`, il quinto
tentativo parte al prossimo avvio Production dopo Republish manuale. Un errore
consuma anche questo tentativo; nessuna rotazione automatica degli identificativi.

1. Valida i cinque parametri SMTP e il destinatario senza stampare valori o
   errori Zod, prima di qualunque collegamento SMTP.
2. Registra una prenotazione con ID fisso `ema_direct_smtp_aruba_v5` e hash nel
   registro esistente `clerk_mail.deliveries`. Non crea né modifica lo schema.
   Nessun corpo, destinatario, password o oggetto è salvato nel registro.
3. Esegue COMMIT **prima** di qualunque verifica SMTP o invio. Se il COMMIT fallisce
   o ha esito incerto, non procede all'SMTP. Il vincolo primario e
   `ON CONFLICT DO NOTHING` impediscono a processi concorrenti e riavvii di inviare
   nuovamente il test.
4. Esegue `verify()` tramite Nodemailer: TLS implicito su 465, certificato e
   hostname verificati, TLS minimo 1.2, autenticazione con i Secrets esistenti.
5. Solo dopo verifica riuscita esegue una singola chiamata `sendMail()` usando
   la stessa configurazione e lo stesso costruttore del messaggio del mailer.
   Nessun retry automatico dell'invio.
6. Registra conteggi accettati/rifiutati e il Message-ID locale controllato,
   senza indirizzi o risposta testuale del server. Se accettato, aggiorna lo
   stato del solo record di test. Nessun dato applicativo viene modificato.

Oggetto: **Test SMTP Aruba da Nitrocrop**

Corpo: **Questa email verifica l’invio diretto dal backend Replit tramite Aruba,
senza coinvolgere Clerk.**

Mittente: MAIL_FROM. Nessun codice o link di autenticazione.

La prenotazione è intenzionalmente **at-most-once**: un crash dopo la prenotazione
ma prima dell'invio può significare zero email. Anche un errore di verifica o
invio consuma il tentativo. Non cancellare/reset­tare il record per ritentare
automaticamente; un nuovo test richiede una nuova decisione del titolare.
Questo comportamento è separato dai normali retry del webhook Clerk.

## Risultati nei log Production

### Diagnostica della configurazione senza invio

Prima di un rilascio destinato soltanto alla diagnosi, il titolare imposta
`NITROCROP_SMTP_TEST_DIAGNOSTIC_ONLY=1` nei Production app secrets, mantenendo
`NITROCROP_SMTP_TEST_ONCE=aruba-direct-v1`. In questa modalità il test non apre
connessioni DB/SMTP, non prenota il tentativo e non invia messaggi, neppure se la
configurazione è valida. Non verifica le credenziali presso Aruba.

Una configurazione valida produce `SMTP_DIRECT_TEST_CONFIG_VALID`.
Una configurazione non valida produce `SMTP_DIRECT_TEST_FAILED` con
`configurationIssues`: elenco dei soli nomi dei campi noti e motivi fissi
`missing`, `empty`, `invalid_format`, `invalid_value`. Nessun valore, messaggio
Zod o dettaglio dell'eccezione viene registrato. Tutti i campi vengono verificati
insieme, incluso il destinatario. Non vengono normalizzati o corretti Secrets.

La diagnostica dettagliata aggiunge `configurationChecks` per tutti e sei i
campi, con `format_valid`, `invalid` oppure `present_not_authenticated` per
utente/password presenti: la sola presenza non prova l'autenticazione.
Ogni errore include un `detail` fisso: campo obbligatorio, valore vuoto, spazi ai
margini, a capo, virgolette esterne, hostname con protocollo/porta/percorso,
caratteri hostname non ammessi, porta diversa da 465, email con nome visualizzato,
destinatari multipli o formato email non valido. Nessuna lunghezza, impronta,
porzione o caratteristica interna della password viene registrata; credenziali
non vuote restano opache e vengono validate soltanto dal server SMTP nel test
successivamente autorizzato. Il report riguarda il processo che lo ha emesso,
non prova come siano salvati i Secrets nell'interfaccia.

Non disattivare la modalità diagnostica per eseguire un invio senza una successiva
autorizzazione del titolare.

- `SMTP_DIRECT_TEST_CLAIMED`: configurazione validata e prenotazione persistita.
- `SMTP_DIRECT_TEST_VERIFIED`: verifica TLS/certificato/hostname e autenticazione
  completata. Non significa che il messaggio sia già stato inviato.
- `SMTP_DIRECT_TEST_ACCEPTED`: un destinatario accettato, zero rifiutati;
  Message-ID locale `<nitrocrop-smtp-aruba-v5@nitrocrop.taurusagsolution.com>`.
  `inboxDelivery=unconfirmed`: la ricezione in casella la conferma il destinatario.
- `SMTP_DIRECT_TEST_RECORDED`: esito di accettazione aggiornato nel registro.
- `SMTP_DIRECT_TEST_FAILED`: fase, motivo chiuso e codice SMTP numerico se
  disponibile. Nessuna password, indirizzo, testo SMTP remoto o corpo email.
  Un errore DB dopo ACCEPTED non annulla l'accettazione SMTP e non genera retry.
- `SMTP_DIRECT_TEST_SKIPPED`: il tentativo è già stato prenotato; nessun nuovo
  collegamento SMTP.
- `SMTP_DIRECT_TEST_BLOCKED`: contesto diverso da Production/Supabase.

Dopo aver raccolto l'esito, impostare NITROCROP_SMTP_TEST_ONCE=0 nella configurazione
Production per un successivo rilascio autorizzato. La protezione persistente
rimane efficace anche prima della disattivazione. Non rimuovere il registro per
il normale funzionamento.
