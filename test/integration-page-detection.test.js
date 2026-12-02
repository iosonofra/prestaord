import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadDetector() {
  const source = await fs.readFile(path.join(root, 'integrations', 'shared', 'panel.js'), 'utf8');
  const context = vm.createContext({
    URL,
    URLSearchParams,
    location: { href: 'https://shop.example/admin' },
    document: {},
  });
  vm.runInContext(source, context);
  return context.PrestaOrderPanel;
}

function fakeDocument(candidates = []) {
  return {
    querySelectorAll() {
      return candidates;
    },
  };
}

test('rileva l’ordine nelle varianti URL usate dal back office', async () => {
  const panel = await loadDetector();
  const cases = [
    ['https://shop.example/admin/index.php?controller=AdminOrders&id_order=212769&vieworder', '212769'],
    ['https://shop.example/admin/sell/orders/212770/view', '212770'],
    ['https://shop.example/admin/#/sell/orders/212771/view', '212771'],
    ['https://shop.example/admin/#/route?idOrder=212772', '212772'],
  ];

  for (const [href, expected] of cases) {
    assert.equal(panel.detectOrderId({ href }, fakeDocument()), expected);
  }
});

test('rileva l’ID aggiunto al DOM dopo il caricamento iniziale', async () => {
  const panel = await loadDetector();
  const location = { href: 'https://shop.example/admin/index.php?controller=AdminOrders' };

  assert.equal(panel.detectOrderId(location, fakeDocument()), '');
  assert.equal(panel.detectOrderId(location, fakeDocument([{
    dataset: { idOrder: '212773' },
    getAttribute: () => '',
    value: '',
  }])), '212773');
  assert.equal(typeof panel.watch, 'function');
});
