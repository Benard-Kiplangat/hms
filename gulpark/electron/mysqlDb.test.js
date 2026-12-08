const assert = require('node:assert/strict');
const test = require('node:test');
const { createMysqlDbService } = require('./mysqlDb');

function createPool({ deadlockOnFirstBatch = false } = {}) {
  const events = [];
  let hasDeadlocked = false;

  return {
    events,
    async getConnection() {
      return {
        beginTransaction: async () => events.push('begin'),
        execute: async (sql, params) => {
          if (sql.includes('SELECT updatedAt FROM docs')) {
            events.push(`lock:${params[0]}`);
            return [[], []];
          }
          if (sql.includes('INSERT INTO docs')) {
            events.push(`write:${params[0]}`);
            if (deadlockOnFirstBatch && params[0] === 'sale-b' && !hasDeadlocked) {
              hasDeadlocked = true;
              const error = new Error('Deadlock found when trying to get lock');
              error.code = 'ER_LOCK_DEADLOCK';
              error.errno = 1213;
              throw error;
            }
            return [{ affectedRows: 1 }, []];
          }
          throw new Error(`Unexpected SQL: ${sql}`);
        },
        commit: async () => events.push('commit'),
        rollback: async () => events.push('rollback'),
        release: () => events.push('release'),
      };
    },
  };
}

test('putMany locks documents in order and returns results in input order', async () => {
  const pool = createPool();
  const service = createMysqlDbService(pool);
  const results = await service.putMany([
    { _id: 'sale-b', type: 'sale' },
    { _id: 'sale-a', type: 'sale' },
  ]);

  assert.deepEqual(
    pool.events.filter((event) => event.startsWith('lock:')),
    ['lock:sale-a', 'lock:sale-b'],
  );
  assert.deepEqual(results.map((result) => result.id), ['sale-b', 'sale-a']);
  assert.equal(pool.events.filter((event) => event === 'commit').length, 1);
});

test('putMany retries a deadlock without committing a partial batch', async () => {
  const pool = createPool({ deadlockOnFirstBatch: true });
  const service = createMysqlDbService(pool);
  const results = await service.putMany([
    { _id: 'sale-a', type: 'sale' },
    { _id: 'sale-b', type: 'sale' },
  ]);

  assert.deepEqual(results.map((result) => result.id), ['sale-a', 'sale-b']);
  assert.equal(pool.events.filter((event) => event === 'rollback').length, 1);
  assert.equal(pool.events.filter((event) => event === 'commit').length, 1);
});
