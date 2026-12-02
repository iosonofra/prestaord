import assert from 'node:assert/strict';
import test from 'node:test';
import { getReplacementGate } from '../frontend/src/replacement-gate.js';

const signature = 'operation-1';
const preview = {
  signature,
  data: { previews: [{ orderDetailId: '10' }] },
};

test('la verifica obbligatoria blocca la modifica finché non è completata', () => {
  const gate = getReplacementGate({
    preview,
    simulation: null,
    operationSignature: signature,
    requirePreflightCheck: true,
    requireConfirmCheck: false,
    confirmChecked: false,
    confirmText: '',
    selectedRowCount: 1,
  });

  assert.equal(gate.previewReady, true);
  assert.equal(gate.verificationRequired, true);
  assert.equal(gate.readyToConfirm, false);
  assert.equal(gate.canConfirm, false);
});

test('la verifica facoltativa consente di procedere direttamente dopo l’anteprima', () => {
  const gate = getReplacementGate({
    preview,
    simulation: null,
    operationSignature: signature,
    requirePreflightCheck: false,
    requireConfirmCheck: false,
    confirmChecked: false,
    confirmText: '',
    selectedRowCount: 1,
  });

  assert.equal(gate.previewReady, true);
  assert.equal(gate.verificationRequired, false);
  assert.equal(gate.readyToConfirm, true);
  assert.equal(gate.canConfirm, true);
});

test('anteprima e conferme configurate restano requisiti indipendenti', () => {
  const withoutPreview = getReplacementGate({
    preview: null,
    simulation: null,
    operationSignature: signature,
    requirePreflightCheck: false,
    requireConfirmCheck: false,
    confirmChecked: false,
    confirmText: '',
    selectedRowCount: 1,
  });
  assert.equal(withoutPreview.canConfirm, false);

  const missingConfirmations = getReplacementGate({
    preview,
    simulation: null,
    operationSignature: signature,
    requirePreflightCheck: false,
    requireConfirmCheck: true,
    confirmChecked: false,
    confirmText: '',
    selectedRowCount: 2,
  });
  assert.equal(missingConfirmations.readyToConfirm, true);
  assert.equal(missingConfirmations.canConfirm, false);

  const confirmed = getReplacementGate({
    preview,
    simulation: null,
    operationSignature: signature,
    requirePreflightCheck: false,
    requireConfirmCheck: true,
    confirmChecked: true,
    confirmText: 'conferma',
    selectedRowCount: 2,
  });
  assert.equal(confirmed.canConfirm, true);
});
