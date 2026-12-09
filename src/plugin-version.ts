declare const __PLUGIN_VERSION__: string

export const PLUGIN_VERSION = typeof __PLUGIN_VERSION__ === 'string' && __PLUGIN_VERSION__ ? __PLUGIN_VERSION__ : 'dev'
