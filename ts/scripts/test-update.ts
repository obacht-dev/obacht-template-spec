#!/usr/bin/env tsx
/**
 * Tests for the v2.10 spec.update block: validator, JSON Schema and the
 * autoUpdateAllowed rule. The cases mirror go/manifest/manifest_test.go so
 * the two implementations cannot drift apart unnoticed.
 *
 * Exits non-zero on any failure.
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import {
  autoUpdateAllowed,
  compareSpecVersions,
  validateManifestV2,
  SUPPORTED_SPEC_VERSION,
  UPDATE_NOTES_MAX_LEN,
  type ManifestV2Update,
} from '../manifest-v2.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const schema = JSON.parse(readFileSync(join(__dirname, '..', '..', 'schema', 'manifest-v2.json'), 'utf8'));
const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv as unknown as Ajv);
const validateSchema = ajv.compile(schema);

let failed = 0;
function check(name: string, cond: boolean): void {
  if (cond) return;
  failed += 1;
  console.error(`  FAIL ${name}`);
}

function manifest(update: unknown, version = '1.2.5'): Record<string, unknown> {
  return {
    apiVersion: 'obacht.dev/v2',
    kind: 'Template',
    metadata: { name: 'demo', displayName: 'Demo', version },
    spec: {
      minSpecVersion: 'v2.1',
      compatibility: { architectures: ['linux/arm64'] },
      runtime: {
        type: 'container',
        container: { image: `x/y:1@sha256:${'0'.repeat(64)}` },
      },
      ...(update === undefined ? {} : { update }),
    },
  };
}

// --- validator + schema agree -------------------------------------------
const valid: unknown[] = [
  undefined,
  {},
  { mode: 'auto' },
  { mode: 'manual', minFrom: '1.2.0', security: true, notes: 'Back up first.' },
  { minFrom: '1.2.5' },
  { notes: 'x'.repeat(UPDATE_NOTES_MAX_LEN) },
];
const invalid: unknown[] = [
  'manual',
  [],
  { mode: 'automatic' },
  { minFrom: '1.2' },
  { minFrom: 'v1.2.3' },
  { minFrom: '1.2.3-rc1' },
  { security: 'yes' },
  { notes: 'x'.repeat(UPDATE_NOTES_MAX_LEN + 1) },
  { changelog: 'nope' },
];
valid.forEach((u, i) => {
  const doc = manifest(u);
  const r = validateManifestV2(doc);
  check(`valid[${i}] ts: ${JSON.stringify(r.errors)}`, r.valid);
  check(`valid[${i}] schema: ${JSON.stringify(validateSchema.errors)}`, validateSchema(doc) === true);
});
invalid.forEach((u, i) => {
  const doc = manifest(u);
  check(`invalid[${i}] ts must reject ${JSON.stringify(u)}`, !validateManifestV2(doc).valid);
  check(`invalid[${i}] schema must reject ${JSON.stringify(u)}`, validateSchema(doc) === false);
});
// Cross-check lives in the TS validator only (JSON Schema cannot compare).
check('minFrom above metadata.version is rejected', !validateManifestV2(manifest({ minFrom: '1.3.0' })).valid);

// --- autoUpdateAllowed (same table as the Go test) ----------------------
const cases: Array<[string, string, ManifestV2Update | undefined, boolean, string]> = [
  ['1.2.3', '1.2.4', undefined, true, ''],
  ['1.2.3', '1.3.0', {}, true, ''],
  ['1.2.3', '1.10.0', { mode: 'auto' }, true, ''],
  ['1.9.0', '1.10.0', undefined, true, ''],
  ['1.2.3', '1.2.3', undefined, false, 'not_newer'],
  ['1.2.3', '1.2.2', undefined, false, 'not_newer'],
  ['1.2.3', '2.0.0', undefined, false, 'major'],
  ['1.2.3', '2.0.0', { mode: 'auto' }, false, 'major'],
  ['0.9.0', '1.0.0', undefined, false, 'major'],
  ['1.2.3', '1.2.4', { mode: 'manual' }, false, 'manual'],
  ['1.2.3', '1.4.0', { minFrom: '1.3.0' }, false, 'min_from'],
  ['1.3.0', '1.4.0', { minFrom: '1.3.0' }, true, ''],
  ['1.2.3', '1.2.4-rc1', undefined, false, 'bad_version'],
  ['unknown', '1.2.4', undefined, false, 'bad_version'],
  ['', '1.2.4', undefined, false, 'bad_version'],
  ['1.2.3', '1.2.4', { minFrom: 'nope' }, false, 'bad_version'],
];
for (const [installed, candidate, u, want, reason] of cases) {
  const r = autoUpdateAllowed(installed, candidate, u);
  const gotReason = r.allowed ? '' : r.reason;
  check(
    `autoUpdateAllowed(${installed}, ${candidate}, ${JSON.stringify(u)}) = ${r.allowed}/${gotReason}, want ${want}/${reason}`,
    r.allowed === want && gotReason === reason,
  );
}

// --- spec revision ordering ---------------------------------------------
check('v2.9 < v2.10', compareSpecVersions('v2.9', 'v2.10') < 0);
check('v2.10 > v2.9', compareSpecVersions('v2.10', 'v2.9') > 0);
check('v2.10 == supported', compareSpecVersions('v2.10', SUPPORTED_SPEC_VERSION) === 0);
check('v3.0 > v2.10', compareSpecVersions('v3.0', 'v2.10') > 0);
check('malformed is NaN', Number.isNaN(compareSpecVersions('2.9', 'v2.10')));

if (failed > 0) {
  console.error(`\n${failed} update check(s) failed`);
  process.exit(1);
}
console.log('update block: all checks passed');
