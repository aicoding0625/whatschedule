export const COUNTRY_CODES = [
  { code: '852', label: 'HK +852' },
  { code: '853', label: 'MO +853' },
  { code: '886', label: 'TW +886' },
  { code: '86', label: 'CN +86' },
  { code: '44', label: 'UK +44' },
  { code: '1', label: 'US/CA +1' },
  { code: '61', label: 'AU +61' },
  { code: '65', label: 'SG +65' },
  { code: '60', label: 'MY +60' },
  { code: '81', label: 'JP +81' },
  { code: '', label: 'Other' },
];

/** Combine the selected country code with whatever was typed into digits-only international format */
export function composePhone(countryCode: string, input: string): string {
  const raw = input.trim();
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (raw.startsWith('+')) return digits;
  if (digits.startsWith('00')) return digits.slice(2);
  if (!countryCode) return digits;
  // The full number was typed or pasted even though the country code is already selected
  if (digits.startsWith(countryCode) && digits.length - countryCode.length >= 8) return digits;
  return countryCode + digits.replace(/^0+/, '');
}

export function formatPhone(phone: string): string {
  const cc = COUNTRY_CODES.find((c) => c.code && phone.startsWith(c.code))?.code;
  if (!cc) return `+${phone}`;
  const national = phone.slice(cc.length);
  return `+${cc} ${national.length === 8 ? `${national.slice(0, 4)} ${national.slice(4)}` : national}`;
}
