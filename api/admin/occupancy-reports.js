
const pool = require('../../lib/db');
const jwt = require('jsonwebtoken');

module.exports = async function (req, res) {
  try {
    // Verify the staff session.
    const token = req.cookies?.mystudyspace_session;

    if (!token) {
      return res.status(401).json({ error: 'Please log in.' });
    }

    const decoded = jwt.verify(token, process.env.SESSION_SECRET);

    if (decoded.role !== 'staff') {
      return res.status(403).json({ error: 'Staff access only.' });
    }

    // GET: Retrieve pending occupancy reports.
    if (req.method === 'GET') {
      const [reports] = await pool.query(`
        SELECT
          o.report_id,
          o.reservation_id,
          o.reported_at,
          rm.room_code,
          rm.name AS room_name,
          rm.library,
          rm.floor
        FROM occupancy_reports o
        INNER JOIN reservations r
          ON o.reservation_id = r.reservation_id
        INNER JOIN rooms rm
          ON r.room_id = rm.room_id
        ORDER BY o.reported_at ASC
      `);

      return res.status(200).json(reports);
    }

    // POST: Mark an occupancy report as resolved.
    if (req.method === 'POST') {
      const reportId = Number(req.body?.report_id);

      if (!Number.isInteger(reportId) || reportId <= 0) {
        return res.status(400).json({
          error: 'Invalid occupancy report ID.'
        });
      }

      const [result] = await pool.query(
        'DELETE FROM occupancy_reports WHERE report_id = ?',
        [reportId]
      );

      if (result.affectedRows === 0) {
        return res.status(404).json({
          error: 'Occupancy report not found.'
        });
      }

      return res.status(200).json({
        success: true,
        message: 'Occupancy report resolved.'
      });
    }

    return res.status(405).json({ error: 'Method not allowed.' });

  } catch (error) {
    console.error('Occupancy reports error:', error);

    if (
      error.name === 'JsonWebTokenError' ||
      error.name === 'TokenExpiredError'
    ) {
      return res.status(401).json({
        error: 'Invalid or expired session.'
      });
    }

    return res.status(500).json({
      error: 'Could not process occupancy report request.'
    });
  }
};
