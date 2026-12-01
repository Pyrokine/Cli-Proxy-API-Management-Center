import type { Language } from '@/types'
import en from './en'
import ru from './ru'
import zhCN from './zh-CN'
import zhTW from './zh-TW'

export const translations = {
    'zh-CN': zhCN,
    'zh-TW': zhTW,
    en,
    ru,
} satisfies Record<Language, typeof zhCN>
