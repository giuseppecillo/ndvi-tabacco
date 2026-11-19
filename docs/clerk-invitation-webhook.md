# Secondo webhook email: inviti

Preparato nel codice, non ancora registrato nel pannello Clerk o pubblicato.
Nessuna modifica a database, chiavi Clerk, proxy, utenti o autenticazione.

## Configurazione Production prima del rilascio

In Publishing → Adjust settings → Production app secrets aggiungere:

- `SMTP_USER_INVITO`: indirizzo completo della casella Aruba dedicata agli inviti.
- `SMTP_PASS_INVITO`: password di quella casella.
- `MAIL_FROM_INVITO`: indirizzo mittente degli inviti, autorizzato dal server
  Aruba per la casella utilizzata; può essere diverso da `SMTP_USER_INVITO`.
- `CLERK_INVITO_WEBHOOK_SIGNING_SECRET`: signing secret del **nuovo** endpoint
  Clerk/Svix. Non riutilizzare il signing secret dell'endpoint precedente.

Non copiare questi valori in chat, file o ambiente di sviluppo.
Host e porta restano `SMTP_HOST` e `SMTP_PORT`, con TLS implicito su 465,
certificato e hostname verificati. Il mittente è `MAIL_FROM_INVITO`;
non viene usato `MAIL_FROM` della casella ordinaria.
Nessun fallback alle credenziali della casella ordinaria o al nome utente SMTP.
Se il mittente dedicato manca o non è un indirizzo valido, l'invio si interrompe.

## Registrazione e attivazione

1. Nell'istanza Clerk **Production**, creare un secondo endpoint webhook:
   percorso `/api/webhooks/clerk-email-invito` sullo stesso dominio pubblico
   dell'app. Sottoscrivere soltanto `email.created` (singolare).
2. Salvare il nuovo signing secret nei Production app secrets come sopra.
3. Confermare nel modello/evento di invito il template `slug=invitation`.
   Il campo `slug` è previsto dall'SDK Clerk installato; il valore effettivo
   dell'istanza deve essere confermato prima di disabilitare l'invio Clerk.
   Non inferirlo dall'oggetto dell'email e non condividere payload con link/codici.
4. Ripubblicare manualmente dopo aver configurato i Secret.
5. Collaudare il nuovo endpoint con evento firmato sintetico di invito e
   `delivered_by_clerk=false`, verso destinatario esplicitamente autorizzato.
6. Solo dopo il collaudo e una successiva autorizzazione, disattivare
   **Delivered by Clerk esclusivamente per il modello di invito**.
   Lasciarlo attivo adesso; gli altri modelli restano invariati.

Entrambi gli endpoint possono ricevere l'evento email: il secondo tratta
esclusivamente `slug=invitation`, il primo esclude quel modello.
Payload senza slug falliscono con 400 invece di rischiare l'invio dalla casella
sbagliata. Messaggi già inviati da Clerk sono ignorati.

Il registro persistente esistente è condiviso: non servono migrazioni SQL.
Firma Svix verificata sui byte originali prima del parsing e senza sessione.
Duplicati filtrati, errori SMTP rispondono 503 per consentire retry Clerk.
SMTP e ricevute DB non garantiscono exactly-once in caso di crash dopo invio.
Nessun endpoint pubblico di invio libero e nessun nuovo test automatico all'avvio.
