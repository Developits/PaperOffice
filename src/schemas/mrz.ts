const WEIGHTS = [7, 3, 1] as const;

function charValue(char: string): number {
  if (char >= '0' && char <= '9') return char.charCodeAt(0) - 48;
  if (char >= 'A' && char <= 'Z') return char.charCodeAt(0) - 55;
  if (char === '<') return 0;
  return -1;
}

export function mrzCheckDigit(value: string): string | null {
  const chars = value.toUpperCase().split('');
  if (chars.some((char) => charValue(char) < 0)) return null;
  const sum = chars.reduce((total, char, index) => total + charValue(char)! * WEIGHTS[index % 3]!, 0);
  return String(sum % 10);
}

// ICAO 9303 TD3: the passport number occupies positions 44..53 of line 2,
// followed by its check digit at position 54.
export function checkPassportMrz(line2: string, passportNumber: string): {
  readonly valid: boolean;
  readonly expected: string | null;
  readonly found: string;
} {
  const field = line2.slice(0, 9).replace(/</g, '');
  const check = line2.slice(9, 10);
  const expected = mrzCheckDigit(line2.slice(0, 9));
  return { valid: check === expected && field === passportNumber.toUpperCase(), expected, found: field };
}

export function syntheticPassportMrz(passportNumber: string, surname: string, givenNames: string): string {
  const line1 = `P<BGD${surname.toUpperCase()}<<${givenNames.toUpperCase()}`.padEnd(44, '<').slice(0, 44);
  const numberField = passportNumber.toUpperCase().padEnd(9, '<').slice(0, 9);
  const check = mrzCheckDigit(numberField) ?? '0';
  const line2 = `${numberField}${check}BGD85010120M30123150${'<'.repeat(13)}0`;
  return `${line1}\n${line2}`;
}
