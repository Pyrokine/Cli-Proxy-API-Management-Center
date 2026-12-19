/**
 * i18next 国际化配置
 */

import { getInitialLanguage } from '@/utils/language'
import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import { translations } from './locales'

const resources = Object.fromEntries(
    Object.entries(translations).map(([language, translation]) => [language, { translation }])
)

function reportTranslationError(error: unknown) {
    if (error) {
        console.error('Failed to load translations:', error)
    }
}

i18n.use(initReactI18next)
    .init(
        {
            resources,
            lng: getInitialLanguage(),
            fallbackLng: 'zh-CN',
            interpolation: {
                escapeValue: false, // React 已经转义
            },
            react: {
                useSuspense: false,
            },
        },
        reportTranslationError
    )
    .catch(reportTranslationError)

export default i18n
