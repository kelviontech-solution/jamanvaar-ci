import {expect,it} from 'vitest';
import {NodeSqliteDriver} from '../packages/database/src/durable/node_driver';
import {SqlKvEngine} from '../packages/database/src/durable/sql_kv_engine';
import {TransactionCipher as LegacyCipher} from '../packages/database/src/durable/transaction_cipher';
import {TransactionCipher,openEncryptedEngine,storageEncryptionFormat} from '../packages/database/src/durable/storage_encryption';

it('does not replace deployed records or their format with the incoming alternate cipher',async()=>{
 const driver=new NodeSqliteDriver(':memory:');const cipher=new TransactionCipher(crypto.getRandomValues(new Uint8Array(32)),crypto.randomUUID(),'deployed');
 const engine=await openEncryptedEngine(driver,cipher,'deployed',async body=>body);engine.applyBatch([{op:'set',key:'orders',value:'private deployed sale'}]);
 const before=JSON.stringify(driver.all('SELECT * FROM kv'));
 expect(()=>new SqlKvEngine(driver,new LegacyCipher('deployed',crypto.getRandomValues(new Uint8Array(32)))).init()).toThrow('matching deployed device key');
 expect(JSON.stringify(driver.all('SELECT * FROM kv'))).toBe(before);expect(engine.loadAll().orders).toBe('private deployed sale');engine.close();
});

it('detects the alternate marker before attempting protected migration and preserves its original key/data',()=>{
 const driver=new NodeSqliteDriver(':memory:');const engine=new SqlKvEngine(driver,new LegacyCipher('alternate',crypto.getRandomValues(new Uint8Array(32))));engine.init();engine.applyBatch([{op:'set',key:'orders',value:'private alternate sale'}]);
 const before=JSON.stringify(driver.all('SELECT * FROM kv'));
 expect(()=>storageEncryptionFormat(driver)).toThrow('Preserve the original key and database');expect(JSON.stringify(driver.all('SELECT * FROM kv'))).toBe(before);expect(engine.loadAll().orders).toBe('private alternate sale');engine.close();
});
