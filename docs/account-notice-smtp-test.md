# Prova SMTP: invito account e notifica cambio password

## Test della sola casella inviti

Per pubblicare una sola prova del servizio inviti, senza attivare il test
notifica password, usare queste impostazioni in Production app secrets:

| Nome | Valore |
| --- | --- |
| NITROCROP_SMTP_TEST_ONCE | aruba-invito-v1 |
| NITROCROP_SMTP_INVITO_TEST_TO | Il destinatario di prova autorizzato |
| NITROCROP_SMTP_TEST_DIAGNOSTIC_ONLY | 0 |

Il mittente effettivo è esclusivamente `MAIL_FROM_INVITO`, con autenticazione
`SMTP_USER_INVITO` e `SMTP_PASS_INVITO`. Controllare l'ortografia del dominio
della casella prima della pubblicazione: il codice non sostituisce né corregge
il mittente configurato. `SMTP_HOST` e `SMTP_PORT=465` sono condivisi.
Le variabili del test doppio e del vecchio test generico non attivano invii
aggiuntivi quando è selezionata questa campagna.

È supportato anche `NITROCROP_SMTP_TEST_TO` come destinatario condiviso:
viene usato solo se `NITROCROP_SMTP_INVITO_TEST_TO` non è definito.
Un valore dedicato presente ma vuoto o non valido blocca il test, senza
ripiegare su un altro indirizzo. I log indicano `campaign` e `recipientSetting`
(soltanto il nome della variabile scelta, mai l'indirizzo o le credenziali).
Gli spazi iniziali e finali di `NITROCROP_SMTP_TEST_ONCE` sono ignorati nel
confronto con la campagna autorizzata. Nomi diversi o spazi interni non sono
accettati. Credenziali SMTP e indirizzi non vengono corretti o troncati.

Il titolare ha autorizzato un secondo tentativo dopo il rifiuto SMTP 535.
Questa release usa `ema_direct_smtp_invito_v2`, senza modificare né azzerare
la prima ricevuta. La campagna resta `aruba-invito-v1`, senza nuovi Secret.
Se la seconda ricevuta è già prenotata, si arresta con `already_claimed`.
Non effettuare reset o rotazioni automatiche.
Il controllo di disponibilità della ricevuta deve essere in sola lettura.
Il messaggio è una prova SMTP diretta, non un vero invito Clerk e non crea
utenti. Nessun invio durante build o test offline: il tentativo è previsto
all'avvio della release Production dopo Republish manuale.

## Test abbinato dei due canali

Due messaggi esplicitamente contrassegnati TEST, non eventi Clerk reali:
nessun account nuovo, cambio password, codice o link di autenticazione.
Questa prova verifica i due trasporti SMTP, non il contenuto dei modelli Clerk
né l'intero flusso di registrazione/cambio password.

In Publishing → Adjust settings → Production app secrets, prima del Republish:

| Nome | Valore |
| --- | --- |
| NITROCROP_SMTP_TEST_ONCE | aruba-account-notices-v1 |
| NITROCROP_SMTP_ACCOUNT_TEST_TO | Solo il destinatario autorizzato dal titolare |
| NITROCROP_SMTP_TEST_DIAGNOSTIC_ONLY | 0 |

Non modificare le credenziali esistenti. Il messaggio di invito usa
SMTP_USER_INVITO, SMTP_PASS_INVITO, MAIL_FROM_INVITO; la notifica usa SMTP_USER,
SMTP_PASS, MAIL_FROM. SMTP_HOST e SMTP_PORT=465 restano condivisi; verifica TLS
del certificato e dell'hostname attiva. Nessun fallback tra caselle.

L'invio parte solo dopo il Republish manuale, all'avvio della Production
con backend Supabase. Non è un comando invocabile dalla Shell di sviluppo.
Nessun endpoint pubblico, modifica a Clerk, Delivered by Clerk, DNS o schema.

Ogni canale prenota una ricevuta durevole prima di qualsiasi connessione SMTP.
Quella dell'invito è la stessa del test singolo di questa release: non si resetta e, se consumata,
il messaggio non riparte. La notifica ha una ricevuta separata.
Non vengono mai effettuati retry automatici, neppure dopo errori o riavvii.
La vecchia campagna generica non viene eseguita insieme al test abbinato.
Per la campagna abbinata il destinatario dedicato è
`NITROCROP_SMTP_ACCOUNT_TEST_TO`; se non definito viene mantenuto
`NITROCROP_SMTP_TEST_TO`, senza sovrascriverlo con un valore assente.
Una variabile dedicata presente ma non valida blocca comunque il test.

Nei log cercare `SMTP_DIRECT_TEST_VERIFIED`, `SMTP_DIRECT_TEST_ACCEPTED` e
`SMTP_DIRECT_TEST_RECORDED` con channel `invitation` o `password_change`.
`already_claimed` non significa invio nuovo. Un messaggio accettato da SMTP
non è una conferma di ricezione nella casella. Errori e log non devono
contenere credenziali, destinatari, codici, link o corpi email.
