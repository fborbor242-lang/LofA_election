const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeUnusedElectionId } = require('./election-id-migration.cjs');

const resetAction = 'One-time application-data reset completed; administrator accounts and position definitions were preserved.';
const makeState = () => ({
  elections: [{ id: 6, status: 'Scheduled', published: false, certified: false }],
  electionSequence: 6,
  audit: [{ action: resetAction }],
  members: [],
  candidates: [],
  ballots: [],
  authorizations: [],
  notifications: [],
  schedules: {
    '6': {
      registration: { electionId: 6, openDate: '', closeDate: '' },
      candidate: { electionId: 6, openDate: '', closeDate: '' },
      preparation: { electionId: 6, openDate: '', closeDate: '' },
      voting: { electionId: 6, openDate: '', closeDate: '' },
    },
  },
});
const scheduleBounds = schedule => schedule?.openDate && schedule?.closeDate
  ? { start: schedule.openDate, end: schedule.closeDate }
  : null;

test('normalizes an unused election ID after the application data reset', () => {
  const state = makeState();

  assert.equal(normalizeUnusedElectionId(state, ['registration', 'candidate', 'preparation', 'voting'], scheduleBounds), 6);
  assert.equal(state.elections[0].id, 1);
  assert.equal(state.electionSequence, 1);
  assert.deepEqual(Object.keys(state.schedules), ['1']);
  assert.equal(state.schedules['1'].voting.electionId, 1);
});

test('preserves the election ID when schedules or election activity exist', () => {
  const state = makeState();
  state.schedules['6'].registration.openDate = '2027-01-01';
  state.schedules['6'].registration.closeDate = '2027-01-02';

  assert.equal(normalizeUnusedElectionId(state, ['registration', 'candidate', 'preparation', 'voting'], scheduleBounds), null);
  assert.equal(state.elections[0].id, 6);
});
