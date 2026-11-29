// Configuration accepts only E164 digits (optional +); never strip punctuation.
export function parseLivePilotAllowlist(value: string): string {
  if (value === '') return '';
  const items = value.split(',').map((item) => item.trim());
  if (items.some((item) => !/^\+?[1-9][0-9]{1,14}$/.test(item))) {
    throw new Error('INVALID_LIVE_PILOT_WA_ALLOWLIST');
  }
  return [...new Set(items.map((item) => item.replace(/^\+/, '')))].join(',');
}

export function canonicalPilotAddress(address: string): string | null {
  const phone = address.replace(/@(c\.us|s\.whatsapp\.net)$/, '');
  return /^\+?[1-9][0-9]{1,14}$/.test(phone) ? phone.replace(/^\+/, '') : null;
}

export function pilotRecipientAllowed(value: string | undefined, address: string): boolean {
  const allowlist = parseLivePilotAllowlist(value ?? '');
  if (allowlist === '') return true;
  const phone = canonicalPilotAddress(address);
  return phone !== null && allowlist.split(',').includes(phone);
}
