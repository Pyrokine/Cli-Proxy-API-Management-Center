import { apiClient } from '@/services/api/client'
import type { AxiosInstance } from 'axios'

export function mockProviderWriteTransport() {
    const { defaults } = (apiClient as unknown as { instance: AxiosInstance }).instance
    const original = defaults.adapter
    defaults.adapter = async config => ({
        config,
        data: config.method === 'get' ? [] : { status: 'ok' },
        status: 200,
        statusText: 'OK',
        headers: {},
    })
    return () => {
        defaults.adapter = original
    }
}
