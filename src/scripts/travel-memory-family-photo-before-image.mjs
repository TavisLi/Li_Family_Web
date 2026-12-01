import assert from 'node:assert/strict'

import { familyPhotoObservationBinding, projectFamilyPhotoBatch, reconcileFamilyPhotoSnapshots } from './travel-memory-family-photo-reconcile.mjs'

// Readers are supplied by a separately admitted operation. Fail before producing
// evidence if either observation is incomplete or cannot prove exact absence.
export async function capturePhotoCreateBeforeImage(input, { observeMedia, observeObjects, saveObservation }) {
  const objects = await observeObjects()
  const media = await observeMedia()
  const before = { media, objects }
  await saveObservation?.(before)
  verifyPhotoCreateBeforeImage({ ...input, before })
  return before
}

export function verifyPhotoCreateBeforeImage({ prepared, registry, scope, before, batchAssetIds }) {
  const { media, objects } = before
  assert.match(media.protectedState?.protectedSha256 ?? '', /^[a-f0-9]{64}$/)
  assert(Number.isSafeInteger(media.protectedState.originId) && media.protectedState.originId > 0)
  const result = reconcileFamilyPhotoSnapshots({ prepared, registry, scope, mediaSnapshot: media, objectSnapshot: objects })
  assert.equal(result.status, 'READY_FOR_REVIEW')
  if (!batchAssetIds) assert.equal(result.counts.REVIEW_CREATE, prepared.entries.length, 'BLOCK: add-only before-image requires exact absence')
  return media.protectedState
}


// Offline projection of an earlier exact observation. The worker still requires
// fresh scoped observations and the bound protected fingerprint before dispatch.
export function projectFamilyPhotoBeforeImage({ prepared, registry, scope, before, batchAssetIds }) {
  verifyPhotoCreateBeforeImage({ prepared, registry, scope, before, batchAssetIds })
  const active = projectFamilyPhotoBatch(prepared, batchAssetIds)
  const binding = familyPhotoObservationBinding({ prepared: active, registry, scope })
  const ids = new Set(batchAssetIds)
  const project = snapshot => ({
    ...snapshot, binding, entries: snapshot.entries.filter(entry => ids.has(entry.assetId)),
  })
  return { media: project(before.media), objects: project(before.objects) }
}
