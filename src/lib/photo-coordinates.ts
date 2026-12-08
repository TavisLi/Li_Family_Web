export const isRecordId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

export function isPhotoPoint(value: unknown): value is { latitude: number; longitude: number } {
  if (!value || typeof value !== 'object') return false
  const { latitude, longitude } = value as Record<string, unknown>
  return typeof latitude === 'number' && Number.isFinite(latitude) && Math.abs(latitude) <= 90 &&
    typeof longitude === 'number' && Number.isFinite(longitude) && Math.abs(longitude) <= 180
}

export function isStoredPhotoCoordinates(value: unknown): value is {
  memoryId: number; latitude: number; longitude: number
} {
  return isPhotoPoint(value) && 'memoryId' in value && isRecordId(value.memoryId) &&
    Object.keys(value).length === 3
}
