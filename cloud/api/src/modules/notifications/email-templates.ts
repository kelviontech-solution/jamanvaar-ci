/**
 * Plain, instructional HTML — the owner has no dedicated "click to set your
 * password" web page in the current architecture (the Restaurant Admin app
 * is where the activation token is redeemed, via its "Connect to JAMANVAAR
 * Cloud" panel), so these emails tell the recipient exactly what to open and
 * what to paste rather than a magic link.
 */

export const esc = (v: string): string => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function restaurantIdRecoveryEmail(rows: Array<{name: string; restaurantCode: string | null}>) {
  return { subject: 'Your JAMANVAAR Restaurant IDs', html: `<h2>Your JAMANVAAR restaurants</h2><p>Someone requested the Restaurant IDs linked to this owner email. Use these IDs on the official JAMANVAAR sign-in page. No password or activation key is included.</p><ul>${rows.map(row => `<li>${esc(row.name)}: <strong>${esc(row.restaurantCode || 'Contact your platform administrator for the legacy Restaurant ID')}</strong></li>`).join('')}</ul><p>If you did not request this email, you can ignore it. Your account was not changed.</p>` };
}

/**
 * The owner's first email: the Restaurant ID (which every terminal asks for before it will accept a key), the login email, and
 * EITHER the first password Super Admin chose (the owner should change it after first sign-in) OR an invitation token to set one.
 */
export function ownerInviteEmail(params: {
  restaurantName: string;
  ownerName: string;
  email: string;
  restaurantCode?: string | null;
  /** The first password, when Super Admin set one at onboarding. */
  initialPassword?: string;
  phonePasswordSetup?: boolean;
  /** The one-time invitation token, when the owner sets their own password. */
  activationToken?: string;
  /** Opens the Restaurant Admin app's set-password screen with the restaurant, email and token already filled in. */
  setupLink?: string;
  expiresAt?: Date;
  /** The default Staff Mode PIN seeded for this restaurant's first "Manager" staff member — the PIN a kiosk's
   *  Staff Mode (or any manager-override prompt) accepts until the owner changes it from Staff & Roles. */
  defaultStaffPin?: string;
}): { subject: string; html: string } {
  const expiry = params.expiresAt ? params.expiresAt.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  const mono = 'font-family: monospace; font-size: 16px; background: #f3f6f9; padding: 2px 6px; border-radius: 4px;';
  const rows = [
    params.restaurantCode ? `<li>Restaurant ID: <strong style="${mono}">${esc(params.restaurantCode)}</strong></li>` : '',
    `<li>Login email: <strong>${esc(params.email)}</strong></li>`,
    params.initialPassword ? `<li>First-time password: <strong style="${mono}">${esc(params.initialPassword)}</strong></li>` : '',
    !params.initialPassword && params.activationToken ? `<li>Invitation token: <strong style="${mono}">${esc(params.activationToken)}</strong></li>` : '',
    params.defaultStaffPin ? `<li>Staff Mode PIN (Manager): <strong style="${mono}">${esc(params.defaultStaffPin)}</strong> — used on kiosk/POS terminals for manager actions like printer setup or discounts. Change it anytime from Staff &amp; Roles.</li>` : ''
  ].join('');
  const steps = params.phonePasswordSetup
    ? `<p>Open any JAMANVAAR app and sign in with your registered email or Jaman ID and the temporary phone-number password above. Enter that app's activation key, then choose a strong new password. <strong>This password change happens once for your whole restaurant account.</strong> Use your new password in every app afterward. Restaurant Admin asks for its activation key only once per restaurant; later phones and laptops use your email or Jaman ID and your new password.</p>`
    : params.initialPassword
    ? `<p>Open the Restaurant Admin app, choose &ldquo;Restaurant Owner? Sign in with your JAMANVAAR Cloud account&rdquo;, and sign in with the details above. <strong>Please change this password after your first sign-in.</strong></p>`
    : params.setupLink
      ? `<p style="margin: 22px 0;"><a href="${esc(params.setupLink)}" style="background: #e8650f; color: #ffffff; padding: 12px 22px; border-radius: 10px; text-decoration: none; font-weight: bold; display: inline-block;">Set your password</a></p><p>Click the button on this device to choose your password. If the button does not open, open the Restaurant Admin app, choose &ldquo;First time? Activate account&rdquo;, and enter the details above.</p>`
      : `<p>Open the Restaurant Admin app and choose &ldquo;First time? Activate account&rdquo;, then enter the details above.</p>`;
  return {
    subject: `Your JAMANVAAR account for ${params.restaurantName}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #0b253a;">
        <h2 style="color: #0b253a;">Welcome to JAMANVAAR, ${esc(params.ownerName)}</h2>
        <p>Your restaurant <strong>${esc(params.restaurantName)}</strong> has been set up on JAMANVAAR Cloud. Your details:</p>
        <ul style="line-height: 1.9;">${rows}</ul>
        ${steps}
        <p style="color: #7a8b9e; font-size: 13px;">Your terminals (POS, Captain, Kitchen Display, Kiosk) ask for the Restaurant ID together with an activation key that your onboarding contact will give you. Keep this email private.${expiry && !params.initialPassword ? ` The invitation token expires on ${expiry}; if it does, ask your onboarding contact to resend it.` : ''}</p>
      </div>
    `
  };
}

/** Sent on request — from onboarding once keys are provisioned, or a Super Admin's "Email to owner"
 *  action on a single key — so an owner doesn't have to be relayed a code by phone/WhatsApp. */
export function activationKeysEmail(params: {
  restaurantName: string;
  ownerName: string;
  restaurantCode?: string | null;
  keys: Array<{ deviceTypeLabel: string; code: string; expiresAt: Date; neverExpires?: boolean }>;
}): { subject: string; html: string } {
  const mono = 'font-family: monospace; font-size: 16px; background: #f3f6f9; padding: 2px 6px; border-radius: 4px;';
  const plural = params.keys.length > 1;
  const rows = params.keys
    .map((k) => {
      const expiry = k.neverExpires ? 'never expires; Restaurant Admin activation is once per restaurant' : 'expires ' + k.expiresAt.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
      return `<li>${esc(k.deviceTypeLabel)}: <strong style="${mono}">${esc(k.code)}</strong> <span style="color:#7a8b9e;font-size:12px;">(${expiry})</span></li>`;
    })
    .join('');
  return {
    subject: plural
      ? `Your JAMANVAAR device activation keys for ${params.restaurantName}`
      : `Your JAMANVAAR activation key for ${params.restaurantName}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #0b253a;">
        <h2 style="color: #0b253a;">Device activation ${plural ? 'keys' : 'key'}, ${esc(params.ownerName)}</h2>
        <p>${plural ? 'These keys are' : 'This key is'} for <strong>${esc(params.restaurantName)}</strong>${params.restaurantCode ? ` (Restaurant ID: <strong style="${mono}">${esc(params.restaurantCode)}</strong>)` : ''}. Enter the matching key on each terminal's activation screen.</p>
        <ul style="line-height: 1.9;">${rows}</ul>
        <p style="color: #7a8b9e; font-size: 13px;">Each key is single-use and can only be redeemed once. Keep this email private.</p>
      </div>
    `
  };
}

/** Sent when Super Admin resets a restaurant's kiosk/POS Staff Mode PIN on the owner's behalf --
 *  the one reset path for a Kiosk-only restaurant, whose own console isn't allowed to do this
 *  itself (security-audit CRIT-01, see entity-authority.ts). */
export function staffPinResetEmail(params: { restaurantName: string; ownerName: string; staffName: string; pin: string }): { subject: string; html: string } {
  const mono = 'font-family: monospace; font-size: 28px; letter-spacing: 6px; font-weight: bold; background: #f3f6f9; padding: 10px 18px; border-radius: 10px;';
  return {
    subject: `New Staff Mode PIN for ${params.restaurantName}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #0b253a;">
        <h2 style="color: #0b253a;">Staff PIN reset, ${esc(params.ownerName)}</h2>
        <p>JAMANVAAR Platform Support reset the Staff Mode PIN for <strong>${esc(params.staffName)}</strong> at <strong>${esc(params.restaurantName)}</strong>. The previous PIN no longer works.</p>
        <p style="text-align: center; margin: 24px 0;">
          <span style="${mono}">${esc(params.pin)}</span>
        </p>
        <p style="color: #7a8b9e; font-size: 13px;">Used on kiosk/POS terminals for manager actions like printer setup, discounts or approvals. If you did not request this, contact KELVIONTECH Platform Support.</p>
      </div>
    `
  };
}

export function platformTeamInviteEmail(params: {
  inviteeName: string;
  email: string;
  role: string;
  activationToken: string;
  activationUrl: string;
  expiresAt: Date;
}): { subject: string; html: string } {
  const expiry = params.expiresAt.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
  return {
    subject: 'You have been invited to the JAMANVAAR Platform Control Center',
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #0b253a;">
        <h2 style="color: #0b253a;">Welcome to the team, ${esc(params.inviteeName)}</h2>
        <p>You've been invited to the JAMANVAAR Platform Control Center as <strong>${esc(params.role.replace(/_/g, ' '))}</strong>.</p>
        <p style="text-align: center; margin: 24px 0;">
          <a href="${params.activationUrl}" style="background: #E66817; color: #fff; padding: 12px 24px; border-radius: 8px; text-decoration: none; font-weight: bold; display: inline-block;">Activate Your Account</a>
        </p>
        <p style="color: #7a8b9e; font-size: 12px;">Or open this link: <a href="${params.activationUrl}">${params.activationUrl}</a></p>
        <p style="color: #7a8b9e; font-size: 13px;">Login email: <strong>${esc(params.email)}</strong>. This invitation link expires on ${expiry}. If it expires, ask a Platform Owner to resend it.</p>
      </div>
    `
  };
}

export function resendInviteEmail(params: {
  restaurantName: string;
  ownerName: string;
  email: string;
  activationToken: string;
  expiresAt: Date;
}): { subject: string; html: string } {
  const expiry = params.expiresAt.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
  return {
    subject: `Your new JAMANVAAR activation code for ${params.restaurantName}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #0b253a;">
        <h2 style="color: #0b253a;">Here's a fresh invitation, ${esc(params.ownerName)}</h2>
        <p>Your previous invitation for <strong>${esc(params.restaurantName)}</strong> has been replaced with a new one — the old link/token no longer works.</p>
        <ol>
          <li>Open the Restaurant Admin app for your restaurant.</li>
          <li>Choose &ldquo;Restaurant Owner? Sign in with your JAMANVAAR Cloud account&rdquo; on the login screen, then &ldquo;First time? Set your password&rdquo;.</li>
          <li>Use this login email: <strong>${esc(params.email)}</strong></li>
          <li>Use this invitation token: <strong style="font-family: monospace; font-size: 16px;">${params.activationToken}</strong></li>
        </ol>
        <p style="color: #7a8b9e; font-size: 13px;">This invitation token expires on ${expiry}.</p>
      </div>
    `
  };
}

/** Sent only when a device is released from somewhere other than the device itself (DEVICES-01) — a release the owner performs at the terminal, as themselves, needs no email about their own action. */
export function deviceReleasedEmail(params: { fullName: string; deviceName: string; deviceType: string }): { subject: string; html: string } {
  return {
    subject: `A terminal was disconnected from your JAMANVAAR account`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #0b253a;">
        <h2 style="color: #0b253a;">Terminal disconnected</h2>
        <p>Hi ${esc(params.fullName)}, the ${esc(params.deviceType)} terminal &ldquo;${esc(params.deviceName)}&rdquo; was just disconnected from your restaurant from a different device than the one it was released on. It no longer has access to your restaurant's data and will show its activation screen next time it connects.</p>
        <p style="color: #7a8b9e; font-size: 13px;">If you did not do this, contact JAMANVAAR support right away &mdash; someone else with access to your account may have released it.</p>
      </div>
    `
  };
}

export function passwordResetOtpEmail(params: { fullName: string; otp: string; minutesValid: number }): { subject: string; html: string } {
  return {
    subject: 'Your JAMANVAAR password reset code',
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #0b253a;">
        <h2 style="color: #0b253a;">Reset your password</h2>
        <p>Hi ${esc(params.fullName)}, enter this code on the JAMANVAAR recovery page to verify your email. Then choose and confirm a new password:</p>
        <p style="text-align: center; margin: 24px 0;">
          <span style="font-family: monospace; font-size: 32px; letter-spacing: 8px; font-weight: bold; background: #FFF4ED; border: 1px solid #FDBA74; border-radius: 10px; padding: 12px 20px; display: inline-block;">${params.otp}</span>
        </p>
        <p style="color: #7a8b9e; font-size: 13px;">This code works once and expires in ${params.minutesValid} minutes. You can request a new code after 60 seconds using &ldquo;Send a new code&rdquo; on the recovery page. A new code replaces the previous one; use the latest email. After verification, you have up to 5 minutes to set your password. If you did not ask to reset your password, ignore this email &mdash; your password has not changed.</p>
      </div>
    `
  };
}

/** #16: verifying an alternate recovery mailbox before it can ever be used to regain account access. */
export function recoveryEmailOtpEmail(params: { fullName: string; otp: string; minutesValid: number }): { subject: string; html: string } {
  return {
    subject: 'Verify your JAMANVAAR recovery email',
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #0b253a;">
        <h2 style="color: #0b253a;">Verify this recovery email</h2>
        <p>Hi ${esc(params.fullName)}, use this code to confirm this mailbox as the recovery address for your JAMANVAAR account:</p>
        <p style="text-align: center; margin: 24px 0;">
          <span style="font-family: monospace; font-size: 32px; letter-spacing: 8px; font-weight: bold; background: #FFF4ED; border: 1px solid #FDBA74; border-radius: 10px; padding: 12px 20px; display: inline-block;">${params.otp}</span>
        </p>
        <p style="color: #7a8b9e; font-size: 13px;">The code works once and expires in ${params.minutesValid} minutes. Once verified, this address can receive a password-reset code if your main login email is ever unreachable. If you did not request this, ignore this email.</p>
      </div>
    `
  };
}

export function platformLoginOtpEmail(params: { fullName: string; otp: string; minutesValid: number }): { subject: string; html: string } {
  return {
    subject: 'Your JAMANVAAR Super Admin sign-in code',
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #0b253a;">
        <h2 style="color: #0b253a;">Confirm it's you</h2>
        <p>Hi ${esc(params.fullName)}, someone is signing in to JAMANVAAR Platform Control with your account. Enter this code to continue:</p>
        <p style="text-align: center; margin: 24px 0;">
          <span style="font-family: monospace; font-size: 32px; letter-spacing: 8px; font-weight: bold; background: #FFF4ED; border: 1px solid #FDBA74; border-radius: 10px; padding: 12px 20px; display: inline-block;">${params.otp}</span>
        </p>
        <p style="color: #7a8b9e; font-size: 13px;">The code works once and expires in ${params.minutesValid} minutes. If this wasn't you, ignore this email and consider changing your password &mdash; no access was granted without it.</p>
      </div>
    `
  };
}
