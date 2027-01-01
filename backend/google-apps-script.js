function doPost(event) {
  const properties = PropertiesService.getScriptProperties();
  const expectedSecret = properties.getProperty('GMAIL_RELAY_SECRET') || '';
  let request;
  try {
    request = JSON.parse(event.postData.contents);
  } catch {
    return output({ ok: false, error: 'invalid_request' });
  }
  if (!request || typeof request !== 'object') return output({ ok: false, error: 'invalid_request' });
  if (!expectedSecret || !constantTimeEquals(String(request.secret || ''), expectedSecret)) {
    return output({ ok: false, error: 'unauthorized' });
  }

  const senderEmail = properties.getProperty('GMAIL_SENDER_EMAIL') || '';
  if (request.action === 'verify') return output({ ok: true, email: senderEmail, supportsOtp: true });
  if (request.action !== 'send' && request.action !== 'send_otp') return output({ ok: false, error: 'invalid_action' });

  const recipient = String(request.to || '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    return output({ ok: false, error: 'invalid_recipient' });
  }
  if (request.action === 'send_otp') {
    const code = String(request.code || '');
    if (!/^\d{8}$/.test(code)) return output({ ok: false, error: 'invalid_otp' });
    try {
      GmailApp.sendEmail(
        recipient,
        'Your Lofa administrator sign-in code',
        `Your 8-digit sign-in verification code is: ${code}\n\nIt expires in 5 minutes. If you did not attempt to sign in, you can ignore this email.`,
        { name: 'Lofa Students Association Elections' }
      );
    } catch {
      return output({ ok: false, error: 'send_failed' });
    }
    return output({ ok: true });
  }

  const resetUrl = String(request.resetUrl || '');
  if (!/^https:\/\/lof-a-election\.vercel\.app\/reset-password\?token=[a-f0-9]{64}$/.test(resetUrl)) {
    return output({ ok: false, error: 'invalid_reset_link' });
  }

  try {
    GmailApp.sendEmail(
      recipient,
      'Reset your administrator password',
      `A password reset was requested for your administrator account. Use this link within 30 minutes:\n\n${resetUrl}\n\nIf you did not request this, you can ignore this email.`,
      { name: 'Lofa Students Association Elections' }
    );
  } catch {
    return output({ ok: false, error: 'send_failed' });
  }
  return output({ ok: true });
}

function output(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}

function constantTimeEquals(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}
