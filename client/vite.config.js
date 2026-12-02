import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const port = parseInt(env.VITE_PORT || '5190')
  const previewPort = parseInt(env.VITE_PREVIEW_PORT || '5187')
  const apiHost = env.VITE_API_HOST || '127.0.0.1'
  const apiPort = parseInt(env.VITE_API_PORT || '4017')
  
  return {
    plugins: [vue()],
    // Scan the browser entry only; build tooling is not a browser dependency.
    optimizeDeps: {
      entries: ['index.html'],
      exclude: ['vite', '@vitejs/plugin-vue'],
    },
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url))
      }
    },
    server: {
      host: '127.0.0.1',
      fs: {
        strict: true,
        allow: [
          fileURLToPath(new URL('.', import.meta.url)),
          fileURLToPath(new URL('../shared', import.meta.url)),
          fileURLToPath(new URL('../node_modules', import.meta.url)),
        ],
        deny: ['**/.env', '**/.env.*', '**/*.{crt,pem,key}', '**/.git/**', '**/.incident-backups/**', '**/.claude/**', '**/.codex/**'],
      },
      port,
      strictPort: true,
      watch: {
        include: ['.env'],
      },
      proxy: {
        '/api': {
          target: `http://${apiHost}:${apiPort}`,
          changeOrigin: true
        }
      }
    },
    preview: {
      host: '127.0.0.1',
      port: previewPort,
      strictPort: true,
    },
  }
})
