import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('Phase 5: inviting a second Platform Owner is possible from the UI', () => {
  const src = readFileSync(join(__dirname, '../pages/Team/InviteTeammateModal.tsx'), 'utf8');

  it('PLATFORM_OWNER is a role option, shown only when the acting user can actually grant it', () => {
    expect(src).toMatch(/\{ role: 'PLATFORM_OWNER', label: 'Platform Owner'.*ownerOnly: true \}/);
    expect(src).toMatch(/const roleOptions = ROLE_OPTIONS\.filter\(\(opt\) => !opt\.ownerOnly \|\| canInviteOwner\);/);
  });

  it('TeamPage only allows it for an acting Platform Owner, matching the API\'s own gate', () => {
    const team = readFileSync(join(__dirname, '../pages/Team/TeamPage.tsx'), 'utf8');
    expect(team).toMatch(/canInviteOwner=\{currentUser\?\.role === 'PLATFORM_OWNER'\}/);
  });
});

describe('Phase 5: changing your own password requires confirming it', () => {
  const src = readFileSync(join(__dirname, '../pages/Profile/ProfilePage.tsx'), 'utf8');

  it('has a confirm-password field and checks it matches before submitting', () => {
    expect(src).toMatch(/Confirm new password/);
    expect(src).toMatch(/if \(newPassword !== confirmNewPassword\) \{/);
    expect(src).toMatch(/disabled=\{submitting \|\| \(confirmNewPassword\.length > 0 && newPassword !== confirmNewPassword\)\}/);
  });
});
