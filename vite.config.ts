import react from '@vitejs/plugin-react'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

const projectRoot = import.meta.dirname

// Resolve the version from VERSION, git describe, a non-placeholder package version, or dev.
function getVersion(): string {
    if (process.env.VERSION) {
        return process.env.VERSION
    }

    try {
        const gitTag = execFileSync('git', ['describe', '--tags'], {
            cwd: projectRoot,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        }).trim()
        if (gitTag) {
            return gitTag
        }
    } catch {
        // Source archives can be built without Git metadata.
    }
    console.warn('Panel build: Git version unavailable; checking package.json')

    try {
        const { version }: { version?: unknown } = JSON.parse(
            fs.readFileSync(path.resolve(projectRoot, 'package.json'), 'utf8')
        )
        const packageVersion = typeof version === 'string' ? version.trim() : ''
        if (packageVersion && packageVersion !== '0.0.0') {
            return packageVersion
        }
    } catch {
        // Missing and unreadable manifests use the same development version.
    }
    console.warn('Panel build: no usable version in package.json; using dev')
    return 'dev'
}

const version = getVersion()
const minimumServerVersion = '8.0.23-aug.7'

// https://vitejs.dev/config/
export default defineConfig({
    plugins: [
        react(),
        {
            name: 'panel-build-metadata',
            transformIndexHtml: () => [
                {
                    tag: 'meta',
                    attrs: { name: 'cpam-version', content: version },
                    injectTo: 'head-prepend',
                },
                {
                    tag: 'meta',
                    attrs: {
                        name: 'cpam-minimum-server-version',
                        content: minimumServerVersion,
                    },
                    injectTo: 'head-prepend',
                },
            ],
        },
        viteSingleFile({
            removeViteModuleLoader: true,
        }),
    ],
    define: {
        __APP_VERSION__: JSON.stringify(version),
        __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
        __COMPAT_MIN_SERVER__: JSON.stringify(minimumServerVersion),
    },
    resolve: {
        alias: {
            '@': path.resolve(import.meta.dirname, './src'),
        },
    },
    css: {
        modules: {
            localsConvention: 'camelCase',
            generateScopedName: '[name]__[local]___[hash:base64:5]',
        },
        preprocessorOptions: {
            scss: {
                additionalData: `@use "@/styles/variables.scss" as *;`,
            },
        },
    },
    build: {
        target: 'es2020',
        outDir: 'dist',
        assetsInlineLimit: 100000000,
        chunkSizeWarningLimit: 100000000,
        cssCodeSplit: false,
    },
})
