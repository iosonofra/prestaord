import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatSelectedOrders,
  getOrderSelectionStatus,
} from '../frontend/src/order-selection-status.js';

test('il riepilogo usa il singolare per un solo ordine', () => {
  assert.equal(formatSelectedOrders(1), '1 ordine selezionato');
});

test('il riepilogo usa il plurale per più ordini', () => {
  assert.equal(formatSelectedOrders(2), '2 ordini selezionati');
});

test('rimuovendo l’ultimo ordine lo stato torna neutro', () => {
  assert.deepEqual(getOrderSelectionStatus(0), {
    text: 'Pronto',
    tone: 'neutral',
  });
});

test('rimuovendo un ordine da una selezione multipla il conteggio si aggiorna', () => {
  assert.deepEqual(getOrderSelectionStatus(1), {
    text: '1 ordine selezionato',
    tone: 'ok',
  });
});
