/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sans: ['ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'Helvetica Neue', 'Arial', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Cascadia Mono', 'Menlo', 'Consolas', 'monospace'],
      },
      keyframes: {
        flash: { '0%': { backgroundColor: 'rgba(34,211,238,0.22)' }, '100%': { backgroundColor: 'transparent' } },
      },
      animation: { flash: 'flash 1.6s ease-out' },
    },
  },
  plugins: [],
};
