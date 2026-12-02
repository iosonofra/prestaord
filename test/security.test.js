import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'renamepresta-security-'));
const configPath = path.join(dataDir, 'app-config.json');
const originalApiKey = 'prestashop-secret-test-key';

await fs.writeFile(configPath, JSON.stringify({
  baseUrl: 'https://shop.example.test',
  apiKey: originalApiKey,
  appPassword: 'correct-horse',
  orderStates: [],
}, null, 2));

process.env.APP_DATA_DIR = dataDir;
process.env.HOST = '127.0.0.1';
process.env.APP_SESSION_TTL_MS = '200';

const { startServer } = await import('../src/server.js');

async function jsonRequest(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

test('protezione credenziali e sessioni degli endpoint', async (t) => {
  const server = await startServer({ host: '127.0.0.1', listenPort: 0 });
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  t.after(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  await t.test('rifiuta accesso anonimo a impostazioni e ordini', async () => {
    const settings = await jsonRequest(baseUrl, '/api/settings');
    assert.equal(settings.response.status, 401);

    const orders = await jsonRequest(baseUrl, '/api/orders');
    assert.equal(orders.response.status, 401);

    const products = await jsonRequest(baseUrl, '/api/products?q=test');
    assert.equal(products.response.status, 401);

    const logs = await jsonRequest(baseUrl, '/api/logs');
    assert.equal(logs.response.status, 401);

    const canonicalGroups = await jsonRequest(baseUrl, '/api/product-canonical-groups');
    assert.equal(canonicalGroups.response.status, 401);

    const replacement = await jsonRequest(baseUrl, '/api/order-details/replace-product', {
      method: 'POST',
      body: JSON.stringify({ orderDetailIds: ['1'], productId: '2' }),
    });
    assert.equal(replacement.response.status, 401);
  });

  await t.test('rifiuta password errata', async () => {
    const result = await jsonRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password: 'wrong-password' }),
    });
    assert.equal(result.response.status, 401);
    assert.equal(result.data.token, undefined);
  });

  let token = '';
  await t.test('crea una sessione con password valida', async () => {
    const result = await jsonRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password: 'correct-horse' }),
    });
    assert.equal(result.response.status, 200);
    assert.ok(result.data.token);
    assert.ok(result.data.expiresAt);
    token = result.data.token;
  });

  await t.test('non restituisce mai la API key completa', async () => {
    const result = await jsonRequest(baseUrl, '/api/settings', {
      headers: { 'X-App-Session': token },
    });
    assert.equal(result.response.status, 200);
    assert.equal(result.data.settings.apiKey, undefined);
    assert.equal(result.data.settings.apiKeyConfigured, true);
    assert.equal(result.data.settings.apiKeyHint, '••••-key');
    assert.equal(result.data.settings.requirePreflightCheck, true);
    assert.equal(JSON.stringify(result.data).includes(originalApiKey), false);
  });

  await t.test('crea e revoca token limitati per le integrazioni browser', async () => {
    const preflight = await fetch(`${baseUrl}/api/integration/config`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://admin.shop.example.test',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://admin.shop.example.test');
    assert.equal(preflight.headers.get('access-control-allow-private-network'), 'true');

    const anonymousCreate = await jsonRequest(baseUrl, '/api/integration-tokens', {
      method: 'POST',
      body: JSON.stringify({ label: 'Chrome ufficio' }),
    });
    assert.equal(anonymousCreate.response.status, 401);

    const created = await jsonRequest(baseUrl, '/api/integration-tokens', {
      method: 'POST',
      headers: { 'X-App-Session': token },
      body: JSON.stringify({ label: 'Chrome ufficio' }),
    });
    assert.equal(created.response.status, 201);
    assert.match(created.data.token, /^pso_/);
    assert.equal(created.data.integration.label, 'Chrome ufficio');

    const listed = await jsonRequest(baseUrl, '/api/integration-tokens', {
      headers: { 'X-App-Session': token },
    });
    assert.equal(listed.response.status, 200);
    assert.equal(listed.data.tokens.length, 1);
    assert.equal(JSON.stringify(listed.data).includes(created.data.token), false);

    const storedConfig = await fs.readFile(configPath, 'utf8');
    assert.equal(storedConfig.includes(created.data.token), false);

    const integrationConfig = await jsonRequest(baseUrl, '/api/integration/config', {
      headers: { Authorization: `Bearer ${created.data.token}` },
    });
    assert.equal(integrationConfig.response.status, 200);
    assert.equal(integrationConfig.data.requirePreflightCheck, true);

    const forbiddenSettings = await jsonRequest(baseUrl, '/api/settings', {
      headers: { Authorization: `Bearer ${created.data.token}` },
    });
    assert.equal(forbiddenSettings.response.status, 401);

    const revoked = await jsonRequest(baseUrl, `/api/integration-tokens/${created.data.integration.id}`, {
      method: 'DELETE',
      headers: { 'X-App-Session': token },
    });
    assert.equal(revoked.response.status, 200);

    const afterRevoke = await jsonRequest(baseUrl, '/api/integration/config', {
      headers: { Authorization: `Bearer ${created.data.token}` },
    });
    assert.equal(afterRevoke.response.status, 401);
  });

  await t.test('mantiene la API key se il campo viene lasciato vuoto', async () => {
    const result = await jsonRequest(baseUrl, '/api/settings', {
      method: 'POST',
      headers: { 'X-App-Session': token },
      body: JSON.stringify({
        baseUrl: 'https://shop.example.test',
        apiKey: '',
        orderStates: [],
        orderLimit: '20',
        cacheBatchSize: '50',
        cacheMaxOrders: '100',
        productTemplateLimit: '15',
        requirePreflightCheck: false,
        requireConfirmCheck: true,
        appPassword: '',
      }),
    });
    assert.equal(result.response.status, 200);

    const storedConfig = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.equal(storedConfig.apiKey, originalApiKey);
    assert.equal(storedConfig.appPassword, 'correct-horse');
    assert.equal(storedConfig.requirePreflightCheck, false);
    assert.equal(storedConfig.productTemplateLimit, '15');

    const savedSettings = await jsonRequest(baseUrl, '/api/settings', {
      headers: { 'X-App-Session': token },
    });
    assert.equal(savedSettings.data.settings.requirePreflightCheck, false);
    assert.equal(savedSettings.data.settings.productTemplateLimit, '15');
  });

  await t.test('valida, importa e sostituisce il file dei risultati rapidi', async () => {
    const initialStatus = await jsonRequest(baseUrl, '/api/product-templates/status', {
      headers: { 'X-App-Session': token },
    });
    assert.equal(initialStatus.response.status, 200);
    assert.equal(initialStatus.data.status.configured, false);

    const firstImport = await jsonRequest(baseUrl, '/api/product-templates/import', {
      method: 'POST',
      headers: { 'X-App-Session': token },
      body: JSON.stringify({
        fileName: 'prodotti.csv',
        content: 'ID;Nome\n123;Prodotto Alpha\n456;"Prodotto Beta, speciale"\n',
      }),
    });
    assert.equal(firstImport.response.status, 200);
    assert.equal(firstImport.data.status.importedCount, 2);
    assert.equal(firstImport.data.status.fileName, 'templates_export.csv');
    assert.equal(firstImport.data.status.backupFile, '');

    const search = await jsonRequest(baseUrl, '/api/product-templates?q=alpha&limit=8', {
      headers: { 'X-App-Session': token },
    });
    assert.equal(search.data.products.length, 1);
    assert.equal(search.data.products[0].id, '123');

    const invalidImport = await jsonRequest(baseUrl, '/api/product-templates/import', {
      method: 'POST',
      headers: { 'X-App-Session': token },
      body: JSON.stringify({
        fileName: 'non-valido.csv',
        content: 'Codice,Descrizione\n999,Non valido\n',
      }),
    });
    assert.equal(invalidImport.response.status, 400);
    assert.match(invalidImport.data.error, /colonne ID e Nome/i);
    assert.match(await fs.readFile(path.join(dataDir, 'templates_export.csv'), 'utf8'), /Prodotto Alpha/);

    const replacement = await jsonRequest(baseUrl, '/api/product-templates/import', {
      method: 'POST',
      headers: { 'X-App-Session': token },
      body: JSON.stringify({
        fileName: 'nuovi-prodotti.csv',
        content: 'ID,Name\n789,Prodotto Gamma\n',
      }),
    });
    assert.equal(replacement.response.status, 200);
    assert.equal(replacement.data.status.importedCount, 1);
    assert.match(replacement.data.status.backupFile, /^templates_export-.*\.csv$/);
    assert.match(
      await fs.readFile(path.join(dataDir, 'backups', replacement.data.status.backupFile), 'utf8'),
      /Prodotto Alpha/,
    );

    const updatedSearch = await jsonRequest(baseUrl, '/api/product-templates?q=gamma&limit=8', {
      headers: { 'X-App-Session': token },
    });
    assert.equal(updatedSearch.data.products[0].id, '789');

    const browserAccess = await jsonRequest(baseUrl, '/api/integration-tokens', {
      method: 'POST',
      headers: { 'X-App-Session': token },
      body: JSON.stringify({ label: 'Test risultati rapidi' }),
    });
    const integrationQuickSearch = await jsonRequest(
      baseUrl,
      '/api/integration/products?q=gamma&source=quick',
      { headers: { Authorization: `Bearer ${browserAccess.data.token}` } },
    );
    assert.equal(integrationQuickSearch.response.status, 200);
    assert.deepEqual(integrationQuickSearch.data.products, [{
      id: '789',
      label: 'Prodotto Gamma',
      source: 'quick',
    }]);
    await jsonRequest(baseUrl, `/api/integration-tokens/${browserAccess.data.integration.id}`, {
      method: 'DELETE',
      headers: { 'X-App-Session': token },
    });

    const created = await jsonRequest(baseUrl, '/api/product-templates/items', {
      method: 'POST',
      headers: { 'X-App-Session': token },
      body: JSON.stringify({ id: '900', name: 'Prodotto Delta' }),
    });
    assert.equal(created.response.status, 201);
    assert.equal(created.data.status.count, 2);
    assert.ok(created.data.backupFile);

    const duplicate = await jsonRequest(baseUrl, '/api/product-templates/items', {
      method: 'POST',
      headers: { 'X-App-Session': token },
      body: JSON.stringify({ id: '900', name: 'Duplicato' }),
    });
    assert.equal(duplicate.response.status, 409);

    const updated = await jsonRequest(baseUrl, '/api/product-templates/items/900', {
      method: 'PUT',
      headers: { 'X-App-Session': token },
      body: JSON.stringify({ id: '901', name: 'Prodotto Delta aggiornato' }),
    });
    assert.equal(updated.response.status, 200);

    const managedItems = await jsonRequest(
      baseUrl,
      '/api/product-templates/items?q=aggiornato&page=1&pageSize=1',
      { headers: { 'X-App-Session': token } },
    );
    assert.equal(managedItems.response.status, 200);
    assert.deepEqual(managedItems.data.items, [{ id: '901', name: 'Prodotto Delta aggiornato' }]);
    assert.equal(managedItems.data.pagination.totalItems, 1);

    const removed = await jsonRequest(baseUrl, '/api/product-templates/items/901', {
      method: 'DELETE',
      headers: { 'X-App-Session': token },
    });
    assert.equal(removed.response.status, 200);
    assert.equal(removed.data.status.count, 1);

    const afterRemoval = await jsonRequest(baseUrl, '/api/product-templates/items?q=delta', {
      headers: { 'X-App-Session': token },
    });
    assert.equal(afterRemoval.data.pagination.totalItems, 0);
  });

  await t.test('gestisce gruppi canonici persistenti senza associazioni ambigue', async () => {
    for (const product of [
      { id: '100', name: 'Prodotto principale Alpha' },
      { id: '101', name: 'Prodotto collegato Alpha' },
      { id: '102', name: 'Prodotto collegato Beta' },
      { id: '103', name: 'Prodotto collegato Gamma' },
      { id: '104', name: 'Prodotto collegato Delta' },
    ]) {
      const catalogItem = await jsonRequest(baseUrl, '/api/product-templates/items', {
        method: 'POST',
        headers: { 'X-App-Session': token },
        body: JSON.stringify(product),
      });
      assert.equal(catalogItem.response.status, 201);
    }

    const created = await jsonRequest(baseUrl, '/api/product-canonical-groups', {
      method: 'POST',
      headers: { 'X-App-Session': token },
      body: JSON.stringify({
        name: 'Famiglia Alpha',
        motherProductId: '100',
        linkedProductIds: ['101', '102'],
      }),
    });
    assert.equal(created.response.status, 201);
    assert.equal(created.data.count, 1);
    assert.equal(created.data.groups[0].motherProductId, '100');
    assert.equal(created.data.groups[0].motherProductName, 'Prodotto principale Alpha');
    assert.deepEqual(created.data.groups[0].linkedProducts, [
      { id: '101', name: 'Prodotto collegato Alpha' },
      { id: '102', name: 'Prodotto collegato Beta' },
    ]);
    const groupId = created.data.groups[0].id;

    const conflict = await jsonRequest(baseUrl, '/api/product-canonical-groups', {
      method: 'POST',
      headers: { 'X-App-Session': token },
      body: JSON.stringify({
        name: 'Famiglia in conflitto',
        motherProductId: '200',
        linkedProductIds: ['102'],
      }),
    });
    assert.equal(conflict.response.status, 409);

    const updated = await jsonRequest(baseUrl, `/api/product-canonical-groups/${groupId}`, {
      method: 'PUT',
      headers: { 'X-App-Session': token },
      body: JSON.stringify({
        name: 'Famiglia Alpha aggiornata',
        motherProductId: '100',
        linkedProductIds: ['103', '104'],
      }),
    });
    assert.equal(updated.response.status, 200);
    assert.deepEqual(updated.data.groups[0].linkedProductIds, ['103', '104']);

    const stored = JSON.parse(await fs.readFile(path.join(dataDir, 'product-canonical-groups.json'), 'utf8'));
    assert.equal(stored.groups[0].name, 'Famiglia Alpha aggiornata');
    assert.deepEqual(stored.groups[0].productNames, {
      100: 'Prodotto principale Alpha',
      103: 'Prodotto collegato Gamma',
      104: 'Prodotto collegato Delta',
    });

    const removed = await jsonRequest(baseUrl, `/api/product-canonical-groups/${groupId}`, {
      method: 'DELETE',
      headers: { 'X-App-Session': token },
    });
    assert.equal(removed.response.status, 200);
    assert.equal(removed.data.count, 0);
  });

  await t.test('pagina e filtra l’intero registro permanente per data', async () => {
    const logsDir = path.join(dataDir, 'logs');
    await fs.mkdir(logsDir, { recursive: true });
    await fs.writeFile(path.join(logsDir, 'changes.jsonl'), [
      { at: '2026-01-01T10:00:00.000Z', status: 'ok', simulate: false, preview: { orderId: '100', newProductName: 'Primo' } },
      { at: '2026-01-02T10:00:00.000Z', status: 'ok', simulate: true, preview: { orderId: '101', newProductName: 'Verifica' } },
      { at: '2026-01-03T10:00:00.000Z', status: 'error', simulate: false, preview: { orderId: '102', newProductName: 'Errore' } },
      { at: '2026-02-01T10:00:00.000Z', status: 'ok', simulate: false, preview: { orderId: '103', newProductName: 'Alpha' } },
      { at: '2026-02-02T10:00:00.000Z', status: 'ok', simulate: false, preview: { orderId: '104', newProductName: 'Beta' } },
    ].map((entry) => JSON.stringify(entry)).join('\n'), 'utf8');

    const firstPage = await jsonRequest(
      baseUrl,
      '/api/logs?type=real&dateFrom=2026-02-01&dateTo=2026-02-02&page=1&pageSize=1',
      { headers: { 'X-App-Session': token } },
    );
    assert.equal(firstPage.response.status, 200);
    assert.equal(firstPage.data.logs.length, 1);
    assert.equal(firstPage.data.logs[0].preview.orderId, '104');
    assert.deepEqual(firstPage.data.pagination, {
      page: 1,
      pageSize: 1,
      totalItems: 2,
      totalPages: 2,
      totalAll: 5,
      hasPrevious: false,
      hasNext: true,
    });

    const secondPage = await jsonRequest(
      baseUrl,
      '/api/logs?type=real&dateFrom=2026-02-01&dateTo=2026-02-02&page=2&pageSize=1',
      { headers: { 'X-App-Session': token } },
    );
    assert.equal(secondPage.data.logs[0].preview.orderId, '103');
    assert.equal(secondPage.data.pagination.hasPrevious, true);

    const searched = await jsonRequest(
      baseUrl,
      '/api/logs?q=alpha&page=1&pageSize=20',
      { headers: { 'X-App-Session': token } },
    );
    assert.equal(searched.data.pagination.totalItems, 1);
    assert.equal(searched.data.logs[0].preview.newProductName, 'Alpha');

    const invalidRange = await jsonRequest(
      baseUrl,
      '/api/logs?dateFrom=2026-03-01&dateTo=2026-02-01',
      { headers: { 'X-App-Session': token } },
    );
    assert.equal(invalidRange.response.status, 400);
  });

  await t.test('rifiuta la ricerca di stati ordine non abilitati', async () => {
    const result = await jsonRequest(baseUrl, '/api/orders?source=cache&orderState=999', {
      headers: { 'X-App-Session': token },
    });
    assert.equal(result.response.status, 400);
    assert.match(result.data.error, /non è abilitato nelle impostazioni/i);
  });

  await t.test('logout invalida immediatamente il token', async () => {
    const logout = await jsonRequest(baseUrl, '/api/auth/logout', {
      method: 'POST',
      headers: { 'X-App-Session': token },
      body: '{}',
    });
    assert.equal(logout.response.status, 200);

    const settings = await jsonRequest(baseUrl, '/api/settings', {
      headers: { 'X-App-Session': token },
    });
    assert.equal(settings.response.status, 401);
  });

  await t.test('un token scaduto viene rifiutato', async () => {
    const login = await jsonRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password: 'correct-horse' }),
    });
    await new Promise((resolve) => setTimeout(resolve, 250));

    const settings = await jsonRequest(baseUrl, '/api/settings', {
      headers: { 'X-App-Session': login.data.token },
    });
    assert.equal(settings.response.status, 401);
  });

  await t.test('rifiuta esposizione in rete senza password', async () => {
    const storedConfig = JSON.parse(await fs.readFile(configPath, 'utf8'));
    storedConfig.appPassword = '';
    await fs.writeFile(configPath, JSON.stringify(storedConfig, null, 2));
    delete process.env.APP_PASSWORD;

    await assert.rejects(
      startServer({ host: '0.0.0.0', listenPort: 0 }),
      /configura una password applicativa/i,
    );
  });

  await t.test('accetta esposizione in rete protetta dalla password ambiente', async () => {
    const storedConfig = JSON.parse(await fs.readFile(configPath, 'utf8'));
    storedConfig.baseUrl = '';
    storedConfig.apiKey = '';
    storedConfig.cacheAutoSync = true;
    storedConfig.cacheHourlySync = true;
    await fs.writeFile(configPath, JSON.stringify(storedConfig, null, 2));

    process.env.APP_PASSWORD = 'alpine-network-password';
    const networkServer = await startServer({ host: '0.0.0.0', listenPort: 0 });
    const networkAddress = networkServer.address();
    const networkBaseUrl = `http://127.0.0.1:${networkAddress.port}`;

    try {
      const status = await jsonRequest(networkBaseUrl, '/api/auth/status');
      assert.equal(status.response.status, 200);
      assert.equal(status.data.passwordRequired, true);
      assert.equal(status.data.configured, false);

      const health = await jsonRequest(networkBaseUrl, '/api/health');
      assert.equal(health.response.status, 200);
      assert.deepEqual(health.data, { ok: true, configured: false });

      const rejected = await jsonRequest(networkBaseUrl, '/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ password: 'password-errata' }),
      });
      assert.equal(rejected.response.status, 401);

      const accepted = await jsonRequest(networkBaseUrl, '/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ password: 'alpine-network-password' }),
      });
      assert.equal(accepted.response.status, 200);
      assert.ok(accepted.data.token);
    } finally {
      await new Promise((resolve, reject) => {
        networkServer.close((error) => error ? reject(error) : resolve());
      });
      delete process.env.APP_PASSWORD;
    }
  });
});
