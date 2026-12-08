/**
 * MyStudySpace - Sprint 3 Automated Tests
 * Developer: Delali Doe
 * Story 5: Staff Monitor Check-Ins
 * Story 6: Staff Monitor No-Show
 */

const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');
const jwt = require('jsonwebtoken');

process.env.SESSION_SECRET = 'staff-monitoring-test-secret';

let role;
let reservation;
let checkIns;
let reservations;
let updated;
let committed;
let rolledBack;
let released;
let databaseError;

beforeEach(() => {
  role = 'staff';

  reservation = {
    reservation_id: 123,
    status: 'confirmed',
    expired: 1
  };

  checkIns = [];
  reservations = [];
  updated = false;
  committed = false;
  rolledBack = false;
  released = false;
  databaseError = false;
});

// Simulated database transaction.
const connection = {
  async beginTransaction() {},

  async commit() {
    committed = true;
  },

  async rollback() {
    rolledBack = true;
  },

  release() {
    released = true;
  },

  async query(sql, params) {
    if (databaseError) {
      throw new Error('Simulated database failure');
    }

    if (sql.includes('FROM reservations')) {
      return [reservation ? [reservation] : []];
    }

    if (sql.includes('FROM check_ins')) {
      return [checkIns];
    }

    if (sql.includes('UPDATE reservations')) {
      assert.equal(params[0], reservation.reservation_id);

      updated = true;
      reservation.status = 'no_show';

      return [{ affectedRows: 1 }];
    }

    throw new Error('Unexpected SQL query');
  }
};

// Simulated database pool.
const pool = {
  async query(sql) {
    if (sql.includes('FROM users')) {
      return [role ? [{ role }] : []];
    }

    if (databaseError) {
      throw new Error('Simulated database failure');
    }

    if (sql.includes('FROM reservations')) {
      return [reservations];
    }

    throw new Error('Unexpected SQL query');
  },

  async getConnection() {
    return connection;
  }
};

const dbPath = require.resolve('../lib/db');

require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: pool
};

const handler = require('../api/admin/reservations');

// Create authenticated test requests.
function request(method, body = {}, authenticated = true) {
  const headers = {};

  if (authenticated) {
    const token = jwt.sign(
      { userId: 10 },
      process.env.SESSION_SECRET,
      {
        algorithm: 'HS256',
        expiresIn: '1h'
      }
    );

    headers.cookie = `mystudyspace_session=${token}`;
  }

  return { method, body, headers };
}

function response() {
  return {
    statusCode: 200,
    headers: {},

    setHeader(name, value) {
      this.headers[name] = value;
      return this;
    },

    status(code) {
      this.statusCode = code;
      return this;
    },

    json(data) {
      this.body = data;
      return this;
    }
  };
}

async function run(req) {
  const res = response();
  await handler(req, res);
  return res;
}

function releaseRequest(id = 123) {
  return request('PATCH', {
    reservation_id: id,
    action: 'release_no_show'
  });
}

/* ==========================================
   STORY 5 - STAFF MONITOR CHECK-INS
   ========================================== */

// Test 1
test('Story 5: Reject unsupported HTTP methods', async () => {
  const res = await run(request('DELETE'));

  assert.equal(res.statusCode, 405);
});

// Test 2
test('Story 5: Require authentication', async () => {
  const res = await run(request('GET', {}, false));

  assert.equal(res.statusCode, 401);
});

// Test 3
test('Story 5: Prevent student access', async () => {
  role = 'student';

  const res = await run(request('GET'));

  assert.equal(res.statusCode, 403);
});

// Test 4
test('Story 5: Display checked-in reservations', async () => {
  reservations = [{
    reservation_id: 123,
    room_code: 'L311',
    monitor_status: 'checked_in',
    checked_in_at: '2026-12-07 15:05:00'
  }];

  const res = await run(request('GET'));

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.reservations.length, 1);

  assert.equal(
    res.body.reservations[0].monitor_status,
    'checked_in'
  );

  assert.equal(
    res.body.reservations[0].checked_in_at,
    '2026-12-07 15:05:00'
  );
});

// Test 5
test('Story 5: Display pending check-ins', async () => {
  reservations = [{
    reservation_id: 124,
    monitor_status: 'pending',
    checked_in_at: null
  }];

  const res = await run(request('GET'));

  assert.equal(res.statusCode, 200);

  assert.equal(
    res.body.reservations[0].monitor_status,
    'pending'
  );
});

// Test 6
test('Story 5: Handle empty reservations', async () => {
  const res = await run(request('GET'));

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.reservations, []);
});

// Test 7
test('Story 5: Handle database errors', async () => {
  databaseError = true;

  const res = await run(request('GET'));

  assert.equal(res.statusCode, 500);
});

/* ==========================================
   STORY 6 - STAFF MONITOR NO-SHOW
   ========================================== */

// Test 8
test('Story 6: Display eligible no-shows', async () => {
  reservations = [{
    reservation_id: 123,
    monitor_status: 'eligible',
    checked_in_at: null
  }];

  const res = await run(request('GET'));

  assert.equal(res.statusCode, 200);

  assert.equal(
    res.body.reservations[0].monitor_status,
    'eligible'
  );
});

// Test 9
test('Story 6: Reject invalid reservation IDs', async () => {
  const res = await run(releaseRequest(-1));

  assert.equal(res.statusCode, 400);
  assert.equal(updated, false);
});

// Test 10
test('Story 6: Reject nonexistent reservations', async () => {
  reservation = null;

  const res = await run(releaseRequest());

  assert.equal(res.statusCode, 404);
  assert.equal(updated, false);
  assert.equal(rolledBack, true);
});

// Test 11
test('Story 6: Prevent early room release', async () => {
  reservation.expired = 0;

  const res = await run(releaseRequest());

  assert.equal(res.statusCode, 409);
  assert.equal(updated, false);
  assert.equal(rolledBack, true);
});

// Test 12
test('Story 6: Protect checked-in reservations', async () => {
  checkIns = [{ check_in_id: 1 }];

  const res = await run(releaseRequest());

  assert.equal(res.statusCode, 409);
  assert.equal(updated, false);
  assert.equal(rolledBack, true);
});

// Test 13
test('Story 6: Prevent unauthorized room release', async () => {
  role = 'student';

  const res = await run(releaseRequest());

  assert.equal(res.statusCode, 403);
  assert.equal(updated, false);
});

// Test 14
test('Story 6: Release an eligible no-show', async () => {
  const res = await run(releaseRequest());

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.status, 'no_show');
  assert.equal(reservation.status, 'no_show');
  assert.equal(updated, true);
  assert.equal(committed, true);
  assert.equal(released, true);
});

// Test 15
test('Story 6: Prevent duplicate room release', async () => {
  const first = await run(releaseRequest());

  assert.equal(first.statusCode, 200);

  updated = false;

  const second = await run(releaseRequest());

  assert.equal(second.statusCode, 409);
  assert.equal(updated, false);
});

// Test 16
test('Story 6: Protect cancelled reservations', async () => {
  reservation.status = 'cancelled';

  const res = await run(releaseRequest());

  assert.equal(res.statusCode, 409);
  assert.equal(updated, false);
});

// Test 17
test('Story 6: Protect completed reservations', async () => {
  reservation.status = 'completed';

  const res = await run(releaseRequest());

  assert.equal(res.statusCode, 409);
  assert.equal(updated, false);
});

// Test 18
test('Story 6: Roll back database failures', async () => {
  databaseError = true;

  const res = await run(releaseRequest());

  assert.equal(res.statusCode, 500);
  assert.equal(updated, false);
  assert.equal(rolledBack, true);
  assert.equal(released, true);
});