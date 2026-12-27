import { withPayload } from '@payloadcms/next/withPayload'

/** @type {import('next').NextConfig} */
const nextConfig = {
  images: {
    // Keep authenticated document URLs out of the shared image optimizer cache.
    localPatterns: [
      { pathname: '/brand/**' },
      { pathname: '/atlas-review/**' },
      { pathname: '/prototypes/**' },
      { pathname: '/_next/static/media/**' },
    ],
  },
}

const payloadConfig = withPayload(nextConfig)

// Payload's REST/GraphQL endpoints may return session-dependent private data.
// Append after withPayload's catch-all rule so its Vary value is preserved
// while preventing browser and shared caches from storing API responses.
export default {
  ...payloadConfig,
  async headers() {
    return [
      ...await payloadConfig.headers(),
      {
        // The static, public Open Graph image has its own cache policy.
        source: '/api/:path((?!og-default/?$).*)',
        headers: [
          { key: 'Cache-Control', value: 'private, no-store' },
          { key: 'Vary', value: 'Sec-CH-Prefers-Color-Scheme, Cookie, Authorization' },
        ],
      },
    ]
  },
}
