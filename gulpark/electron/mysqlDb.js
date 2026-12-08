const mysql = require('mysql2/promise');
const Database = require('better-sqlite3');

function createMysqlDbService(config) {
  const pool = config && typeof config.getConnection === 'function'
    ? config
    : mysql.createPool(config);

  const now = () => new Date().toISOString();

  function nextUpdatedAt(previousUpdatedAt) {
    const previousTime = Date.parse(previousUpdatedAt || '');

    return new Date(
      Math.max(
        Date.now(),
        Number.isNaN(previousTime) ? 0 : previousTime + 1
      )
    ).toISOString();
  }

  const normalizeDoc = (doc, previousUpdatedAt) => {
    const normalized = { ...doc };

    normalized._id =
      normalized._id ||
      `doc:${Date.now()}:${Math.floor(Math.random() * 100000)}`;
    normalized.createdAt = normalized.createdAt || now();
    normalized.updatedAt = nextUpdatedAt(previousUpdatedAt);

    return normalized;
  };

  const parseBody = (body) =>
    typeof body === 'string' ? JSON.parse(body) : body;

  const withTransaction = async (operation) => {
    const maxRetries = 5;

    for (let attempt = 0; ; attempt += 1) {
      const connection = await pool.getConnection();
      let transactionStarted = false;
      let retryDelay = null;

      try {
        await connection.beginTransaction();
        transactionStarted = true;

        const result = await operation(connection);
        await connection.commit();
        transactionStarted = false;
        return result;
      } catch (error) {
        if (transactionStarted) {
          try {
            await connection.rollback();
          } catch (rollbackError) {
            if (error && typeof error === 'object') {
              error.rollbackError = rollbackError;
            }
          }
        }

        const isDeadlock =
          error?.code === 'ER_LOCK_DEADLOCK' ||
          error?.errno === 1213 ||
          error?.sqlState === '40001' ||
          error?.code === 'ER_LOCK_WAIT_TIMEOUT' ||
          error?.errno === 1205;

        if (!isDeadlock || attempt >= maxRetries) {
          throw error;
        }

        retryDelay =
          25 * (2 ** attempt) + Math.floor(Math.random() * 25);
      } finally {
        connection.release();
      }

      await new Promise((resolve) => setTimeout(resolve, retryDelay));
    }
  };

  const saveDoc = async (connection, doc) => {
    await connection.execute(`
      INSERT INTO docs (id, type, body, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        type = VALUES(type),
        body = VALUES(body),
        updatedAt = VALUES(updatedAt)
    `, [
      doc._id,
      doc.type || 'unknown',
      JSON.stringify(doc),
      doc.createdAt,
      doc.updatedAt
    ]);
  };

  const initialize = async () => {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS docs (
        id VARCHAR(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin PRIMARY KEY,
        type VARCHAR(255),
        body JSON NOT NULL,
        createdAt VARCHAR(40),
        updatedAt VARCHAR(40),
        INDEX docs_type_idx (type),
        INDEX docs_created_idx (createdAt),
        INDEX docs_updated_idx (updatedAt)
      ) ENGINE=InnoDB
    `);

    return true;
  };

  const allDocs = async (options = {}) => {
    const includeDocs = Boolean(options.include_docs);
    const conditions = [];
    const params = [];

    const startKey =
      typeof options.startkey === 'string' ? options.startkey : null;
    const endKey =
      typeof options.endkey === 'string' ? options.endkey : null;

    if (startKey) {
      conditions.push('id >= ?');
      params.push(startKey);
    }

    if (endKey) {
      conditions.push('id <= ?');
      params.push(endKey);
    }

    if (typeof options.updatedSince === 'string') {
      conditions.push('updatedAt >= ?');
      params.push(options.updatedSince);
    }

    if (options.dateLimit !== undefined && options.dateLimit !== null) {
      let cutoff;

      if (
        typeof options.dateLimit === 'number' &&
        Number.isFinite(options.dateLimit) &&
        options.dateLimit > 0
      ) {
        cutoff = new Date();
        cutoff.setMonth(cutoff.getMonth() - options.dateLimit);
      } else {
        cutoff = new Date(options.dateLimit);
      }

      if (!Number.isNaN(cutoff.getTime())) {
        conditions.push('createdAt >= ?');
        params.push(cutoff.toISOString());
        conditions.push('createdAt <= ?');
        params.push(now());
      }
    }

    let query = 'SELECT id, body FROM docs';

    if (conditions.length) {
      query += ` WHERE ${conditions.join(' AND ')}`;
    }

    query += ' ORDER BY id ASC';

    if (Number.isInteger(options.limit) && options.limit >= 0) {
      query += ' LIMIT ?';
      params.push(options.limit);
    }

    const [rows] = await pool.execute(query, params);

    return {
      rows: rows.map((row) => {
        const doc = parseBody(row.body);
        const item = {
          id: row.id,
          key: row.id,
          value: { rev: doc?._rev || '1-restore' }
        };

        if (includeDocs) {
          item.doc = doc;
        }

        return item;
      })
    };
  };

  const get = async (id) => {
    const [rows] = await pool.execute(
      'SELECT body FROM docs WHERE id = ?',
      [id]
    );

    if (!rows.length) {
      const error = new Error('missing');
      error.status = 404;
      throw error;
    }

    return parseBody(rows[0].body);
  };

  const putMany = async (docs) => {
    if (!Array.isArray(docs)) {
      throw new TypeError('Documents to write must be an array.');
    }

    const entries = docs.map((doc, index) => {
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
        throw new TypeError(`Document at index ${index} must be an object.`);
      }

      const id =
        doc._id ||
        `doc:${Date.now()}:${Math.floor(Math.random() * 100000)}`;
      return { doc: { ...doc, _id: id }, id, index };
    });
    const ids = new Set();
    for (const { id } of entries) {
      if (ids.has(id)) {
        throw new Error(`Duplicate document ID in batch: ${id}`);
      }
      ids.add(id);
    }

    return withTransaction(async (connection) => {
      const results = new Array(entries.length);
      const lockOrder = [...entries].sort((left, right) =>
        left.id < right.id ? -1 : left.id > right.id ? 1 : 0
      );

      for (const { doc, id, index } of lockOrder) {
        const [rows] = await connection.execute(
          'SELECT updatedAt FROM docs WHERE id = ? FOR UPDATE',
          [id]
        );
        const normalized = normalizeDoc(doc, rows[0]?.updatedAt);
        await saveDoc(connection, normalized);
        results[index] = {
          ok: true,
          id: normalized._id,
          rev: normalized._rev || '1-restore'
        };
      }

      return results;
    });
  };

  const put = async (doc) => (await putMany([doc]))[0];

  const remove = async (doc) => {
    await pool.execute('DELETE FROM docs WHERE id = ?', [doc._id]);

    return {
      ok: true,
      id: doc._id,
      rev: doc._rev || '1-restore'
    };
  };

  const destroy = async () => {
    await pool.query('DELETE FROM docs');
    return true;
  };

  const resetDb = async () => {
    return withTransaction(async (connection) => {
      await connection.execute('DELETE FROM docs');
      return true;
    });
  };

  const mergeBackup = async (backupPath) => {
    const fs = require('fs');

    if (!fs.existsSync(backupPath)) {
      throw new Error('Backup file not found');
    }

    const backupDb = new Database(backupPath, { readonly: true });

    try {
      const table = backupDb.prepare(`
        SELECT name
        FROM sqlite_master
        WHERE type = 'table'
          AND name = 'docs'
      `).get();

      if (!table) {
        throw new Error('Invalid POS backup');
      }

      const backupRows = backupDb.prepare(`
        SELECT id, type, body, createdAt, updatedAt
        FROM docs
      `).all();

      backupRows.sort((left, right) =>
        left.id < right.id ? -1 : left.id > right.id ? 1 : 0
      );

      return await withTransaction(async (connection) => {
        let inserted = 0;
        let updated = 0;
        let skipped = 0;

        for (const row of backupRows) {
          const [localRows] = await connection.execute(
            'SELECT updatedAt FROM docs WHERE id = ? FOR UPDATE',
            [row.id]
          );
          const existing = localRows[0];
          const backupTime = new Date(row.updatedAt || 0).getTime();
          const localTime = existing
            ? new Date(existing.updatedAt || 0).getTime()
            : 0;

          if (existing && backupTime <= localTime) {
            skipped += 1;
            continue;
          }

          const body = parseBody(row.body);

          await connection.execute(`
            INSERT INTO docs (id, type, body, createdAt, updatedAt)
            VALUES (?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE
              type = VALUES(type),
              body = VALUES(body),
              updatedAt = VALUES(updatedAt)
          `, [
            row.id,
            row.type,
            JSON.stringify(body),
            row.createdAt,
            row.updatedAt
          ]);

          if (existing) {
            updated += 1;
          } else {
            inserted += 1;
          }
        }

        return {
          inserted,
          updated,
          skipped,
          total: backupRows.length
        };
      });
    } finally {
      backupDb.close();
    }
  };

  return {
    initialize,
    allDocs,
    get,
    put,
    putMany,
    remove,
    destroy,
    resetDb,
    mergeBackup,
    close: () => pool.end(),
    pool
  };
}

module.exports = { createMysqlDbService };
