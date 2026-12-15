/**
 * MyStudySpace - Create Guest Reservation
 * Endpoint: POST /api/reservations/create
 */

require("dotenv").config({ path: ".env.local" });

const pool = require("../../lib/db");
const { NO_SHOW_MINUTES } = require("../../lib/noShow");

// Notifications are OPTIONAL. If a package (resend, luxon, twilio) isn't
// installed or an API key is missing, the require below fails. Catching it
// here means availability checks and bookings keep working instead of the
// whole endpoint crashing with "A server error has occurred".
let emailHelpers = null;
let smsHelpers = null;

try {
  // Email (Resend): confirmation now, reminder 30 minutes before start.
  emailHelpers = require("../../lib/email");
} catch (error) {
  console.error("Email notifications disabled:", error.message);
}

try {
  // Text messages (Twilio): confirmation now, reminder 30 minutes before start.
  smsHelpers = require("../../lib/sms");
} catch (error) {
  console.error("Text notifications disabled:", error.message);
}

// Without the SMS helper the phone number is accepted as typed.
const normalizePhone = smsHelpers ? smsHelpers.normalizePhone : (phone) => phone;

// Per-library, per-day operating hours (enforced here as well as in the browser).
const { getHoursForDate, isClosedAllDay, formatHour } = require("../../lib/libraryHours");

function sendResponse(res, status, data) {
  return res.status(status).json(data);
}

// Floor names shown in emails (same as the booking pages).
function floorName(floor) {
  const names = { 2: "Second Floor", 3: "Third Floor" };
  return names[floor] || `Floor ${floor}`;
}

// Booking times are sent as MINUTES since midnight (11:30 AM = 690), so
// reservations can start on the half hour. Keep these in sync with reserve.js.
const SLOT_MINUTES = 30;   // start/end times must fall on 30-minute marks
// Only 1-hour or 2-hour reservations are allowed (no 1.5 hours).
const ALLOWED_DURATIONS = [60, 120];

// ('2026-11-20', 690) -> '2026-11-20 11:30:00'
function toSqlDateTime(date, totalMinutes) {
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, "0");
  const mm = String(totalMinutes % 60).padStart(2, "0");
  return `${date} ${hh}:${mm}:00`;
}

// Get the current date, hour and minute in the library's local timezone.
function getLocalDateTime() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(new Date());

  const values = Object.fromEntries(
    parts.map(({ type, value }) => [type, value])
  );

  return {
    date: `${values.year}-${values.month}-${values.day}`,
    hour: Number(values.hour),
    minute: Number(values.minute)
  };
}


module.exports = async function handler(req, res) {

  // GET: Check which rooms are already reserved.
  if (req.method === "GET") {
    try {
      const { date, start, end } = req.query;

      // start/end are minutes since midnight.
      const startMinutes = Number(start);
      const endMinutes = Number(end);

      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(date || '') ||
        !Number.isInteger(startMinutes) ||
        !Number.isInteger(endMinutes) ||
        startMinutes < 0 ||
        endMinutes > 1440 ||
        endMinutes <= startMinutes
      ) {
        return sendResponse(res, 400, {
          success: false,
          message: "Invalid date or time."
        });
      }

      const startTime = toSqlDateTime(date, startMinutes);
      const endTime = toSqlDateTime(date, endMinutes);

      // Release reservations that missed the 10-minute check-in window.
      await pool.query(
        `UPDATE reservations r
        SET r.status = 'no_show'
        WHERE r.status = 'confirmed'
          AND r.start_time < DATE_SUB(NOW(), INTERVAL ? MINUTE)
          AND NOT EXISTS (
            SELECT 1
            FROM check_ins ci
            WHERE ci.reservation_id = r.reservation_id
          )`,
        [NO_SHOW_MINUTES]
      );

      const [rows] = await pool.query(
        `SELECT DISTINCT room_id
         FROM reservations
         WHERE status = 'confirmed'
           AND start_time < ?
           AND end_time > ?`,
        [endTime, startTime]
      );

      return sendResponse(res, 200, {
        success: true,
        room_ids: rows.map(row => Number(row.room_id))
      });

    } catch (error) {
      console.error("Availability lookup failed:", error);

      return sendResponse(res, 500, {
        success: false,
        message: "Unable to check room availability."
      });
    }
  }

  // POST: Create a reservation (existing functionality).
  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return sendResponse(res, 405, {
      success: false,
      message: "Method not allowed."
    });
  }

  const {
    date,
    start,
    end,
    guest_name,
    guest_email,
    guest_phone
  } = req.body || {};

  const roomId = Number(req.body?.room_id);

  const guestName = String(guest_name || '').trim();
  const guestEmail = String(guest_email || '').trim();
  const guestPhone = String(guest_phone || '').trim();

  // Validate guest information.
  if (!guestName || guestName.length > 100) {
    return sendResponse(res, 400, {
      success: false,
      message: "Please provide your name."
    });
  }

  if (!guestEmail && !guestPhone) {
    return sendResponse(res, 400, {
      success: false,
      message: "Please provide an email address or phone number."
    });
  }

  if (guestEmail && (
    guestEmail.length > 255 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail)
  )) {
    return sendResponse(res, 400, {
      success: false,
      message: "Please provide a valid email address."
    });
  }

  if (guestPhone && !/^\+?[0-9\s().-]{7,30}$/.test(guestPhone)) {
    return sendResponse(res, 400, {
      success: false,
      message: "Please provide a valid phone number."
    });
  }

  // Texts need the number in international format (+12015550123), so make
  // sure what the guest typed can be converted before accepting it.
  if (guestPhone && !normalizePhone(guestPhone)) {
    return sendResponse(res, 400, {
      success: false,
      message: "Please enter a valid phone number with area code (outside the US, start with + and the country code)."
    });
  }

  // Validate room ID.
  if (!Number.isSafeInteger(roomId) || roomId <= 0) {
    return sendResponse(res, 400, {
      success: false,
      message: "A valid room ID is required."
    });
  }

  // Validate date format and actual calendar date.
  if (
    typeof date !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date)
  ) {
    return sendResponse(res, 400, {
      success: false,
      message: "A valid reservation date is required."
    });
  }

  const [year, month, day] = date.split("-").map(Number);
  const checkDate = new Date(Date.UTC(year, month - 1, day));

  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    return sendResponse(res, 400, {
      success: false,
      message: "Invalid reservation date."
    });
  }

  // Validate reservation times (general rules). start/end are minutes
  // since midnight. The library-specific opening/closing hours are checked
  // below, once we know which library the room belongs to.
  const startMinutes = Number(start);
  const endMinutes = Number(end);

  if (
    !Number.isInteger(startMinutes) ||
    !Number.isInteger(endMinutes) ||
    startMinutes < 0 ||
    endMinutes > 1440 ||
    endMinutes <= startMinutes ||
    startMinutes % SLOT_MINUTES !== 0 ||
    endMinutes % SLOT_MINUTES !== 0 ||
    !ALLOWED_DURATIONS.includes(endMinutes - startMinutes)
  ) {
    return sendResponse(res, 400, {
      success: false,
      message: "Invalid reservation time. Reservations must be exactly 1 or 2 hours and start on the hour or half hour."
    });
  }

  // Enforce the two-week advance booking policy.
  const now = getLocalDateTime();

  const todayDate = new Date(`${now.date}T00:00:00Z`);
  const reservationDate = new Date(`${date}T00:00:00Z`);
  const daysAhead = Math.round(
    (reservationDate - todayDate) / 86400000
  );

  if (daysAhead < 0 || daysAhead > 14) {
    return sendResponse(res, 400, {
      success: false,
      message: "Reservations must be made within the next two weeks."
    });
  }

  // Do not allow reservations that have already started. The first bookable
  // start today is the next time slot after now (at 11:01 AM -> 11:30 AM).
  const nowMinutes = now.hour * 60 + now.minute;
  const firstBookableStart = (Math.floor(nowMinutes / SLOT_MINUTES) + 1) * SLOT_MINUTES;

  if (date === now.date && startMinutes < firstBookableStart) {
    return sendResponse(res, 400, {
      success: false,
      message: "You cannot reserve a time that has already started."
    });
  }

  const startTime = toSqlDateTime(date, startMinutes);
  const endTime = toSqlDateTime(date, endMinutes);

  let connection;
  let room;
  let result;
  let confirmationCode;

  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    // Lock the room so simultaneous bookings cannot overlap.
    // SELECT * so we also have the room's name, library and floor for the
    // operating-hours check and the emails.
    const [roomRows] = await connection.query(
      `SELECT *
       FROM rooms
       WHERE room_id = ?
       FOR UPDATE`,
      [roomId]
    );

    if (!roomRows.length) {
      await connection.rollback();
      return sendResponse(res, 404, {
        success: false,
        message: "Room not found."
      });
    }

    room = roomRows[0];

    // Enforce this library's operating hours for the selected day.
    const hours = getHoursForDate(date, room.library);

    if (isClosedAllDay(hours)) {
      await connection.rollback();
      return sendResponse(res, 400, {
        success: false,
        message: "The library is closed on that day."
      });
    }

    if (startMinutes < hours.open * 60 || endMinutes > hours.close * 60) {
      await connection.rollback();
      return sendResponse(res, 400, {
        success: false,
        message: `Reservations must be within the library's hours on that day (${formatHour(hours.open)} – ${formatHour(hours.close)}).`
      });
    }

    // Check for overlapping confirmed reservations.
    const [existing] = await connection.query(
      `SELECT reservation_id
       FROM reservations
       WHERE room_id = ?
         AND status = 'confirmed'
         AND start_time < ?
         AND end_time > ?
       LIMIT 1`,
      [roomId, endTime, startTime]
    );

    if (existing.length) {
      await connection.rollback();
      return sendResponse(res, 409, {
        success: false,
        message: "That room is already reserved for the selected time."
      });
    }

    // Save the guest reservation. No account is required.
    confirmationCode = require("crypto")
      .randomBytes(6)
      .toString("hex")
      .toUpperCase();

    [result] = await connection.query(
      `INSERT INTO reservations
         (user_id, guest_name, guest_email, guest_phone,
          room_id, start_time, end_time, status, confirmation_code)
       VALUES
         (NULL, ?, ?, ?, ?, ?, ?, 'confirmed', ?)`,
      [
        guestName,
        guestEmail || null,
        guestPhone || null,
        roomId,
        startTime,
        endTime,
        confirmationCode
      ]
    );

    await connection.commit();

    // The reservation is saved: free the database connection before the
    // (slower) email requests so it isn't held while we wait on Resend.
    connection.release();
    connection = null;

    // Notifications: never let an email/text problem make the booking fail.
    // Each step has its own try/catch so one failure doesn't block the others.
    const reservation = {
      reservation_id: result.insertId,
      guest_name: guestName,
      guest_email: guestEmail,
      guest_phone: guestPhone,
      start_time: startTime,
      end_time: endTime,
      confirmation_code: confirmationCode
    };

    const details = {
      roomName: room.name || room.room_code || `Room ${roomId}`,
      location: `${room.library}, ${floorName(room.floor)}`
    };

    if (guestEmail && emailHelpers) {
      const { sendConfirmationEmail, scheduleReminderEmail } = emailHelpers;

      // 1) Email confirmation, sent right away.
      try {
        await sendConfirmationEmail(reservation, details);
        console.log("Confirmation email sent for reservation", result.insertId);
      } catch (emailError) {
        console.error("Confirmation email failed:", emailError);
      }

      // 2) Email reminder, scheduled with Resend for 30 minutes before the start.
      try {
        const reminderId = await scheduleReminderEmail(reservation, details);

        if (reminderId) {
          // Saved so the reminder can be cancelled if the reservation is.
          // Requires: ALTER TABLE reservations ADD COLUMN reminder_email_id VARCHAR(64) NULL;
          await pool.query(
            `UPDATE reservations
             SET reminder_email_id = ?
             WHERE reservation_id = ?`,
            [reminderId, result.insertId]
          );
        }
      } catch (reminderError) {
        console.error("Email reminder scheduling failed:", reminderError);
      }
    }

    if (guestPhone && smsHelpers) {
      const { sendConfirmationSms, scheduleReminderSms } = smsHelpers;

      // 3) Text confirmation, sent right away.
      try {
        await sendConfirmationSms(reservation, details);
        console.log("Confirmation text sent for reservation", result.insertId);
      } catch (smsError) {
        console.error("Confirmation text failed:", smsError);
      }

      // 4) Text reminder, scheduled with Twilio for 30 minutes before the start.
      try {
        const smsSid = await scheduleReminderSms(reservation, details);

        if (smsSid) {
          // Requires: ALTER TABLE reservations ADD COLUMN reminder_sms_sid VARCHAR(64) NULL;
          await pool.query(
            `UPDATE reservations
             SET reminder_sms_sid = ?
             WHERE reservation_id = ?`,
            [smsSid, result.insertId]
          );
        }
      } catch (smsReminderError) {
        console.error("Text reminder scheduling failed:", smsReminderError);
      }
    }

    return sendResponse(res, 201, {
      success: true,
      message: "Reservation successfully created.",
      reservation_id: result.insertId,
      confirmation_code: confirmationCode,
      guest_name: guestName,
      guest_email: guestEmail || null,
      guest_phone: guestPhone || null,
      room_id: roomId,
      start_time: startTime,
      end_time: endTime,
      status: "confirmed"
    });

  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("Reservation rollback failed.");
      }
    }

    console.error("Guest reservation failed:", error.code);

    return sendResponse(res, 500, {
      success: false,
      message: "Unable to create reservation."
    });

  } finally {
    if (connection) connection.release();
  }
};