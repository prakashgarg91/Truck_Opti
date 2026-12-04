/**
 * P1-5 — Unit tests for the admin sensitive-field masking helpers.
 * Pure module: runs under Node (type stripping) and Deno alike.
 *   node --test supabase/functions/_shared/sensitive-mask.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  AGENCY_SENSITIVE_FIELDS,
  DRIVER_SENSITIVE_FIELDS,
  maskAgencyRow,
  maskDriverRow,
  maskSensitiveRow,
  maskSensitiveValue,
} from './sensitive-mask.ts'

test('maskSensitiveValue keeps only the last 4 characters', () => {
  assert.equal(maskSensitiveValue('50100012345678'), '••••5678')
  assert.equal(maskSensitiveValue('ABCDE1234F'), '••••234F')
})

test('maskSensitiveValue returns null for empty, whitespace and non-string values', () => {
  assert.equal(maskSensitiveValue(null), null)
  assert.equal(maskSensitiveValue(undefined), null)
  assert.equal(maskSensitiveValue(''), null)
  assert.equal(maskSensitiveValue('   '), null)
  assert.equal(maskSensitiveValue(12345678), null)
})

test('maskSensitiveValue hides values of 4 characters or fewer completely', () => {
  assert.equal(maskSensitiveValue('1234'), '••••')
  assert.equal(maskSensitiveValue('abc'), '••••')
})

test('maskSensitiveValue trims surrounding whitespace before taking the tail', () => {
  assert.equal(maskSensitiveValue('  HDFC0001234  '), '••••1234')
})

test('maskDriverRow masks only the driver sensitive fields and keeps everything else', () => {
  const row = {
    id: 'd1',
    full_name: 'Ravi Kumar',
    phone: '9876543210',
    bank_account: '50100012345678',
    ifsc_code: 'HDFC0001234',
    upi_id: 'ravi@okhdfc',
    pan_number: 'ABCDE1234F',
    license_number: 'DL0120190001234',
    aadhaar_last4: '4321',
    status: 'approved',
  }

  const masked = maskDriverRow(row)

  assert.equal(masked.bank_account, '••••5678')
  assert.equal(masked.ifsc_code, '••••1234')
  assert.equal(masked.upi_id, '••••hdfc')
  assert.equal(masked.pan_number, '••••234F')
  assert.equal(masked.license_number, '••••1234')
  assert.equal(masked.id, 'd1')
  assert.equal(masked.full_name, 'Ravi Kumar')
  assert.equal(masked.phone, '9876543210')
  assert.equal(masked.aadhaar_last4, '4321')
  assert.equal(masked.status, 'approved')
})

test('maskDriverRow returns null for empty sensitive fields and does not mutate the input', () => {
  const row = { id: 'd2', bank_account: null, ifsc_code: '', upi_id: '  ', pan_number: 'ABCDE1234F' }
  const snapshot = { ...row }

  const masked = maskDriverRow(row)

  assert.equal(masked.bank_account, null)
  assert.equal(masked.ifsc_code, null)
  assert.equal(masked.upi_id, null)
  assert.equal(masked.pan_number, '••••234F')
  assert.deepEqual(row, snapshot)
})

test('maskAgencyRow masks bank, IFSC and PAN and keeps the other agency fields', () => {
  const row = {
    id: 'a1',
    company_name: 'Sharma Transport',
    gstin: '07ABCDE1234A1Z5',
    bank_account: '777700001111',
    ifsc_code: 'ICIC0000777',
    pan_number: 'ABCDE4000Q',
    transport_license: 'TL-123',
    status: 'pending',
  }

  const masked = maskAgencyRow(row)

  assert.equal(masked.bank_account, '••••1111')
  assert.equal(masked.ifsc_code, '••••0777')
  assert.equal(masked.pan_number, '••••000Q')
  assert.equal(masked.gstin, '07ABCDE1234A1Z5')
  assert.equal(masked.company_name, 'Sharma Transport')
  assert.equal(masked.transport_license, 'TL-123')
})

test('maskSensitiveRow ignores listed fields that are absent from the row', () => {
  const masked = maskSensitiveRow({ id: 'x' }, ['bank_account'])
  assert.deepEqual(masked, { id: 'x' })
})

test('field lists match the reveal allow-list in the migration', () => {
  assert.deepEqual([...DRIVER_SENSITIVE_FIELDS], ['bank_account', 'ifsc_code', 'upi_id', 'pan_number', 'license_number'])
  assert.deepEqual([...AGENCY_SENSITIVE_FIELDS], ['bank_account', 'ifsc_code', 'pan_number'])
})
