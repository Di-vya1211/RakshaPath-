import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      // More specific prefix must appear first so rainfall (/api/ml/*) stays on 8014.
      "/api/ml/corridor": "http://127.0.0.1:8030",
      "/api/ml": "http://127.0.0.1:8014",
    },
  },
})
