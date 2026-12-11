const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ACCESSORIES = [['whiteboard', 'Whiteboard'], ['tv', 'TV'], ['window', 'Window'], ['outlet', 'Outlet']];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

let rooms = [];
let editing = null;
let photoDraft;

function msg(text, kind) {
  $('admin-msg').textContent = text;
  $('admin-msg').className = 'msg ' + (kind || '');
}

function editMsg(text) {
  $('e-msg').className = 'msg error';
  $('e-msg').textContent = text;
}

const library = () => $('lib').value;

function fmtMinutes(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const displayHour = ((h + 11) % 12) + 1;
  const displayMinute = String(m).padStart(2, '0');

  return `${displayHour}:${displayMinute}${suffix}`;
}

const hourOpts = (from, to, selected) => {
  const options = [];

  for (let minutes = from * 60; minutes <= to * 60; minutes += 10) {
    options.push(minutes);
  }

  if (selected !== null && selected !== undefined && !options.includes(selected)) {
    options.push(selected);
  }

  options.sort((a, b) => a - b);

  return options.map((minutes) =>
    `<option value="${minutes}" ${minutes === selected ? 'selected' : ''}>${fmtMinutes(minutes)}</option>`
  ).join('');
};

/* ---------- Existing Room Management ---------- */

function renderRooms() {
  const list = rooms.filter((r) => r.library === library());

  $('rooms-body').innerHTML = list.map((r) => {
    const off = r.status === 'inactive';

    const chips = ACCESSORIES
      .filter(([k]) => r[k])
      .map(([, label]) => `<span>${label}</span>`)
      .join('') || '<span>None</span>';

    return `<tr>
      <td>${esc(r.room_code)}</td>
      <td>${esc(r.name)}</td>
      <td>${floorName(r.floor)}</td>
      <td>${r.seats}</td>
      <td class="chips">${chips}</td>
      <td>
        <span class="badge ${off ? 'off' : 'on'}">
          ${off ? 'Unavailable' : 'Available'}
        </span>
      </td>
      <td class="actions">
        <button type="button" class="btn secondary small" data-edit="${r.id}">
          Edit
        </button>
        <button type="button" class="btn secondary small" data-toggle="${r.id}">
          ${off ? 'Make available' : 'Make unavailable'}
        </button>
      </td>
    </tr>`;
  }).join('') || '<tr><td colspan="7">No rooms in this library.</td></tr>';
}

async function reloadRooms() {
  rooms = await adminGetRooms();
  $('total-rooms').textContent = rooms.length;
  renderRooms();
}

const roomPayload = (r, overrides = {}) => ({
  id: r.id,
  name: r.name,
  seats: r.seats,
  whiteboard: Boolean(r.whiteboard),
  tv: Boolean(r.tv),
  window: Boolean(r.window),
  outlet: Boolean(r.outlet),
  status: r.status,
  ...overrides,
});

function upcomingNote(result, status) {
  return status === 'inactive' && result.upcoming_reservations
    ? ` ${result.upcoming_reservations} upcoming reservation(s) for this room still stand.`
    : '';
}

async function toggleAvailability(id) {
  const r = rooms.find((x) => x.id === id);
  const status = r.status === 'inactive' ? 'active' : 'inactive';

  try {
    const result = await adminUpdateRoom(roomPayload(r, { status }));

    await reloadRooms();

    msg(
      `${r.name} is now ${status === 'active' ? 'available' : 'unavailable'}.${upcomingNote(result, status)}`,
      'ok'
    );
  } catch (err) {
    msg(err.message, 'error');
  }
}

function showPhoto() {
  const shown = photoDraft === undefined ? editing.photo : photoDraft;

  $('e-preview').innerHTML = shown
    ? `<img class="photo" src="${esc(shown)}" alt="Room picture preview">`
    : '<div class="photo">No picture</div>';
}

function openEditor(id) {
  editing = rooms.find((r) => r.id === id);
  photoDraft = undefined;

  $('e-title').textContent = `Edit ${editing.name}`;
  $('e-name').value = editing.name;
  $('e-seats').value = editing.seats;

  ACCESSORIES.forEach(([k]) => {
    $('e-' + k).checked = Boolean(editing[k]);
  });

  $('e-status').value = editing.status === 'inactive' ? 'inactive' : 'active';
  $('e-photo').value = '';
  $('e-msg').textContent = '';

  showPhoto();
  $('room-dialog').showModal();
}

// Existing picture resizing.
function resizeImage(file, maxWidth) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;

    reader.onload = () => {
      const img = new Image();
      img.onerror = reject;

      img.onload = () => {
        const scale = Math.min(1, maxWidth / img.width);
        const canvas = document.createElement('canvas');

        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);

        canvas.getContext('2d').drawImage(
          img, 0, 0, canvas.width, canvas.height
        );

        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };

      img.src = reader.result;
    };

    reader.readAsDataURL(file);
  });
}

async function saveRoom() {
  const name = $('e-name').value.trim();
  const seats = Number($('e-seats').value);

  if (!name) return editMsg('Enter a room name.');

  if (!Number.isInteger(seats) || seats < 1 || seats > 30) {
    return editMsg('Seats must be a whole number from 1 to 30.');
  }

  const patch = {
    name,
    seats,
    status: $('e-status').value
  };

  ACCESSORIES.forEach(([k]) => {
    patch[k] = $('e-' + k).checked;
  });

  $('e-save').disabled = true;

  try {
    const result = await adminUpdateRoom(roomPayload(editing, patch));

    if (photoDraft !== undefined) {
      await adminSetPhoto(editing.id, photoDraft);
    }

    $('room-dialog').close();

    await reloadRooms();

    msg(`Saved ${name}.${upcomingNote(result, patch.status)}`, 'ok');

  } catch (err) {
    editMsg(err.message);
  }

  $('e-save').disabled = false;
}

/* ---------- Existing Opening Hours ---------- */

async function renderHours() {
  let data;

  try {
    data = await adminGetHours(library());
  } catch (err) {
    return msg(err.message, 'error');
  }

  $('weekly-body').innerHTML = data.weekly.map((d) => `<tr>
    <td>${DAYS[d.weekday]}</td>
    <td>
      <label class="check">
        <input type="checkbox" data-d="${d.weekday}" data-f="closed" ${d.closed ? 'checked' : ''}>
        Closed
      </label>
    </td>
    <td>
      <select data-d="${d.weekday}" data-f="open" aria-label="${DAYS[d.weekday]} opens">
        ${hourOpts(6, 14, d.open)}
      </select>
    </td>
    <td>
      <select data-d="${d.weekday}" data-f="close" aria-label="${DAYS[d.weekday]} closes">
        ${hourOpts(12, 23, d.close)}
      </select>
    </td>
  </tr>`).join('');

  $('special-body').innerHTML = data.exceptions.map((o) => `<tr>
    <td>${o.date}</td>
    <td>${o.closed ? 'Closed' : `${fmtHour(o.open)} – ${fmtHour(o.close)}`}</td>
    <td>${esc(o.note || '')}</td>
    <td>
      <button type="button" class="btn secondary small" data-remove="${o.date}">
        Remove
      </button>
    </td>
  </tr>`).join('') || '<tr><td colspan="4">No special days.</td></tr>';
}

async function saveWeekly() {
  const weekly = DAYS.map((_, i) => {
    const get = (f) => document.querySelector(`[data-d="${i}"][data-f="${f}"]`);

    return {
      closed: get('closed').checked,
      open: Number(get('open').value),
      close: Number(get('close').value)
    };
  });

  const bad = weekly.findIndex((d) => !d.closed && d.close <= d.open);

  if (bad >= 0) {
    return msg(`${DAYS[bad]}: closing time must be after opening time.`, 'error');
  }

  try {
    const r = await adminSaveWeekly(library(), weekly);
    msg(r.message, 'ok');
  } catch (err) {
    msg(err.message, 'error');
  }
}

async function addSpecial() {
  const date = $('sd-date').value;
  const closed = $('sd-closed').checked;
  const open = Number($('sd-open').value);
  const close = Number($('sd-close').value);

  if (!date) return msg('Pick a date for the special day.', 'error');
  if (date < today()) return msg('That date has already passed.', 'error');

  if (!closed && close <= open) {
    return msg('Closing time must be after opening time.', 'error');
  }

  try {
    await adminSaveSpecialDay({
      library: library(),
      date,
      closed,
      open,
      close,
      note: $('sd-note').value.trim()
    });

    await renderHours();

    msg(`Saved ${date}.`, 'ok');

  } catch (err) {
    msg(err.message, 'error');
  }
}

/* ---------- occupancy reports ---------- */


async function loadOccupancyReports() {
  const tbody = $('occupancy-reports-body');

  tbody.innerHTML = `
    <tr>
      <td colspan="7">Loading reports...</td>
    </tr>
  `;

  try {
    const response = await fetch('/api/admin/occupancy-reports', {
      method: 'GET',
      credentials: 'include'
    });

    const reports = await response.json();

    if (!response.ok) {
      throw new Error(reports.error || 'Could not load occupancy reports.');
    }

    if (reports.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7">No pending occupancy reports.</td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = reports.map(report => `
      <tr>
        <td>${report.room_code ?? 'N/A'}</td>
        <td>${report.room_name ?? 'N/A'}</td>
        <td>${report.library ?? 'N/A'}</td>
        <td>${report.floor ?? 'N/A'}</td>
        <td>${new Date(report.reported_at).toLocaleString()}</td>
        <td>Pending</td>
        <td>
          <button
            type="button"
            class="btn btn-primary"
            data-action="resolve-occupancy"
            data-id="${Number(report.report_id)}">
            Mark Resolved
          </button>
        </td>
      </tr>
    `).join('');

  } catch (error) {
    console.error('Error loading occupancy reports:', error);

    tbody.innerHTML = `
      <tr>
        <td colspan="7">Unable to load occupancy reports.</td>
      </tr>
    `;
  }
}

let pendingReportId = null;


async function resolveOccupancyReport(reportId) {
  pendingReportId = reportId;

  const confirmation = document.getElementById('occupancy-confirmation');
  const message = document.getElementById('occupancy-report-message');

  message.hidden = true;
  confirmation.hidden = false;
}


async function submitOccupancyResolution(reportId) {
  const message = document.getElementById('occupancy-report-message');

  try {
    const response = await fetch('/api/admin/occupancy-reports', {
      method: 'POST',
      credentials: 'include',
/* ==========================================
   SPRINT 3 - DELALI DOE
   Story 5: Staff Monitor Check-Ins
   Story 6: Staff Monitor No-Show
   ========================================== */

let monitoredReservations = [];
let monitorLoading = false;

const monitorLabels = {
  checked_in: 'Checked In',
  pending: 'Awaiting Check-In',
  eligible: 'Missed Check-In',
  no_show: 'No-Show / Released',
  upcoming: 'Upcoming',
  cancelled: 'Cancelled',
  completed: 'Completed'
};

function monitorMsg(message, kind = '') {
  $('monitor-msg').textContent = message;
  $('monitor-msg').className = 'msg ' + kind;
}

function formatMonitorTime(value) {
  if (!value) return '—';

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return String(value);
  }

  return date.toLocaleString('en-US', {
    timeZone: 'America/New_York',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
}

// Communicate with the staff reservation API.
async function monitorRequest(options = {}) {
  const response = await fetch('/api/admin/reservations', {
    credentials: 'same-origin',
    cache: 'no-store',
    ...options
  });

  const data = await response.json().catch(() => null);

  if (!response.ok || !data) {
    throw new Error(
      data?.error || `Reservation request failed (${response.status}).`
    );
  }

  return data;
}

// STORY 5: Retrieve reservations and check-in information.
async function loadMonitoredReservations() {
  if (monitorLoading) return false;

  monitorLoading = true;
  $('monitor-refresh').disabled = true;

  $('monitor-body').innerHTML =
    '<tr><td colspan="8">Loading reservations...</td></tr>';

  monitorMsg('');

  try {
    const data = await monitorRequest();

    if (!Array.isArray(data.reservations)) {
      throw new Error('Invalid reservation response.');
    }

    monitoredReservations = data.reservations;

    renderMonitoredReservations();

    return true;

  } catch (error) {
    monitoredReservations = [];

    $('monitor-body').innerHTML =
      '<tr><td colspan="8">Could not load reservations.</td></tr>';

    monitorMsg(error.message, 'error');

    return false;

  } finally {
    monitorLoading = false;
    $('monitor-refresh').disabled = false;
  }
}

// Display reservations and filter by status.
function renderMonitoredReservations() {
  const selected = $('monitor-filter').value;

  const filtered = monitoredReservations.filter(r =>
    selected === 'all' || r.monitor_status === selected
  );

  $('monitor-body').innerHTML = filtered.map(r => {
    const status = r.monitor_status;
    const id = Number(r.reservation_id);

    const canRelease =
      status === 'eligible' &&
      Number.isSafeInteger(id) &&
      id > 0;

    const badgeClass =
      status === 'checked_in' ? 'on' :
      ['eligible', 'no_show'].includes(status) ? 'off' : '';

    return `<tr>
      <td>${esc(r.reservation_id)}</td>
      <td>${esc(r.room_code || '—')}</td>
      <td>${esc(r.library || '—')}</td>
      <td>${esc(formatMonitorTime(r.start_time))}</td>
      <td>${esc(formatMonitorTime(r.end_time))}</td>
      <td>${esc(formatMonitorTime(r.checked_in_at))}</td>

      <td>
        <span class="badge ${badgeClass}">
          ${esc(monitorLabels[status] || 'Unknown')}
        </span>
      </td>

      <td>
        ${canRelease
          ? `<button type="button"
                     class="btn secondary small"
                     data-release-reservation="${id}">
               Release Room
             </button>`
          : status === 'no_show' ? 'Released' : '—'}
      </td>
    </tr>`;
  }).join('') ||
    '<tr><td colspan="8">No matching reservations found.</td></tr>';
}

// STORY 6: Release an eligible no-show reservation.
async function releaseNoShowReservation(id, button) {
  if (!Number.isSafeInteger(id) || id <= 0) return;

  if (!window.confirm('Release this no-show reservation?')) {
    return;
  }

  button.disabled = true;

  try {
    const result = await monitorRequest({
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        report_id: reportId
      })
    });

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || 'Could not resolve report.');
    }

    await loadOccupancyReports();

    message.textContent = 'Occupancy report successfully marked as resolved.';
    message.hidden = false;
    message.classList.add('success-message');
    message.classList.remove('error-message');

  } catch (error) {
    console.error('Error resolving occupancy report:', error);

    message.textContent = error.message || 'Unable to resolve occupancy report.';
    message.hidden = false;
    message.classList.add('error-message');
    message.classList.remove('success-message');
  }
}


/* ---------- start ---------- */
        reservation_id: id,
        action: 'release_no_show'
      })
    });

    if (!result.success) {
      throw new Error('Reservation could not be released.');
    }

    const refreshed = await loadMonitoredReservations();

    monitorMsg(
      refreshed
        ? 'No-show reservation released successfully.'
        : 'Reservation released, but the list could not refresh.',
      refreshed ? 'ok' : 'error'
    );

  } catch (error) {
    monitorMsg(error.message, 'error');

  } finally {
    button.disabled = false;
  }
}

// Connect the reservation monitoring controls.
function initReservationMonitoring() {
  const filter = $('monitor-filter');
  const refresh = $('monitor-refresh');
  const body = $('monitor-body');

  if (!filter || !refresh || !body) return;

  filter.addEventListener('change', () => {
    if (!monitorLoading) renderMonitoredReservations();
  });

  refresh.addEventListener('click', loadMonitoredReservations);

  body.addEventListener('click', event => {
    const button = event.target.closest('[data-release-reservation]');

    if (button && !monitorLoading) {
      releaseNoShowReservation(
        Number(button.dataset.releaseReservation),
        button
      );
    }
  });
}

/* ---------- Existing Dashboard Navigation ---------- */

function showTab(name) {
  const sections = [
    'overview',
    'hours',
    'rooms',
    'reservations',
    'staff',
    'occupancy',
    'settings'
  ];

  if (!sections.includes(name)) return;

  sections.forEach((tab) => {
    const section = document.getElementById(`tab-${tab}`);

    if (section) {
      section.hidden = tab !== name;
    }
  });

  document.querySelectorAll('[data-tab]').forEach((button) => {
    const selected = button.dataset.tab === name;
    button.setAttribute('aria-selected', String(selected));
  });

    if (name === 'occupancy') {
    loadOccupancyReports();
  // Sprint 3: Load reservation monitoring when opened.
  if (name === 'reservations' && $('monitor-body')) {
    loadMonitoredReservations();
  }
}

function deny(text, showLogin) {
  $('denied').hidden = false;
  $('denied-text').textContent = text;
  $('denied-login').href = window.LOGIN_URL;
  $('denied-login').hidden = !showLogin;
}

/* ---------- Dashboard Initialization ---------- */

async function init() {
  const me = await whoAmI();

  if (!me) {
    return deny(
      'Log in with a staff account to manage rooms and opening hours.',
      true
    );
  }

  if (me.role !== 'staff') {
    return deny('This page is for library staff only.', false);
  }

  $('admin').hidden = false;

  try {
    await reloadRooms();
  } catch (err) {
    return msg(
      err.status === 403
        ? 'Staff access only.'
        : 'Could not load rooms. Is the server running?',
      'error'
    );
  }

  const libs = [...new Set(rooms.map((r) => r.library))];

  $('lib').innerHTML = libs.map((l) =>
    `<option value="${esc(l)}">${esc(l)}</option>`
  ).join('');

  $('lib').value = 'Nancy Thompson Learning Commons';

  $('lib').addEventListener('change', () => {
    renderRooms();
    renderHours();
  });

  document.querySelectorAll('.tabs').forEach((nav) => {
    nav.addEventListener('click', (e) => {
      const b = e.target.closest('[data-tab]');

      if (b) showTab(b.dataset.tab);
    });
  });

  // Sprint 3: Initialize monitoring after staff authorization.
  initReservationMonitoring();

  $('rooms-body').addEventListener('click', (e) => {
    const edit = e.target.closest('[data-edit]');
    const toggle = e.target.closest('[data-toggle]');

    if (edit) openEditor(Number(edit.dataset.edit));
    if (toggle) toggleAvailability(Number(toggle.dataset.toggle));
  });

  $('e-save').addEventListener('click', saveRoom);

  $('e-cancel').addEventListener('click', () => {
    $('room-dialog').close();
  });

  $('e-remove-photo').addEventListener('click', () => {
    photoDraft = null;
    showPhoto();
  });

  $('e-photo').addEventListener('change', async () => {
    const file = $('e-photo').files[0];

    if (!file) return;

    try {
      photoDraft = await resizeImage(file, 1000);
      showPhoto();
    } catch {
      editMsg('That file could not be read as a picture.');
    }
  });

  $('save-weekly').addEventListener('click', saveWeekly);

  $('sd-date').min = today();
  $('sd-open').innerHTML = hourOpts(6, 14, 480);
  $('sd-close').innerHTML = hourOpts(12, 23, 1260);

  $('sd-add').addEventListener('click', addSpecial);

  $('special-body').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-remove]');

    if (!b) return;

    try {
      await adminRemoveSpecialDay(library(), b.dataset.remove);
      await renderHours();

      msg('Special day removed.', 'ok');

    } catch (err) {
      msg(err.message, 'error');
    }
  });


$('occupancy-reports-body').addEventListener('click', (e) => {
  const button = e.target.closest('[data-action="resolve-occupancy"]');

  if (!button) return;

  const reportId = Number(button.dataset.id);

  resolveOccupancyReport(reportId);
});

document.getElementById('cancel-resolve').addEventListener('click', () => {
  document.getElementById('occupancy-confirmation').hidden = true;
  pendingReportId = null;
});

document.getElementById('confirm-resolve').addEventListener('click', async () => {
  if (pendingReportId === null) return;

  const reportId = pendingReportId;

  document.getElementById('occupancy-confirmation').hidden = true;
  pendingReportId = null;

  await submitOccupancyResolution(reportId);
});

  // Staff account logout
$('admin-logout').addEventListener('click', async function () {
  const button = this;
  button.disabled = true;
  // Existing staff account logout.
  $('admin-logout').addEventListener('click', async function () {
    const button = this;
    button.disabled = true;

    try {
      const response = await fetch('/api/accounts/logout', {
        method: 'POST',
        credentials: 'same-origin'
      });

      if (!response.ok) {
        throw new Error('Logout failed.');
      }

      window.location.replace('index.html');

    } catch (error) {
      msg('Could not log out. Please try again.', 'error');
      button.disabled = false;
    }
  });

  renderRooms();
  renderHours();
  showTab('overview');
}

init();