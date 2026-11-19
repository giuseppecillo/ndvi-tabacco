# Prova SMTP: invito account e notifica cambio password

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
Quella dell'invito è la stessa già predisposta: non si resetta e, se consumata,
il messaggio non riparte. La notifica ha una ricevuta separata.
Non vengono mai effettuati retry automatici, neppure dopo errori o riavvii.
Il vecchio test generico e i precedenti destinatari non vengono riutilizzati.

Nei log cercare `SMTP_DIRECT_TEST_VERIFIED`, `SMTP_DIRECT_TEST_ACCEPTED` e
`SMTP_DIRECT_TEST_RECORDED` con channel `invitation` o `password_change`.
`already_claimed` non significa invio nuovo. Un messaggio accettato da SMTP
non è una conferma di ricezione nella casella. Errori e log non devono
contenere credenziali, destinatari, codici, link o corpi email.
