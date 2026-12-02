import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCanonicalLookup,
  canonicalizeOrder,
  normalizeCanonicalGroup,
  validateCanonicalGroups,
} from '../src/productCanonicalization.js';

test('normalizza un gruppo canonico e rimuove gli ID collegati duplicati', () => {
  const group = normalizeCanonicalGroup({
    id: 'group-1',
    name: 'Climatizzatore principale',
    motherProductId: '100',
    linkedProductIds: ['101', '102', '101'],
  });

  assert.equal(group.motherProductId, '100');
  assert.deepEqual(group.linkedProductIds, ['101', '102']);
});

test('impedisce che lo stesso prodotto appartenga a gruppi diversi', () => {
  const groups = [
    normalizeCanonicalGroup({ id: 'a', motherProductId: '100', linkedProductIds: ['101'] }),
    normalizeCanonicalGroup({ id: 'b', motherProductId: '200', linkedProductIds: ['101'] }),
  ];

  assert.throws(() => validateCanonicalGroups(groups), /appartiene già/i);
});

test('annota la riga mantenendo l’ID originale e suggerendo il mother product', () => {
  const group = normalizeCanonicalGroup({
    id: 'group-1',
    name: 'Famiglia prodotto',
    motherProductId: '100',
    linkedProductIds: ['101', '102'],
  });
  const order = canonicalizeOrder({
    id: '50',
    rows: [{ id: '9', productId: '101', productName: 'Variante' }],
  }, [group], new Map([['100', 'Prodotto canonico']]));

  assert.equal(order.rows[0].productId, '101');
  assert.equal(order.rows[0].originalProductId, '101');
  assert.deepEqual(order.rows[0].canonicalization, {
    groupId: 'group-1',
    groupName: 'Famiglia prodotto',
    originalProductId: '101',
    motherProductId: '100',
    motherProductName: 'Prodotto canonico',
  });
  assert.equal(buildCanonicalLookup([group]).get('102').motherProductId, '100');
});

test('non annota il prodotto canonico né prodotti esterni al gruppo', () => {
  const group = normalizeCanonicalGroup({
    id: 'group-1',
    motherProductId: '100',
    linkedProductIds: ['101'],
  });
  const order = canonicalizeOrder({
    rows: [
      { id: '1', productId: '100' },
      { id: '2', productId: '999' },
    ],
  }, [group]);

  assert.equal(order.rows[0].canonicalization, undefined);
  assert.equal(order.rows[1].canonicalization, undefined);
});

test('conserva soltanto i nomi fallback appartenenti al gruppo corrente', () => {
  const group = normalizeCanonicalGroup({
    id: 'group-1',
    motherProductId: '100',
    linkedProductIds: ['101'],
  }, {
    id: 'group-1',
    productNames: {
      100: 'Prodotto principale',
      101: 'Prodotto collegato',
      999: 'Prodotto rimosso',
    },
  });

  assert.deepEqual(group.productNames, {
    100: 'Prodotto principale',
    101: 'Prodotto collegato',
  });
});
