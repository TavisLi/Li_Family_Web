import { createHash } from 'node:crypto'

const hex = /^[a-f0-9]{64}$/
export type ImportObjects = [string, number][]

export function importHash(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

export function importPhotoBinding(altTextSha256: string, sourcePath: string | null, objects: ImportObjects) {
  return importHash(JSON.stringify([altTextSha256, sourcePath, objects]))
}

const leafHash = (key: string, binding: string) => importHash('leaf:' + key + binding)
const nodeHash = (left: string, right: string) => importHash('node:' + [left, right].sort().join(''))

export function importRoster(entries: readonly { key: string; binding: string }[]) {
  if (!entries.length) throw new Error('Empty import roster')
  const indexes = new Map<string, number>()
  const leaves = entries.map(({ key, binding }, index) => {
    if (!hex.test(key) || !hex.test(binding) || indexes.has(key)) throw new Error('Invalid import roster')
    indexes.set(key, index)
    return leafHash(key, binding)
  })
  const levels = [leaves]
  while (levels.at(-1)!.length > 1) {
    const current = levels.at(-1)!
    const next = []
    for (let i = 0; i < current.length; i += 2) next.push(nodeHash(current[i], current[i + 1] ?? current[i]))
    levels.push(next)
  }
  return {
    root: levels.at(-1)![0],
    proof(key: string) {
      let index = indexes.get(key)
      if (index === undefined) throw new Error('Photo outside import roster')
      const { binding } = entries[index]
      const hashes = [binding]
      for (const level of levels.slice(0, -1)) {
        hashes.push(level[index ^ 1] ?? level[index])
        index = Math.floor(index / 2)
      }
      return hashes.join('.')
    },
  }
}

export function verifyImportPhoto(root: string, key: string, proof: string | null) {
  if (!hex.test(key) || !proof || proof.length > 32 * 65) return null
  const [binding, ...hashes] = proof.split('.')
  if (!hex.test(binding) || !hashes.every(hash => hex.test(hash))) return null
  const actual = hashes.reduce(nodeHash, leafHash(key, binding))
  return actual === root ? binding : null
}
