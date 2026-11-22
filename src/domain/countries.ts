export interface CountryNormalization {
  readonly code: string | null;
  readonly recognized: boolean;
}

const COUNTRY_BY_KEY: ReadonlyMap<string, string> = new Map([
  ['italy', 'ITA'], ['it', 'ITA'], ['ita', 'ITA'],
  ['bangladesh', 'BGD'], ['bd', 'BGD'], ['bgd', 'BGD'],
  ['united kingdom', 'GBR'], ['uk', 'GBR'], ['gbr', 'GBR'],
  ['united states', 'USA'], ['usa', 'USA'], ['us', 'USA'],
  ['france', 'FRA'], ['fr', 'FRA'], ['fra', 'FRA'],
  ['germany', 'DEU'], ['de', 'DEU'], ['deu', 'DEU'],
  ['spain', 'ESP'], ['es', 'ESP'], ['esp', 'ESP'],
  ['canada', 'CAN'], ['ca', 'CAN'], ['can', 'CAN'],
  ['australia', 'AUS'], ['au', 'AUS'], ['aus', 'AUS'],
  ['india', 'IND'], ['in', 'IND'], ['ind', 'IND'],
  ['pakistan', 'PAK'], ['pk', 'PAK'], ['pak', 'PAK'],
  ['nepal', 'NPL'], ['np', 'NPL'], ['npl', 'NPL'],
  ['sri lanka', 'LKA'], ['lk', 'LKA'], ['lka', 'LKA'],
  ['china', 'CHN'], ['cn', 'CHN'], ['chn', 'CHN'],
  ['turkey', 'TUR'], ['turkiye', 'TUR'], ['tr', 'TUR'], ['tur', 'TUR'],
]);

export function normalizeCountry(value: string | null | undefined): CountryNormalization {
  if (value === null || value === undefined) return { code: null, recognized: false };
  const key = value.trim().toLowerCase().replace(/\s+/g, ' ');
  const code = COUNTRY_BY_KEY.get(key) ?? null;
  return { code, recognized: code !== null };
}

export function isInsideItaly(value: string | null | undefined): boolean {
  return normalizeCountry(value).code === 'ITA';
}
