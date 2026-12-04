import { familyPhotoImportHandlers } from '@/lib/data/family-photo-import-http'
import { getPrivateFamilyPhoto } from '@/lib/data/family-r2'
import { getPayloadClient } from '@/lib/data/payload'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const handlers = familyPhotoImportHandlers(getPayloadClient, () => process.env.FAMILY_PHOTO_IMPORT_GRANT, getPrivateFamilyPhoto)

export const GET = handlers.GET
export const POST = handlers.POST
