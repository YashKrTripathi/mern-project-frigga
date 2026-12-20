/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      /* Five colours, no more. Academic rather than decorative: ink on paper with one
         deep green as the only signal colour, so a citation chip and an error never
         compete for attention. */
      colors: {
        ink: '#15171C',
        muted: '#5B6472',
        paper: '#FBFAF7',
        rule: '#E2DFD6',
        accent: { DEFAULT: '#1F4D46', soft: '#E9F0ED', deep: '#153832' },
        danger: '#8C2B22',
        code: '#1B1E23'
      },
      fontFamily: {
        /* System stacks on purpose: no font is downloaded, so the UI looks the same on a
           disconnected college laptop and nothing third-party is fetched at runtime. */
        display: ['Georgia', 'Cambria', '"Times New Roman"', 'serif'],
        body: ['"Segoe UI"', 'system-ui', '-apple-system', 'Helvetica', 'sans-serif'],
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
        card: '10px',
        chip: '6px'
      },
      boxShadow: {
        card: '0 1px 2px rgba(21, 23, 28, 0.06), 0 8px 24px -18px rgba(21, 23, 28, 0.22)'
      }
    }
  },
  plugins: []
};
