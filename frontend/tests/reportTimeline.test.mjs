import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getStageLabel,
  getRoleLabel,
  isOwnReport,
  sanitizeCitizenTimeline,
  classifyTimelineError,
} from '../src/api/reportTimeline.mjs';

test('sanitizeCitizenTimeline strips internal notes, staff user IDs, and extra fields', () => {
  const raw = {
    success: true,
    report_id: 'REP-101',
    current_stage: 'Field verified',
    track: 'standard',
    assigned_to_user_id: 'staff-secret-uuid-99',
    assigned_to_role: 'dispatcher',
    next_owner_role: 'dispatcher',
    next_owner_label: 'Dispatcher',
    allowed_decisions: ['Dispatch verified'],
    history: [
      {
        id: 'hist-1',
        from_status: null,
        to_status: 'Reported',
        actor_id: 'citizen-uuid-1',
        actor_role: 'citizen',
        assigned_to_user_id: 'crew-uuid-2',
        assigned_to_role: 'field_crew',
        note: 'Internal phone 9999999999 or private triage note',
        created_at: '2026-12-30T10:00:00Z',
      },
      {
        from_status: 'Reported',
        to_status: 'Field verified',
        actor_id: 'crew-uuid-2',
        actor_role: 'field_crew',
        assigned_to_user_id: 'dsp-uuid-3',
        assigned_to_role: 'dispatcher',
        note: 'Verified with officer Ravi (confidential)',
        created_at: '2026-12-30T10:15:00Z',
      },
    ],
  };

  const clean = sanitizeCitizenTimeline(raw);
  assert.equal(clean.reportId, 'REP-101');
  assert.equal(clean.currentStage, 'Field verified');
  assert.equal(clean.nextOwnerRole, 'dispatcher');
  assert.equal('assigned_to_user_id' in clean, false);
  assert.equal('allowed_decisions' in clean, false);
  assert.equal(clean.history.length, 2);

  const json = JSON.stringify(clean);
  assert.doesNotMatch(json, /staff-secret-uuid-99/);
  assert.doesNotMatch(json, /crew-uuid-2/);
  assert.doesNotMatch(json, /9999999999/);
  assert.doesNotMatch(json, /confidential/);
  assert.doesNotMatch(json, /"note"/);
  assert.equal(clean.history[1].toStatus, 'Field verified');
  assert.equal(clean.history[1].assignedToRole, 'dispatcher');
});

test('sanitizeCitizenTimeline rejects invalid or incomplete payloads', () => {
  assert.equal(sanitizeCitizenTimeline(null), null);
  assert.equal(sanitizeCitizenTimeline({}), null);
  assert.equal(sanitizeCitizenTimeline({ report_id: 'REP-1' }), null);
});

test('isOwnReport only matches the logged-in reporter or explicitly tracked session IDs', () => {
  const mineSet = new Set(['REP-SESSION']);
  assert.equal(isOwnReport({ id: 'REP-1', reporter_id: 'user-A' }, 'user-A', mineSet), true);
  assert.equal(isOwnReport({ id: 'REP-2', reporter_id: 'user-B' }, 'user-A', mineSet), false);
  assert.equal(isOwnReport({ id: 'REP-SESSION', reporter_id: 'user-B' }, 'user-A', mineSet), true);
  assert.equal(isOwnReport({ id: 'REP-3', reporter_id: 'user-A' }, null, new Set()), false);
});

test('EN/HI labels and error classification work cleanly', () => {
  assert.equal(getStageLabel('Field verified', 'en'), 'Field Verified');
  assert.equal(getStageLabel('Field verified', 'hi'), 'फ़ील्ड सत्यापित');
  assert.equal(getStageLabel('SOMETHING_WEIRD', 'en'), 'Unknown stage');
  assert.equal(getRoleLabel('admin', 'en'), 'Admin');
  assert.equal(getRoleLabel('district_officer', 'en'), 'District Officer');
  assert.equal(getRoleLabel('district_officer', 'hi'), 'जिला अधिकारी');
  assert.equal(getRoleLabel('field_crew', 'hi'), 'फ़ील्ड क्रू');
  assert.equal(classifyTimelineError({ status: 401 }), 'unauthorized');
  assert.equal(classifyTimelineError({ status: 403 }), 'forbidden');
  assert.equal(classifyTimelineError({ status: 404 }), 'not_found');
  assert.equal(classifyTimelineError({ status: 500 }), 'server_error');
  assert.equal(classifyTimelineError(new TypeError('Failed to fetch')), 'network_error');
});
