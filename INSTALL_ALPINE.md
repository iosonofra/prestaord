# Installazione e aggiornamento su Alpine Linux

Questa app e una console locale Node.js/Express per modificare righe ordine PrestaShop via Webservice.

## Requisiti minimi

- Alpine Linux 3.19 o superiore
- Node.js 22.12+ o 24 consigliato (per compilare serve una versione supportata da Vite)
- npm incluso con Node.js
- 1 vCPU
- 512 MB RAM per uso leggero; 1 GB consigliato se sincronizzi cache fino a 1000 ordini
- 300 MB disco liberi per app, dipendenze, cache, log e backup
- Accesso HTTPS dal server Alpine verso il dominio PrestaShop
- Webservice PrestaShop attivo con permessi:
  - `orders`: `GET`
  - `order_details`: `GET`, `PUT`
  - `products`: `GET`
  - `customers`: `GET`
  - `order_states`: `GET`

## Installazione pulita

```sh
apk update
apk add nodejs npm git unzip openrc

addgroup -S prestashop-console
adduser -S -G prestashop-console -h /opt/prestashop-order-console prestashop-console

mkdir -p /opt/prestashop-order-console
cd /opt/prestashop-order-console
```

Carica lo zip oppure clona il repository GitHub, poi installa:

```sh
unzip prestashop-order-product-swapper-alpine.zip -d /opt/prestashop-order-console
chown -R prestashop-console:prestashop-console /opt/prestashop-order-console

su prestashop-console -s /bin/sh -c 'npm ci --omit=dev --ignore-scripts'
```

Il pacchetto contiene frontend e integrazioni già compilati. Il comando
`npm ci --omit=dev --ignore-scripts` installa le dipendenze senza ricompilare.
Per una installazione da Git usare invece `npm ci --omit=dev`, che esegue
automaticamente la compilazione.

Se usi GitHub invece dello zip:

```sh
git clone https://github.com/TUO-UTENTE/TUO-REPO.git /opt/prestashop-order-console
cd /opt/prestashop-order-console
chown -R prestashop-console:prestashop-console /opt/prestashop-order-console
su prestashop-console -s /bin/sh -c 'npm ci --omit=dev'
```

Per importare ordini CSV, abilitare inoltre i permessi elencati nella sezione
importazione del `README.md`; i permessi minimi sopra servono alla sostituzione prodotti.

## Configurazione

Prepara la configurazione di rete prima del primo avvio:

```sh
cp .env.example .env
vi .env
chown prestashop-console:prestashop-console .env
chmod 600 .env
```

Per rendere la console raggiungibile direttamente sull'IP Alpine, imposta
almeno:

```env
PORT=3000
HOST=0.0.0.0
APP_PASSWORD=INSERISCI_QUI_UNA_PASSWORD_LUNGA_E_UNIVOCA
```

URL e API key PrestaShop possono essere inseriti successivamente dalla pagina
**Impostazioni**. Non lasciare `APP_PASSWORD` vuota: quando `HOST` non è locale,
il server rifiuta l'avvio senza password.

Avvio manuale:

```sh
su prestashop-console -s /bin/sh -c 'npm start'
```

Apri `http://IP_DEL_SERVER:3000` e accedi con `APP_PASSWORD`. Per accessi da
Internet usa un reverse proxy HTTPS.

## Servizio OpenRC

```sh
cp deploy/openrc/prestashop-order-console /etc/init.d/prestashop-order-console
chmod +x /etc/init.d/prestashop-order-console

rc-update add prestashop-order-console default
rc-service prestashop-order-console start
rc-service prestashop-order-console status
```

Log servizio:

```sh
tail -f /var/log/prestashop-order-console.log
tail -f /var/log/prestashop-order-console.err
```

## Aggiornamento pulito

Seguire [AGGIORNAMENTO.md](AGGIORNAMENTO.md), incluso nello ZIP.
Per GitHub usare la sezione **Aggiornamento protetto da GitHub — Alpine / OpenRC**:
lo script separa i dati dal clone tramite `APP_DATA_DIR`, conserva backup e
confronta checksum di catalogo e registro prima e dopo aggiornamento/build.
Solo dopo i controlli riavvia il servizio. Il semplice `git pull` non basta
a proteggere un CSV operativo ancora versionato.
Per lo ZIP la procedura prepara una cartella nuova e trasferisce configurazione,
catalogo, cache, log, backup, bozze e l'intera cartella `order-import-jobs/`,
necessaria per recuperi e protezione dai duplicati.
Conservare anche la directory esterna se si usa `APP_DATA_DIR`.
Non estrarre lo ZIP sopra l'installazione esistente.

## File da non pubblicare su GitHub

Non caricare mai:

- `.env`
- `app-config.json`
- `order-cache.json`
- `product-canonical-groups.json`
- `backups/`
- `logs/`
- `order-drafts/`
- `order-import-jobs/`

Non pubblicare il catalogo operativo `templates_export.csv`: contiene dati locali.
Nel pacchetto ZIP viene incluso solo un modello vuoto. La procedura protetta
mantiene il catalogo effettivo nella directory dati esterna al clone Git.
