/**
 * 认证相关类型定义
 * 基于原项目 src/modules/login.js 和 src/core/connection.js
 */

import type { ServerFeatureFlags } from '@/services/api/version'

// 登录凭据
export interface LoginCredentials {
    apiBase: string
    managementKey: string
    rememberPassword?: boolean
}

// 认证状态
export interface AuthState {
    isAuthenticated: boolean
    apiBase: string
    sessionToken: string
    rememberPassword: boolean
    serverVersion: string | null
    serverBuildDate: string | null
    serverMinPanelVersion: string | null
    serverFeatures: ServerFeatureFlags
}

// 连接状态
export type ConnectionStatus = 'connected' | 'disconnected' | 'connecting' | 'error'
