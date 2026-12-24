/** Shown wherever a guest types their name or number: what it is used for, and where to read more (DPDP Act notice). */
export const PrivacyNote = ({ purpose }: { purpose: string }) => (
  <p className="privacy-note">
    The restaurant uses these details for {purpose}.{' '}
    <a href="https://jamanvar.kelviontech.in/privacy-policy" target="_blank" rel="noopener noreferrer">Privacy policy</a>
  </p>
);
