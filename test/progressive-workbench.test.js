import assert from 'node:assert/strict';
import test from 'node:test';
import {
  countAdvancedOrderFilters,
  getDefaultWorkbenchPanel,
  getWorkbenchStage,
} from '../frontend/src/progressive-workbench.js';

test('la console avanza mostrando un solo pannello operativo alla volta', () => {
  assert.equal(getWorkbenchStage(), 'orders');
  assert.equal(getWorkbenchStage({ selectedOrderCount: 2 }), 'orders');
  assert.equal(getWorkbenchStage({ selectedOrderCount: 2, ordersConfirmed: true }), 'rows');
  assert.equal(getWorkbenchStage({ selectedOrderCount: 2, ordersConfirmed: true, selectedRowCount: 1 }), 'product');
  assert.equal(getWorkbenchStage({
    selectedOrderCount: 2,
    ordersConfirmed: true,
    selectedRowCount: 1,
    hasSelectedProduct: true,
  }), 'review');
  assert.equal(getWorkbenchStage({
    selectedOrderCount: 2,
    ordersConfirmed: true,
    selectedRowCount: 1,
    hasSelectedProduct: true,
    readyToConfirm: true,
  }), 'confirm');
});

test('gli step di prodotto, revisione e conferma condividono il pannello azione', () => {
  assert.equal(getDefaultWorkbenchPanel('orders'), 'orders');
  assert.equal(getDefaultWorkbenchPanel('rows'), 'rows');
  assert.equal(getDefaultWorkbenchPanel('product'), 'action');
  assert.equal(getDefaultWorkbenchPanel('review'), 'action');
  assert.equal(getDefaultWorkbenchPanel('confirm'), 'action');
});

test('il contatore considera soltanto date e limite non predefinito', () => {
  assert.equal(countAdvancedOrderFilters({ limit: '20' }), 0);
  assert.equal(countAdvancedOrderFilters({ dateFrom: '2026-07-01', limit: '20' }), 1);
  assert.equal(countAdvancedOrderFilters({
    dateFrom: '2026-07-01',
    dateTo: '2026-07-31',
    limit: '100',
  }), 3);
});
