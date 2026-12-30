import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    rollupOptions: {
      input: { 'hafi-cube': 'src/contact.tsx' },
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: '[name].js' },
    },
    outDir: '../frontend/onyx',
    emptyOutDir: false,
  }
})
