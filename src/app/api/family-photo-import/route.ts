import { familyPhotoImportHandlers } from '@/lib/data/family-photo-import-http'
import { getPayloadClient } from '@/lib/data/payload'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const handlers = familyPhotoImportHandlers(getPayloadClient, () => process.env.FAMILY_PHOTO_IMPORT_GRANT)

export const GET = handlers.GET
export const POST = handlers.POST
