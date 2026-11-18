---
name: Passaggio Clerk diretto
description: Vincolo di preservare la stessa istanza Production e limite del proxy gestito Replit
---

Per passare a Clerk diretto l'utente richiede di mantenere la stessa istanza
Production e, nella prima fase, il dominio Clerk attuale. Non eliminare o
ricreare l'istanza come scorciatoia.

**Why:** l'utente vuole preservare identità e accessi; ha richiesto di non
applicare modifiche alla produzione se la disattivazione persistente del proxy
gestito non è verificabile. La documentazione consultata non conferma un opt-out
supportato dall'iniezione delle variabili proxy.

**How to apply:** prima di attivare una connessione diretta su Clerk gestito,
ottenere conferma attuale del supporto per la stessa istanza. L'accesso alla
dashboard e un override locale dell'SDK non provano il comportamento della
configurazione gestita al deployment. Distinguere preparazione offline da
attivazione e da collaudo autenticato.
