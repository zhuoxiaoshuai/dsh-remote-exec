import type { CSSProperties } from 'react'
import { button, colors, inputStyle } from './ui.ts'
const row: CSSProperties = { textAlign: 'left', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '6px 10px', width: '100%', margin: 0, boxSizing: 'border-box', padding: 12, background: colors.panel, color: colors.text, border: `1px solid ${colors.border}`, borderRadius: 9, cursor: 'pointer', font: 'inherit' }
const primaryBtn: CSSProperties = { ...button, background: colors.accent, color: '#0b1729', borderColor: colors.accent, fontWeight: 650 }
export const pickerStyles: Record<string, CSSProperties> = {
  overlay: { position: 'absolute', inset: 0, zIndex: 100, background: 'var(--dsw-alias-bg-mask-1, #0000003d)', backdropFilter: 'var(--dsw-mask-blur, none)', display: 'grid', placeItems: 'center', padding: 12 },
  panel: { width: '100%', maxWidth: 480, maxHeight: '100%', overflow: 'hidden', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 0, boxSizing: 'border-box', padding: 0, border: `1px solid ${colors.border}`, borderRadius: 12, background: 'var(--dsw-alias-bg-layer-2, var(--re-panel, #ffffff))', color: colors.text, boxShadow: 'var(--dsw-elevation-prominent, 0 18px 60px #0008)', fontSize: 13 },
  body: { overflowY: 'auto', minHeight: 0, padding: 16, display: 'flex', flexDirection: 'column', gap: 12 },
  header: { padding: 16, flexShrink: 0, borderBottom: `1px solid ${colors.border}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  title: { fontSize: 16, fontWeight: 650 }, subtitle: { color: colors.muted, fontSize: 12, marginTop: 5 },
  search: inputStyle,
  list: { display: 'grid', gap: 8, minHeight: 0, maxHeight: 360, overflowY: 'auto', flex: '1 1 auto', padding: 2 },
  row, selected: { ...row, background: colors.button, border: `1px solid ${colors.accent}`, boxShadow: `inset 3px 0 ${colors.accent}` },
  rowTitle: { display: 'flex', alignItems: 'center', gap: 8, overflowWrap: 'anywhere', minWidth: 0 },
  image: { gridColumn: 1, color: colors.muted, fontSize: 12, overflowWrap: 'anywhere' },
  dot: { width: 7, height: 7, flexShrink: 0, borderRadius: '50%', background: colors.ok },
  badge: { gridColumn: 2, gridRow: '1 / 3', alignSelf: 'center', color: colors.ok, fontSize: 10 },
  empty: { padding: '24px 8px', textAlign: 'center', color: colors.muted },
  footer: { flexShrink: 0, padding: 12, borderTop: `1px solid ${colors.border}`, paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 10 },
  selection: { color: colors.muted, fontSize: 12, overflowWrap: 'anywhere' }, actions: { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
  primary: primaryBtn,
  secondary: { ...button, background: colors.button, color: colors.text }, error: { color: colors.dangerText, background: colors.dangerBg, padding: 10, borderRadius: 7, fontSize: 12, overflowWrap: 'anywhere' },
  loginBox: { padding: 12, border: `1px solid ${colors.border}`, borderRadius: 9, background: colors.panel, display: 'flex', flexDirection: 'column', gap: 8 },
  loginPrimary: { ...primaryBtn, width: '100%', justifyContent: 'center', minHeight: 38, padding: '9px 16px', fontSize: 14 },
  browserMini: { ...button, background: 'transparent', border: 'none', color: colors.muted, fontSize: 12, minHeight: 20, padding: '2px 6px', cursor: 'pointer' },
  divider: { height: 1, background: colors.border, margin: '4px 0' },
  okHint: { color: colors.ok },
}
