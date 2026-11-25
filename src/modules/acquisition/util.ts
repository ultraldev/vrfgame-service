export const ACQUISITION_COOKIE = 'vrf_acquisition'
export const ACQUISITION_TIMEZONES = {
  'GMT+0': 0,
  'GMT+8': 8,
  'GMT-8': -8,
} as const

const DAY_MS = 86_400_000

export type AcquisitionTimezone = keyof typeof ACQUISITION_TIMEZONES

export function localDayStartUtc(day: string, offsetHours: number) {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) - offsetHours * 3_600_000)
}

export function localDayEndUtc(day: string, offsetHours: number) {
  return new Date(localDayStartUtc(day, offsetHours).getTime() + DAY_MS)
}

export function isWindowImmature(
  day: string,
  offsetHours: number,
  windowHours: number,
  now: Date,
) {
  return (
    now.getTime() <
    localDayEndUtc(day, offsetHours).getTime() + windowHours * 3_600_000
  )
}

export function listLocalDays(from: string, to: string) {
  const start = Date.parse(`${from}T00:00:00.000Z`)
  const end = Date.parse(`${to}T00:00:00.000Z`)
  const days: string[] = []
  for (let time = start; time <= end; time += DAY_MS) {
    days.push(new Date(time).toISOString().slice(0, 10))
  }
  return days
}

export function ratePercent(numerator: number, denominator: number) {
  return denominator ? Number(((numerator / denominator) * 100).toFixed(2)) : 0
}
export const ACQUISITION_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60

export interface AcquisitionTouch {
  channelId: string
  fbc?: string
  fbp?: string
}

export function parseAcquisitionCookie(cookieHeader?: string) {
  if (!cookieHeader) {
    return null
  }
  for (const part of cookieHeader.split(';')) {
    const [name, raw] = part.trim().split('=', 2)
    if (name !== ACQUISITION_COOKIE || !raw) {
      continue
    }
    try {
      const value: unknown = JSON.parse(decodeURIComponent(raw))
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return null
      }
      const channelId = 'c' in value ? value.c : undefined
      if (typeof channelId !== 'string' || !channelId) {
        return null
      }
      return {
        channelId,
        fbc:
          'fbc' in value && typeof value.fbc === 'string'
            ? value.fbc
            : undefined,
        fbp:
          'fbp' in value && typeof value.fbp === 'string'
            ? value.fbp
            : undefined,
      }
    } catch {
      return null
    }
  }
  return null
}

export function serializedAcquisitionCookie(
  touch: AcquisitionTouch,
  secure: boolean,
  domain?: string,
) {
  const value = encodeURIComponent(
    JSON.stringify({ c: touch.channelId, fbc: touch.fbc, fbp: touch.fbp }),
  )
  return [
    `${ACQUISITION_COOKIE}=${value}`,
    'Path=/',
    `Max-Age=${ACQUISITION_COOKIE_MAX_AGE_SECONDS}`,
    'HttpOnly',
    `SameSite=${secure ? 'None' : 'Lax'}`,
    ...(secure ? ['Secure'] : []),
    ...(domain ? [`Domain=${domain}`] : []),
  ].join('; ')
}

export function acquisitionFromHeaders(headers: { cookie?: string }) {
  return parseAcquisitionCookie(headers.cookie)
}
