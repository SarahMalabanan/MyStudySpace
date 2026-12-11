
/**
 * MyStudySpace - Occupancy Report API
 *
 * Endpoint: POST /api/reservations/report-occupancy
 *
 * Allows an authenticated student to report an
 * occupancy issue for a reservation they checked into.
 */

const jwt = require('jsonwebtoken');
const pool = require('../../lib/db');

function getUserId(req) {
  try {
    const cookie = (req.headers.cookie || '')
      .split(';')
      .map(item => item.trim())
      .find(item => item.startsWith('mystudyspace_session='));

    if (!cookie || !process.env.SESSION_SECRET) {
      return null;
    }

    const token = decodeURIComponent(
      cookie.slice('mystudyspace_session='.length)
    );

    const session = jwt.verify(
      token,
      process.env.SESSION_SECRET,
      { algorithms: ['HS256'] }
    );

    const userId = Number(session.userId);

    return Number.isSafeInteger(userId) && userId > 0
      ? userId
      : null;

  } catch {
    return null;
  }
}

module.exports = async function handler(req, res) {

  // Only allow POST requests.
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');

    return res.status(405).json({
      success: false,
      message: 'Method not allowed.'
    });
  }

  // Verify student authentication.
  const userId = getUserId(req);

  if (!userId) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required.'
    });
  }

  // Validate reservation ID.
  const reservationId = req.body?.reservation_id;

  if (
    !Number.isSafeInteger(reservationId) ||
    reservationId <= 0
  ) {
    return res.status(400).json({
      success: false,
      message: 'A valid reservation ID is required.'
    });
  }

  try {

    // Verify ownership and successful check-in.
    const [rows] = await pool.query(
      `SELECT r.reservation_id
       FROM reservations r
       INNER JOIN check_ins ci
         ON r.reservation_id = ci.reservation_id
       WHERE r.reservation_id = ?
         AND r.user_id = ?
       LIMIT 1`,
      [reservationId, userId]
    );

    if (!rows.length) {
      return res.status(403).json({
        success: false,
        message: 'You must check in to this reservation before reporting occupancy.'
      });
    }

    // Create the occupancy report.
    const [result] = await pool.query(
      `INSERT INTO occupancy_reports (reservation_id)
       VALUES (?)`,
      [reservationId]
    );

    return res.status(201).json({
      success: true,
      message: 'Your occupancy report was submitted successfully.',
      report_id: result.insertId,
      reservation_id: reservationId
    });

  } catch (error) {

    // Prevent duplicate reports.
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({
        success: false,
        message: 'An occupancy report has already been submitted for this reservation.'
      });
    }

    console.error(
      'Occupancy report error:',
      error.code || error.message
    );

    return res.status(500).json({
      success: false,
      message: 'Unable to submit your occupancy report.'
    });
  }
};
