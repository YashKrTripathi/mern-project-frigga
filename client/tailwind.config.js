/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        paper: '#0b0b12', surface: '#14141f', ink: '#f4f3fc', muted: '#a19fb6', rule: '#2c2b3c',
        accent: { DEFAULT: '#b29aff', soft: '#282146', deep: '#c5b4ff' },
        danger: '#ff887e', 'danger-soft': '#35191f', code: '#080810'
      },
      fontFamily: {
        /* System stacks on purpose: no font is downloaded, so the UI looks the same on a
           disconnected college laptop and nothing third-party is fetched at runtime. */
        display: ['"Manrope Variable"', 'sans-serif'],
        body: ['"Manrope Variable"', '"Segoe UI"', 'system-ui', '-apple-system', 'Helvetica', 'sans-serif'],
        mono: ['"Cascadia Mono"', 'Consolas', 'ui-monospace', '"Courier New"', 'monospace']
      },
      spacing: {
        s1: '0.5rem',
        s2: '1rem',
        s3: '1.5rem',
        s4: '2rem',
        s5: '3rem'
      },
      borderRadius: {
        card: '16px',
        chip: '6px'
      },
      boxShadow: {
        /* On a dark ground a drop shadow is almost invisible, so a card is separated from
           the page by its border and one hairline of light along the top edge instead. */
        card: '0 1px 0 rgba(233, 229, 220, 0.04), 0 10px 30px -20px rgba(0, 0, 0, 0.8)'
      }
    }
  },
  plugins: []
};
