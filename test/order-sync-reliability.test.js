import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PrestashopClient } from '../src/prestashopClient.js';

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

function orderXml(order, { details = false } = {}) {
  return `<order>
    <id>${order.id}</id><reference>REF${order.id}</reference><id_customer>${order.id}</id_customer>
    <date_add>2026-07-30 10:00:00</date_add><date_upd>2026-07-30 10:00:00</date_upd><total_paid>100.00</total_paid>
    <current_state>${order.state}</current_state>
    ${details ? `<associations><order_rows><order_row>
      <id>${500000 + order.id}</id><product_id>${700000 + order.id}</product_id>
      <product_name>Prodotto ordine ${order.id}</product_name>
      <product_reference>PROD-${order.id}</product_reference><product_quantity>1</product_quantity>
    </order_row></order_rows></associations>` : ''}
  </order>`;
}

function orderListXml(orders) {
  return `<?xml version="1.0"?><prestashop><orders>${orders.map((order) => orderXml(order)).join('')}</orders></prestashop>`;
}

function parseLimit(value = '0,20') {
  const parts = String(value).split(',').map((item) => Number(item));
  const [offset, count] = parts.length > 1 ? parts : [0, parts[0]];
  return {
    offset: Number.isFinite(offset) ? offset : 0,
    count: Number.isFinite(count) ? count : Number(offset) || 20,
  };
}

function applyIdCursor(orders, value = '') {
  const match = String(value).match(/^\[1,(\d+)\]$/);
  return match ? orders.filter((order) => order.id <= Number(match[1])) : orders;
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

test('la paginazione multi-stato recupera correttamente anche gli ordini oltre i primi 100', async (t) => {
  const byState = new Map([
    ['2', Array.from({ length: 130 }, (_, index) => ({ id: 300 - index, state: 2 }))],
    ['10', Array.from({ length: 130 }, (_, index) => ({ id: 170 - index, state: 10 }))],
  ]);
  const fakePrestashop = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    res.setHeader('Content-Type', 'application/xml');
    res.setHeader('Connection', 'close');
    if (url.pathname !== '/api/orders') {
      res.statusCode = 404;
      res.end('<prestashop><errors><error>Not found</error></errors></prestashop>');
      return;
    }
    const stateFilter = url.searchParams.get('filter[current_state]') || '';
    if (stateFilter.includes('|')) {
      res.statusCode = 500;
      res.end('<prestashop><errors><error>Filtro OR non supportato</error></errors></prestashop>');
      return;
    }
    const state = stateFilter.replace(/\D/g, '');
    const { offset, count } = parseLimit(url.searchParams.get('limit'));
    const cursorOrders = applyIdCursor(
      byState.get(state) || [],
      url.searchParams.get('filter[id]'),
    );
    res.end(orderListXml(cursorOrders.slice(offset, offset + count)));
  });
  const address = await listen(fakePrestashop);
  t.after(() => close(fakePrestashop));

  const client = new PrestashopClient({
    baseUrl: `http://127.0.0.1:${address.port}`,
    apiKey: 'test-key',
  });
  const page = await client.listOrdersPage({ orderStates: ['2', '10'] }, { offset: 100, limit: 50 });

  assert.equal(page.length, 50);
  assert.deepEqual(page.map((order) => Number(order.id)), Array.from({ length: 50 }, (_, index) => 200 - index));
});

test('la sincronizzazione incrementale attraversa le pagine già note e recupera i buchi successivi', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'renamepresta-sync-reliability-'));
  const remoteOrders = Array.from({ length: 100 }, (_, index) => ({ id: 200 - index, state: 2 }));
  const requestedIdCursors = [];
  const fakePrestashop = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    res.setHeader('Content-Type', 'application/xml');
    res.setHeader('Connection', 'close');

    if (url.pathname === '/api/orders') {
      const { offset, count } = parseLimit(url.searchParams.get('limit'));
      const cursor = url.searchParams.get('filter[id]') || '';
      requestedIdCursors.push(cursor);
      const cursorOrders = applyIdCursor(remoteOrders, cursor);
      res.end(orderListXml(cursorOrders.slice(offset, offset + count)));
      return;
    }

    const orderMatch = url.pathname.match(/^\/api\/orders\/(\d+)$/);
    if (orderMatch) {
      const order = remoteOrders.find((item) => item.id === Number(orderMatch[1]));
      if (order) {
        res.end(`<?xml version="1.0"?><prestashop>${orderXml(order, { details: true })}</prestashop>`);
        return;
      }
    }

    if (url.pathname === '/api/customers') {
      const customers = remoteOrders.map((order) => (
        `<customer><id>${order.id}</id><firstname>Cliente</firstname><lastname>${order.id}</lastname></customer>`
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
  await fs.writeFile(path.join(dataDir, 'order-cache.json'), JSON.stringify({
    syncedAt: '2026-07-30T09:00:00.000Z',
    filters: { orderStates: ['2'], orderDateFrom: '', orderDateTo: '' },
    batchSize: 50,
    maxOrders: 100,
    orders: remoteOrders.slice(0, 50).map((order, index) => ({
      id: String(order.id),
      reference: `REF${order.id}`,
      customerId: String(order.id),
      customerName: index === 0 ? '' : `Cliente ${order.id}`,
      currentState: '2',
      dateAdd: '2026-07-30 10:00:00',
      dateUpd: '2026-07-30 10:00:00',
      products: index === 0
        ? []
        : [{ id: String(500000 + order.id), productId: String(700000 + order.id), productName: `Prodotto ordine ${order.id}` }],
    })),
  }, null, 2));

  process.env.APP_DATA_DIR = dataDir;
  process.env.HOST = '127.0.0.1';
  const { startServer } = await import('../src/server.js');
  const appServer = await startServer({ host: '127.0.0.1', listenPort: 0 });
  const baseUrl = `http://127.0.0.1:${appServer.address().port}`;

  t.after(async () => {
    if (fakePrestashop.listening) await close(fakePrestashop);
    if (appServer.listening) await close(appServer);
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const login = await jsonRequest(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ password: '' }),
  });
  const headers = { 'X-App-Session': login.data.token };
  const started = await jsonRequest(baseUrl, '/api/order-cache/sync', { method: 'POST', body: '{}', headers });
  assert.equal(started.response.status, 202);
  assert.equal(started.data.job.incremental, true);

  let job = started.data.job;
  for (let attempt = 0; attempt < 200 && job.status === 'running'; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    const progress = await jsonRequest(baseUrl, `/api/order-cache/sync/${job.id}`, { headers });
    job = progress.data.job;
  }
  assert.equal(job.status, 'done');

  const stored = JSON.parse(await fs.readFile(path.join(dataDir, 'order-cache.json'), 'utf8'));
  assert.equal(stored.orders.length, 100);
  assert.equal(stored.hasMore, false);
  assert.ok(stored.orders.some((order) => String(order.id) === '101'));
  const repairedOrder = stored.orders.find((order) => String(order.id) === '200');
  assert.equal(repairedOrder.customerName, 'Cliente 200');
  assert.equal(repairedOrder.products[0].productReference, 'PROD-200');
  assert.ok(
    requestedIdCursors.some((cursor) => cursor === '[1,150]'),
    'la sincronizzazione deve proseguire con un cursore ID stabile oltre la prima pagina',
  );
});

test('la paginazione per cursore non salta ordini se ne arriva uno nuovo durante la scansione', async (t) => {
  let remoteOrders = Array.from({ length: 120 }, (_, index) => ({ id: 220 - index, state: 2 }));
  let requestCount = 0;
  const fakePrestashop = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    res.setHeader('Content-Type', 'application/xml');
    if (url.pathname !== '/api/orders') {
      res.statusCode = 404;
      res.end('<prestashop><errors><error>Not found</error></errors></prestashop>');
      return;
    }
    requestCount += 1;
    const { offset, count } = parseLimit(url.searchParams.get('limit'));
    const cursorOrders = applyIdCursor(remoteOrders, url.searchParams.get('filter[id]'));
    res.end(orderListXml(cursorOrders.slice(offset, offset + count)));
    if (requestCount === 1) {
      remoteOrders = [{ id: 221, state: 2 }, ...remoteOrders];
    }
  });
  const address = await listen(fakePrestashop);
  t.after(() => close(fakePrestashop));

  const client = new PrestashopClient({
    baseUrl: `http://127.0.0.1:${address.port}`,
    apiKey: 'test-key',
  });
  const first = await client.listOrdersPage({ orderStates: ['2'] }, { offset: 0, limit: 50 });
  const second = await client.listOrdersPage({ orderStates: ['2'] }, { offset: 50, limit: 50 });
  const combinedIds = [...first, ...second].map((order) => Number(order.id));

  assert.equal(new Set(combinedIds).size, 100);
  assert.deepEqual(combinedIds, Array.from({ length: 100 }, (_, index) => 220 - index));
  assert.ok(!combinedIds.includes(221), 'il nuovo ordine sarà acquisito dal job successivo senza spostare la scansione corrente');
});
