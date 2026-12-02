import assert from 'node:assert/strict';
import test from 'node:test';
import { getOrderSyncPresentation } from '../frontend/src/order-sync-presentation.js';

test('mostra quanti ordini sono stati elaborati durante l’importazione', () => {
  const result = getOrderSyncPresentation({
    count: 40,
    activeSync: {
      status: 'running',
      phase: 'enriching',
      processedCount: 17,
      importTotal: 50,
      foundCount: 50,
    },
  });

  assert.equal(result.running, true);
  assert.equal(result.title, '17 di 50 in importazione');
  assert.equal(result.badge, '17/50 in importazione');
  assert.equal(result.phaseLabel, 'Importazione dettagli degli ordini…');
});

test('mostra il totale degli ordini disponibili a sincronizzazione conclusa', () => {
  const result = getOrderSyncPresentation({
    count: 145,
    activeSync: null,
  });

  assert.equal(result.running, false);
  assert.equal(result.title, '145 ordini disponibili');
  assert.equal(result.badge, '145 sincronizzati');
});

test('gestisce la fase iniziale prima che sia noto il numero da importare', () => {
  const result = getOrderSyncPresentation({
    count: 0,
    activeSync: {
      status: 'running',
      phase: 'fetching',
      processedCount: 0,
      importTotal: 0,
      foundCount: 0,
    },
  });

  assert.equal(result.title, 'Importazione in avvio');
  assert.equal(result.badge, 'Importazione in corso');
  assert.equal(result.phaseLabel, 'Ricerca ordini su PrestaShop…');
});
