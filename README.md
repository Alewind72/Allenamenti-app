# Allenamenti

Web app (PWA) in italiano per **intervals.icu**, ottimizzata per smartphone Android.
È fatta solo di HTML, CSS e JavaScript: nessun server, nessuna libreria esterna. Funziona su GitHub Pages e si può installare sul telefono come un'app.

## Funzioni

- **Impostazioni**: chiave API e Athlete ID, salvati **solo** nel `localStorage` del telefono. Nel codice non c'è nessuna chiave. Il pulsante «Prova connessione» verifica le credenziali; «Cancella dati» elimina tutto dal dispositivo.
- **Analisi**: scarica le attività degli ultimi 30 giorni e mostra:
  - durata, distanza, potenza media, frequenza cardiaca media e massima, carico totale;
  - grafico del carico giornaliero;
  - fitness (CTL), fatica (ATL) e forma (TSB), presi dai dati wellness;
  - tempo nelle zone di potenza e cardio;
  - elenco delle attività.
  Gli ultimi dati scaricati restano in cache, così si vedono anche offline.
- **Piano mensile (fase Z2)**: indichi quanto tempo hai ogni giorno e l'app genera 4 settimane (3 di carico crescente + 1 di scarico), con seduta lunga nel giorno con più tempo e uscita facile il giorno dopo. Opzionale: una seduta con tempo (Z3) a settimana.
  - Legge fitness (CTL) e fatica (ATL) attuali da intervals.icu e **simula** come cambieranno giorno per giorno.
  - **Adatta il volume automaticamente**: sceglie il volume più alto che non fa salire la fitness di più di 5 punti a settimana e non porta la forma (TSB) sotto −25.
  - **Valuta il piano** (verde / giallo / rosso): crescita della fitness, fatica, recupero a fine mese, quota di tempo facile, giorni consecutivi. Se il piano è troppo blando ti dice quante ore servirebbero.
  - Carica tutte le sedute nel calendario in un colpo solo, e permette di **eliminarle** se vuoi rifare il piano. Ogni seduta si può aprire e modificare in «Crea».
- **Confronto stagioni**: confronta lo stesso periodo in due anni diversi (di default dal 1° novembre a oggi contro lo stesso periodo dell'anno prima; anche ultimi 30/90 giorni, da inizio anno o date a scelta). Considera solo le uscite in bici (escluse e-bike) e mostra:
  - «Cosa è cambiato»: un riassunto in parole semplici (volume, intensità, fitness, efficienza, decoupling, tempo facile);
  - tabella con uscite, ore, km, TSS, CTL a inizio e fine periodo, EF medio e decoupling medio, con le differenze in verde/rosso;
  - ore e TSS per settimana affiancati, CTL sovrapposto giorno per giorno, percentuale di tempo nelle zone;
  - efficienza aerobica (EF, uscite ≥ 1h) e decoupling (uscite ≥ 1h30') uscita per uscita.
  - **Ore in Z2 con la Z2 di ciascun anno**: il tempo in zona viene da intervals.icu, che lo calcola con FTP e zone valide il giorno di ogni uscita; così si confrontano le «vere» Z2 anche se la FTP è cambiata. Accanto ai watt ci sono anche FTP, potenza media e NP in % della FTP, cadenza e FC media.
  - **Curva di potenza mese per mese**: per ogni mese (o per tutto il periodo) i watt migliori a ogni durata, 2025 contro 2026, presi da intervals.icu (`GET /api/v1/athlete/{id}/power-curves`, uscite su strada e indoor insieme). Tabella su 5 s, 1', 5', 20', 60' con W/kg (se c'è il peso) e 20' in % FTP; commento su scatto, VO2max e soglia/resistenza; grafico della potenza migliore mese per mese sulla durata scelta.
  - **Nel dettaglio**: mese per mese, settimana per settimana (la più recente in alto, già aperta) e uscita per uscita, con tutti questi valori e la differenza tra i due anni.
- **Crea allenamento**: editor di allenamenti in bici a zone (Z1–Z7, sweet spot, % FTP, rampe) con ripetute, profilo grafico, durata e carico stimato. Ci sono modelli pronti (Z2, tempo, sweet spot, soglia, VO2max, 30/30). L'allenamento viene caricato nel calendario di intervals.icu con `POST /api/v1/athlete/{id}/events` e il formato testo del workout builder di intervals.icu, quindi lo puoi sincronizzare su Garmin, Wahoo, Zwift, ecc.

## Dove trovo chiave API e Athlete ID

Su [intervals.icu](https://intervals.icu): **Settings → Developer Settings**. Lì trovi l'Athlete ID (inizia con `i`, es. `i123456`) e puoi generare la chiave API.
L'app si autentica con Basic Auth: username `API_KEY`, password = la tua chiave.

## Attivare GitHub Pages

1. Su GitHub apri il repository e vai su **Settings → Pages**.
2. In **Build and deployment → Source** scegli **Deploy from a branch**.
3. In **Branch** seleziona il branch con i file dell'app (es. `main`) e la cartella **`/ (root)`**, poi **Save**.
4. Dopo 1–2 minuti l'app è online su `https://<tuo-utente>.github.io/<nome-repository>/`. L'indirizzo esatto compare in cima alla pagina Settings → Pages.

> Per un repository privato GitHub Pages richiede un piano a pagamento. In alternativa puoi rendere pubblico il repository: le chiavi non sono nel codice, quindi non vengono esposte.

## Installare l'app su Android

1. Apri l'indirizzo di GitHub Pages con **Chrome**.
2. Menu **⋮ → Installa app** (oppure **Aggiungi a schermata Home**).
3. Apri l'app dall'icona, vai su **Impostazioni**, inserisci chiave API e Athlete ID e premi **Salva**.

## Struttura

```
index.html            pagina unica con le tre sezioni
css/style.css         stile (tema scuro, layout mobile)
js/api.js             client intervals.icu (Basic Auth, credenziali da localStorage)
js/charts.js          grafici SVG
js/workout.js         modello allenamenti, modelli pronti, conversione in testo intervals.icu
js/plan.js            generazione, simulazione CTL/ATL/TSB e valutazione del piano mensile
js/plan-ui.js         interfaccia della scheda Piano
js/app.js             interfaccia e navigazione
sw.js                 service worker (uso offline; le chiamate API non vanno mai in cache)
manifest.webmanifest  manifest PWA
icons/                icone
```

## Aggiornamenti

Dopo aver modificato i file, cambia il nome della cache in `sw.js` (es. `allenamenti-v2`), così i telefoni scaricano la nuova versione.

## Note sulla privacy

- La chiave API viene inviata solo a `intervals.icu` tramite HTTPS.
- Chi ha accesso fisico al telefono sbloccato potrebbe leggere il `localStorage` del browser. Usa «Cancella dati» se presti il dispositivo, e rigenera la chiave su intervals.icu se pensi che sia stata compromessa.

## Come funziona la valutazione del piano

Il carico di ogni seduta è stimato dall'intensità (% FTP), come il TSS. Fitness (CTL) e fatica (ATL) sono medie esponenziali del carico giornaliero su 42 e 7 giorni; la forma (TSB) è CTL − ATL.

| Controllo | Verde | Giallo | Rosso |
|---|---|---|---|
| Crescita fitness (settimane di carico) | +2 / +5 CTL a settimana | +5 / +8, oppure meno di +2 (blando) | oltre +8 |
| Forma minima (TSB) | sopra −25 | −25 / −30 | sotto −30 |
| Forma a fine mese | sopra −10 | sotto −10 | — |
| Tempo sotto il 75% FTP | almeno 80% | meno dell'80% | — |

Sono indicazioni generali per una fase di base, non un parere medico: ascolta anche sonno, sensazioni e battito a riposo.

## Script per computer: confronto_stagioni.py

Fa lo stesso confronto della scheda «Confronto», ma da computer: crea una pagina `confronto_stagioni.html` con i grafici.

```bash
pip install -r requirements.txt
python confronto_stagioni.py   # chiede la API key (o usa INTERVALS_API_KEY)
```
