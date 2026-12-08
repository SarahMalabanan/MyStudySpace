/**
 * MyStudySpace - Sprint 3
 * Developer: Delali Doe
 *
 * Story 5: Staff Monitor Check-Ins
 * Story 6: Staff Monitor No-Show
 */

const jwt = require('jsonwebtoken');
const pool = require('../../lib/db');
const { NO_SHOW_MINUTES } = require('../../lib/noShow');

// Verify staff authorization.
async function requireStaff(req, res) {
  const cookie = (req.headers.cookie || '')
    .split(';')
    .map(item => item.trim())
    .find(item => item.startsWith('mystudyspace_session='));

  if (!cookie || !process.env.SESSION_SECRET) {
    res.status(401).json({ error: 'Please log in first.' });
    return false;
  }

  let session;

  try {
    session = jwt.verify(
      decodeURIComponent(
        cookie.slice('mystudyspace_session='.length)
      ),
      process.env.SESSION_SECRET,
      { algorithms: ['HS256'] }
    );
  } catch {
    res.status(401).json({
      error: 'Invalid or expired session.'
    });
    return false;
  }

  if (!session.userId) {
    res.status(401).json({ error: 'Invalid session.' });
    return false;
  }

  const [users] = await pool.query(
    'SELECT role FROM users WHERE user_id = ? LIMIT 1',
    [session.userId]
  );

  if (!users.length) {
    res.status(401).json({ error: 'Account not found.' });
    return false;
  }

  if (users[0].role !== 'staff') {
    res.status(403).json({ error: 'Staff access only.' });
    return false;
  }

  return true;
}

/* ==========================================
   STORY 5: STAFF MONITOR CHECK-INS
   STORY 6: IDENTIFY NO-SHOW RESERVATIONS
   ========================================== */

async function getReservations(res) {
  const [reservations] = await pool.query(`
    SELECT
      r.reservation_id,
      r.room_id,
      rm.room_code,
      rm.library,
      r.start_time,
      r.end_time,
      r.status,
      ci.checked_in_at,

      CASE
        WHEN r.status = 'cancelled' THEN 'cancelled'
        WHEN r.status = 'no_show' THEN 'no_show'
        WHEN r.status = 'completed' THEN 'completed'
        WHEN ci.check_in_id IS NOT NULL THEN 'checked_in'
        WHEN r.start_time > NOW() THEN 'upcoming'

        WHEN r.start_time < DATE_SUB(
          NOW(), INTERVAL ? MINUTE
        ) THEN 'eligible'

        ELSE 'pending'
      END AS monitor_status

    FROM reservations r

    INNER JOIN rooms rm
      ON r.room_id = rm.room_id

    LEFT JOIN check_ins ci
      ON r.reservation_id = ci.reservation_id

    ORDER BY r.start_time DESC
  `, [NO_SHOW_MINUTES]);

  return res.status(200).json({
    success: true,
    reservations
  });
}

/* ==========================================
   STORY 6: RELEASE NO-SHOW RESERVATIONS
   ========================================== */

async function releaseNoShow(req, res) {
  const { reservation_id, action } = req.body || {};
  const id = Number(reservation_id);

  if (
    action !== 'release_no_show' ||
    !['number', 'string'].includes(typeof reservation_id) ||
    !Number.isSafeInteger(id) ||
    id <= 0
  ) {
    return res.status(400).json({
      error: 'Invalid reservation request.'
    });
  }

  const connection = await pool.getConnection();
  let transactionStarted = false;

  try {
    await connection.beginTransaction();
    transactionStarted = true;

    async function reject(status, message) {
      await connection.rollback();
      transactionStarted = false;

      return res.status(status).json({
        error: message
      });
    }

    // Lock the reservation before checking eligibility.
    const [rows] = await connection.query(`
      SELECT
        reservation_id,
        status,

        start_time < DATE_SUB(
          NOW(), INTERVAL ? MINUTE
        ) AS expired

      FROM reservations
      WHERE reservation_id = ?
      FOR UPDATE
    `, [NO_SHOW_MINUTES, id]);

    const reservation = rows[0];

    if (!reservation) {
      return await reject(
        404,
        'Reservation not found.'
      );
    }

    // Prevent duplicate releases and inactive reservations.
    if (reservation.status !== 'confirmed') {
      return await reject(
        409,
        'Reservation is no longer active.'
      );
    }

    // Prevent release before the check-in deadline.
    if (!Number(reservation.expired)) {
      return await reject(
        409,
        'The check-in window is still open.'
      );
    }

    // Protect reservations with completed check-ins.
    const [checkIns] = await connection.query(`
      SELECT check_in_id
      FROM check_ins
      WHERE reservation_id = ?
      LIMIT 1
    `, [id]);

    if (checkIns.length > 0) {
      return await reject(
        409,
        'The student has already checked in.'
      );
    }

    // Release only the selected reservation.
    // Do not disable or modify the study room itself.
    const [result] = await connection.query(`
      UPDATE reservations
      SET status = 'no_show'
      WHERE reservation_id = ?
        AND status = 'confirmed'
    `, [id]);

    if (result.affectedRows !== 1) {
      return await reject(
        409,
        'Reservation could not be released.'
      );
    }

    await connection.commit();
    transactionStarted = false;

    return res.status(200).json({
      success: true,
      reservation_id: id,
      status: 'no_show',
      message: 'No-show reservation released successfully.'
    });

  } catch (error) {
    if (transactionStarted) {
      await connection.rollback();
    }

    throw error;

  } finally {
    connection.release();
  }
}

/* ---------- API Handler ---------- */

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (!['GET', 'PATCH'].includes(req.method)) {
    res.setHeader('Allow', 'GET, PATCH');

    return res.status(405).json({
      error: 'Method not allowed.'
    });
  }

  try {
    if (!(await requireStaff(req, res))) return;

    if (req.method === 'GET') {
      return await getReservations(res);
    }

    return await releaseNoShow(req, res);

  } catch (error) {
    console.error(
      'Staff reservation monitoring:',
      error.message
    );

    return res.status(500).json({
      error: 'Could not process reservation request.'
    });
  }
};