import type { RosterService } from '../protocol.ts'
export type TerminalRow = Pick<RosterService, 'id' | 'name' | 'status' | 'type' | 'host' | 'user' | 'port' | 'containerName' | 'engine'> & { mode?: string; namespace?: string }
export const filterTerminals = (rows: TerminalRow[], query: string): TerminalRow[] => rows.filter(row => [row.name || row.id, row.namespace, row.host, row.user, row.port, row.containerName].filter(value => value !== undefined).join(' ').toLowerCase().includes(query.trim().toLowerCase()))
