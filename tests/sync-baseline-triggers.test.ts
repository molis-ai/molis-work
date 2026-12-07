import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openBaselineHomeSqlite, homeSqlitePath, ensureStorageSpace } from '@molis-ai/molis-work-storage';

test('SLIM-05: a missing baseline trigger is recreated idempotently on reopen', t => {
  const home=mkdtempSync(join(tmpdir(),'sync-trigger-baseline-'));t.after(()=>rmSync(home,{recursive:true,force:true}));ensureStorageSpace(home);
  const baseline={version:1,schema:'CREATE TABLE business(id TEXT);CREATE TABLE changes(id TEXT);CREATE TRIGGER business_mark AFTER INSERT ON business BEGIN INSERT INTO changes VALUES(NEW.id);END;'};
  const db=openBaselineHomeSqlite(home,'test',baseline);db.close();
  const filename=homeSqlitePath(home,'test'),modified=new DatabaseSync(filename);modified.exec('DROP TRIGGER business_mark;PRAGMA wal_checkpoint(TRUNCATE)');modified.close();
  const reopened=openBaselineHomeSqlite(home,'test',baseline);
  try{
    assert.ok(reopened.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='business_mark'").get(),'missing trigger recreated idempotently');
    reopened.exec("INSERT INTO business VALUES ('a')");
    assert.equal(reopened.prepare("SELECT count(*) AS n FROM changes WHERE id='a'").get()!.n, 1);
  }finally{reopened.close();}
});
