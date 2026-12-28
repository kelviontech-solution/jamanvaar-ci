import { expect, it } from 'vitest';
import { NodeSqliteDriver } from '../packages/database/src/durable/node_driver';
import { SqlKvEngine, type DurableCommand } from '../packages/database/src/durable/sql_kv_engine';
import { TransactionCipher } from '../packages/database/src/durable/transaction_cipher';

const key = () => crypto.getRandomValues(new Uint8Array(32));
const command: DurableCommand = {
  operationId: 'fixture-id', requestFingerprint: 'a'.repeat(64),
  expected: [{ key: 'orders', value: null }, { key: 'receipt', value: null }],
  ops: [
    { op: 'set', key: 'orders', value: JSON.stringify([{ id: 'item', description: 'private-order' }]) },
    { op: 'set', key: 'receipt', value: 'private-receipt' }
  ],
  result: JSON.stringify({ ref: 'private-result' })
};

it('migrates a populated store, preserves replay and restores under a new key', () => {
  const driver = new NodeSqliteDriver(':memory:');
  const legacy = new SqlKvEngine(driver);
  legacy.init();
  legacy.applyCommand(command);
  const snapshot = legacy.exportRecovery('fixture');
  const secret = key();
  const engine = new SqlKvEngine(driver, new TransactionCipher('pos', secret));
  engine.init();
  expect(engine.exportRecovery('fixture')).toEqual(snapshot);
  expect(engine.applyCommand(command).outcome).toBe('REPLAYED');
  for (const table of ['kv', 'rows', 'local_commands']) {
    expect(JSON.stringify(driver.all('SELECT * FROM ' + table))).not.toContain('private-');
  }
  const reopened = new SqlKvEngine(driver, new TransactionCipher('pos', secret));
  reopened.init();
  expect(reopened.loadAll()).toEqual(snapshot.values);
  const other = new NodeSqliteDriver(':memory:');
  const restored = new SqlKvEngine(other, new TransactionCipher('replacement', key()));
  restored.init();
  restored.restoreRecovery(snapshot, 'fixture');
  expect(restored.exportRecovery('fixture')).toEqual(snapshot);
  expect(restored.applyCommand(command).outcome).toBe('REPLAYED');
  expect(JSON.stringify(other.all('SELECT * FROM rows'))).not.toContain('private-order');
  expect(() => new SqlKvEngine(driver, new TransactionCipher('pos', key())).init()).toThrow();
  expect(() => new SqlKvEngine(driver).init()).toThrow('device key');
  expect(reopened.loadAll()).toEqual(snapshot.values);
  reopened.close();
  restored.close();
});

it('rolls back an interrupted migration and can safely retry', () => {
  const driver = new NodeSqliteDriver(':memory:');
  const original = new SqlKvEngine(driver);
  original.init();
  original.applyCommand(command);
  const expected = original.exportRecovery('fixture');
  driver.exec("CREATE TRIGGER halt BEFORE UPDATE ON rows BEGIN SELECT RAISE(ABORT,'fixture'); END");
  const encrypted = new SqlKvEngine(driver, new TransactionCipher('test', key()));
  expect(() => encrypted.init()).toThrow();
  expect(original.exportRecovery('fixture')).toEqual(expected);
  driver.exec('DROP TRIGGER halt');
  encrypted.init();
  expect(encrypted.exportRecovery('fixture')).toEqual(expected);
  encrypted.close();
});
