import { token, nowMs } from './db.js';
import { todayIn, addDays, addMonths, localToUtc } from './dates.js';

const TABLES = ['digest_log', 'login_token', 'session', 'notification', 'comment', 'part_used', 'time_entry', 'checklist_item', 'request', 'work_order', 'schedule', 'checklist_template', 'asset', 'location', 'person', 'counter', 'settings'];

// Reset to the seed in section 14, dates relative to today. Also resets the development clock.
export function seed(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE dev_state SET clock_offset_days = 0, allow_event_delete = 1 WHERE id = 1').run();
    for (const t of TABLES) db.exec(`DELETE FROM ${t}`);
    db.exec('DELETE FROM event');
    db.prepare('UPDATE dev_state SET allow_event_delete = 0 WHERE id = 1').run();
    const tz = 'America/Chicago';
    db.prepare("INSERT INTO settings (id, org_name, time_zone, due_days_high, due_days_medium, due_days_low, pm_lead_days) VALUES (1, 'Juniper Kitchens', ?, 0, 3, 7, 7)").run(tz);
    const T = todayIn(tz, nowMs(db));
    const at = (ymd, hm = '09:00') => localToUtc(ymd, hm, tz);

    const P = (pid, name, email, role) => db.prepare('INSERT INTO person (id, name, email, role, active) VALUES (?, ?, ?, ?, 1)').run(pid, name, email, role);
    P('p_nora', 'Nora Diaz', 'nora@juniperkitchens.example', 'admin');
    P('p_raj', 'Raj Patel', 'raj@juniperkitchens.example', 'technician');
    P('p_mia', 'Mia Chen', 'mia@juniperkitchens.example', 'technician');

    db.prepare("INSERT INTO location (id, name, address) VALUES ('loc_downtown', 'Downtown', '210 Main St'), ('loc_eastside', 'Eastside', '45 East Ave')").run();
    const A = (aid, loc, name, cat, mm) => db.prepare('INSERT INTO asset (id, location_id, name, category, make_model, serial, qr_code, active) VALUES (?, ?, ?, ?, ?, ?, ?, 1)').run(aid, loc, name, cat, mm, 'SN-' + aid.slice(2).toUpperCase(), token(9));
    A('a_cooler', 'loc_downtown', 'Walk-in cooler', 'Refrigeration', 'Polar King 8x10');
    A('a_ice', 'loc_downtown', 'Ice machine', 'Refrigeration', 'Hoshizaki KM-515');
    A('a_hvac', 'loc_downtown', 'Rooftop HVAC unit', 'HVAC', 'Carrier 48FC');
    A('a_dish', 'loc_eastside', 'Dish machine', 'Dishwashing', 'Hobart AM16');
    A('a_hood', 'loc_eastside', 'Hood and exhaust', 'Ventilation', 'CaptiveAire ND-2');

    const cooler = [
      { label: 'Temperature', kind: 'number', unit: '°F', min: 33, max: 40 },
      { label: 'Door seal intact', kind: 'pass_fail', unit: null, min: null, max: null },
      { label: 'Evaporator coils clean', kind: 'check', unit: null, min: null, max: null }];
    const ice = [
      { label: 'Drain and sanitize', kind: 'check', unit: null, min: null, max: null },
      { label: 'Replace water filter', kind: 'check', unit: null, min: null, max: null },
      { label: 'Test ice quality', kind: 'pass_fail', unit: null, min: null, max: null }];
    db.prepare('INSERT INTO checklist_template (id, name, items) VALUES (?, ?, ?)').run('ct_cooler', 'Walk-in cooler check', JSON.stringify(cooler));
    db.prepare('INSERT INTO checklist_template (id, name, items) VALUES (?, ?, ?)').run('ct_ice', 'Ice machine cleaning', JSON.stringify(ice));

    const S = (sid, title, asset, loc, tpl, n, unit, mode, next, who, pri, active = 1) => db.prepare('INSERT INTO schedule (id, title, asset_id, location_id, checklist_template_id, every_n, every_unit, mode, next_due_on, assignee_id, priority, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(sid, title, asset, loc, tpl, n, unit, mode, next, who, pri, active);
    const hvacDue = addDays(T, -5), iceDue = addDays(T, 5);
    S('s_hvac', 'Change HVAC filters', 'a_hvac', 'loc_downtown', null, 3, 'months', 'fixed', hvacDue, 'p_raj', 'medium');
    S('s_ice', 'Clean ice machine', 'a_ice', 'loc_downtown', 'ct_ice', 1, 'months', 'after_completion', iceDue, 'p_mia', 'low');
    S('s_hood', 'Hood inspection', 'a_hood', 'loc_eastside', null, 6, 'months', 'fixed', addMonths(T, 3), 'p_raj', 'medium');
    // Last month's preventive work (5 due, 4 on time) came from a weekly walk-in schedule that is now paused, plus the ice machine.
    const lmStart = addMonths(T.slice(0, 8) + '01', -1);
    const weekly = [2, 9, 16, 23].map(d => addDays(lmStart, d));
    S('s_walkin', 'Weekly walk-in check', 'a_cooler', 'loc_downtown', 'ct_cooler', 1, 'weeks', 'fixed', addDays(weekly[3], 7), 'p_mia', 'medium', 0);

    const W = (o) => db.prepare(`INSERT INTO work_order (id, number, title, description, location_id, asset_id, priority, assignee_id, due_on, status, hold_reason, completion_note, completed_at, request_id, schedule_id, created_by, created_at)
      VALUES (@id, @number, @title, @description, @location_id, @asset_id, @priority, @assignee_id, @due_on, @status, @hold_reason, @completion_note, @completed_at, @request_id, @schedule_id, @created_by, @created_at)`).run({
      description: '', asset_id: null, hold_reason: null, completion_note: null, completed_at: null, request_id: null, schedule_id: null, created_by: 'system', ...o });
    const items = (wo, list) => list.forEach((it, i) => db.prepare('INSERT INTO checklist_item (work_order_id, position, label, kind, unit, min, max, value, done, flagged, na_reason) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 0, 0, NULL)').run(wo, i + 1, it.label, it.kind, it.unit, it.min, it.max));

    // History: WO-0094 to WO-0098, due last month.
    const hist = [
      ['wo_94', 'WO-0094', 'Weekly walk-in check', weekly[0], weekly[0], 's_walkin', 'a_cooler'],
      ['wo_95', 'WO-0095', 'Weekly walk-in check', weekly[1], weekly[1], 's_walkin', 'a_cooler'],
      ['wo_96', 'WO-0096', 'Weekly walk-in check', weekly[2], weekly[2], 's_walkin', 'a_cooler'],
      ['wo_97', 'WO-0097', 'Clean ice machine', addMonths(iceDue, -1), addMonths(iceDue, -1), 's_ice', 'a_ice'],
      ['wo_98', 'WO-0098', 'Weekly walk-in check', weekly[3], addDays(weekly[3], 2), 's_walkin', 'a_cooler']];
    for (const [wid, num, title, due, done, sid, aid] of hist) {
      W({ id: wid, number: num, title, location_id: 'loc_downtown', asset_id: aid, priority: sid === 's_ice' ? 'low' : 'medium', assignee_id: 'p_mia', due_on: due, status: 'done', completion_note: 'Done as scheduled.', completed_at: at(done, '15:00'), schedule_id: sid, created_at: at(addDays(due, -7), '07:00') });
    }

    W({ id: 'wo_99', number: 'WO-0099', title: 'Change HVAC filters', location_id: 'loc_downtown', asset_id: 'a_hvac', priority: 'medium', assignee_id: 'p_raj', due_on: hvacDue, status: 'open', schedule_id: 's_hvac', created_at: at(addDays(hvacDue, -7), '07:00') });
    W({ id: 'wo_100', number: 'WO-0100', title: 'Clean ice machine', location_id: 'loc_downtown', asset_id: 'a_ice', priority: 'low', assignee_id: 'p_mia', due_on: iceDue, status: 'open', schedule_id: 's_ice', created_at: at(addDays(iceDue, -7), '07:00') });
    items('wo_100', ice);
    W({ id: 'wo_101', number: 'WO-0101', title: 'Walk-in cooler warm', description: 'Cooler reading 46°F at opening.', location_id: 'loc_downtown', asset_id: 'a_cooler', priority: 'high', assignee_id: 'p_raj', due_on: T, status: 'in_progress', request_id: 'req_30', created_by: 'p_raj', created_at: at(T, '07:45') });
    W({ id: 'wo_102', number: 'WO-0102', title: 'Weekly walk-in check', location_id: 'loc_downtown', asset_id: 'a_cooler', priority: 'medium', assignee_id: 'p_mia', due_on: T, status: 'open', created_by: 'p_nora', created_at: at(addDays(T, -3), '08:00') });
    items('wo_102', cooler);
    W({ id: 'wo_103', number: 'WO-0103', title: 'Replace dish machine curtain', location_id: 'loc_eastside', asset_id: 'a_dish', priority: 'low', assignee_id: 'p_mia', due_on: addDays(T, 7), status: 'on_hold', hold_reason: 'waiting for part', created_by: 'p_nora', created_at: at(addDays(T, -6), '11:00') });
    items('wo_103', [{ label: 'Check door seal', kind: 'check', unit: null, min: null, max: null }]);
    W({ id: 'wo_104', number: 'WO-0104', title: 'Fix back door latch', location_id: 'loc_eastside', asset_id: null, priority: 'medium', assignee_id: 'p_raj', due_on: addDays(T, -3), status: 'done', completion_note: 'Replaced the latch kit and adjusted the strike plate.', completed_at: at(addDays(T, -2), '10:00'), created_by: 'p_nora', created_at: at(addDays(T, -6), '10:00') });
    db.prepare("INSERT INTO time_entry (work_order_id, person_id, minutes, note) VALUES ('wo_104', 'p_raj', 50, 'Replace latch')").run();
    db.prepare("INSERT INTO part_used (work_order_id, name, quantity, unit_cost_cents) VALUES ('wo_104', 'Latch kit', 1, 2400)").run();

    const R = (rid, num, loc, asset, title, name, email, status, wo, created) => db.prepare('INSERT INTO request (id, number, location_id, asset_id, title, description, photos, requester_name, requester_email, status_token, status, decline_reason, work_order_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)').run(rid, num, loc, asset, title, '', '[]', name, email, token(), status, wo, created);
    R('req_30', 'REQ-0030', 'loc_downtown', 'a_cooler', 'Walk-in cooler warm', 'Tara Lane', 'tara@juniperkitchens.example', 'converted', 'wo_101', at(T, '07:30'));
    R('req_31', 'REQ-0031', 'loc_eastside', null, 'Mop sink drains slowly', 'Leo Park', 'leo@example.com', 'new', null, at(addDays(T, -1), '16:20'));

    db.prepare("INSERT INTO counter (name, next) VALUES ('REQ', 32), ('WO', 105)").run();
    db.prepare("INSERT INTO event (at, actor, type, data) VALUES (?, 'system', 'seed.loaded', '{}')").run(new Date(nowMs(db)).toISOString());
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
