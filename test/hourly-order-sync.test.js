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

test('la sincronizzazione oraria parte in background e aggiorna cache e stato scheduler', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'renamepresta-hourly-sync-'));
  let orderListRequests = 0;
  const fakePrestashop = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    res.setHeader('Content-Type', 'application/xml');
    res.setHeader('Connection', 'close');

    if (url.pathname === '/api/orders') {
      orderListRequests += 1;
      const limit = String(url.searchParams.get('limit') || '0,50');
      const limitParts = limit.split(',');
      const offset = limitParts.length > 1 ? Number(limitParts[0] || 0) : 0;
      const orders = offset > 0 ? '' : `
        <order><id>902</id><reference>HOURLY902</reference><id_customer>12</id_customer>
          <date_add>2026-07-30 10:00:00</date_add><total_paid>120.00</total_paid><current_state>2</current_state>
          <associations><order_rows><order_row><id>5902</id><product_id>7902</product_id>
            <product_name>Prodotto 902</product_name><product_reference>H-902</product_reference>
            <product_quantity>1</product_quantity></order_row></order_rows></associations>
        </order>
        <order><id>901</id><reference>HOURLY901</reference><id_customer>11</id_customer>
          <date_add>2026-07-30 09:00:00</date_add><total_paid>90.00</total_paid><current_state>2</current_state>
          <associations><order_rows><order_row><id>5901</id><product_id>7901</product_id>
            <product_name>Prodotto 901</product_name><product_reference>H-901</product_reference>
            <product_quantity>1</product_quantity></order_row></order_rows></associations>
        </order>`;
      res.end(`<?xml version="1.0"?><prestashop><orders>${orders}</orders></prestashop>`);
      return;
    }

    if (url.pathname === '/api/customers') {
      res.end(`<?xml version="1.0"?><prestashop><customers>
        <customer><id>11</id><firstname>Cliente</firstname><lastname>Uno</lastname></customer>
        <customer><id>12</id><firstname>Cliente</firstname><lastname>Due</lastname></customer>
      </customers></prestashop>`);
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
    cacheHourlySync: true,
  }, null, 2));

  process.env.APP_DATA_DIR = dataDir;
  process.env.HOST = '127.0.0.1';
  process.env.ORDER_CACHE_HOURLY_INTERVAL_MS = '80';
  const { startServer } = await import('../src/server.js');
  const appServer = await startServer({ host: '127.0.0.1', listenPort: 0 });
  const baseUrl = `http://127.0.0.1:${appServer.address().port}`;

  t.after(async () => {
    if (appServer.listening) await close(appServer);
    if (fakePrestashop.listening) await close(fakePrestashop);
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const login = await jsonRequest(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ password: '' }),
  });
  const headers = { 'X-App-Session': login.data.token };

  let status;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    const response = await jsonRequest(baseUrl, '/api/order-cache/status', { headers });
    status = response.data;
    if (status.count === 2 && status.hourlySync?.lastSuccessAt) break;
  }

  assert.equal(status.count, 2);
  assert.ok(orderListRequests > 0, 'lo scheduler deve interrogare PrestaShop senza avvio manuale');
  assert.equal(status.hourlySync.enabled, true);
  assert.equal(status.hourlySync.intervalMs, 80);
  assert.ok(status.hourlySync.lastRunAt);
  assert.ok(status.hourlySync.lastSuccessAt);
  assert.ok(status.hourlySync.lastJobId);
  assert.equal(status.hourlySync.lastError, '');
  assert.ok(Date.parse(status.hourlySync.nextRunAt) > Date.now() - 100);

  const storedCache = JSON.parse(await fs.readFile(path.join(dataDir, 'order-cache.json'), 'utf8'));
  assert.deepEqual(storedCache.orders.map((order) => String(order.id)), ['902', '901']);
  assert.equal(storedCache.syncMode, 'incremental');
});
