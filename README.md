# Web app sostituzione prodotti ordine PrestaShop

App Node.js per cercare ordini PrestaShop tramite riferimento o ID, selezionare una o piu righe ordine e sostituire il prodotto associato con un prodotto preso dal catalogo, mantenendo i prezzi gia presenti nell'ordine.

## Requisiti PrestaShop

Nel pannello PrestaShop abilita **Parametri Avanzati > Webservice** e crea una chiave API con permessi almeno su:

- `orders`: `GET`
- `order_details`: `GET`, `PUT`
- `products`: `GET`

## Configurazione dalla web app

Per aggiornare tramite GitHub seguire [AGGIORNAMENTO.md](AGGIORNAMENTO.md):
la procedura protetta Alpine `scripts/update-safe.mjs` separa i dati dal clone
con `APP_DATA_DIR`, salva backup verificati e confronta i checksum prima/dopo
pull e build. Template prodotti, gruppi e intero registro `order-import-jobs/`
restano nella directory esterna, mantenendo recuperi e protezione dai duplicati.
La guida include il primo avvio dello script prima del pull e il ripristino
del codice precedente. Le credenziali non vengono stampate né pubblicate.

Apri la pagina e usa il pannello **Impostazioni** per inserire:

- URL negozio
- API key Webservice
- stati ordine da includere nella ricerca
- intervallo date ordine
- limite massimo risultati
- sincronizzazione ordini opzionale
- dimensione dei blocchi di importazione, tra 50 e 100 ordini per richiesta
- verifica senza modificare obbligatoria o facoltativa prima della scrittura reale
- password locale della web app, opzionale solo quando l'app resta su localhost

Le impostazioni vengono salvate nel file locale `app-config.json`, ignorato da Git.

## Sicurezza operativa

Prima di una sostituzione puoi usare **Verifica senza modificare** per
controllare il risultato senza scrivere nulla su PrestaShop. La verifica è
obbligatoria per impostazione predefinita; se la disattivi nelle Impostazioni,
dopo l'anteprima puoi passare direttamente alla modifica reale.

Quando confermi una sostituzione reale, l'app:

- crea un backup JSON della riga ordine originale in `backups/`
- scrive un log dell'operazione in `logs/changes.jsonl`
- restituisce l'esito per ogni singola riga aggiornata

Tutte le API operative richiedono una sessione temporanea. In uso strettamente
locale, se non hai configurato una password, la sessione viene aperta
automaticamente dal browser. Se configuri una password, devi sbloccare la
console e puoi chiudere la sessione con **Esci**.

La API key PrestaShop non viene mai restituita integralmente al browser: la
pagina Impostazioni mostra soltanto se è configurata e le ultime quattro
posizioni. Lasciando vuoto il campo di sostituzione, la chiave esistente viene
mantenuta.

Per impostazione predefinita il server ascolta soltanto su `127.0.0.1`. Se
imposti `HOST` su un'interfaccia di rete, l'avvio viene rifiutato finché non è
configurata una password applicativa.

## Estensione Chrome, Firefox e userscript

In **Impostazioni → Integrazione browser** puoi creare un token revocabile e
scaricare i tre client per modificare i prodotti direttamente dalla pagina
ordine di PrestaShop. I pacchetti vengono generati automaticamente da
`npm install`; per rigenerarli manualmente usa:

```sh
npm run integrations:build
```

La guida di installazione e le indicazioni per l'uso tramite IP, anche senza
Cloudflare Access, sono in
[docs/INTEGRAZIONI-BROWSER.md](docs/INTEGRAZIONI-BROWSER.md).

## Interfaccia

L'app e organizzata come console operativa:

- **Ordini**: ricerca, multi-selezione ordini, selezione righe e anteprima laterale.
- **Impostazioni**: connessione Webservice, risultati rapidi da CSV, stati ordine PrestaShop, filtri, ordini sincronizzati e password locale.
- **Risultati rapidi**: catalogo completo dei prodotti del CSV, con ricerca, paginazione, aggiunta, modifica ed eliminazione.
- **Log**: archivio permanente di verifiche, modifiche reali ed errori registrati.

Il **Registro modifiche** viene salvato in modo permanente nel file
`logs/changes.jsonl`: non ha scadenza, non applica limiti di conservazione e
non viene cancellato dall'app. L'interfaccia permette di consultare l'intero
archivio con paginazione, ricerca testuale, tipo di operazione e intervallo di
date. Il file resta disponibile finché non viene rimosso manualmente dal disco.

Lo stile dell'interfaccia è mantenuto in un unico layer
`frontend/src/styles.css`; colori, spaziature, tipografia, raggi e ombre sono
centralizzati in `frontend/src/tokens.css`.

## Importazione ordini da CSV

La sezione **Importa ordini** supporta il formato del file
`order_1384086466143330947. NON CARICATO.csv`: separatore `;`, righe articolo,
riepiloghi `Total` e `Rounded`. È possibile trascinare o selezionare un CSV
fino a 5 MB, con un solo ordine e fino a 200 articoli. Righe dello stesso
ordine devono condividere destinatario, indirizzo e spese di spedizione;
queste ultime sono considerate una sola volta per ordine.

La bozza consente di:

- associare automaticamente tutti gli ordini al cliente PrestaShop fisso **314615**, leggendone i dati dal negozio;
- usare un nuovo indirizzo di consegna dal CSV e riutilizzare sempre l'indirizzo di fatturazione PrestaShop **355199** di **SAS TSG LAB**, entrambi collegati al cliente 314615;
- precompilare un campo unico **Nome e cognome destinatario** da `beneficiary_name`, lasciandolo modificabile;
- caricare automaticamente ogni prodotto usando direttamente `item_identifier` come ID PrestaShop, indicando l'eventuale ID combinazione;
- leggere la disponibilità da `stock_availables` e confrontarla con la quantità complessiva richiesta per prodotto/combinazione;
- riconoscere automaticamente i codici paese CSV supportati, inclusi `FRA` e `SWE`, lasciando gli altri da confermare nel menu;
- modificare quantità, prezzi IVA inclusa e spedizione; Euro e stato attesa bonifico sono precompilati leggendo gli ID del negozio, restando modificabili;
- usare Italiano come lingua predefinita (risolta dal codice `it` attivo), modificandola se necessario, e scegliere il corriere manuale oppure **Automatico PrestaShop (da determinare)**;
- salvare anche bozze incomplete e riaprirle da `order-drafts/`, esclusa da Git;
- verificare in sola lettura cliente, paese dell'indirizzo, prodotti, combinazioni e altri riferimenti su PrestaShop;
- dopo la verifica e una conferma esplicita, creare l'ordine reale e recuperare le operazioni interrotte dal **Registro importazioni**.

`order_reference` resta un riferimento interno di origine: è conservato nella
bozza e nell'anteprima delle note interne, insieme a `comments`. Non è il
riferimento ordine PrestaShop, che verrà generato dal negozio alla creazione.

In **Articoli e prezzi** la disponibilità viene letta al caricamento del CSV,
con **Verifica disponibilità** e durante la verifica prima della conferma.
Mostra quantità disponibile, richiesta complessiva nell'ordine e ora del
controllo, distinguendo prodotto disponibile, scorte insufficienti, esaurito,
prodotto non attivo/non ordinabile e lettura non verificata. Per combinazioni
si usa solo quella selezionata; le righe duplicate sommano le quantità richieste.
La lettura usa il contesto negozio e, per scorte condivise, l'associazione
restituita dal prodotto. La chiave deve avere **stock_availables: GET**:
senza permesso o in caso di errore appare un avviso, mai una falsa quantità zero.
Il controllo è informativo: non riserva scorte, non le modifica e non aggiunge
blocchi alla creazione; l'ordinabilità effettiva resta gestita da PrestaShop.
Nome e cognome sono visualizzati su un'unica riga; per i campi tecnici
dell'indirizzo la prima parola viene usata come nome e le restanti come
cognome, mantenendo sempre il nome completo originale. Il salvataggio e la
riapertura aggiornano anche le vecchie bozze al cliente e all'indirizzo unico.
Se si modifica l'ID prodotto o se una lettura fallisce, **Aggiorna cliente e
prodotti** ricarica i dati senza modificare il negozio.

La valuta viene risolta cercando `EUR` fra quelle attive; lo stato finale
richiesto deriva da `PS_OS_BANKWIRE`, con ricerca del nome attesa bonifico
come alternativa. Il metodo di pagamento iniziale è **Bonifico bancario**.
Le scelte già presenti nelle bozze sono conservate; i valori mancanti sono
compilati alla lettura del CSV, alla riapertura o con l'aggiornamento dei dati.

Il corriere automatico resta un'intenzione della bozza, senza un ID fittizio.
La politica viene letta da `PS_CARRIER_DEFAULT`: `-1` indica il più economico
disponibile, `-2` il più veloce, un ID positivo il predefinito configurato.
La scelta effettiva richiede le opzioni del carrello con indirizzo, articoli,
restrizioni e tariffe: la sola lista `carriers` non prova la disponibilità
per quel destinatario. La verifica preliminare non crea carrelli. Alla conferma,
PrestaShop sceglie il corriere sul carrello completo. Se si sceglie un corriere
manuale, il flusso verifica che PrestaShop abbia effettivamente assegnato quello.
La spedizione IVA inclusa rimane quella del CSV: dopo la creazione vengono
riconciliati `orders` e `order_carriers`, ricalcolando l'imponibile con il
gruppo fiscale del corriere realmente assegnato.
Per questi ordini interni il flusso accettato è: creazione con lo stato
`PS_OS_WS_PAYMENT` del negozio (attualmente 12), poi passaggio allo stato
finale selezionato (predefinito 10, attesa bonifico), tramite
`POST /api/order_histories` con `sendemail=0`. Il pagamento registrato e le
eventuali email o automazioni della creazione rimangono; la configurazione
globale non viene modificata. Il componente `src/orderImportState.js`
salva un punto di recupero prima del cambio stato, controlla cliente e
carrello della ricevuta e rilegge l'ordine per verificare l'esito. In caso
di timeout o errore conserva l'ID esistente: si riprova solo il cambio stato,
senza ricreare l'ordine. Il componente è collegato al flusso reale di importazione.
Se il totale nativo iniziale differisce dal CSV, PrestaShop può assegnare uno
stato iniziale di errore; il flusso registra lo stato osservato, riconcilia gli
importi e verifica lo stato finale. Le notifiche iniziali possono precedere la
riconciliazione e riportare i valori iniziali calcolati dal negozio.

Per questi ordini fanno fede `item_unit_price_including_taxes` (prezzo del
singolo prodotto) e `shipping_price_including_taxes` (spedizione per ordine).
Entrambi contengono già l'IVA: la bozza mantiene gli importi finali e scorpora
le imposte previste da PrestaShop per il gruppo fiscale di ciascun prodotto
e per il paese, provincia e CAP di consegna. I campi CSV
`*_excluding_taxes` sono conservati come origine e non determinano l'imponibile.
Gli imponibili sono calcolati automaticamente, con sei decimali interni per i
prezzi unitari; il riepilogo visualizza importi a due decimali. Anche riaprendo
una vecchia bozza le aliquote sono rilette dai Webservice e gli imponibili
sono ricalcolati dagli importi inclusi. Il vecchio 22% fisso non viene riusato.
Le regole supportano priorità per CAP/provincia e imposte combinate o
consecutive del gestore standard PrestaShop. Ecotasse separate e letture
fiscali incomplete sono segnalate senza inventare un'aliquota.
Modificare destinazione o ID prodotto invalida il calcolo precedente: usare
**Aggiorna cliente e prodotti** oppure **Verifica dati su PrestaShop**.
Per la spedizione si usa il gruppo fiscale del corriere selezionato. Finché
il corriere è automatico, l'IVA spedizione e il riepilogo netto complessivo
restano da determinare; il totale lordo CSV è sempre visibile. Durante la
creazione le imposte e gli importi vengono riletti e verificati. Il flusso
interrompe la riconciliazione se righe, imposte o prezzi creati differiscono
dal previsto, senza riscrivere arbitrariamente le imposte delle righe ordine.

La bozza resta aperta cambiando sezione. Le modifiche non salvate vengono
segnalate prima di sostituirla o chiudere la pagina. I dati personali salvati
nelle bozze restano sul server locale e sono accessibili tramite la sessione
applicativa, come le altre API operative.

La pagina controlla i permessi correnti della chiave già configurata e indica
quelli mancanti. Per la creazione servono `POST`
su `addresses` (nuovo indirizzo), `carts`, `orders`, `specific_prices` e
`order_histories` (stato finale), `customer_threads` e `customer_messages`
(nota privata collegata all'ordine); `PUT` su `orders` e `order_carriers`
(riconciliazione spedizione), oltre alle letture delle
risorse mostrate nella pagina. I permessi si modificano in PrestaShop,
**Parametri avanzati → Webservice**, e si ricontrollano con **Aggiorna collegamento**.

Per creare un ordine:

1. Caricare il CSV, controllare destinatario, prodotti, prezzi e impostazioni.
2. Premere **Verifica e continua**. Questa fase esegue soltanto letture
   remote e salva localmente una verifica valida 15 minuti.
3. Nella schermata **Conferma l'ordine**, controllare destinatario, articoli,
   stato finale e totale. Spuntare la conferma e premere **Conferma e crea ordine**.
   **Modifica dati** permette di tornare alla bozza; le modifiche annullano la
   verifica. Una verifica scaduta richiede un nuovo controllo prima dell'invio.
4. Durante l'invio compare un unico pannello di avanzamento. La ricevuta
   **Ordine creato su PrestaShop** appare solo a procedura completata e mostra
   riferimento, ID, stato effettivo e importi IVA inclusa. La bozza viene nascosta.
   **Importa un altro CSV** apre un caricamento vuoto; **Vai al registro** apre
   lo storico. Le informazioni tecniche e il confronto CSV restano consultabili
   nei dettagli espandibili.
5. Se l'ordine esiste ma manca un passaggio, usare **Completa importazione**;
   se l'esito è incerto, **Verifica e recupera**. Entrambe le azioni riprendono
   lo stesso tentativo senza reinviare automaticamente POST incerti.

La conferma della creazione è distinta dalla verifica degli importi. Se i prezzi
nativi differiscono da quelli richiesti, il pannello **Ordine creato, importi
da verificare** mostra prodotti, spedizione e totale richiesti e riletti su
PrestaShop. Il controllo viene eseguito anche riaprendo il tentativo nel registro.
Il flusso riallinea via PUT i prezzi unitari e i totali delle righe, la spedizione,
il pagamento registrato e i totali ordine. **Completa importazione** applica lo
stesso flusso ai tentativi interrotti, senza ricreare l'ordine o il pagamento.
Prima degli aggiornamenti verifica che ci sia un solo ordine per riferimento,
un solo pagamento nella stessa valuta e nessuna fattura, nota di credito, reso,
sconto o ecotassa. Le associazioni IVA devono già coincidere con la destinazione:
il Webservice standard non può modificarle.

Servono GET su `order_payments`, `order_invoices` e `order_slip`, oltre a GET/PUT
su `order_details`, `order_carriers` e `orders`. PUT su `order_payments` è richiesto
solo se l'importo del pagamento differisce; in quel caso il permesso viene
controllato prima di modificare gli importi. Ogni PUT salva prima il punto di
recupero e viene verificato con GET. Un PUT applicato con risposta persa viene
riconosciuto al recupero; modifiche concorrenti rispetto al punto salvato fermano
il flusso. Il Webservice esegue più richieste, non una transazione unica.

I PUT degli ordini includono l'intero insieme dei campi scalari scrivibili:
PrestaShop 1.7.6.5 azzera gli opzionali omessi. Il riferimento viene conservato;
`current_state=0` usa il no-op di `setWsCurrentState`/`setCurrentState` per
conservare lo stato senza aggiungere uno storico con email. Lo stato effettivo
viene applicato separatamente tramite `order_histories` con `sendemail=0`.
I nodi XML vuoti con soli attributi vengono serializzati come stringhe vuote.
Il recupero può ripristinare riferimento e tracking corrotti dal vecchio PUT
solo quando identità, pagamento e importi corrispondono al registro salvato.
Le note private usano token di 12 caratteri, come richiesto dal database 1.7.6.5.

Quando sono corretti gli importi dei prodotti, la ricevuta mostra **Ordine creato,
importi allineati**, il pagamento verificato e il limite fiscale: i valori interni
di `order_detail_tax` non vengono ricalcolati dal PUT standard. Questo esito
conferma l'allineamento operativo, non un ricalcolo fiscale completo. Le cifre
di imponibile e IVA nel riepilogo derivano dai prezzi e dalle aliquote verificate.
Il pagamento modificato è una registrazione PrestaShop; non viene effettuata
alcuna operazione bancaria o sul gateway.

Il modulo di bonifico viene ricavato dall'ordine più recente fra quelli con
`ps_wirepayment` e `bankwire`, evitando di scegliere un modulo dismesso solo
perché compare negli ordini storici. Anche le bozze precedenti vengono aggiornate.
Il flusso crea l'indirizzo di consegna dal CSV e riutilizza per la fatturazione
l'indirizzo **355199**: SAS TSG LAB, 8 RUE DU SENTIER, 75002 PARIS, Francia,
+33632434017. Lo verifica in lettura prima della creazione: deve essere attivo,
appartenere al cliente 314615 e corrispondere ai dati previsti. Non crea né
modifica l'indirizzo fisso. Bozze precedenti riaperte adottano la nuova regola;
le importazioni già avviate mantengono gli indirizzi salvati nel loro registro
durante il recupero. Gli ordini già creati non vengono aggiornati retroattivamente.
L'IVA continua a essere calcolata in base alla destinazione di consegna; sullo
shop è stata verificata `PS_TAX_ADDRESS_TYPE=id_address_delivery`.
Il flusso crea poi il carrello e prezzi specifici limitati a quel carrello, poi
l'ordine, lo stato finale e una nota privata con riferimento e data origine.
Per i nuovi indirizzi di consegna il numero del CSV viene salvato solo in
`phone`; `phone_mobile` resta vuoto, per compatibilità con l'elenco ordini
esterno. Le importazioni già avviate conservano il precedente campo mobile
durante il recupero; gli indirizzi esistenti non vengono modificati.
I prezzi di catalogo e la configurazione globale del negozio restano invariati.
Il totale `Rounded` non viene applicato automaticamente.
Nella bozza, **Arrotondamento smart → Applica arrotondamento CSV** porta i prezzi
unitari IVA inclusa a importi interi e assegna alla spedizione la differenza
necessaria per raggiungere esattamente il totale `Rounded`. Tiene conto delle
quantità e mantiene lo stesso prezzo per righe dello stesso prodotto e
combinazione. Se gli arrotondamenti più vicini supererebbero il totale, limita
quelli verso l'alto; non rende gratuiti prodotti a pagamento. Se il target non
è un numero intero o è troppo basso per queste quantità, mostra un errore senza
cambiare prezzi. **Annulla arrotondamento** ripristina gli importi precedenti.
Una modifica manuale a prezzi, articoli o spedizione annulla lo stato applicato;
puoi applicarlo nuovamente ai nuovi importi. IVA e imponibili vengono ricalcolati,
mentre dati originali CSV e confronto restano disponibili. La conferma evidenzia
l'arrotondamento scelto; ordine e pagamento seguono il totale della bozza.

Il campo **Messaggio ordine**, nella sezione Spedizione e dati ordine, è
precompilato con il riferimento CSV e modificabile prima della conferma.
Il testo passa al `gift_message` del carrello e dell'ordine: è il messaggio
visibile nella sezione Spedizione di PrestaShop. Lasciandolo vuoto non viene
mostrato alcun messaggio; sono ammessi al massimo 2000 caratteri, senza
`< > { }` (validazione nativa `isMessage`). Il codice tecnico resta nella nota
privata e nell'identificativo dell'indirizzo di importazione. I nuovi carrelli
si recuperano tramite cliente e indirizzo univoco, anche quando due ordini hanno
lo stesso messaggio. I tentativi precedenti conservano il vecchio marker nel
carrello durante il recupero; gli ordini già creati non vengono aggiornati.

Il registro durevole è in `order-import-jobs/` (escluso da Git), con chiave per
negozio, cliente e riferimento CSV. Conservare questa directory insieme ai
dati applicativi quando si aggiorna o trasferisce l'app. I file possono
contenere dati personali della bozza; le risposte API mostrano solo il riepilogo
operativo, senza credenziali Webservice o chiavi cliente. Le risorse remote
incomplete non vengono cancellate automaticamente.

Ogni POST ha un punto di recupero salvato prima della richiesta. Dopo un
timeout l'app cerca la risorsa per identificatore di importazione o carrello.
Se l'esito resta incerto, non ritenta il POST automaticamente: occorre una
verifica manuale. Un riferimento già importato non genera un altro ordine.
Un doppio clic o due richieste concorrenti sullo stesso riferimento sono
protetti da un lock locale.

Il registro mostra riferimento CSV, riferimento/ID ordine, esito e totale.
La sezione **Importa ordini** ha due sottovoci: **Carica CSV** e
**Registro importazioni**. Cambiare vista conserva la bozza aperta.
L'intera area di caricamento accetta un singolo CSV trascinato dal computer
oppure selezionato con un clic; durante il trascinamento viene evidenziata.
Una volta caricato, l'area si compatta mostrando il file e **Sostituisci CSV**;
continua ad accettare il trascinamento e mantiene la conferma sulle modifiche
non salvate. Durante la modifica della bozza, totale e comandi di salvataggio
e verifica restano visibili in una barra inferiore; su schermi molto bassi
la barra torna nel flusso della pagina per non coprire i campi.
**Archivia** nasconde una voce; **Mostra anche voci archiviate → Ripristina** la
rende nuovamente visibile. I dati di recupero e il blocco dei duplicati sono
conservati. Queste azioni non inviano scritture a PrestaShop e sono bloccate
mentre è in corso un'operazione sullo stesso riferimento.

**Elimina** rimuove definitivamente la voce dal registro, anche dalle archiviate,
dopo una conferma. La voce non può essere ripristinata e gli ordini PrestaShop
restano invariati. Viene mantenuto solo un controllo tecnico con gli ID precedenti,
senza il contenuto della bozza, per impedire importazioni duplicate. Ricaricando
lo stesso CSV, l'app verifica con GET che gli ordini siano assenti e ripete
il controllo prima dell'invio. Un ordine presente o una verifica non disponibile
bloccano la nuova importazione; un invio precedente incerto richiede anche
almeno due minuti dall'invio originale. Le vecchie verifiche preliminari sono
invalidate e un nuovo tentativo usa nuove risorse.

Aprendo una voce con un ID ordine salvato, l'app verifica anche il negozio:
un ID locale non dimostra che l'ordine esista ancora. Se tutti gli ID collegati
rispondono 404 e il carrello non ha ordini, la voce indica **Ordine non più
presente su PrestaShop**. Se la voce è archiviata, **Sblocca riferimento CSV**
richiede una conferma esplicita e ripete le letture prima dello sblocco.
Una verifica indisponibile o un ordine ancora presente impediscono lo sblocco.
Lo storico precedente viene conservato in `order-import-jobs/history/`;
le verifiche preliminari precedenti vengono invalidate. Occorre una nuova
verifica e una nuova conferma per creare l'ordine, con un nuovo carrello e
identificatori delle risorse diversi da quelli del tentativo precedente.
Lo sblocco non crea, modifica o elimina risorse sul negozio.

Il riepilogo separa gli importi ordine (prodotti, spedizione e totale IVA inclusa)
dai valori originali CSV, con importi in formato italiano, valuta e differenza
tra i totali. Le nuove letture CSV conservano il dettaglio originale anche dopo
modifiche ai prezzi o alle quantità. Per i file precedenti privi del dettaglio,
i valori originali mancanti sono indicati come non disponibili. Imponibile e
IVA sono consultabili nel dettaglio espandibile; dopo una nuova importazione
completata il riepilogo include i totali verificati sul negozio.

Se il tentativo incerto usava il vecchio modulo bonifico e gli ordini recenti
ne indicano uno diverso, il registro propone **Ritenta con modulo corretto**.
Richiede una nuova conferma esplicita, almeno due minuti dal tentativo precedente
e una lettura aggiornata che confermi l'assenza di ordini sul carrello e la sua
appartenenza al cliente previsto. Riusa indirizzo, carrello e prezzi già salvati;
registra la correzione prima dell'invio. Il recupero ordinario non reinvia POST
incerti. I nuovi errori conservano stato HTTP e messaggio PrestaShop con
credenziali oscurate; le risposte perse dei tentativi precedenti non sono recuperabili.

Il flusso iniziale supporta ordini fisici senza personalizzazioni, senza
sconti/confezioni aggiunti dal negozio e senza fattura emessa durante la
procedura. Ordini suddivisi in più spedizioni o più ordini, fatture inattese,
ecotasse non gestite e difformità delle righe vengono segnalati come da
verificare, conservando gli ID eventualmente già creati e senza duplicarli.

Verifiche: `npm test`, `npm run frontend:build` e `npm run check:order-import`.
Quest'ultimo esegue il flusso desktop/mobile completo, compresa la creazione,
con Chrome o Edge, Webservice simulato e dati locali isolati; non contatta il
negozio reale. Se necessario
impostare `CHROME_PATH` al percorso del browser.

## Ordini sincronizzati

Dalle **Impostazioni** puoi caricare gli stati disponibili da PrestaShop, selezionarne più di uno e sincronizzare gli ordini da usare nell’app.

La sincronizzazione:

- usa gli stati e l'intervallo date configurati
- scarica ordini a batch configurabili tra 50 e 100
- pagina separatamente ogni stato attivo, senza perdere gli ordini oltre i primi 100
- durante gli aggiornamenti incrementali attraversa tutta la finestra configurata e recupera eventuali buchi
- riprova e completa automaticamente prodotti o clienti rimasti incompleti per errori temporanei
- puo partire automaticamente all'avvio e dopo il salvataggio impostazioni
- se l'aggiornamento orario è attivo, recupera all'avvio una sincronizzazione scaduta senza attendere un'altra ora
- impedisce la sovrapposizione tra sincronizzazioni manuali e pianificate
- mostra durante l’importazione quanti ordini sono già stati elaborati e quanti sono in attesa
- mostra nelle impostazioni ultimo aggiornamento riuscito, prossima esecuzione ed eventuali errori dello scheduler
- rende gli ordini disponibili alla ricerca quando i filtri correnti coincidono con quelli configurati
- salva tecnicamente i dati in `order-cache.json`, ignorato da Git

La ricerca combina cache e PrestaShop. Quando inserisci un ID o un riferimento,
la consultazione diretta non è limitata dall'intervallo date usato per la
sincronizzazione; restano invece rispettati gli stati ordine abilitati e le
eventuali date inserite esplicitamente nel modulo di ricerca.

## Anteprima prodotti da CSV

Se nella directory dati (`APP_DATA_DIR`, oppure la root nelle installazioni precedenti) è presente `templates_export.csv`, la ricerca del prodotto destinazione mostra suggerimenti immediati mentre digiti.

Dalla sezione **Risultati rapidi prodotti** nelle Impostazioni puoi:

- vedere quanti prodotti contiene il file attivo e quando è stato aggiornato
- scegliere quanti suggerimenti mostrare, da 5 a 20
- importare un nuovo CSV fino a 5 MB
- usare file separati da virgola oppure punto e virgola

L'importazione valida il file prima di sostituire quello attuale. Quando
`templates_export.csv` esiste già, ne viene conservata una copia nella cartella
`backups`.

La pagina **Risultati rapidi** permette inoltre di gestire direttamente ogni
elemento del catalogo. Creazione, modifica ed eliminazione aggiornano il CSV e
generano sempre un backup preventivo del file precedente.

Il file deve contenere almeno:

```csv
ID,Nome
305330,Garanzia3 Grpd3500 Estensione Garanzia 3 Anni Per Prodotti Fino A 500 Euro
```

I suggerimenti sono una cache locale per velocizzare la scelta: quando clicchi un suggerimento, l'app cerca comunque il prodotto reale su PrestaShop tramite ID prima di selezionarlo.

## Configurazione alternativa con `.env`

Duplica `.env.example` in `.env` e compila:

```env
PORT=3000
HOST=127.0.0.1
APP_SESSION_TTL_MINUTES=480
APP_PASSWORD=
PRESTASHOP_URL=https://www.tuo-negozio.it
PRESTASHOP_API_KEY=la_tua_api_key
```

`APP_SESSION_TTL_MINUTES` accetta un valore tra 1 e 1440 minuti. Per consentire
accesso dalla rete locale imposta `HOST=0.0.0.0` e valorizza
`APP_PASSWORD` con una password lunga e univoca. La password configurata
dall'interfaccia ha precedenza su quella nell'ambiente. Il server rifiuta
l'avvio su rete se nessuna password è disponibile. Per esposizioni oltre la
rete locale usa sempre un reverse proxy con TLS e controllo degli accessi.

## Avvio

```bash
npm install --cache .npm-cache
npm run dev
```

Poi apri:

```text
http://localhost:3000
```

Su Windows puoi anche avviare l'app con `avvia-app.bat`.

## Test

```bash
npm test
```

I test di sicurezza verificano accesso anonimo, login valido e non valido,
protezione della API key, mantenimento della chiave durante il salvataggio,
logout, scadenza sessione e rifiuto dell'esposizione di rete senza password.

Per verificare automaticamente overflow, controlli tagliati e semantica
accessibile della navigazione alle larghezze 320, 375, 414, 768, 1024 e
1440 px:

```bash
npm run check:responsive
```

Il comando usa Chrome o Edge headless. Se il browser non è in una posizione
standard, imposta `CHROME_PATH`.

Per verificare in un ambiente isolato la semantica del dialog di sblocco, il
focus iniziale e il ciclo con Tab e Shift+Tab:

```bash
npm run check:dialog
```

Il controllo usa una configurazione e una password temporanee, senza modificare
`app-config.json`.

Per verificare struttura, conteggi, risultati parziali e azioni del riepilogo
post-sostituzione:

```bash
npm run check:success-dialog
```

Per verificare testi, ordine, avviso di rischio, validazione di `CONFERMA` e
condizioni di accesso alle tre fasi operative:

```bash
npm run check:review-flow
```

Per verificare gli stati vuoti della lista ordini e il reset atomico dei
filtri:

```bash
npm run check:orders-empty
```

Per verificare widget cache, onboarding, skeleton incrementale, stati dei log
e micro-interazioni:

```bash
npm run check:remaining-ui
```

## Nota operativa

La sostituzione aggiorna la riga `order_detail` con ID, nome, riferimento e codici del nuovo prodotto. I campi prezzo e totale della riga non vengono ricalcolati, cosi l'ordine mantiene lo stesso prezzo gia registrato.
