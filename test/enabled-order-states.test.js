import assert from 'node:assert/strict';
import test from 'node:test';
import { filterEnabledOrderStates } from '../frontend/src/enabled-order-states.js';

const allStates = [
  { id: 1, name: 'Pagamento accettato' },
  { id: 2, name: 'Preparazione in corso' },
  { id: 3, name: 'Spedito' },
  { id: 4, name: 'Annullato' },
];

test('il filtro della ricerca mostra soltanto gli stati abilitati', () => {
  assert.deepEqual(
    filterEnabledOrderStates(allStates, ['2', '3']),
    [
      { id: 2, name: 'Preparazione in corso' },
      { id: 3, name: 'Spedito' },
    ],
  );
});

test('nessuno stato viene mostrato se non è stato abilitato', () => {
  assert.deepEqual(filterEnabledOrderStates(allStates, []), []);
});

test('gli identificativi numerici e testuali vengono confrontati correttamente', () => {
  assert.deepEqual(
    filterEnabledOrderStates(allStates, [1]),
    [{ id: 1, name: 'Pagamento accettato' }],
  );
});
