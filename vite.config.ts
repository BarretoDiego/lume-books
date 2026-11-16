import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import pwa from './scripts/build-pwa.mjs';

export default defineConfig({ plugins: [react(),pwa()] });
