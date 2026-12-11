// Operating hours for each library building, keyed by the library name
// (lowercase, no spaces). Day keys follow JavaScript's getDay():
// 0 = Sunday ... 6 = Saturday. Hours use 24-hour time.
// { open: 0, close: 0 } means the library is closed all day.
const libraryHours = {
  union: {
    0: { open: 12, close: 23 }, // Sunday
    1: { open: 8, close: 23 },  // Monday
    2: { open: 8, close: 23 },
    3: { open: 8, close: 23 },
    4: { open: 8, close: 23 },
    5: { open: 8, close: 20 },
    6: { open: 8, close: 16 },
  },

  jerseycity: {
    0: { open: 0, close: 0 },   // Sunday (closed)
    1: { open: 8, close: 20 },  // Monday
    2: { open: 8, close: 20 },
    3: { open: 8, close: 20 },
    4: { open: 8, close: 20 },
    5: { open: 8, close: 18 },
    6: { open: 8, close: 16 },
  },
};

// Hours used ONLY when a room's library name matches no entry above.
const DEFAULT_HOURS = { open: 8, close: 21 };

// Maps the library names stored in the database to the keys above.
// Keys are lowercase letters only (spaces and punctuation removed); a library
// name that CONTAINS the key matches, e.g. "Frank J. Guarini Library".
const LIBRARY_ALIASES = {
  nancythompson: 'union',     // Nancy Thompson Learning Commons
  guarini: 'jerseycity',      // Frank J. Guarini Library
};

// ALL booking times on this page are in MINUTES since midnight
// (11:30 AM = 690), so reservations can start on the half hour.
// Change SLOT_MINUTES to 15 for quarter-hour start times.
const SLOT_MINUTES = 30;     // start/end times are offered every 30 minutes
// Only 1-hour or 2-hour reservations are allowed (no 1.5 hours).
const ALLOWED_DURATIONS = [60, 120];
const MIN_DURATION = Math.min(...ALLOWED_DURATIONS); // shortest: 1 hour
const MAX_DURATION = Math.max(...ALLOWED_DURATIONS); // longest: 2 hours

const $ = (id) => document.getElementById(id);

// 690 -> "11:30 AM"
function fmtTime(totalMinutes) {
  const hour = Math.floor(totalMinutes / 60);
  const minute = totalMinutes % 60;
  const suffix = hour >= 12 && hour < 24 ? 'PM' : 'AM';
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${hour12}:${String(minute).padStart(2, '0')} ${suffix}`;
}

// "<option>" list from `from` to `to` (inclusive) in SLOT_MINUTES steps.
function timeOptions(from, to) {
  let html = '';
  for (let t = from; t <= to; t += SLOT_MINUTES) {
    html += `<option value="${t}">${fmtTime(t)}</option>`;
  }
  return html;
}

// "2026-11-20 14:30:00" -> 870 (minutes since midnight)
function minutesFromSql(sqlDateTime) {
  const [hh, mm] = sqlDateTime.split(' ')[1].split(':').map(Number);
  return hh * 60 + mm;
}

// The room selected from the homepage.
let room = null;

// Ignores outdated availability responses if the selection changes while a
// request is still running. (Declared ONCE, at the top of the file.)
let availabilityCheckId = 0;

// Prevent duplicate submissions.
let submitting = false;
let reservationConfirmed = false;

// Logged-in account information. If currentUser is null, the visitor is a guest.
let currentUser = null;

// Display reservation messages.
function showMessage(message, isError = false) {
  $('msg').textContent = message;
  $('msg').className = isError ? 'msg error' : 'msg ok';
}

// Validate that the date exists on the calendar ('2026-02-31' is rejected).
function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) {
    return false;
  }

  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);

  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
  );
}

// Check whether the visitor is logged in (guests get a 401 response).
async function loadCurrentUser() {
  try {
    const response = await fetch('/api/accounts/recognizeduser', {
      method: 'GET',
      credentials: 'same-origin'
    });

    // A 401 response means the visitor is a guest.
    if (!response.ok) {
      currentUser = null;
      return;
    }

    currentUser = await response.json();

    // Show the logged-in user's information instead of the guest fields.
    $('guest-fields').hidden = true;
    $('account-info').hidden = false;

    $('account-name').textContent =
      `${currentUser.first_name} ${currentUser.last_name}`;

    $('account-email').textContent = currentUser.email;

  } catch (error) {
    console.error('Could not check login status:', error);

    // If the account check fails, do not assume the visitor is
    // authenticated. Keep the guest workflow available.
    currentUser = null;
  }
}

// Display the room selected from the homepage.
function displayRoom() {
  $('room-info').innerHTML = `
    <h2>${room.name || room.room_code}</h2>
    ${roomPhotoHtml(room)}
    <div>Seats: ${room.seats}</div>

    <ul class="features">
      ${room.whiteboard ? '<li>Whiteboard</li>' : ''}
      ${room.tv ? '<li>TV</li>' : ''}
      ${room.window ? '<li>Window</li>' : ''}
      ${room.outlet ? '<li>Outlet</li>' : ''}
    </ul>

    <div>${room.library}, ${floorName(room.floor)}</div>
  `;
}

/**
 * Parse a 'YYYY-MM-DD' string as a LOCAL date.
 * NOTE: new Date('2026-11-18') is parsed as UTC midnight, which in US time
 * zones is the previous evening, so getDay() returned the wrong weekday and
 * the wrong operating hours were used. Building the date from its parts
 * avoids that.
 */
function parseLocalDate(dateStr) {
  const [year, month, day] = String(dateStr).split('-').map(Number);
  return new Date(year, month - 1, day);
}

/**
 * Return the operating hours { open, close } of a library for a given date.
 * Returns null if the date is missing/invalid.
 */
function getLibraryHours(date, library) {
  if (!date) return null;

  const parsed = parseLocalDate(date);
  if (Number.isNaN(parsed.getTime())) return null;

  const day = parsed.getDay();

  const libraryKey = resolveLibraryKey(library);

  if (!libraryKey) {
    // The library name from the database matches none of the configured
    // buildings. So use default hours so the user can still book, and log the
    // exact name so it can be added to libraryHours (or LIBRARY_ALIASES).
    console.warn(
      `No operating hours configured for library: "${library}". ` +
      `Known libraries: ${Object.keys(libraryHours).join(', ')}. Using default hours.`
    );
    return DEFAULT_HOURS;
  }

  return libraryHours[libraryKey][day];
}

/**
 * Map the library name stored in the database to a key of libraryHours.
 * Handles "Union", "Jersey City", "jersey city library", "Union Library", etc.
 * Returns null if no configured library matches.
 */
function resolveLibraryKey(library) {
  // Lowercase and strip spaces/punctuation: "Jersey City Library" -> "jerseycitylibrary"
  const normalized = String(library)
    .toLowerCase()
    .replace(/[^a-z]/g, '');

  if (libraryHours[normalized]) return normalized;

  // A name that contains an alias matches that library.
  const alias = Object.keys(LIBRARY_ALIASES).find((a) => normalized.includes(a));
  if (alias) return LIBRARY_ALIASES[alias];

  // Then "name contains key" (e.g. "unionlibrary" contains "union").
  return (
    Object.keys(libraryHours).find((key) => normalized.includes(key)) || null
  );
}

/** True if the library does not open at all on this day. Library is closed on this day. */
function isClosedAllDay(hours) {
  return !hours || (hours.open === 0 && hours.close === 0);
}

/**
 * Enable or disable the start/end dropdowns.
 * They are disabled when the library is closed (or nothing is left today),
 * so the user cannot pick a time for that day at all.
 */
function setTimeControlsEnabled(enabled) {
  $('start').disabled = !enabled;
  $('end').disabled = !enabled;
}

/**
 * Optional helper text under the date field, e.g. "Open 8 AM – 11 PM".
 * Only runs if an element with id="hours-note" exists in the HTML.
 */
function showHoursNote(hours) {
  const note = $('hours-note');
  if (!note) return;

  note.textContent = !hours
    ? 'Hours unavailable'
    : !resolveLibraryKey(room.library)
    ? `Default hours (library "${room.library}" not recognized)`
    : isClosedAllDay(hours)
    ? 'Closed on this day'
    : `Open ${fmtHour(hours.open)} – ${fmtHour(hours.close)}`;
}

/**
 * First start time (in minutes) that can be booked on the given date.
 * - Future dates: the library's opening time.
 * - Today: the next time slot AFTER now, e.g. at 11:01 AM the first
 *   available start is 11:30 AM, and at 11:30 AM it is 12:00 PM.
 */
function getEarliestStart(date, hours) {
  const openMinutes = hours.open * 60;

  if (date === today()) {
    const now = new Date();
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const nextSlot = (Math.floor(nowMinutes / SLOT_MINUTES) + 1) * SLOT_MINUTES;
    return Math.max(openMinutes, nextSlot);
  }
  return openMinutes;
}

// Latest start time (in minutes): the shortest reservation must end by closing.
function getLatestStart(hours) {
  return hours.close * 60 - MIN_DURATION;
}

/**
 * Validate a selection and return an error message,
 * or an empty string if the reservation is allowed.
 * Used both for live feedback (update) and right before saving (confirm),
 * so the same rules apply in both places.
 */
function validateSelection(date, start, end) {
  if (!date || !validDate(date)) return 'Please select a valid reservation date.';

  // The date input's min/max can be bypassed by typing, so check here too.
  if (date < today()) return 'You cannot book a date that has already passed.';
  if (date > maxBookingDate()) return 'That date is too far in advance.';

  const hours = getLibraryHours(date, room.library);

  // Library name didn't match any configured building.
  if (!hours) return 'Operating hours are not available for this library.';

  if (isClosedAllDay(hours)) return 'The library is closed on this day.';

  // Today: nothing left to book after the last start time.
  if (getEarliestStart(date, hours) > getLatestStart(hours)) {
    return date === today()
      ? 'No reservation times remain today.'
      : 'The library is closed on this day.';
  }

  if (Number.isNaN(start) || Number.isNaN(end) || !$('start').value || !$('end').value) {
    return 'Please select a start and end time.';
  }

  if (end <= start) return 'End time must be after start time.';
  if (start % SLOT_MINUTES !== 0 || end % SLOT_MINUTES !== 0) {
    return `Times must be on a ${SLOT_MINUTES}-minute mark (for example 11:30 AM).`;
  }
  // The end time must be exactly 1 or 2 hours after the start time.
  if (!ALLOWED_DURATIONS.includes(end - start)) {
    return 'Reservations must be exactly 1 or 2 hours long.';
  }

  // Must be inside this day's operating hours for this library.
  if (start < hours.open * 60) return 'Library is closed at that time.';
  if (end > hours.close * 60) return 'Reservation exceeds operating hours.';

  // Time that has already passed (today only).
  if (date === today() && start < getEarliestStart(date, hours)) {
    return 'This start time has already passed.';
  }

  return '';
}

/**
 * Rebuild the start-time dropdown for the selected date.
 * Only hours inside the library's operating hours (and not in the past)
 * are offered. The selected start defaults to the earliest hour available
 * that day, unless a still-valid preferredStart is given.
 */
function updateTimeOptions(preferredStart) {
  if (!room) return;

  const date = $('date').value;
  const hours = getLibraryHours(date, room.library);

  // A start time is only kept when one is passed in (e.g. the time chosen on
  // the room-selection page when the page first loads). On every date change
  // nothing is passed, so the start time resets to THAT day's first available
  // hour for this library (its opening hour, or the next hour if it is today).
  const previousStart = Number.isFinite(preferredStart)
    ? preferredStart
    : NaN;

  // Show this day's hours next to the date (if the page has a place for it).
  showHoursNote(hours);

  // Library closed all day, or no times left today:
  // empty AND disable the dropdowns so no time can be picked.
  // (The message itself is shown by update() through validateSelection.)
  if (
    isClosedAllDay(hours) ||
    getEarliestStart(date, hours) > getLatestStart(hours)
  ) {
    $('start').innerHTML = '<option value="">Closed</option>';
    $('end').innerHTML = '<option value="">Closed</option>';
    setTimeControlsEnabled(false);
    return;
  }

  // Open day: make sure the dropdowns are usable again
  // (they may have been disabled by a previously selected closed day).
  setTimeControlsEnabled(true);

  const earliestStart = getEarliestStart(date, hours);
  const latestStart = getLatestStart(hours); // shortest booking must end by closing

  // The list is rebuilt from scratch for the selected day, so each day
  // only offers the hours that library is open (and not already passed).
  $('start').innerHTML = timeOptions(earliestStart, latestStart);

  // Use the preferred start if it is allowed that day, otherwise the earliest.
  const validPrevious =
    previousStart >= earliestStart &&
    previousStart <= latestStart &&
    previousStart % SLOT_MINUTES === 0;
  $('start').value = validPrevious ? previousStart : earliestStart;
  // Safety net: if the browser did not accept the value, pick the first option.
  if (!$('start').value) $('start').selectedIndex = 0;

  updateEndOptions();
}

/**
 * Rebuild the end-time dropdown based on the chosen start time.
 * Only 1 or 2 hours after the start are offered, never after closing.
 */
function updateEndOptions() {
  if (!room) return;

  const date = $('date').value;
  const hours = getLibraryHours(date, room.library);
  const start = Number($('start').value);

  // Nothing to build if the library is closed or no start time exists.
  if (isClosedAllDay(hours) || !$('start').value || Number.isNaN(start)) {
    $('end').innerHTML = '<option value="">Closed</option>';
    $('end').disabled = true;
    return;
  }

  $('end').disabled = false;

  // Offer only the allowed lengths (1 hour and 2 hours after the start),
  // and never an end time after closing.
  const endTimes = ALLOWED_DURATIONS
    .map((duration) => start + duration)
    .filter((endTime) => endTime <= hours.close * 60);

  $('end').innerHTML = endTimes
    .map((t) => `<option value="${t}">${fmtTime(t)}</option>`)
    .join('');

  // Default to the shortest reservation.
  $('end').value = start + MIN_DURATION;
  if (!$('end').value) $('end').selectedIndex = 0;
}

async function init() {
  $('confirm').disabled = true;

  // Close button on the confirmation modal.
  // Registered first so it works even if loading the room fails.
  const closeButton = $('close-confirmation');

  if (closeButton) {
    closeButton.addEventListener('click', () => {
      window.location.href = 'index.html';
    });
  }

  try {
    // Find out whether the visitor is logged in before showing the form.
    await loadCurrentUser();

    // Read the selected room ID from the URL.
    const params = new URLSearchParams(location.search);
    const roomId = params.get('room');

    if (!roomId) {
      $('room-info').innerHTML =
        '<p>No room was selected. Please go back and select a room.</p>';
      return;
    }

    // Get the selected room from the database API.
    room = await getRoom(roomId);

    // Check BEFORE using room.library (it would throw if room is missing).
    if (!room) {
      $('room-info').innerHTML =
        '<p>Room not found. Please go back and select another room.</p>';
      return;
    }

    displayRoom();

    // Limit the date picker to the allowed booking range.
    $('date').min = today();
    $('date').max = maxBookingDate();

    // Use the date passed from the room-selection page; if it is invalid or
    // outside the allowed range, default to today.
    const requestedDate = params.get('date') || today();

    $('date').value =
      validDate(requestedDate) &&
      requestedDate >= today() &&
      requestedDate <= maxBookingDate()
        ? requestedDate
        : today();

    // Build the time options for that date. The requested start (in minutes,
    // e.g. 690 = 11:30 AM) is used only if it is still valid (not passed,
    // inside operating hours); otherwise the earliest available time is
    // selected. Old links that pass whole hours (start=13) still work.
    let requestedStart = Number(params.get('start'));
    if (requestedStart > 0 && requestedStart <= 24) requestedStart *= 60;

    updateTimeOptions(requestedStart);

    // Every time the date changes, rebuild the start/end options so they
    // match THAT day's operating hours for this library. 'input' is also
    // listened to because some browsers fire it before 'change' on date fields.
    const onDateChange = () => {
      updateTimeOptions(); // resets start to the new day's first available time
      update();            // re-validate and show closed/unavailable messages
    };
    $('date').addEventListener('change', onDateChange);
    $('date').addEventListener('input', onDateChange);

    $('start').addEventListener('change', () => {
      updateEndOptions();
      update();
    });

    $('end').addEventListener('change', update);

    $('confirm').addEventListener('click', confirmReservation);

    $('cancel').addEventListener('click', () => {
      location.href = 'index.html';
    });

    update();

  } catch (error) {
    console.error('Could not load reservation page:', error);

    $('room-info').innerHTML =
      '<p>Could not load the selected room. Please try again.</p>';

    $('confirm').disabled = true;
  }
}


// Check the rules and real availability before enabling confirmation.
async function update() {
  if (!room) return;

  const requestId = ++availabilityCheckId;

  const start = Number($('start').value);
  const end = Number($('end').value);
  const date = $('date').value;

  // Update the summary panel. Show a dash if no valid time is selected.
  const hasTimes = $('start').value && $('end').value;
  $('s-room').textContent = room.name || room.room_code;
  $('s-date').textContent = date;
  $('s-time').textContent = hasTimes
    ? `${fmtTime(start)} – ${fmtTime(end)}`
    : '—';
  $('s-floor').textContent = `${room.library}, ${floorName(room.floor)}`;

  // Prevent changes after successful confirmation.
  if (reservationConfirmed) {
    $('confirm').disabled = true;
    return;
  }

  // Run all rule checks (valid date, past time, operating hours, duration...).
  const error = validateSelection(date, start, end);

  if (error) {
    showMessage(error, true);
    $('confirm').disabled = true;
    return;
  }

  // Do not allow submission while checking availability.
  $('confirm').disabled = true;
  $('msg').textContent = 'Checking availability...';
  $('msg').className = 'msg';

  try {
    const unavailableRooms = await getUnavailableRooms(
      date,
      start,
      end
    );

    // Ignore outdated requests when the user changes the time.
    if (requestId !== availabilityCheckId) return;

    const unavailable = unavailableRooms.some(
      (id) => String(id) === String(room.id)
    );

    if (unavailable) {
      showMessage('That time is unavailable. Please choose another time.', true);
      $('confirm').disabled = true;
      return;
    }

    if (submitting) {
      $('confirm').disabled = true;
      return;
    }

    $('msg').textContent = '';
    $('msg').className = 'msg';
    $('confirm').disabled = false;

  } catch (err) {
    if (requestId !== availabilityCheckId) return;

    console.error('Availability check failed:', err);

    showMessage('Could not check availability. Please try again.', true);
    $('confirm').disabled = true;
  }
}


// Show the reservation confirmation popup.
function showConfirmation(reservation) {
  $('c-code').textContent =
    reservation.confirmation_code || 'Not provided';

  $('c-name').textContent = currentUser
    ? `${currentUser.first_name} ${currentUser.last_name}`
    : reservation.guest_name || $('guest-name').value.trim();

  $('c-room').textContent = room.name || room.room_code;

  const startTime = String(reservation.start_time || '');
  const endTime = String(reservation.end_time || '');

  $('c-date').textContent =
    startTime.split(' ')[0] || $('date').value;

  // Read hours AND minutes ('2026-11-20 11:30:00' -> 11:30 AM). Reading only
  // the hour would show a 11:30 AM booking as 11:00 AM.
  if (startTime.includes(' ') && endTime.includes(' ')) {
    $('c-time').textContent =
      `${fmtTime(minutesFromSql(startTime))} – ${fmtTime(minutesFromSql(endTime))}`;
  } else {
    $('c-time').textContent =
      `${fmtTime(Number($('start').value))} – ${fmtTime(Number($('end').value))}`;
  }

  // Account reservations display the account email.
  // Guest reservations display the submitted contact information.
  $('c-email').textContent = currentUser
    ? currentUser.email
    : reservation.guest_email ||
      $('guest-email').value.trim() ||
      'Not provided';

  $('c-phone').textContent = currentUser
    ? 'Not provided'
    : reservation.guest_phone ||
      $('guest-phone').value.trim() ||
      'Not provided';

  $('confirmation-email-row').hidden = false;
  $('confirmation-phone-row').hidden = false;

  $('confirmation-modal').hidden = false;
}


// Save the reservation (account or guest) with duplicate-submission protection.
async function confirmReservation() {
  if (!room || submitting || reservationConfirmed) return;

  if ($('confirm').disabled) return;

  const start = Number($('start').value);
  const end = Number($('end').value);
  const date = $('date').value;

  // Re-validate right before saving. The page may have been open for a while,
  // so the selected time could have passed since it was chosen.
  const selectionError = validateSelection(date, start, end);
  if (selectionError) {
    showMessage(selectionError, true);
    $('confirm').disabled = true;
    // Refresh the dropdowns so expired times disappear.
    updateTimeOptions();
    return;
  }

  // Only collect guest information if the visitor is not logged in.
  const guestName = currentUser ? '' : $('guest-name').value.trim();
  const guestEmail = currentUser ? '' : $('guest-email').value.trim();
  const guestPhone = currentUser ? '' : $('guest-phone').value.trim();

  // Validate guest information only for guest reservations.
  if (!currentUser) {
    if (!guestName) {
      showMessage('Please enter your full name.', true);
      return;
    }

    if (!guestEmail && !guestPhone) {
      showMessage('Please enter an email address or phone number.', true);
      return;
    }
  }

  submitting = true;
  $('confirm').disabled = true;
  $('confirm').textContent = 'Confirming...';

  showMessage('Saving your reservation...');

  try {
    let reservation;

    if (currentUser) {
      // ACCOUNT RESERVATION
      // The backend gets the user ID from the verified session cookie.
      // Times are sent in MINUTES since midnight (690 = 11:30 AM), so this
      // endpoint must accept half-hour times (see create.js for the rules).
      const response = await fetch('/api/reservations', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        credentials: 'same-origin',
        body: JSON.stringify({
          roomId: room.id,
          date: date,
          startMinutes: start,
          endMinutes: end
        })
      });

      const result = await response.json();

      if (!response.ok) {
        throw new Error(
          result.message || result.error || 'Could not save your reservation.'
        );
      }

      reservation = {
        ...result,
        guest_name: `${currentUser.first_name} ${currentUser.last_name}`,
        guest_email: currentUser.email,
        guest_phone: ''
      };

    } else {
      // GUEST RESERVATION
      // Keep using the existing createReservation() function.
      reservation = await createReservation(
        room.id,
        date,
        start,
        end,
        guestName,
        guestEmail,
        guestPhone
      );
    }

    reservationConfirmed = true;

    showMessage('Reservation successfully saved!');

    $('confirm').textContent = 'Reservation Confirmed';
    $('confirm').disabled = true;

    // Prevent editing after a successful reservation.
    $('date').disabled = true;
    $('start').disabled = true;
    $('end').disabled = true;

    showConfirmation(reservation);

    console.log('Reservation created:', reservation);

  } catch (error) {
    console.error('Reservation failed:', error);

    showMessage(error.message || 'Could not confirm your reservation.', true);

    $('confirm').textContent = 'Confirm reservation';

  } finally {
    submitting = false;

    if (!reservationConfirmed) {
      update();
    }
  }
}

init();