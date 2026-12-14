import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Two HTML entry points with the same app: index.html for players, admin.html for the game master.
// They differ only in the web-app manifest, so "Add to Home Screen" on an admin page makes a
// separate "Spelledare" app that opens the admin pages.
// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      input: { main: 'index.html', admin: 'admin.html' },
    },
  },
})
