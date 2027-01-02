import type { CollectionConfig } from 'payload'

import { canManageContent } from '../access/is-admin'
import { readWrappedSnapshots, isWrappedFamilyActor } from '../../lib/data/wrapped-release-policy'
import { protectFamilyWrappedHeroQueries } from '../../lib/data/wrapped-hero-query'

export const WrappedSnapshots: CollectionConfig = {
  slug: 'wrapped-snapshots',
  admin: {
    useAsTitle: 'year',
    defaultColumns: ['year', 'status', 'publishedAt', 'isPrivate'],
  },
  access: {
    read: ({ req }) => readWrappedSnapshots(req.user),
    create: ({ req }) => canManageContent({ user: req.user }),
    update: ({ req }) => canManageContent({ user: req.user }),
    delete: ({ req }) => canManageContent({ user: req.user }),
  },
  hooks: {
    beforeOperation: [protectFamilyWrappedHeroQueries],
    // Never grant family access to an otherwise private cover simply because it
    // was referenced by a year report. Resolve public eligibility with the
    // existing Media collection policy, including depth=0 and narrow populate.
    afterRead: [async ({ doc, req, overrideAccess }) => {
      if (overrideAccess || (isWrappedFamilyActor(req.user) && req.user?.role === 'admin' && req.user.collection === 'users')) return doc
      if (!Object.prototype.hasOwnProperty.call(doc, 'heroMedia') || doc.heroMedia == null) return doc
      const id = typeof doc.heroMedia === 'object' ? doc.heroMedia.id : doc.heroMedia
      if (!isWrappedFamilyActor(req.user) || !Number.isSafeInteger(id) || id <= 0) return { ...doc, heroMedia: null }
      try {
        const eligible = await req.payload.find({
          collection: 'media',
          where: { and: [{ id: { equals: id } }, { familyAssetKey: { exists: false } }] },
          select: {}, limit: 1, pagination: false, depth: 0, overrideAccess: false, req,
        })
        return eligible.docs.length ? doc : { ...doc, heroMedia: null }
      } catch {
        return { ...doc, heroMedia: null }
      }
    }],
  },
  fields: [
    {
      name: 'year',
      type: 'number',
      required: true,
      unique: true,
      index: true,
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'draft',
      options: [
        { label: 'Draft', value: 'draft' },
        { label: 'Published', value: 'published' },
      ],
    },
    {
      name: 'publishedAt',
      type: 'date',
      required: false,
    },
    {
      name: 'heroMedia',
      type: 'relationship',
      relationTo: 'media',
      required: false,
    },
    {
      name: 'summary',
      type: 'textarea',
      required: false,
      localized: true,
    },
    {
      name: 'stats',
      type: 'array',
      required: false,
      fields: [
        {
          name: 'label',
          type: 'text',
          required: true,
          localized: true,
        },
        {
          name: 'value',
          type: 'text',
          required: true,
          localized: true,
        },
        {
          name: 'note',
          type: 'text',
          required: false,
          localized: true,
        },
      ],
    },
    {
      name: 'blocks',
      type: 'array',
      required: false,
      fields: [
        {
          name: 'kind',
          type: 'select',
          required: true,
          defaultValue: 'memory',
          options: [
            { label: 'Memory', value: 'memory' },
            { label: 'Travel', value: 'travel' },
            { label: 'Blog', value: 'blog' },
            { label: 'Wish', value: 'wish' },
          ],
        },
        {
          name: 'title',
          type: 'text',
          required: true,
          localized: true,
        },
        {
          name: 'body',
          type: 'textarea',
          required: false,
          localized: true,
        },
        {
          name: 'accent',
          type: 'text',
          required: false,
        },
      ],
    },
    {
      name: 'isPrivate',
      type: 'checkbox',
      required: false,
      defaultValue: true,
    },
  ],
}
