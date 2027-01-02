const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { readFileSync, mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { files, previewOpening } = require('../lib/opening-preview');

const fixtures = path.join(__dirname, '../fixtures/opening-v1');
const script = path.join(__dirname, '../scripts/import-preview.js');

function load(source) {
  return Object.fromEntries(files.map(file => [file, readFileSync(path.join(fixtures, source, file), 'utf8')]));
}

test('opening CSV sources produce the same snapshot and exact stock and paise totals', () => {
  const a = previewOpening(load('source-a'));
  const b = previewOpening(load('source-b'));
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.deepEqual(a.snapshot, b.snapshot);
  assert.deepEqual(a.totals, b.totals);
  assert.deepEqual(a.totals, { products: 2, stockRows: 2, customers: 2, onHand: 15, held: 2,
    sellable: 13, duePaise: 12525, creditPaise: 5005, netPaise: 7520 });
  assert.deepEqual(a.snapshot.products.map(({ name, hsn, price }) => [name, hsn, price]),
    [['Pilot rice, 1 kg', '1006', 100], ['Pilot "Leaf" tea', '0902', 45.05]]);
  assert.deepEqual(a.snapshot.customers.map(({ id, openingBalance, totalBilled, totalSettled }) =>
    [id, openingBalance, totalBilled, totalSettled]), [[101, 125.25, 0, 0], [202, -50.05, 0, 0]]);
  assert.equal(a.stock[0].stockRow, 2);
  assert.equal(b.stock[0].stockRow, 3);
  assert.deepEqual(a, previewOpening(load('source-a')));
});

test('preview rejects duplicates, bad amounts and quantities, ambiguous accounts and history declarations', () => {
  const source = load('source-a');
  source['products.csv'] += '10,rice-01,Duplicate,Staples,bag,1006,1e2,1\n';
  source['stock.csv'] = 'sku,on_hand,held\nRICE-01,3,4\nrice-01,1.5,-1\nUNKNOWN,1,0\n';
  source['khata.csv'] += '0101,PILOT  ACCOUNT A,0,1.001,includes_history,Retail\n';
  const rejected = previewOpening(source);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.snapshot, undefined);
  assert.deepEqual(rejected.errors.map(({ file, row, field }) => [file, row, field]), [
    ['products.csv', 4, 'sku'], ['products.csv', 4, 'price_inr'], ['products.csv', 4, 'product_id'],
    ['stock.csv', 2, 'held'], ['stock.csv', 3, 'sku'], ['stock.csv', 3, 'on_hand'], ['stock.csv', 3, 'held'],
    ['khata.csv', 4, 'opening_balance_inr'], ['khata.csv', 4, 'credit_limit_inr'],
    ['khata.csv', 4, 'balance_basis'], ['khata.csv', 4, 'name'], ['khata.csv', 4, 'customer_id'],
    ['products.csv', 3, 'sku'], ['stock.csv', 4, 'sku']
  ]);
  const history = load('source-a');
  history['khata.csv'] = history['khata.csv'].replace(',type', ',total_billed');
  assert.deepEqual(previewOpening(history).errors, [
    { file: 'khata.csv', row: 1, message: 'Unexpected column total_billed' }
  ]);
});

test('CSV handles BOM, CRLF, optional columns and exact physical lines', () => {
  const source = load('source-a');
  source['stock.csv'] = '\uFEFFsku,on_hand\r\nRICE-01,3\r\nTEA-02,12\r\n';
  const preview = previewOpening(source);
  assert.equal(preview.totals.held, 0);
  source['khata.csv'] = 'customer_id,name,credit_limit_inr,opening_balance_inr,balance_basis\r\n' +
    '101,"Pilot\r\nAccount A",500,0,opening_only\r\n' +
    '202,Pilot B,500,1.001,opening_only\r\n""\r\n';
  const errors = previewOpening(source).errors;
  assert.deepEqual(errors.map(({ row, field }) => [row, field]), [[5, undefined], [2, 'name'], [4, 'opening_balance_inr']]);
  source['khata.csv'] += '303,"Unclosed\n';
  assert.deepEqual(previewOpening(source).errors, [{ file: 'khata.csv', row: 6, message: 'Unclosed quoted field' }]);
});

test('CLI stays read-only and withholds snapshot stdout when CSV is invalid', t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'khata-opening-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const sources = load('source-a');
  for (const file of files) writeFileSync(path.join(directory, file), sources[file]);
  const run = (...args) => spawnSync(process.execPath, [script, directory, ...args], {
    encoding: 'utf8', env: { ...process.env, KHATASTOCK_DATABASE_URL: 'invalid-url' }
  });
  const report = run();
  assert.equal(report.status, 0, report.stderr);
  assert.equal(JSON.parse(report.stdout).totals.netPaise, 7520);
  const proposed = run('--snapshot');
  assert.equal(proposed.status, 0, proposed.stderr);
  assert.deepEqual(JSON.parse(proposed.stdout), previewOpening(sources).snapshot);
  for (const file of files) assert.equal(readFileSync(path.join(directory, file), 'utf8'), sources[file]);

  writeFileSync(path.join(directory, 'khata.csv'), Buffer.from([0xff]));
  const rejected = run('--snapshot');
  assert.equal(rejected.status, 1);
  assert.equal(rejected.stdout, '');
  assert.deepEqual(JSON.parse(rejected.stderr).errors,
    [{ file: 'khata.csv', row: 1, message: 'Could not read a UTF-8 CSV file' }]);
});
