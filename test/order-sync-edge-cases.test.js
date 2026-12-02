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

function orderXml(id, { withRows = false, dateUpd = '2026-07-30 10:00:00' } = {}) {
  return `<order>
    <id>${id}</id><reference>REF${id}</reference><id_customer>${id}</id_customer>
    <date_add>2026-07-30 10:00:00</date_add><date_upd>${dateUpd}</date_upd>
    <total_paid>100.00</total_paid><current_state>2</current_state>
    ${withRows ? `<associations><order_rows><order_row>
      <id>${5000 + id}</id><product_id>${7000 + id}</product_id>
      <product_name>Prodotto ${id}</product_name><product_reference>P-${id}</product_reference>
      <product_quantity>1</product_quantity>
    </order_row></order_rows></associations>` : '<associations><order_rows></order_rows></associations>'}
  </order>`;
}

async function waitForJob(baseUrl, headers, job) {
  let current = job;
  for (let attempt = 0; attempt < 200 && current?.status === 'running'; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    const response = await jsonRequest(baseUrl, `/api/order-cache/sync/${current.id}`, { headers });
    current = response.data.job;
  }
  return current;
}

test('sync al salvataggio, ordini senza righe e scritture concorrenti restano coerenti', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'renamepresta-sync-edges-'));
  let listedOrderId = 501;
  let listedOrderDateUpd = '2026-07-30 10:00:00';
  let detailRequests = 0;
  let delayedSearchResponse = null;

  const fakePrestashop = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    res.setHeader('Content-Type', 'application/xml');
    res.setHeader('Connection', 'close');

    if (url.pathname === '/api/orders') {
      const idFilter = url.searchParams.get('filter[id]');
      const orders = idFilter ? '' : orderXml(listedOrderId, {
        withRows: listedOrderId === 200,
        dateUpd: listedOrderDateUpd,
      });
      res.end(`<?xml version="1.0"?><prestashop><orders>${orders}</orders></prestashop>`);
      return;
    }

    if (url.pathname === '/api/orders/999') {
      delayedSearchResponse = res;
      return;
    }

    const orderMatch = url.pathname.match(/^\/api\/orders\/(\d+)$/);
    if (orderMatch) {
      detailRequests += 1;
      res.end(`<?xml version="1.0"?><prestashop>${orderXml(Number(orderMatch[1]), {
        dateUpd: listedOrderDateUpd,
      })}</prestashop>`);
      return;
    }

    if (url.pathname === '/api/customers') {
      const ids = [200, 501, 999];
      const customers = ids.map((id) => (
        `<customer><id>${id}</id><firstname>Cliente</firstname><lastname>${id}</lastname></customer>`
      )).join('');
      res.end(`<?xml version="1.0"?><prestashop><customers>${customers}</customers></prestashop>`);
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
    orderLimit: '20',
    cacheBatchSize: '50',
    cacheMaxOrders: '100',
  }, null, 2));

  process.env.APP_DATA_DIR = dataDir;
  process.env.HOST = '127.0.0.1';
  const { startServer } = await import('../src/server.js');
  const appServer = await startServer({ host: '127.0.0.1', listenPort: 0 });
  const baseUrl = `http://127.0.0.1:${appServer.address().port}`;

  t.after(async () => {
    if (delayedSearchResponse && !delayedSearchResponse.writableEnded) delayedSearchResponse.destroy();
    if (appServer.listening) await close(appServer);
    if (fakePrestashop.listening) await close(fakePrestashop);
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const login = await jsonRequest(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ password: '' }),
  });
  const headers = { 'X-App-Session': login.data.token };
  const saved = await jsonRequest(baseUrl, '/api/settings', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      baseUrl: `http://127.0.0.1:${fakeAddress.port}`,
      orderStates: ['2'],
      defaultOrderState: '2',
      orderLimit: 20,
      cacheAutoSync: true,
      cacheHourlySync: false,
      cacheBatchSize: 50,
      cacheMaxOrders: 100,
      requirePreflightCheck: true,
      requireConfirmCheck: true,
    }),
  });

  assert.equal(saved.response.status, 200);
  assert.equal(saved.data.syncJob?.status, 'running');
  const autoJob = await waitForJob(baseUrl, headers, saved.data.syncJob);
  assert.equal(autoJob.status, 'done');

  let stored = JSON.parse(await fs.readFile(path.join(dataDir, 'order-cache.json'), 'utf8'));
  assert.equal(stored.orders[0].productsLoaded, true);
  assert.deepEqual(stored.orders[0].products, []);
  assert.equal(detailRequests, 1);

  const secondSync = await jsonRequest(baseUrl, '/api/order-cache/sync', {
    method: 'POST',
    body: '{}',
    headers,
  });
  assert.equal((await waitForJob(baseUrl, headers, secondSync.data.job)).status, 'done');
  assert.equal(detailRequests, 1, 'un ordine valido senza righe non deve essere arricchito a ogni sync');

  listedOrderDateUpd = '2026-07-30 11:00:00';
  const changedOrderSync = await jsonRequest(baseUrl, '/api/order-cache/sync', {
    method: 'POST',
    body: '{}',
    headers,
  });
  assert.equal((await waitForJob(baseUrl, headers, changedOrderSync.data.job)).status, 'done');
  assert.equal(detailRequests, 2, 'un ordine modificato in PrestaShop deve ricaricare le proprie righe');

  await fs.writeFile(path.join(dataDir, 'order-cache.json'), JSON.stringify({
    syncedAt: '2026-07-30T08:00:00.000Z',
    filters: { orderStates: ['2'], orderDateFrom: '', orderDateTo: '' },
    batchSize: 50,
    maxOrders: 100,
    orders: [{
      id: '100',
      reference: 'REF100',
      customerId: '100',
      customerName: 'Cliente 100',
      currentState: '2',
      dateAdd: '2026-07-30 08:00:00',
      dateUpd: '2026-07-30 08:00:00',
      products: [],
      productsLoaded: true,
    }],
  }, null, 2));

  const liveSearchPromise = jsonRequest(baseUrl, '/api/orders?q=999&orderState=2', { headers });
  for (let attempt = 0; attempt < 100 && !delayedSearchResponse; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.ok(delayedSearchResponse, 'la ricerca live deve essere in attesa mentre parte la sync');

  listedOrderId = 200;
  listedOrderDateUpd = '2026-07-30 12:00:00';
  const concurrentSync = await jsonRequest(baseUrl, '/api/order-cache/sync', {
    method: 'POST',
    body: '{}',
    headers,
  });
  assert.equal((await waitForJob(baseUrl, headers, concurrentSync.data.job)).status, 'done');

  delayedSearchResponse.end(`<?xml version="1.0"?><prestashop>${orderXml(999, { withRows: true })}</prestashop>`);
  const liveSearch = await liveSearchPromise;
  assert.equal(liveSearch.response.status, 200);

  stored = JSON.parse(await fs.readFile(path.join(dataDir, 'order-cache.json'), 'utf8'));
  const storedIds = stored.orders.map((order) => String(order.id));
  assert.ok(storedIds.includes('200'), 'la ricerca non deve cancellare il risultato della sync più recente');
  assert.ok(storedIds.includes('999'), 'il risultato live deve essere aggiunto alla cache più recente');
});
