# Belluzzi Agenda

L'agenda scolastica digitale dell'ITTS Belluzzi Da Vinci di Rimini.

Belluzzi Agenda aiuta studenti e docenti a organizzare le circolari scolastiche e gli impegni attraverso un calendario personale.

## Funzionalità

- Profili locali multipli per studenti e docenti.
- Gestione delle classi, anche multiple per i docenti.
- Archiviazione separata delle circolari per profilo.
- Caricamento di più documenti.
- Estrazione automatica del testo dai PDF.
- OCR italiano per PDF scansionati.
- Riconoscimento di date, destinatari, classi ed eventi scolastici.
- Revisione manuale delle informazioni individuate.
- Calendario mensile interattivo.
- Sincronizzazione con Google Calendar.
- Tema chiaro e scuro.

## Tecnologie

- React e TypeScript
- Vite
- IndexedDB
- PDF.js
- Tesseract.js
- Google Calendar API
- Google Identity Services

## Avvio in locale

Clona il repository:

    git clone git@github.com:Willoso/belluzzi-agenda.git
    cd belluzzi-agenda
    npm ci
    npm run dev

Per compilare:

    npm run build

Per controllare il codice:

    npm run lint

## Privacy e architettura

Belluzzi Agenda non utilizza attualmente un backend o un database centralizzato.

- I profili sono salvati nel browser.
- I documenti e le analisi sono conservati in IndexedDB.
- I dati non vengono sincronizzati automaticamente tra dispositivi.
- L'elaborazione dei PDF e l'OCR vengono eseguiti localmente.
- Google Calendar richiede l'autorizzazione dell'utente.

I profili locali non costituiscono un sistema di autenticazione sicuro.

## Repository

https://github.com/Willoso/belluzzi-agenda

## Pubblicazione

https://willoso.github.io/belluzzi-agenda/

---

Belluzzi Agenda – ITTS Belluzzi Da Vinci, Rimini
