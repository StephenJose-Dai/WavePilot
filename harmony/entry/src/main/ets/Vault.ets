import { relationalStore } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';

export class Row {
  kind: string = '';
  id: string = '';
  timestampMs: number = 0;
}
export class Vault {
  private db?: relationalStore.RdbStore;

  async open(ctx: common.UIAbilityContext): Promise<string> {
    const config: relationalStore.StoreConfig = {
      name: 'wavepilot.db', securityLevel: relationalStore.SecurityLevel.S1, encrypt: true
    };
    const db = await relationalStore.getRdbStore(ctx, config);
    await db.executeSql('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY,v TEXT NOT NULL)');
    await db.executeSql('CREATE TABLE IF NOT EXISTS history (kind TEXT,id TEXT,ts INTEGER,v TEXT,PRIMARY KEY(kind,id))');
    await db.executeSql('CREATE INDEX IF NOT EXISTS byTime ON history(kind,ts,id)');
    this.db = db;
    const settings: Record<string, string> = {};
    const rows = await db.querySql("SELECT k,v FROM kv WHERE k LIKE 'setting:%'");
    try {
      while (rows.goToNextRow()) settings[rows.getString(0).substring(8)] = rows.getString(1);
    } finally {
      rows.close();
    }
    const credentials: Record<string, boolean> = {
      'radioid': (await this.read('credential:radioid')).length > 0,
      'brandmeister': (await this.read('credential:brandmeister')).length > 0
    };
    return JSON.stringify({ imported: true, settings: settings, credentials: credentials });
  }

  async read(key: string): Promise<string> {
    const rows = await this.db!.querySql('SELECT v FROM kv WHERE k=?', [key]);
    try {
      return rows.goToNextRow() ? rows.getString(0) : '';
    } finally {
      rows.close();
    }
  }

  async put(key: string, value: string | null): Promise<void> {
    if (value === null) await this.db!.executeSql('DELETE FROM kv WHERE k=?', [key]);
    else await this.db!.executeSql('INSERT OR REPLACE INTO kv(k,v) VALUES(?,?)', [key, value]);
  }

  async write(records: Row[]): Promise<void> {
    for (const row of records) {
      await this.db!.executeSql('INSERT OR REPLACE INTO history(kind,id,ts,v) VALUES(?,?,?,?)',
        [row.kind, row.id, row.timestampMs, JSON.stringify(row)]);
    }
  }

  async prune(time: number): Promise<void> {
    await this.db!.executeSql('DELETE FROM history WHERE ts < ?', [time]);
  }

  async list(kind: string, offset: number): Promise<string> {
    const rows = await this.db!.querySql('SELECT v FROM history WHERE kind=? ORDER BY ts DESC,id DESC LIMIT 500 OFFSET ?', [kind, offset]);
    const result: string[] = [];
    try {
      while (rows.goToNextRow()) result.push(rows.getString(0));
    } finally {
      rows.close();
    }
    return '[' + result.join(',') + ']';
  }
}
