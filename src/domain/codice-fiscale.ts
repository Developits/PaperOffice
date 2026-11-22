export interface CodiceFiscaleInput {
  readonly givenName: string;
  readonly surname: string;
  readonly dateOfBirth: string;
  readonly sex: 'M' | 'F';
  readonly birthplaceCode: string;
}

export interface CodiceFiscaleEstimate {
  readonly code: string | null;
  readonly status: 'ESTIMATED_UNVERIFIED' | 'BLANK';
  readonly reason?: string;
}

// Synthetic local code table for local demonstration only. Production must use
// an owner-approved official locality/country code table (P0.4).
const LOCALITY_CODES: ReadonlyMap<string, string> = new Map([
  ['ROME', 'H501'], ['MILAN', 'F205'], ['NAPLES', 'F839'],
  ['BANGLADESH', 'Z010'], ['ITALY', 'Z011'], ['INDIA', 'Z012'],
]);

const MONTHS = 'ABCDEFGHILMNOPQRSTUV';
const ODD_LETTERS = [1, 0, 5, 7, 9, 13, 15, 17, 19, 21, 2, 4, 18, 20, 26, 27, 28, 29, 30, 31, 33, 35, 38, 43, 47, 51] as const;
const EVEN_LETTERS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25] as const;

function pieces(value: string): [string, string] {
  const letters = value.toUpperCase().replace(/[^A-Z]/g, '');
  const consonants = letters.replace(/[AEIOU]/g, '');
  const vowels = letters.replace(/[^AEIOU]/g, '');
  return [
    (consonants + vowels).padEnd(3, 'X').slice(0, 3),
    '',
  ];
}

function checkCharacter(value: string): string {
  let sum = 0;
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i]!.toUpperCase();
    const odd = (i + 1) % 2 === 1;
    const code = char >= 'A' && char <= 'Z'
      ? (odd ? ODD_LETTERS : EVEN_LETTERS)[char.charCodeAt(0) - 65]!
      : char.charCodeAt(0) - 48;
    sum += code;
  }
  return String.fromCharCode(65 + (sum % 26));
}

export function estimateCodiceFiscale(input: CodiceFiscaleInput): CodiceFiscaleEstimate {
  const birthplace = LOCALITY_CODES.get(input.birthplaceCode.trim().toUpperCase());
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.dateOfBirth);
  if (!match || !birthplace) {
    return { code: null, status: 'BLANK', reason: 'MISSING_OR_UNVERIFIED_INPUTS' };
  }
  const year = match[1]!;
  const month = match[2]!;
  const day = match[3]!;
  const monthIndex = Number(month) - 1;
  if (monthIndex < 0 || monthIndex >= MONTHS.length) {
    return { code: null, status: 'BLANK', reason: 'INVALID_DATE' };
  }
  const surnameCode = pieces(input.surname)[0];
  const nameCode = pieces(input.givenName)[0];
  const dayCode = Number(day) + (input.sex === 'F' ? 40 : 0);
  const body = `${surnameCode}${nameCode}${year.slice(2)}${MONTHS[monthIndex]}${String(dayCode).padStart(2, '0')}${birthplace}`;
  return { code: `${body}${checkCharacter(body)}`, status: 'ESTIMATED_UNVERIFIED' };
}
