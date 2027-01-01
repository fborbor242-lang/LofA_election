const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { generateLoginOtp, hashLoginOtp, verifyLoginOtp } = require('./login-otp.cjs');

test('login OTP codes are eight digits and validated with a keyed hash', () => {
  for (let index = 0; index < 100; index += 1) {
    assert.match(generateLoginOtp(), /^\d{8}$/);
  }
  const challengeId = 'a'.repeat(64);
  const secret = 'test-secret';
  const code = '00123456';
  const hash = hashLoginOtp(challengeId, code, secret);
  assert.equal(verifyLoginOtp(challengeId, code, hash, secret), true);
  assert.equal(verifyLoginOtp(challengeId, '00123457', hash, secret), false);
  assert.equal(verifyLoginOtp(challengeId, code, hash, 'different-secret'), false);
  assert.equal(verifyLoginOtp(challengeId, '1234567', hash, secret), false);
});

function waitForServer(port, process, timeout = 60000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const check = async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (response.ok) return resolve();
      } catch {}
      if (Date.now() - started > timeout) {
        reject(new Error('Server did not start'));
        return;
      }
      setTimeout(check, 100);
    };
    process.once('exit', code => reject(new Error(`Server exited with code ${code}`)));
    check();
  });
}

test('health and public candidates endpoints work', async t => {
  const port = 5067;
  const child = spawn(process.execPath, ['server.cjs'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(port), JWT_SECRET: 'test-secret', TZ: 'UTC', NODE_ENV: 'test' },
    stdio: 'inherit',
  });
  t.after(() => child.kill());

  await waitForServer(port, child);
  const health = await fetch(`http://127.0.0.1:${port}/api/health`).then(r => r.json());
  assert.equal(health.status, 'ok');

  const candidates = await fetch(`http://127.0.0.1:${port}/api/public/candidates`).then(r => r.json());
  assert.ok(Array.isArray(candidates));

  const login = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@lofa.org', password: 'Admin@123' }),
  });
  assert.equal(login.status, 200);
  const loginBody = await login.json();
  assert.equal(loginBody.user.role, 'superadmin');
  assert.ok(loginBody.token);

  const invalidMessage = await fetch(`http://127.0.0.1:${port}/api/public/contact-messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Test Sender', email: 'not-an-email', subject: 'Help', message: 'Please help.' }),
  });
  assert.equal(invalidMessage.status, 400);

  const submitted = await fetch(`http://127.0.0.1:${port}/api/public/contact-messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Test Sender', email: 'sender@example.com', subject: 'Election question', message: 'Please clarify the timetable.' }),
  });
  assert.equal(submitted.status, 201);

  const unauthorizedInbox = await fetch(`http://127.0.0.1:${port}/api/contact-messages`);
  assert.equal(unauthorizedInbox.status, 401);

  const inbox = await fetch(`http://127.0.0.1:${port}/api/contact-messages`, {
    headers: { Authorization: `Bearer ${loginBody.token}` },
  });
  assert.equal(inbox.status, 200);
  const messages = await inbox.json();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].subject, 'Election question');
  assert.equal(messages[0].readAt, null);

  const notifications = await fetch(`http://127.0.0.1:${port}/api/notifications`, {
    headers: { Authorization: `Bearer ${loginBody.token}` },
  }).then(r => r.json());
  const contactNotification = notifications.find(item => item.type === 'contact');
  assert.ok(contactNotification);
  assert.equal(contactNotification.contactMessageId, messages[0].id);

  const markedRead = await fetch(`http://127.0.0.1:${port}/api/contact-messages/${messages[0].id}/read`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${loginBody.token}` },
  });
  assert.equal(markedRead.status, 200);
  const updatedMessages = await fetch(`http://127.0.0.1:${port}/api/contact-messages`, {
    headers: { Authorization: `Bearer ${loginBody.token}` },
  }).then(r => r.json());
  assert.ok(updatedMessages[0].readAt);

  const request = (path, { method = 'GET', body, token } = {}) => fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: {
      ...(body instanceof FormData ? {} : body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  assert.equal((await request('/api/settings/account')).status, 401);
  const accountBeforeUpdate = await request('/api/settings/account', { token: loginBody.token });
  assert.equal(accountBeforeUpdate.status, 200);
  assert.equal((await accountBeforeUpdate.json()).user.email, 'admin@lofa.org');
  assert.equal((await request('/api/settings/account', {
    method: 'PUT',
    token: loginBody.token,
    body: { email: 'personal@example.com', currentPassword: 'wrong-password' },
  })).status, 401);
  assert.equal((await request('/api/settings/account', {
    method: 'PUT',
    token: loginBody.token,
    body: { email: 'not-an-email', currentPassword: 'Admin@123' },
  })).status, 400);
  assert.equal((await request('/api/settings')).status, 401);
  const defaultSettings = await request('/api/settings', { token: loginBody.token });
  assert.equal(defaultSettings.status, 200);
  assert.deepEqual(await defaultSettings.json(), { developmentMode: false });
  assert.equal((await request('/api/settings/gmail')).status, 401);
  const initialGmailSettings = await request('/api/settings/gmail', { token: loginBody.token });
  assert.deepEqual(await initialGmailSettings.json(), {
    configured: false,
    email: '',
    relayUrl: '',
  });
  assert.deepEqual(await request('/api/settings/login-otp', { token: loginBody.token }).then(response => response.json()), {
    enabled: false,
    relayConfigured: false,
  });
  assert.equal((await request('/api/settings/login-otp', {
    method: 'PUT',
    token: loginBody.token,
    body: { enabled: true },
  })).status, 409);
  assert.equal((await request('/api/settings/gmail', { method: 'PUT', body: {} })).status, 401);
  assert.equal((await request('/api/settings/gmail', {
    method: 'PUT',
    token: loginBody.token,
    body: { relayUrl: 'https://example.com/macros/s/test/exec', sharedSecret: 'a'.repeat(32) },
  })).status, 400);
  assert.equal((await request('/api/settings/gmail', {
    method: 'PUT',
    token: loginBody.token,
    body: { relayUrl: 'https://script.google.com/macros/s/test-deployment/exec', sharedSecret: 'short' },
  })).status, 400);
  assert.equal((await request('/api/auth/password-reset/request', {
    method: 'POST',
    body: { email: 'admin@lofa.org' },
  })).status, 503);
  const savedGmailSettings = await request('/api/settings/gmail', {
    method: 'PUT',
    token: loginBody.token,
    body: {
      relayUrl: 'https://script.google.com/macros/s/test-deployment/exec',
      sharedSecret: 'a'.repeat(32),
    },
  });
  assert.equal(savedGmailSettings.status, 200);
  assert.deepEqual(await savedGmailSettings.json(), {
    configured: true,
    email: 'admin@gmail.com',
    relayUrl: 'https://script.google.com/macros/s/test-deployment/exec',
  });
  assert.deepEqual(await request('/api/settings/gmail', { token: loginBody.token }).then(response => response.json()), {
    configured: true,
    email: 'admin@gmail.com',
    relayUrl: 'https://script.google.com/macros/s/test-deployment/exec',
  });
  const knownAccountResetRequest = await request('/api/auth/password-reset/request', {
    method: 'POST',
    body: { email: 'admin@lofa.org' },
  });
  assert.equal(knownAccountResetRequest.status, 200);
  const genericResetResponse = await knownAccountResetRequest.json();
  assert.deepEqual(genericResetResponse, { message: 'If an administrator account exists for this email, a password reset link has been sent.' });
  const unknownAccountResetRequest = await request('/api/auth/password-reset/request', {
    method: 'POST',
    body: { email: 'unknown@example.com' },
  });
  assert.equal(unknownAccountResetRequest.status, 200);
  assert.deepEqual(await unknownAccountResetRequest.json(), genericResetResponse);
  const accountUpdate = await request('/api/settings/account', {
    method: 'PUT',
    token: loginBody.token,
    body: { email: 'personal@example.com', currentPassword: 'Admin@123' },
  });
  assert.equal(accountUpdate.status, 200);
  const accountUpdateBody = await accountUpdate.json();
  assert.equal(accountUpdateBody.user.email, 'personal@example.com');
  assert.ok(accountUpdateBody.token);
  assert.equal((await request('/api/settings/account', { token: accountUpdateBody.token }).then(response => response.json())).user.email, 'personal@example.com');
  assert.equal((await request('/api/auth/login', {
    method: 'POST',
    body: { email: 'admin@lofa.org', password: 'Admin@123' },
  })).status, 401);
  assert.equal((await request('/api/auth/login', {
    method: 'POST',
    body: { email: 'personal@example.com', password: 'Admin@123' },
  })).status, 200);
  const enableLoginOtp = await request('/api/settings/login-otp', {
    method: 'PUT',
    token: accountUpdateBody.token,
    body: { enabled: true },
  });
  assert.equal(enableLoginOtp.status, 200);
  assert.deepEqual(await enableLoginOtp.json(), { enabled: true, relayConfigured: true });
  const otpLogin = await request('/api/auth/login', {
    method: 'POST',
    body: { email: 'personal@example.com', password: 'Admin@123' },
  });
  assert.equal(otpLogin.status, 200);
  const otpLoginBody = await otpLogin.json();
  assert.equal(otpLoginBody.requiresOtp, true);
  assert.match(otpLoginBody.challengeId, /^[a-f0-9]{64}$/);
  assert.equal(otpLoginBody.token, undefined);
  assert.equal((await request('/api/auth/login/verify-otp', {
    method: 'POST',
    body: { challengeId: otpLoginBody.challengeId, code: '1234567' },
  })).status, 400);
  assert.deepEqual(await request('/api/settings', { token: loginBody.token }).then(response => response.json()), { developmentMode: false });
  assert.equal((await request('/api/auth/password-reset', {
    method: 'POST',
    body: { token: 'invalid-token', password: 'NewPassword123' },
  })).status, 400);
  assert.equal((await request('/api/settings', {
    method: 'PUT',
    token: loginBody.token,
    body: { developmentMode: 'true' },
  })).status, 400);
  const enabledSettings = await request('/api/settings', {
    method: 'PUT',
    token: loginBody.token,
    body: { developmentMode: true },
  });
  assert.equal(enabledSettings.status, 200);
  assert.equal((await enabledSettings.json()).developmentMode, true);
  assert.equal((await request('/api/settings', { token: loginBody.token }).then(response => response.json())).developmentMode, true);
  const disabledSettings = await request('/api/settings', {
    method: 'PUT',
    token: loginBody.token,
    body: { developmentMode: false },
  });
  assert.equal(disabledSettings.status, 200);
  assert.equal((await disabledSettings.json()).developmentMode, false);

  const markedUnread = await request(`/api/contact-messages/${messages[0].id}/unread`, {
    method: 'PUT',
    token: loginBody.token,
  });
  assert.equal(markedUnread.status, 200);
  assert.equal((await markedUnread.json()).readAt, null);
  const markedArchived = await request(`/api/contact-messages/${messages[0].id}/archive`, {
    method: 'PUT',
    token: loginBody.token,
    body: { archived: true },
  });
  assert.equal(markedArchived.status, 200);
  assert.ok((await markedArchived.json()).archivedAt);
  assert.equal((await request(`/api/contact-messages/${messages[0].id}/archive`, {
    method: 'PUT',
    token: loginBody.token,
    body: { archived: false },
  }).then(response => response.json())).archivedAt, null);
  assert.equal((await request(`/api/contact-messages/${messages[0].id}/archive`, {
    method: 'PUT',
    token: loginBody.token,
    body: { archived: 'false' },
  })).status, 400);
  assert.equal((await request(`/api/contact-messages/${messages[0].id}/reply`, {
    method: 'POST',
    token: loginBody.token,
    body: { message: 'No reply functionality.' },
  })).status, 404);
  assert.equal((await request(`/api/contact-messages/${messages[0].id}`, {
    method: 'DELETE',
    token: loginBody.token,
  })).status, 204);
  assert.equal((await request(`/api/contact-messages/${messages[0].id}`, {
    method: 'DELETE',
    token: loginBody.token,
  })).status, 404);
  const secondContactMessage = await request('/api/public/contact-messages', {
    method: 'POST',
    body: { name: 'Another Sender', email: 'another@example.com', subject: 'Follow-up', message: 'A new message.' },
  });
  assert.equal(secondContactMessage.status, 201);
  const remainingMessages = await request('/api/contact-messages', { token: loginBody.token }).then(response => response.json());
  assert.equal(remainingMessages.length, 1);
  assert.ok(remainingMessages[0].id > messages[0].id);
  assert.equal((await request('/api/notifications', { token: loginBody.token }).then(response => response.json()))
    .some(item => item.type === 'contact' && item.contactMessageId === messages[0].id), false);
  assert.equal((await request(`/api/contact-messages/${remainingMessages[0].id}`, {
    method: 'DELETE',
    token: loginBody.token,
  })).status, 204);

  const memberLogin = await request('/api/auth/login', {
    method: 'POST',
    body: { email: 'mary@example.com', password: 'Member@123' },
  });
  assert.equal(memberLogin.status, 401);

  const unscheduledRegistration = await request('/api/public/member-applications', {
    method: 'POST',
    body: { name: 'New Member' },
  });
  assert.equal(unscheduledRegistration.status, 409);
  const unscheduledCandidate = await request('/api/public/candidate-applications/verify', {
    method: 'POST',
    body: { membershipId: 'LSA-2026-001', email: 'mary@example.com', dateOfBirth: '1998-02-14' },
  });
  assert.equal(unscheduledCandidate.status, 409);
  assert.equal((await unscheduledCandidate.json()).error, 'Candidate registration is not yet open. Visit the Election Timetable.');
  assert.equal((await request('/api/public/voting/verify', {
    method: 'POST',
    body: { membershipId: 'LSA-2026-001', email: 'wrong@example.com', dateOfBirth: '1998-02-14' },
  })).status, 409);

  const offsetDate = days => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  const saveSchedule = (stage, values) => request(`/api/election-schedules/${stage}`, {
    method: 'PUT',
    token: loginBody.token,
    body: values,
  });
  const rwandaWallTime = timestamp => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Kigali',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(timestamp))
      .filter(part => part.type !== 'literal')
      .map(part => [part.type, part.value]));
    return {
      date: `${parts.year}-${parts.month}-${parts.day}`,
      time: `${parts.hour}:${parts.minute}`,
    };
  };
  const rwandaOpening = rwandaWallTime(Date.now() - 2 * 60 * 1000);
  const rwandaClosing = rwandaWallTime(Date.now() + 60 * 60 * 1000);
  const rwandaSchedule = await saveSchedule('registration', {
    openDate: rwandaOpening.date,
    openTime: rwandaOpening.time,
    closeDate: rwandaClosing.date,
    closeTime: rwandaClosing.time,
    timezone: 'Africa/Kigali',
  });
  assert.equal(rwandaSchedule.status, 200);
  assert.equal((await rwandaSchedule.json()).status, 'Open');
  const publicRwandaSchedule = await request('/api/public/timetable').then(response => response.json());
  assert.equal(publicRwandaSchedule.registrationOpen, true);
  assert.equal(publicRwandaSchedule.schedules.registration.status, 'Open');

  const registrationSchedule = {
    openDate: offsetDate(-1),
    openTime: '00:00',
    closeDate: offsetDate(1),
    closeTime: '23:59',
  };
  const savedRegistration = await saveSchedule('registration', registrationSchedule);
  assert.equal(savedRegistration.status, 200);

  const missingDateOfBirth = await request('/api/public/member-applications', {
    method: 'POST',
    body: {
      name: 'Missing Date of Birth',
      gender: 'Female',
      phone: '+231 770 123 000',
      email: 'missingdob@example.com',
      county: 'Lofa',
      institution: 'University of Liberia',
    },
  });
  assert.equal(missingDateOfBirth.status, 400);

  const memberApplication = await request('/api/public/member-applications', {
    method: 'POST',
    body: {
      name: 'Verified Test Member',
      gender: 'Female',
      dateOfBirth: '1995-04-12',
      phone: '+231 770 123 456',
      email: 'newmember@example.com',
      county: 'Lofa',
      district: 'Voinjama',
      institution: 'University of Liberia',
    },
  });
  assert.equal(memberApplication.status, 201);
  const memberApplicationBody = await memberApplication.json();
  assert.ok(memberApplicationBody.reference);
  const savedMember = await request('/api/members/3', {
    method: 'PUT',
    token: loginBody.token,
    body: { status: 'Approved' },
  });
  assert.equal(savedMember.status, 200);
  const savedMemberBody = await savedMember.json();
  assert.ok(savedMemberBody.membershipId);
  assert.equal(savedMemberBody.dateOfBirth, '1995-04-12');
  assert.equal((await request('/api/auth/login', {
    method: 'POST',
    body: { email: 'newmember@example.com', password: 'Member@123' },
  })).status, 401);

  assert.equal((await request('/api/election-schedules/voting?electionId=1', {
    method: 'DELETE',
    token: loginBody.token,
  })).status, 200);
  const futureRegistrationSchedule = await saveSchedule('registration', {
    openDate: offsetDate(1),
    openTime: '00:00',
    closeDate: offsetDate(2),
    closeTime: '23:59',
    timezone: 'Africa/Kigali',
  });
  assert.equal(futureRegistrationSchedule.status, 200);
  assert.equal((await futureRegistrationSchedule.json()).status, 'Scheduled');
  const futureCandidateSchedule = await saveSchedule('candidate', {
    openDate: offsetDate(5),
    openTime: '00:00',
    closeDate: offsetDate(6),
    closeTime: '23:59',
    timezone: 'Africa/Kigali',
  });
  const futureCandidateScheduleBody = await futureCandidateSchedule.json();
  assert.equal(futureCandidateSchedule.status, 200, JSON.stringify(futureCandidateScheduleBody));
  assert.equal(futureCandidateScheduleBody.status, 'Scheduled');
  const futurePreparationSchedule = await saveSchedule('preparation', {
    openDate: offsetDate(7),
    openTime: '00:00',
    closeDate: offsetDate(8),
    closeTime: '23:59',
    timezone: 'Africa/Kigali',
  });
  assert.equal(futurePreparationSchedule.status, 200);
  assert.equal((await futurePreparationSchedule.json()).status, 'Scheduled');
  const futureVotingSchedule = await saveSchedule('voting', {
    openDate: offsetDate(9),
    openTime: '00:00',
    closeDate: offsetDate(10),
    closeTime: '23:59',
    timezone: 'Africa/Kigali',
  });
  assert.equal(futureVotingSchedule.status, 200);
  assert.equal((await futureVotingSchedule.json()).status, 'Scheduled');
  assert.equal((await request('/api/elections/1/schedules/registration/extend', {
    method: 'PATCH',
    token: loginBody.token,
    body: { closeDate: offsetDate(7), closeTime: '23:59' },
  })).status, 409);
  const futureCandidateTimetable = await request('/api/public/timetable').then(response => response.json());
  assert.equal(futureCandidateTimetable.candidateRegistrationOpen, false);
  assert.equal(futureCandidateTimetable.elections[0].schedules.registration.status, 'Scheduled');
  assert.equal(futureCandidateTimetable.elections[0].schedules.candidate.status, 'Scheduled');
  assert.equal(futureCandidateTimetable.elections[0].schedules.voting.status, 'Scheduled');
  const tooEarlyCandidateVerify = await request('/api/public/candidate-applications/verify', {
    method: 'POST',
    body: { membershipId: savedMemberBody.membershipId, email: savedMemberBody.email, dateOfBirth: '1995-04-12' },
  });
  assert.equal(tooEarlyCandidateVerify.status, 409);
  assert.equal((await tooEarlyCandidateVerify.json()).error, 'Candidate registration is not yet open. Visit the Election Timetable.');
  const activeCandidateScheduleValues = {
    openDate: offsetDate(-1),
    openTime: '00:00',
    closeDate: offsetDate(1),
    closeTime: '23:59',
    timezone: 'Africa/Kigali',
  };
  assert.equal((await saveSchedule('registration', {
    openDate: '2020-01-01',
    openTime: '00:00',
    closeDate: '2020-01-02',
    closeTime: '00:00',
    timezone: 'Africa/Kigali',
  })).status, 200);
  const activeCandidateSchedule = await saveSchedule('candidate', activeCandidateScheduleValues);
  assert.equal(activeCandidateSchedule.status, 200);

  const wrongCandidateIdentity = await request('/api/public/candidate-applications/verify', {
    method: 'POST',
    body: { membershipId: savedMemberBody.membershipId, email: 'wrong@example.com', dateOfBirth: '1995-04-12' },
  });
  assert.equal(wrongCandidateIdentity.status, 403);
  const candidateVerification = await request('/api/public/candidate-applications/verify', {
    method: 'POST',
    body: { membershipId: savedMemberBody.membershipId, email: savedMemberBody.email, dateOfBirth: '1995-04-12' },
  });
  assert.equal(candidateVerification.status, 200);
  const candidateVerificationBody = await candidateVerification.json();
  assert.ok(candidateVerificationBody.token);
  const cancelledCandidateSchedule = await request('/api/election-schedules/candidate/cancel', {
    method: 'PATCH',
    token: loginBody.token,
  });
  assert.equal(cancelledCandidateSchedule.status, 200);
  assert.equal((await cancelledCandidateSchedule.json()).status, 'Cancelled');
  const closedCandidateVerify = await request('/api/public/candidate-applications/verify', {
    method: 'POST',
    body: { membershipId: savedMemberBody.membershipId, email: savedMemberBody.email, dateOfBirth: '1995-04-12' },
  });
  assert.equal(closedCandidateVerify.status, 409);
  assert.equal((await closedCandidateVerify.json()).error, 'Candidate registration is not yet open. Visit the Election Timetable.');
  const closedCandidateSubmission = await request('/api/public/candidate-applications', {
    method: 'POST',
    token: candidateVerificationBody.token,
    body: new FormData(),
  });
  assert.equal(closedCandidateSubmission.status, 409);
  assert.equal((await closedCandidateSubmission.json()).error, 'Candidate registration is not yet open. Visit the Election Timetable.');
  assert.equal((await saveSchedule('candidate', activeCandidateScheduleValues)).status, 200);

  const candidateApplicationForm = new FormData();
  candidateApplicationForm.set('positionId', '2');
  candidateApplicationForm.set('biography', 'A verified candidate biography.');
  candidateApplicationForm.set('manifesto', 'A verified candidate manifesto.');
  candidateApplicationForm.set('partyName', 'Community Unity Party');
  candidateApplicationForm.set('declaration', 'true');
  candidateApplicationForm.set('documents', new Blob(['Durable candidate supporting document'], { type: 'application/pdf' }), 'supporting-document.pdf');
  candidateApplicationForm.set('partyLogo', new Blob(['party logo image'], { type: 'image/png' }), 'party-logo.png');
  candidateApplicationForm.set('candidatePhoto', new Blob(['candidate photo image'], { type: 'image/jpeg' }), 'candidate-photo.jpg');
  const candidateApplication = await request('/api/public/candidate-applications', {
    method: 'POST',
    token: candidateVerificationBody.token,
    body: candidateApplicationForm,
  });
  assert.equal(candidateApplication.status, 201);
  const candidateApplicationBody = await candidateApplication.json();
  assert.match(candidateApplicationBody.applicationId, /^LSA-C-\d{4}-[A-F0-9]{8}$/);
  assert.equal(candidateApplicationBody.status, 'Pending');
  const candidatesWithDocument = await request('/api/candidates', { token: loginBody.token }).then(response => response.json());
  const savedDocument = candidatesWithDocument.find(candidate => candidate.applicationId === candidateApplicationBody.applicationId).documents[0];
  assert.equal(Object.hasOwn(savedDocument, 'data'), false);
  assert.equal(Object.hasOwn(candidatesWithDocument.find(candidate => candidate.applicationId === candidateApplicationBody.applicationId).partyLogo, 'data'), false);
  assert.equal((await request('/api/public/candidates').then(response => response.json()))
    .flatMap(position => position.candidates).some(candidate => candidate.id === candidatesWithDocument.find(item => item.applicationId === candidateApplicationBody.applicationId).id), false);
  const downloadedDocument = await request(savedDocument.url, { token: loginBody.token });
  assert.equal(downloadedDocument.status, 200);
  assert.equal(await downloadedDocument.text(), 'Durable candidate supporting document');
  assert.equal((await request('/api/public/candidate-applications', {
    method: 'POST',
    token: candidateVerificationBody.token,
    body: candidateApplicationForm,
  })).status, 409);

  const candidateStatus = await request(`/api/public/candidate-application-status/${candidateApplicationBody.applicationId}`);
  assert.equal(candidateStatus.status, 200);
  assert.equal((await candidateStatus.json()).status, 'Pending');
  const approveCandidate = await request('/api/candidates/3', {
    method: 'PUT',
    token: loginBody.token,
    body: { status: 'Approved' },
  });
  assert.equal(approveCandidate.status, 200);
  const savedCandidate = await approveCandidate.json();
  assert.equal(savedCandidate.partyName, 'Community Unity Party');
  assert.equal(Object.hasOwn(savedCandidate.partyLogo, 'data'), false);
  assert.equal(Object.hasOwn(savedCandidate.candidatePhoto, 'data'), false);
  const publicCandidate = (await request('/api/public/candidates').then(response => response.json()))
    .flatMap(position => position.candidates)
    .find(candidate => candidate.id === savedCandidate.id);
  assert.equal(publicCandidate.partyName, 'Community Unity Party');
  assert.equal(Object.hasOwn(publicCandidate, 'email'), false);
  const publicPhoto = await request(publicCandidate.candidatePhotoUrl);
  assert.equal(publicPhoto.status, 200);
  assert.equal(publicPhoto.headers.get('content-type'), 'image/jpeg');
  assert.equal(await publicPhoto.text(), 'candidate photo image');
  const publicLogo = await request(publicCandidate.partyLogoUrl);
  assert.equal(publicLogo.status, 200);
  assert.equal(publicLogo.headers.get('content-type'), 'image/png');
  assert.equal(await publicLogo.text(), 'party logo image');

  const administratorCandidate = new FormData();
  administratorCandidate.set('name', 'Secretary Candidate');
  administratorCandidate.set('membershipId', 'LSA-2026-001');
  administratorCandidate.set('positionId', '3');
  administratorCandidate.set('declaration', 'true');
  administratorCandidate.set('manifesto', 'Serving our students.');
  const thirdPositionCandidate = await request('/api/candidates', {
    method: 'POST',
    token: loginBody.token,
    body: administratorCandidate,
  });
  assert.equal(thirdPositionCandidate.status, 201);

  assert.equal((await request('/api/election-schedules/voting?electionId=1', {
    method: 'DELETE',
    token: loginBody.token,
  })).status, 200);
  const completedCandidateSchedule = await saveSchedule('candidate', {
    openDate: '2020-01-03',
    openTime: '00:00',
    closeDate: '2020-01-04',
    closeTime: '00:00',
    timezone: 'Africa/Kigali',
  });
  assert.equal(completedCandidateSchedule.status, 200);
  const completedPreparationSchedule = await saveSchedule('preparation', {
    openDate: '2020-01-05',
    openTime: '00:00',
    closeDate: '2020-01-06',
    closeTime: '00:00',
    timezone: 'Africa/Kigali',
  });
  assert.equal(completedPreparationSchedule.status, 200);
  const electionOpening = rwandaWallTime(Date.now() - 2 * 60 * 1000);
  const electionClosing = rwandaWallTime(Date.now() + 60 * 60 * 1000);
  const savedElectionSchedule = await saveSchedule('election', {
    name: '2026 Lofa Students Association Election',
    openDate: electionOpening.date,
    openTime: electionOpening.time,
    closeDate: electionClosing.date,
    closeTime: electionClosing.time,
    timezone: 'Africa/Kigali',
  });
  assert.equal(savedElectionSchedule.status, 200);
  assert.equal((await savedElectionSchedule.json()).status, 'Open');
  const automaticallyOpenElection = await request('/api/elections', { token: loginBody.token }).then(response => response.json())
    .then(elections => elections.find(election => election.id === 1));
  assert.equal(automaticallyOpenElection.status, 'Open');

  const voterVerification = await request('/api/public/voting/verify', {
    method: 'POST',
    body: { membershipId: 'LSA-2026-001', email: 'mary@example.com', dateOfBirth: '1998-02-14' },
  });
  assert.equal(voterVerification.status, 200);
  const voterVerificationBody = await voterVerification.json();
  assert.equal(voterVerificationBody.election.id, 1);
  assert.equal(voterVerificationBody.positions.length, 3);
  const incompleteBallot = await request('/api/public/voting/submit', {
    method: 'POST',
    token: voterVerificationBody.token,
    body: { selections: { 1: 1 } },
  });
  assert.equal(incompleteBallot.status, 400);
  const completeBallot = await request('/api/public/voting/submit', {
    method: 'POST',
    token: voterVerificationBody.token,
    body: { selections: { 1: 1, 2: 3, 3: 4 } },
  });
  assert.equal(completeBallot.status, 201);
  assert.ok((await completeBallot.json()).receipt);
  assert.equal((await request('/api/candidates/3', {
    method: 'DELETE',
    token: loginBody.token,
  })).status, 409);
  assert.equal((await request('/api/public/voting/verify', {
    method: 'POST',
    body: { membershipId: 'LSA-2026-001', email: 'mary@example.com', dateOfBirth: '1998-02-14' },
  })).status, 409);
  assert.equal((await request('/api/elections/1', {
    method: 'PUT',
    token: loginBody.token,
    body: { testOnly: true },
  })).status, 409);

  assert.equal((await request('/api/members/1', {
    method: 'DELETE',
    token: loginBody.token,
  })).status, 409);
  const deactivateMember = await request('/api/members/2', {
    method: 'PUT',
    token: loginBody.token,
    body: { status: 'Deactivated' },
  });
  assert.equal(deactivateMember.status, 200);
  assert.equal((await request('/api/members/2', { method: 'DELETE' })).status, 401);
  assert.equal((await request('/api/members/2', {
    method: 'DELETE',
    token: loginBody.token,
  })).status, 204);

  const temporaryRegistrationElectionResponse = await request('/api/elections', {
    method: 'POST',
    token: loginBody.token,
    body: { name: 'Temporary Registration Election' },
  });
  assert.equal(temporaryRegistrationElectionResponse.status, 201);
  const temporaryRegistrationElection = await temporaryRegistrationElectionResponse.json();
  assert.equal((await saveSchedule('registration', { ...registrationSchedule, electionId: temporaryRegistrationElection.id })).status, 200);
  const afterDeletionApplication = await request(`/api/public/member-applications?electionId=${temporaryRegistrationElection.id}`, {
    method: 'POST',
    body: {
      name: 'Member After Deletion',
      gender: 'Male',
      dateOfBirth: '1996-08-20',
      phone: '+231 770 999 111',
      email: 'afterdelete@example.com',
      county: 'Lofa',
      district: 'Voinjama',
      institution: 'University of Liberia',
    },
  });
  assert.equal(afterDeletionApplication.status, 201);
  const afterDeletionBody = await afterDeletionApplication.json();
  assert.match(afterDeletionBody.reference, /00004$/);
  assert.equal((await request(`/api/elections/${temporaryRegistrationElection.id}`, {
    method: 'DELETE',
    token: loginBody.token,
  })).status, 204);
  const membersAfterDeletion = await request('/api/members', { token: loginBody.token }).then(r => r.json());
  assert.ok(membersAfterDeletion.some(member => member.id === 4));

  const newPosition = await request('/api/positions', {
    method: 'POST',
    token: loginBody.token,
    body: { name: 'Temporary Position', order: 4, selection: 'One candidate', status: 'Active' },
  });
  assert.equal(newPosition.status, 201);
  const temporaryPosition = await newPosition.json();
  const updatedPosition = await request(`/api/positions/${temporaryPosition.id}`, {
    method: 'PUT',
    token: loginBody.token,
    body: { name: 'Updated Temporary Position', order: 4, selection: 'Multiple candidates', status: 'Inactive' },
  });
  assert.equal(updatedPosition.status, 200);
  assert.equal((await updatedPosition.json()).selection, 'Multiple candidates');
  const temporaryCandidateForm = new FormData();
  temporaryCandidateForm.set('membershipId', 'LSA-2026-001');
  temporaryCandidateForm.set('positionId', String(temporaryPosition.id));
  temporaryCandidateForm.set('declaration', 'true');
  const temporaryCandidate = await request('/api/candidates', {
    method: 'POST',
    token: loginBody.token,
    body: temporaryCandidateForm,
  });
  assert.equal(temporaryCandidate.status, 201);
  const temporaryCandidateBody = await temporaryCandidate.json();
  assert.equal((await request(`/api/candidates/${temporaryCandidateBody.id}`, {
    method: 'DELETE',
    token: loginBody.token,
  })).status, 204);
  assert.equal((await request(`/api/positions/${temporaryPosition.id}`, {
    method: 'DELETE',
    token: loginBody.token,
  })).status, 204);
  const deletedRegistrationSchedule = await request('/api/election-schedules/registration', {
    method: 'DELETE',
    token: loginBody.token,
  });
  assert.equal(deletedRegistrationSchedule.status, 200);
  assert.equal((await deletedRegistrationSchedule.json()).status, 'Draft');

  const createdElection = await request('/api/elections', {
    method: 'POST',
    token: loginBody.token,
    body: { name: 'Election Records Test', startDate: '2027-01-01', endDate: '2027-01-02' },
  });
  assert.equal(createdElection.status, 201);
  let createdElectionBody = await createdElection.json();
  assert.equal(createdElectionBody.status, 'Scheduled');
  const editedElection = await request(`/api/elections/${createdElectionBody.id}`, {
    method: 'PUT',
    token: loginBody.token,
    body: { name: 'Election Records Test Updated' },
  });
  assert.equal(editedElection.status, 200);
  createdElectionBody = await editedElection.json();
  assert.equal(createdElectionBody.name, 'Election Records Test Updated');
  const electionExport = await request(`/api/elections/${createdElectionBody.id}/export`, { token: loginBody.token });
  assert.equal(electionExport.status, 200);
  assert.match(electionExport.headers.get('content-type'), /text\/csv/);
  assert.match(await electionExport.text(), /Election Records Test/);

  const duplicatedElection = await request(`/api/elections/${createdElectionBody.id}/duplicate`, {
    method: 'POST',
    token: loginBody.token,
  });
  assert.equal(duplicatedElection.status, 201);
  const duplicatedElectionBody = await duplicatedElection.json();
  assert.notEqual(duplicatedElectionBody.id, createdElectionBody.id);
  assert.equal(duplicatedElectionBody.status, 'Draft');
  assert.equal(duplicatedElectionBody.published, false);
  assert.equal(duplicatedElectionBody.certified, false);
  assert.equal((await request(`/api/elections/${duplicatedElectionBody.id}`, {
    method: 'DELETE',
    token: loginBody.token,
  })).status, 204);
  assert.equal((await request(`/api/elections/${createdElectionBody.id}`, {
    method: 'DELETE',
    token: loginBody.token,
  })).status, 204);
  const electionsAfterDelete = await request('/api/elections', { token: loginBody.token }).then(response => response.json());
  assert.equal(electionsAfterDelete.some(election => election.id === createdElectionBody.id), false);
  assert.equal((await request(`/api/elections/${createdElectionBody.id}`, {
    method: 'DELETE',
    token: loginBody.token,
  })).status, 404);

  const publishedElection = await request('/api/elections', {
    method: 'POST',
    token: loginBody.token,
    body: { name: 'Published Election Test', startDate: '2027-01-01', endDate: '2027-01-02' },
  }).then(response => response.json());
  const directPublishAttempt = await request(`/api/elections/${publishedElection.id}`, {
    method: 'PUT',
    token: loginBody.token,
    body: { status: 'Published', published: true, certified: true },
  });
  assert.equal(directPublishAttempt.status, 400);
  assert.equal((await request(`/api/elections/${publishedElection.id}/certify`, {
    method: 'POST',
    token: loginBody.token,
  })).status, 409);
  assert.equal((await request(`/api/elections/${publishedElection.id}/publish`, {
    method: 'POST',
    token: loginBody.token,
  })).status, 409);
  assert.equal((await request(`/api/elections/${publishedElection.id}`, {
    method: 'DELETE',
    token: loginBody.token,
  })).status, 204);
  assert.equal((await request(`/api/elections/${publishedElection.id}`, {
    method: 'PUT',
    token: loginBody.token,
    body: { testOnly: true },
  })).status, 404);

  const invalidTestElection = await request('/api/elections', {
    method: 'POST',
    token: loginBody.token,
    body: { name: 'Invalid Published Test Election', status: 'Published', testOnly: true },
  });
  assert.equal(invalidTestElection.status, 400);
  const testElectionResponse = await request('/api/elections', {
    method: 'POST',
    token: loginBody.token,
    body: { name: 'Development Mode Test Election', startDate: '2027-01-01', endDate: '2027-01-02', testOnly: true },
  });
  assert.equal(testElectionResponse.status, 201);
  const testElection = await testElectionResponse.json();
  assert.equal(testElection.testOnly, true);
  const scheduledTestElection = await request('/api/election-schedules/registration', {
    method: 'PUT',
    token: loginBody.token,
    body: {
      electionId: testElection.id,
      openDate: offsetDate(20),
      openTime: '08:00',
      closeDate: offsetDate(21),
      closeTime: '17:00',
      timezone: 'Africa/Kigali',
    },
  });
  assert.equal(scheduledTestElection.status, 200);
  assert.equal((await request(`/api/elections/${testElection.id}`, {
    method: 'DELETE',
    token: loginBody.token,
  })).status, 409);
  const reenabledSettings = await request('/api/settings', {
    method: 'PUT',
    token: loginBody.token,
    body: { developmentMode: true },
  });
  assert.equal(reenabledSettings.status, 200);
  assert.equal((await reenabledSettings.json()).developmentMode, true);
  assert.equal((await request(`/api/elections/${testElection.id}`, {
    method: 'DELETE',
    token: loginBody.token,
  })).status, 204);
  assert.equal((await request('/api/elections', { token: loginBody.token }).then(response => response.json()))
    .some(election => election.id === testElection.id), false);

  const scopedElectionResponse = await request('/api/elections', {
    method: 'POST',
    token: loginBody.token,
    body: { name: 'Election Scoped Schedule Test' },
  });
  assert.equal(scopedElectionResponse.status, 201);
  const scopedElection = await scopedElectionResponse.json();
  assert.equal(scopedElection.startDate, '');
  const incompleteRegistration = await request('/api/election-schedules/registration', {
    method: 'PUT',
    token: loginBody.token,
    body: {
      electionId: scopedElection.id,
      openDate: offsetDate(1),
      openTime: '08:00',
      closeDate: '',
      closeTime: '17:00',
      timezone: 'Africa/Kigali',
    },
  });
  assert.equal(incompleteRegistration.status, 400);
  const dateOnlyRegistration = await request('/api/election-schedules/registration', {
    method: 'PUT',
    token: loginBody.token,
    body: {
      electionId: scopedElection.id,
      openDate: offsetDate(1),
      openTime: '',
      closeDate: offsetDate(2),
      closeTime: '',
      timezone: 'Africa/Kigali',
    },
  });
  assert.equal(dateOnlyRegistration.status, 200);
  const reversedRegistration = await request('/api/election-schedules/registration', {
    method: 'PUT',
    token: loginBody.token,
    body: {
      electionId: scopedElection.id,
      openDate: offsetDate(1),
      openTime: '18:59',
      closeDate: offsetDate(1),
      closeTime: '18:03',
      timezone: 'Africa/Kigali',
    },
  });
  assert.equal(reversedRegistration.status, 400);
  const scopedSchedule = await request('/api/election-schedules/registration', {
    method: 'PUT',
    token: loginBody.token,
    body: {
      electionId: scopedElection.id,
      openDate: offsetDate(1),
      openTime: '08:00',
      closeDate: offsetDate(2),
      closeTime: '17:00',
      timezone: 'Africa/Kigali',
    },
  });
  assert.equal(scopedSchedule.status, 200);
  assert.equal((await saveSchedule('candidate', {
    electionId: scopedElection.id,
    openDate: offsetDate(5),
    openTime: '08:00',
    closeDate: offsetDate(6),
    closeTime: '17:00',
    timezone: 'Africa/Kigali',
  })).status, 200);
  const incompletePreparationVoting = await request('/api/election-schedules/preparation-voting', {
    method: 'PUT',
    token: loginBody.token,
    body: {
      electionId: scopedElection.id,
      preparation: { openDate: offsetDate(7), openTime: '08:00', closeDate: '', closeTime: '17:00', timezone: 'Africa/Kigali' },
      voting: { openDate: offsetDate(9), openTime: '08:00', closeDate: offsetDate(10), closeTime: '17:00', timezone: 'Africa/Kigali' },
    },
  });
  assert.equal(incompletePreparationVoting.status, 400);
  const dateOnlyPreparationVoting = await request('/api/election-schedules/preparation-voting', {
    method: 'PUT',
    token: loginBody.token,
    body: {
      electionId: scopedElection.id,
      preparation: { openDate: offsetDate(7), openTime: '08:00', closeDate: offsetDate(8), closeTime: '', timezone: 'Africa/Kigali' },
      voting: { openDate: offsetDate(9), openTime: '', closeDate: offsetDate(10), closeTime: '17:00', timezone: 'Africa/Kigali' },
    },
  });
  assert.equal(dateOnlyPreparationVoting.status, 200);
  const preparationVoting = await request('/api/election-schedules/preparation-voting', {
    method: 'PUT',
    token: loginBody.token,
    body: {
      electionId: scopedElection.id,
      preparation: { openDate: offsetDate(7), openTime: '08:00', closeDate: offsetDate(8), closeTime: '17:00', timezone: 'Africa/Kigali' },
      voting: { openDate: offsetDate(9), openTime: '08:00', closeDate: offsetDate(10), closeTime: '17:00', timezone: 'Africa/Kigali' },
    },
  });
  assert.equal(preparationVoting.status, 200);
  const preparationVotingBody = await preparationVoting.json();
  assert.equal(preparationVotingBody.preparation.electionId, scopedElection.id);
  assert.equal(preparationVotingBody.voting.electionId, scopedElection.id);
  const adminElectionResults = await request(`/api/elections/${scopedElection.id}/results`, { token: loginBody.token });
  assert.equal(adminElectionResults.status, 200);
  assert.equal((await request(`/api/elections/${scopedElection.id}/schedules/registration/extend`, {
    method: 'PATCH',
    token: loginBody.token,
    body: { closeDate: offsetDate(2), closeTime: '17:00' },
  })).status, 400);
  const extendedSchedule = await request(`/api/elections/${scopedElection.id}/schedules/registration/extend`, {
    method: 'PATCH',
    token: loginBody.token,
    body: { closeDate: offsetDate(3), closeTime: '18:30' },
  });
  assert.equal(extendedSchedule.status, 200);
  assert.equal((await extendedSchedule.json()).closeDate, offsetDate(3));
  const allSchedules = await request('/api/election-schedules', { token: loginBody.token }).then(response => response.json());
  assert.equal(allSchedules[String(scopedElection.id)].registration.closeDate, offsetDate(3));
  assert.equal(allSchedules['1'].registration.status, 'Draft');
  const auditEntries = await request('/api/audit', { token: loginBody.token }).then(response => response.json());
  assert.ok(auditEntries.some(entry => entry.action.includes(`registration period extended for election ${scopedElection.name}`)));
  const votingExtension = await request('/api/elections/1/schedules/voting/extend', {
    method: 'PATCH',
    token: loginBody.token,
    body: { closeDate: offsetDate(4), closeTime: '19:00' },
  });
  assert.equal(votingExtension.status, 200);
  const extendedElection = await request('/api/elections', { token: loginBody.token }).then(response => response.json())
    .then(elections => elections.find(election => election.id === 1));
  assert.equal(extendedElection.endDate, `${offsetDate(4)}T19:00`);

  const memberReport = await request('/api/reports/member-registration/export?format=csv', { token: loginBody.token });
  assert.equal(memberReport.status, 200);
  assert.match(memberReport.headers.get('content-type'), /text\/csv/);
  assert.match(await memberReport.text(), /Verified Test Member/);
  const candidateReport = await request('/api/reports/approved-candidates/export?format=csv', { token: loginBody.token });
  assert.equal(candidateReport.status, 200);
  assert.match(await candidateReport.text(), /Community Unity Party/);
  const printableReport = await request('/api/reports/voter-turnout/export?format=pdf', { token: loginBody.token });
  assert.equal(printableReport.status, 200);
  assert.match(printableReport.headers.get('content-type'), /text\/html/);
  assert.match(await printableReport.text(), /Voter turnout/);
  assert.equal((await request('/api/reports/not-a-report/export?format=csv', { token: loginBody.token })).status, 404);
  for (const type of [
    'member-registration',
    'approved-candidates',
    'election-participation',
    'live-election',
    'final-election-results',
    'candidate-performance',
    'position-by-position-results',
    'voter-turnout',
    'election-audit',
  ]) {
    const report = await request(`/api/reports/${type}`, { token: loginBody.token });
    assert.equal(report.status, 200, `${type} report data`);
    const reportData = await report.json();
    assert.ok(reportData.columns.length, `${type} report columns`);
    const csv = await request(`/api/reports/${type}/export?format=excel`, { token: loginBody.token });
    assert.equal(csv.status, 200, `${type} Excel export`);
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    const pdf = await request(`/api/reports/${type}/export?format=pdf`, { token: loginBody.token });
    assert.equal(pdf.status, 200, `${type} printable export`);
    assert.match(pdf.headers.get('content-type'), /text\/html/);
  }
});

test('production mode does not start with a seeded election', async t => {
  const port = 5068;
  const child = spawn(process.execPath, ['server.cjs'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(port), DATABASE_URL: '', JWT_SECRET: 'test-secret', TZ: 'UTC', NODE_ENV: 'production' },
    stdio: 'inherit',
  });
  t.after(() => child.kill());

  await waitForServer(port, child);
  const login = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@lofa.org', password: 'Admin@123' }),
  });
  assert.equal(login.status, 200);
  const loginBody = await login.json();
  const elections = await fetch(`http://127.0.0.1:${port}/api/elections`, {
    headers: { Authorization: `Bearer ${loginBody.token}` },
  }).then(response => response.json());
  assert.deepEqual(elections, []);
});

