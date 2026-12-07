import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { sql } from '@payloadcms/db-postgres'
import type { PayloadRequest } from 'payload'

const denied = 'First Memory Geo requires a verified isolated PostgreSQL target'

// Check the pool used by Payload, then confirm the same target from PostgreSQL.
// This mirrors the disposable fixture's owned, private, Unix-socket-only cluster.
export async function requireIsolatedMemoryGeoDatabase(req: PayloadRequest) {
  const db = req.payload.db
  const { drizzle, pool } = db
  if (db.packageName !== '@payloadcms/db-postgres' || !db.pg || !pool ||
    !(pool instanceof db.pg.Pool) || !drizzle || !('$client' in drizzle) ||
    drizzle.$client !== pool || '$primary' in drizzle) throw new Error(denied)

  // pg resolves connection strings and defaults here without making a connection.
  const poolConfig = pool as typeof pool & {
    Client?: typeof db.pg.Client
    options?: typeof db.poolOptions & { stream?: unknown }
  }
  if (poolConfig.Client !== db.pg.Client || !poolConfig.options || poolConfig.options.stream) {
    throw new Error(denied)
  }
  const { database, host, port, user } = new db.pg.Client(poolConfig.options)
  const uid = process.getuid?.()
  if (uid === undefined || typeof host !== 'string' || path.dirname(host) !== await realpath('/tmp') ||
    !/^memory-geo-candidate\.[A-Za-z0-9]+$/.test(path.basename(host)) ||
    !Number.isSafeInteger(port) || port < 1 || port > 65535 || !database || !user) throw new Error(denied)

  const data = path.join(host, 'db')
  const socket = path.join(host, '.s.PGSQL.' + port)
  const [directoryInfo, dataInfo, socketInfo] = await Promise.all([lstat(host), lstat(data), lstat(socket)])
  if (!directoryInfo.isDirectory() || !dataInfo.isDirectory() || !socketInfo.isSocket() ||
    [directoryInfo, dataInfo, socketInfo].some(info => info.uid !== uid) ||
    (directoryInfo.mode & 0o077) !== 0 || (dataInfo.mode & 0o077) !== 0) throw new Error(denied)

  const transactionID = await req.transactionID
  const connection = transactionID == null ? drizzle
    : db.sessions?.[transactionID]?.db as Pick<typeof drizzle, 'execute'> | undefined
  if (!connection) throw new Error(denied)
  const result = await connection.execute(sql`
    SELECT inet_server_addr() AS address, inet_server_port() AS tcp_port,
      current_setting('listen_addresses') AS listen, current_setting('port') AS port,
      current_setting('unix_socket_directories') AS socket, current_setting('data_directory') AS data,
      current_database() AS database, session_user AS db_user
  `)
  const peer = result?.rows?.[0]
  if (peer?.address !== null || peer.tcp_port !== null || peer.listen !== '' ||
    peer.port !== String(port) || peer.socket !== host || peer.data !== data ||
    peer.database !== database || peer.db_user !== user) throw new Error(denied)
}
