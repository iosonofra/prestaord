import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSuccessSummary } from '../frontend/src/success-summary.js';

test('il riepilogo separa righe aggiornate ed errori parziali', () => {
  const summary = buildSuccessSummary({
    data: {
      updated: [{ orderDetailId: '10', productId: '99', productName: 'Nuovo prodotto' }],
      errors: [{ orderDetailId: '11', error: 'Webservice non disponibile' }],
    },
    requestedRows: [
      { id: 10, productName: 'Prodotto A', order: { id: 501 } },
      { id: 11, productName: 'Prodotto B', order: { id: 502 } },
    ],
    product: { id: 99, name: 'Nuovo prodotto' },
  });

  assert.equal(summary.requestedCount, 2);
  assert.deepEqual(summary.successfulRows, [{
    id: '10',
    orderId: '501',
    oldProductName: 'Prodotto A',
    newProductName: 'Nuovo prodotto',
    newProductId: '99',
  }]);
  assert.deepEqual(summary.failedRows, [{
    id: '11',
    orderId: '502',
    productName: 'Prodotto B',
    message: 'Webservice non disponibile',
  }]);
});

test('il riepilogo non presenta come riuscite le righe soltanto richieste', () => {
  const summary = buildSuccessSummary({
    data: { updated: [], errors: [{ orderDetailId: '10', error: 'Rifiutata' }] },
    requestedRows: [{ id: 10, productName: 'Prodotto A', order: { id: 501 } }],
    product: { id: 99, name: 'Nuovo prodotto' },
  });

  assert.equal(summary.successfulRows.length, 0);
  assert.equal(summary.failedRows.length, 1);
});
