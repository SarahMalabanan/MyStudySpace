
const pool = require('../../lib/db');
const jwt = require('jsonwebtoken');

module.exports = async function (req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed.' });
  }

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

    // Get the report ID from the request.
    const { report_id } = req.body || {};
    const reportId = Number(report_id);

    if (!Number.isInteger(reportId) || reportId <= 0) {
      return res.status(400).json({ error: 'Invalid report ID.' });
    }

    // Delete the report because it has been resolved.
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
      message: 'Occupancy report resolved successfully.'
    });

  } catch (error) {
    console.error('Resolve occupancy report error:', error);

    if (
      error.name === 'JsonWebTokenError' ||
      error.name === 'TokenExpiredError'
    ) {
      return res.status(401).json({
        error: 'Invalid or expired session.'
      });
    }

    return res.status(500).json({
      error: 'Could not resolve occupancy report.'
    });
  }
};
