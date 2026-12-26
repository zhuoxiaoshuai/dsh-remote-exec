/**
 * chat-kit 宿主侧公共入口：只依赖宿主包与模块内部文件，不依赖任何具体插件业务。
 */
export { applyPluginChatToolPolicy, createPluginChatToolPolicy } from './policy.ts'
export type {
  PluginChatToolPolicyApplyOptions,
  PluginChatToolPolicyModule,
  PluginChatToolPolicyOptions,
} from './policy.ts'
export { registerPluginChatHost } from './register.ts'
export type { PluginChatHostConfig } from './register.ts'
export { createPluginChatPresetDefinition, registerPluginChatPreset } from './preset.ts'
export type {
  PluginChatPresetDefinition,
  PluginChatPresetOptions,
  PluginChatPresetRegistration,
} from './preset.ts'
export { installPluginChat } from './install.ts'
export type {
  PluginChatInstallation,
  PluginChatInstallConfig,
  PluginChatInstallMemoryOptions,
} from './install.ts'
export { expandPluginChatHome, pluginChatDirectory, pluginChatHomeFromModuleUrl, resolvePluginChatDshHome } from './dsh-home.ts'
export { createPluginChatSession, hidePluginChatPresetFromRoster } from './session.ts'
export type {
  ChatAgentCreatorLike,
  ChatAgentDefaultModelLike,
  ChatAgentPresetRegistryLike,
  ChatSideSessionDeps,
  ChatSessionResult,
  PluginChatSessionConfig,
  PluginChatSessionOptions,
} from './session.ts'
export { sendJson } from './http.ts'
export type { JsonResponseLike } from './http.ts'

export {
  ASSISTANT_MEMORY_FILE,
  ASSISTANT_MEMORY_VERSION,
  MEMORY_MAX_ENTRIES,
  MEMORY_MAX_INJECT_CHARS,
  MEMORY_MAX_KEY_LENGTH,
  MEMORY_MAX_TEXT_LENGTH,
  assistantMemoryLimits,
  renderAssistantMemoryContext,
  validateAssistantMemoryKey,
  validateAssistantMemoryText,
} from '../shared/assistant-memory.ts'
export type {
  AssistantMemoryEntry,
  AssistantMemoryFile,
  AssistantMemoryLimits,
  MemoryValidationResult,
} from '../shared/assistant-memory.ts'

export {
  createPluginAssistantMemoryStore,
  getPluginAssistantMemoryStore,
  normalizePluginNamespace,
  pluginAssistantMemoryPath,
  pluginAssistantMemoryRoot,
} from './assistant-memory.ts'
export type {
  AssistantMemoryStore,
  ForgetMemoryResult,
  PluginAssistantMemoryStoreOptions,
  RememberMemoryResult,
} from './assistant-memory.ts'

export { registerPluginAssistantMemoryRoutes } from './assistant-memory-routes.ts'
export type {
  PluginAssistantMemoryRouteOptions,
  PluginAssistantMemoryRoutePaths,
} from './assistant-memory-routes.ts'

export {
  ASSISTANT_MEMORY_ACTIONS,
  createPluginAssistantMemoryTool,
  executePluginAssistantMemoryTool,
} from './assistant-memory-tool.ts'
export type {
  AssistantMemoryAction,
  PluginAssistantMemoryToolInput,
  PluginAssistantMemoryToolOptions,
} from './assistant-memory-tool.ts'

export { applyPluginAssistantMemoryContext, createPluginAssistantMemoryContext } from './memory-context.ts'
export type {
  PluginAssistantMemoryContextModule,
  PluginAssistantMemoryContextOptions,
} from './memory-context.ts'