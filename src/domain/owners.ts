export const ACTIVE_OWNER_CODES = ['Mukter', 'Own'] as const;
export type OwnerCode = (typeof ACTIVE_OWNER_CODES)[number];

export function isActiveOwner(code: string): boolean {
  return (ACTIVE_OWNER_CODES as readonly string[]).includes(code);
}

export function ownerForCode(code: string): OwnerCode | null {
  return isActiveOwner(code) ? (code as OwnerCode) : null;
}
