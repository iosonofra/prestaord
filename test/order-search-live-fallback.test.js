import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address()));
    server.once('error', reject);
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.closeAllConnections?.();
    server.close((error) => error ? reject(error) : resolve());
  });
}

async function jsonRequest(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  return {
    response,
    data: await response.json().catch(() => ({})),
  };
}

test('la ricerca usa PrestaShop quando l’ordine non è nella cache e lo memorizza', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'renamepresta-live-search-'));
  let orderListRequests = 0;
  let prestashopAvailable = true;
  const fakePrestashop = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    res.setHeader('Content-Type', 'application/xml');
    res.setHeader('Connection', 'close');
    if (!prestashopAvailable) {
      res.statusCode = 503;
      res.end('<prestashop><errors><error>Temporarily unavailable</error></errors></prestashop>');
      return;
    }

    if (url.pathname === '/api/orders/999') {
      res.end(`<?xml version="1.0"?>
        <prestashop><order>
          <id>999</id><reference>LIVE999</reference><id_customer>7</id_customer>
          <date_add>2026-07-29 10:00:00</date_add><total_paid>120.00</total_paid><current_state>2</current_state>
          <associations><order_rows><order_row>
            <id>5001</id><product_id>700</product_id><product_name>Prodotto recuperato live</product_name>
            <product_reference>LIVE-700</product_reference><product_quantity>1</product_quantity>
          </order_row></order_rows></associations>
        </order></prestashop>`);
      return;
    }

    if (url.pathname === '/api/orders/998') {
      res.end(`<?xml version="1.0"?>
        <prestashop><order>
          <id>998</id><reference>INACTIVE998</reference><id_customer>8</id_customer>
          <date_add>2026-07-29 11:00:00</date_add><total_paid>80.00</total_paid><current_state>9</current_state>
          <associations><order_rows><order_row>
            <id>5002</id><product_id>701</product_id><product_name>Prodotto stato non sincronizzato</product_name>
            <product_reference>INACTIVE-701</product_reference><product_quantity>1</product_quantity>
          </order_row></order_rows></associations>
        </order></prestashop>`);
      return;
    }

    if (url.pathname === '/api/customers') {
      res.end(`<?xml version="1.0"?><prestashop><customers>
        <customer><id>7</id><firstname>Cliente</firstname><lastname>Live</lastname></customer>
        <customer><id>8</id><firstname>Cliente</firstname><lastname>Globale</lastname></customer>
      </customers></prestashop>`);
      return;
    }

    if (url.pathname === '/api/orders') {
      orderListRequests += 1;
      res.end('<?xml version="1.0"?><prestashop><orders></orders></prestashop>');
      return;
    }

    res.statusCode = 404;
    res.end('<prestashop><errors><error>Not found</error></errors></prestashop>');
  });
  const fakeAddress = await listen(fakePrestashop);

  await fs.writeFile(path.join(dataDir, 'app-config.json'), JSON.stringify({
    baseUrl: `http://127.0.0.1:${fakeAddress.port}`,
    apiKey: 'test-key',
    orderStates: ['2'],
    defaultOrderState: '2',
    orderDateFrom: '2026-07-30',
    orderDateTo: '',
    orderLimit: '20',
    cacheBatchSize: '50',
    cacheMaxOrders: '100',
  }, null, 2));
  await fs.writeFile(path.join(dataDir, 'order-cache.json'), JSON.stringify({
    syncedAt: '2026-07-29T09:00:00.000Z',
    filters: { orderStates: ['2'], orderDateFrom: '2026-07-30', orderDateTo: '' },
    batchSize: 50,
    maxOrders: 100,
    orders: [{
      id: '100',
      reference: 'CACHE100',
      currentState: '2',
      dateAdd: '2026-07-28 10:00:00',
      customerName: 'Cliente Cache',
      products: [],
    }],
  }, null, 2));

  process.env.APP_DATA_DIR = dataDir;
  process.env.HOST = '127.0.0.1';
  const { startServer } = await import('../src/server.js');
  const appServer = await startServer({ host: '127.0.0.1', listenPort: 0 });
  const baseUrl = `http://127.0.0.1:${appServer.address().port}`;

  t.after(async () => {
    if (fakePrestashop.listening) await close(fakePrestashop);
    await close(appServer);
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const login = await jsonRequest(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ password: '' }),
  });
  const headers = { 'X-App-Session': login.data.token };

  const live = await jsonRequest(baseUrl, '/api/orders?q=999&source=auto&orderState=2', { headers });
  assert.equal(live.response.status, 200);
  assert.equal(live.data.source, 'live');
  assert.equal(live.data.liveLookup, true);
  assert.equal(live.data.orders[0].id, '999');
  assert.equal(live.data.orders[0].customerName, 'Cliente Live');
  assert.equal(orderListRequests, 0, 'un ID trovato direttamente non deve avviare altre ricerche per riferimento');

  const storedCache = JSON.parse(await fs.readFile(path.join(dataDir, 'order-cache.json'), 'utf8'));
  assert.ok(storedCache.orders.some((order) => String(order.id) === '999'));

  const globalInactive = await jsonRequest(baseUrl, '/api/orders?q=998&source=auto', { headers });
  assert.equal(globalInactive.response.status, 200);
  assert.equal(globalInactive.data.orders[0].id, '998');
  assert.equal(globalInactive.data.orders[0].currentState, '9');
  assert.equal(globalInactive.data.orders[0].customerName, 'Cliente Globale');

  const cacheAfterGlobalLookup = JSON.parse(await fs.readFile(path.join(dataDir, 'order-cache.json'), 'utf8'));
  assert.ok(
    !cacheAfterGlobalLookup.orders.some((order) => String(order.id) === '998'),
    'un risultato globale fuori dagli stati attivi non deve contaminare la cache sincronizzata',
  );

  const explicitlyFiltered = await jsonRequest(baseUrl, '/api/orders?q=998&source=auto&orderState=2', { headers });
  assert.equal(explicitlyFiltered.response.status, 200);
  assert.deepEqual(explicitlyFiltered.data.orders, []);

  prestashopAvailable = false;
  const fallback = await jsonRequest(baseUrl, '/api/orders?q=999&source=auto&orderState=2', { headers });
  assert.equal(fallback.response.status, 200);
  assert.equal(fallback.data.source, 'cache');
  assert.equal(fallback.data.fallback, true);
  assert.equal(fallback.data.orders[0].id, '999');
});
