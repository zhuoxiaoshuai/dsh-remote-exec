import type { RosterService } from '../protocol.ts'
import { clientOverlay } from '#overlay/client'

/**
 * Human-readable target summary for the clipboard.
 *
 * Identifiers only: no SSH password (the browser never receives one) and no
 * diagnostic or terminal output.
 */
export function connectionText(service: RosterService): string {
  const overlaid = clientOverlay?.connectionFields(service)
  const fields: Array<[string, string | number | undefined]> = overlaid ?? (service.type === 'ssh' ? [
    ['类型', 'SSH'], ['主机', service.host], ['端口', service.port], ['用户', service.user],
  ] : service.type === 'docker' && service.engine ? [
    ['类型', 'Docker 容器'], ['位置', '本机'], ['容器', service.containerName || service.containerId],
  ] : service.type === 'docker' ? [
    ['类型', 'Docker 容器'], ['主机', service.host], ['端口', service.port], ['用户', service.user],
    ['容器', service.containerName || service.containerId],
  ] : [])
  return [['名称', service.name], ...fields]
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([label, value]) => `${label}: ${value}`)
    .join('\n')
}

/** A clone needs a target the host can still resolve, so gate the button on it. */
export function canClone(service: RosterService): boolean {
  const overlaid = clientOverlay?.canClone(service)
  if (overlaid !== undefined) return overlaid
  return service.type === 'ssh' ? !!service.host : service.type === 'docker' ? !!service.containerId && (service.engine === true || !!service.host) : false
}
