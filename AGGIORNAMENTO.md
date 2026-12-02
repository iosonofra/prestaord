# Installazione e aggiornamento — Order Console

La procedura principale usa **GitHub**. Richiede Git, Node.js compatibile con
le dipendenze (consigliato Node.js 22.12+ o 24) e accesso a GitHub e npm.
Da GitHub frontend e integrazioni vanno compilati con i comandi sotto:
`dist/` non è versionata. Lo ZIP è un'alternativa con build già pronta.

Questa versione include messaggio ordine personalizzato, correzioni dei dati
ordine, recupero importazioni, registro e riallineamento degli importi.
Il limite sul ricalcolo fiscale interno tramite Webservice resta segnalato
dall'app quando vengono corretti i prezzi delle righe.

## Aggiornamento protetto da GitHub — Alpine / OpenRC

Per preservare **template prodotti e registro importazioni**, usare la procedura
protetta invece del solo `git pull`. Il codice resta in
`/opt/prestashop-order-console`; i dati vengono separati una sola volta in
`/var/lib/prestashop-order-console`, fuori dal clone Git. Se `APP_DATA_DIR` è
già configurata su una directory esterna, viene mantenuta quella esistente.
La `.env` viene aggiornata con il percorso assoluto senza cambiare password,
URL negozio o credenziali.

La procedura:

1. Controlla branch, modifiche locali e dati operativi eventualmente tracciati
   sia nel clone sia nel remoto. In caso di problemi si ferma prima di arrestare
   il servizio. Il catalogo CSV versionato è gestito separatamente al punto 4.
2. Ferma il servizio OpenRC prima di copiare dati.
3. Copia e verifica template, gruppi prodotti, configurazione, cache, bozze,
   **intero registro importazioni**, log e backup nella directory dati esterna.
   Conserva le copie originali e crea un ulteriore backup completo dei dati fuori
   dal clone e dalla directory dati. Nel registro conserva anche storico,
   file `deleted-*`, `reset-*` e punti di recupero contro i duplicati.
4. Se il CSV nel clone è versionato e modificato, ne salva una copia e ripristina
   **solo la copia nel clone**, dopo aver protetto e verificato il catalogo reale.
   Il catalogo operativo resta esterno e non viene sostituito dal modello GitHub.
5. Esegue `git pull --ff-only`, installa dipendenze senza script automatici e
   compila frontend e integrazioni.
6. Confronta i checksum SHA-256 e l'elenco completo dei dati prima e dopo
   aggiornamento/build, oltre alla configurazione `.env`. Se qualcosa cambia,
   lascia il servizio fermo e indica il backup: non ripristina automaticamente
   dati meno recenti.
7. Solo dopo i controlli sistema i permessi e riavvia il servizio.

### Prima esecuzione sul server già installato

Prima pubblica sul tuo repository almeno `scripts/update-safe.mjs`, la nuova
`.gitignore`, `package.json` e il lock aggiornato, usando il clone sorgente
che gestisci abitualmente. Non pubblicare file operativi o credenziali.

Sul server Alpine, come root, scarica lo script dal branch remoto senza toccare
il catalogo locale. Questi comandi usano `origin/main`, come il tuo repository;
se il branch è diverso, sostituiscilo nel comando `git show`.

```sh
set -eu
cd /opt/prestashop-order-console
git fetch --prune
git show origin/main:scripts/update-safe.mjs > /root/prestashop-update-safe.mjs
test -s /root/prestashop-update-safe.mjs
node /root/prestashop-update-safe.mjs --apply --app-dir /opt/prestashop-order-console
```

Lo script usa solo moduli inclusi in Node.js. Si occupa anche dell'arresto e
riavvio del servizio `prestashop-order-console`, con utente/gruppo
`prestashop-console`. Richiede spazio per la copia dei dati e il backup; non
eseguirlo mentre altri processi stanno scrivendo sugli stessi dati.

Se sono presenti dati operativi già tracciati da Git, diversi dal CSV, lo script
si ferma. Prima salvali e rimuovili dal tracciamento nel repository sorgente,
conservando le copie locali; `.gitignore` da sola non esclude file già tracciati.
Non usare `git clean`, `git reset --hard` o stash globali per aggirare il controllo.

### Aggiornamenti successivi

```sh
cd /opt/prestashop-order-console
node scripts/update-safe.mjs --apply --app-dir /opt/prestashop-order-console
```

La directory dati esterna viene riutilizzata: non viene ricopiato il catalogo
rimasto nel clone, che può essere solo un modello vecchio. Al termine sono
stampati percorso dati e backup. Verifica nella web app catalogo e registro,
poi aggiorna il browser con **Ctrl+F5**.

Il backup è in una cartella accanto al clone, con nome
`prestashop-console-backup-DATA-ORA-IDENTIFICATIVO`. Contiene `data/`,
`snapshot.json`, `env-operativa`, la `.env` precedente alla migrazione e il
commit di partenza. Conservalo in un luogo riservato: contiene credenziali e
dati cliente. Non caricarlo su GitHub e non distribuirlo nello ZIP software.

Se un comando fallisce, il servizio resta fermo: controlla l'errore e i dati
prima di tentare un riavvio. La migrazione separa i dati dal codice; non modifica
ordini o dati su PrestaShop.

## Ripristino del codice dopo aggiornamento Git

Ferma il servizio e annota il percorso del backup precedente. Mantieni i dati
operativi correnti, soprattutto `order-import-jobs/`: un ordine già creato su
PrestaShop non viene annullato tornando a una versione precedente del codice.
Prima del ripristino salva anche eventuali nuovi dati o modifiche locali.

```sh
set -eu
cd /opt/prestashop-order-console
backup=/opt/prestashop-console-backup-DATA-ORA-IDENTIFICATIVO
test -f "$backup/commit-prima.txt"
rc-service prestashop-order-console stop
git switch --detach "$(cat "$backup/commit-prima.txt")"
npm ci --omit=dev --ignore-scripts
npm run frontend:build
npm run integrations:build
chown -R prestashop-console:prestashop-console /opt/prestashop-order-console
rc-service prestashop-order-console start
```

Sostituisci `DATA-ORA` con la directory effettiva. Dopo la migrazione mantieni la `.env` operativa con `APP_DATA_DIR` esterna; non
ripristinare la vecchia `.env` dal backup. Il file del commit è nella cartella
di backup stampata dallo script.

Se il vecchio lock impedisce
l'installazione, non avviare un'app incompleta: conserva il backup e correggi
quel lock o torna alla release funzionante. Il checkout è temporaneamente in
modalità detached. Prima di un futuro aggiornamento torna al branch annotato
in `branch-prima.txt` con `git switch NOME_BRANCH`, quindi ripeti la procedura.
Non estrarre l'intero backup sopra i dati correnti se nel frattempo sono state
eseguite importazioni: servirebbe prima una riconciliazione con PrestaShop.

## GitHub su Windows

La procedura automatica sopra gestisce Alpine/OpenRC. Su Windows separa prima
i dati in una directory esterna e configura `APP_DATA_DIR` nella `.env`; salva
una copia completa dei dati e della configurazione prima dei comandi seguenti.
Non usare il solo pull con un catalogo operativo ancora tracciato nel clone.

Ferma l'app, conserva una copia della cartella e dell'eventuale `APP_DATA_DIR`
esterna. Controlla che `git status --short` non mostri modifiche da perdere e
annota `git rev-parse HEAD`. In PowerShell, nella cartella del clone, esegui
**un comando alla volta**, fermandoti se fallisce:

```powershell
git pull --ff-only
npm ci --omit=dev --ignore-scripts
npm run frontend:build
npm run integrations:build
node --check src/server.js
npm start
```

I dati locali restano nella stessa cartella. Per tornare al codice precedente,
ferma l'app, esegui `git switch --detach COMMIT_PRECEDENTE`, reinstalla le
dipendenze e ricompila come sopra. Mantieni i dati operativi aggiornati.

## Se Git blocca il pull per templates_export.csv

Non scartare il catalogo. Usa la prima esecuzione della procedura protetta sopra:
lo script si recupera con `git fetch` / `git show`, senza fare prima il pull.
La copia operativa del CSV viene separata e verificata fuori dal clone prima
che Git possa aggiornare il proprio modello. Non è più necessario ricopiare il
catalogo dentro la cartella del codice dopo ogni aggiornamento.

## Dati da conservare durante un aggiornamento

Prima termina le operazioni in corso e fai uscire gli operatori.
Conserva una copia completa della vecchia cartella dopo aver fermato l'app.
Per un aggiornamento ZIP ripristina nella nuova cartella, se presenti;
con GitHub questi dati restano al loro posto e vanno inclusi nel backup:

- `.env`: password, rete ed eventuale `APP_DATA_DIR`.
- `app-config.json`: chiave Webservice, impostazioni e token integrazioni.
- `order-cache.json`: cache ordini.
- `templates_export.csv`: catalogo personalizzato.
- `product-canonical-groups.json`: associazioni prodotti.
- `order-drafts/`: bozze salvate.
- **`order-import-jobs/` intera**, inclusi file di controllo e sottocartelle:
  registro, recuperi e protezioni contro importazioni duplicate.
- `backups/` e `logs/`: storico e backup operativi.

Lo ZIP non contiene questi dati: `templates_export.csv` contiene solo
l'intestazione vuota. Non sostituire il tuo CSV con quello del pacchetto.
Se hai impostato `APP_DATA_DIR`, conserva anche l'intera directory indicata,
con gli stessi permessi e lo stesso percorso. Nella nuova `.env` mantieni quel
valore. Se era un percorso relativo, rendilo assoluto prima di spostare l'app.
Non copiare `node_modules`, `dist`, `src` o il vecchio frontend nella nuova
installazione. Non estrarre lo ZIP sopra una cartella Git esistente.

## Alternativa ZIP — Alpine / OpenRC

I comandi seguenti vanno eseguiti come root e presuppongono installazione
in `/opt/prestashop-order-console`, utente e servizio `prestashop-console` /
`prestashop-order-console`. Adegua i percorsi se la tua installazione differisce.
Carica lo ZIP in `/tmp/prestashop-order-product-swapper-alpine.zip`.

Prepara la nuova versione mentre quella vecchia continua a funzionare:

```sh
set -eu
apk add unzip
stamp=$(date +%Y%m%d-%H%M%S)
app=/opt/prestashop-order-console
stage="/opt/prestashop-order-console.new-$stamp"
old="/opt/prestashop-order-console.old-$stamp"
test -d "$app"
test ! -e "$stage"
test ! -e "$old"
mkdir "$stage"
unzip /tmp/prestashop-order-product-swapper-alpine.zip -d "$stage"
cd "$stage"
npm ci --omit=dev --ignore-scripts
test -f dist/app/index.html
node --check src/server.js
```

Poi, nella stessa sessione shell, ferma il servizio e copia i dati. Un errore
interrompe la procedura: non proseguire finché non è stato risolto.
Se usi `APP_DATA_DIR`, fai prima anche il backup di quella directory a servizio
fermo; i dati esterni non vengono spostati da questi comandi.

```sh
rc-service prestashop-order-console stop
for entry in .env app-config.json order-cache.json templates_export.csv product-canonical-groups.json order-drafts order-import-jobs backups logs; do
  if [ -e "$app/$entry" ]; then
    cp -a "$app/$entry" "$stage/"
  fi
done
chown -R prestashop-console:prestashop-console "$stage"
if [ -f "$stage/.env" ]; then chmod 600 "$stage/.env"; fi
if [ -f "$stage/app-config.json" ]; then chmod 600 "$stage/app-config.json"; fi
mv "$app" "$old"
mv "$stage" "$app"
rc-service prestashop-order-console start
rc-service prestashop-order-console status
printf 'Cartella precedente conservata: %s\n' "$old"
```

Lo script OpenRC già installato continua a usare lo stesso percorso. Non serve
sostituire il servizio se ha configurazioni personalizzate. Se la copia dei
dati fallisce prima degli spostamenti, riavvia il servizio sulla vecchia cartella.

## Alternativa ZIP — Windows

1. Estrai lo ZIP in una **nuova cartella**, ad esempio `C:\OrderConsole-nuova`.
2. Apri PowerShell in quella cartella ed esegui:

   ```powershell
   npm ci --omit=dev --ignore-scripts
   node --check src/server.js
   ```

3. Ferma la vecchia app con `Ctrl+C` nella finestra da cui è stata avviata.
   Se funziona come servizio, ferma quel servizio.
4. Conserva una copia della vecchia cartella e copia nella nuova tutti i dati
   elencati sopra, comprese le cartelle `order-drafts` e `order-import-jobs`.
   Se usi `APP_DATA_DIR`, mantieni e salva anche quella directory.
5. Avvia la nuova app con `avvia-app.bat` oppure `npm start` da PowerShell.
   Se usi un servizio Windows, aggiornane il percorso dell'app.

## Controlli dopo l'aggiornamento

- Apri l'indirizzo abituale dell'app e premi **Ctrl+F5**.
- Verifica accesso, impostazioni, catalogo e registro importazioni preesistenti.
- Carica un CSV e controlla che compaia **Messaggio ordine** nella sezione
  **Spedizione e dati ordine** e nella conferma.
- Puoi usare **Verifica e continua** per controllare i dati senza creare ordini.
  Non premere **Conferma e crea ordine** se non vuoi effettuare un'importazione.
- Controlla eventuali log di avvio (`/var/log/prestashop-order-console.err`
  su Alpine). Conserva la versione precedente finché i controlli non sono conclusi.

## Tornare alla versione precedente dopo aggiornamento ZIP

Ferma la nuova app. Se sono state eseguite operazioni dopo l'aggiornamento,
salva prima i dati aggiornati elencati sopra e trasferiscili alla vecchia
versione; non perdere soprattutto `order-import-jobs/` e i log. Con
`APP_DATA_DIR` esterna mantieni gli stessi dati correnti. Per un eventuale
ripristino di dati meno recenti occorre prima verificare gli ordini realmente
presenti su PrestaShop, per evitare duplicati.

Su Alpine rinomina la nuova cartella per conservarla e rimetti quella vecchia
al percorso originale. Sostituisci `DATA-ORA` con il suffisso stampato durante
l'aggiornamento:

```sh
rc-service prestashop-order-console stop
mv /opt/prestashop-order-console /opt/prestashop-order-console.non-riuscita-$(date +%Y%m%d-%H%M%S)
mv /opt/prestashop-order-console.old-DATA-ORA /opt/prestashop-order-console
rc-service prestashop-order-console start
```

Su Windows riapri la vecchia cartella ed esegui `avvia-app.bat`, dopo aver
trasferito gli eventuali dati aggiornati. Non tenere attive entrambe le versioni.

## Prima installazione

**GitHub:** clona il tuo repository in una cartella vuota con
`git clone URL_DEL_TUO_REPOSITORY /opt/prestashop-order-console`, poi esegui
installazione dipendenze e build come nella procedura Git sopra. Su Alpine
segui `INSTALL_ALPINE.md` per utente, `.env`, permessi e servizio. Su Windows
scegli una cartella locale e avvia con `npm start`. Se il server contiene una
precedente installazione ZIP, conservala, clona in una cartella nuova e trasferisci
i dati elencati sopra ad app ferma, senza sovrascrivere il clone con lo ZIP.

**Alpine:** segui `INSTALL_ALPINE.md` per utente, configurazione `.env` e servizio.
Per installare le dipendenze del pacchetto usa `npm ci --omit=dev --ignore-scripts`.

**Windows:** estrai lo ZIP, installa le dipendenze con il comando precedente
e avvia `avvia-app.bat`. Per il solo uso locale non creare `.env`: l'app ascolta
su `127.0.0.1:3000`. Imposta URL negozio e chiave Webservice in **Impostazioni**.
Per accesso in rete configura `HOST` e una password applicativa nella `.env`.

Nessuna procedura descritta crea automaticamente ordini su PrestaShop.

Riferimenti Git: [pull](https://git-scm.com/docs/git-pull) e
[switch](https://git-scm.com/docs/git-switch).
