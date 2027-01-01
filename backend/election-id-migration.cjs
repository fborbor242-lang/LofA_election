const resetAction = 'One-time application-data reset completed; administrator accounts and position definitions were preserved.';

function normalizeUnusedElectionId(state, scheduleStages, scheduleBounds) {
  const election = state.elections.length === 1 ? state.elections[0] : null;
  if (
    !state.audit.some(entry => entry.action === resetAction) ||
    !election ||
    election.id <= 1 ||
    !['Draft', 'Scheduled'].includes(election.status) ||
    election.published ||
    election.certified
  ) return null;

  const oldElectionId = election.id;
  const electionSchedules = state.schedules[String(oldElectionId)] || {};
  const hasElectionActivity =
    scheduleStages.some(stage => scheduleBounds(electionSchedules[stage])) ||
    state.members.some(member => (member.electionIds || []).includes(oldElectionId)) ||
    state.candidates.some(candidate => candidate.electionId === oldElectionId) ||
    state.ballots.some(ballot => ballot.electionId === oldElectionId) ||
    state.authorizations.some(authorization => authorization.electionId === oldElectionId) ||
    state.notifications.some(notification => notification.electionId === oldElectionId);
  if (hasElectionActivity) return null;

  election.id = 1;
  const remainingSchedules = { ...state.schedules };
  delete remainingSchedules[String(oldElectionId)];
  state.schedules = remainingSchedules;
  state.schedules['1'] = Object.fromEntries(Object.entries(electionSchedules).map(([stage, schedule]) => [
    stage,
    { ...schedule, electionId: 1 },
  ]));
  state.notifications = state.notifications.map(notification => (
    notification.electionId === oldElectionId ? { ...notification, electionId: 1 } : notification
  ));
  state.electionSequence = 1;
  return oldElectionId;
}

module.exports = { normalizeUnusedElectionId };
