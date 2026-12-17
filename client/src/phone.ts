export const COUNTRY_CODES = [
  { code: '852', label: '香港 +852' },
  { code: '853', label: '澳門 +853' },
  { code: '886', label: '台灣 +886' },
  { code: '86', label: '中國內地 +86' },
  { code: '44', label: '英國 +44' },
  { code: '1', label: '美國／加拿大 +1' },
  { code: '61', label: '澳洲 +61' },
  { code: '65', label: '新加坡 +65' },
  { code: '60', label: '馬來西亞 +60' },
  { code: '81', label: '日本 +81' },
  { code: '', label: '其他（自行輸入國碼）' },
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
