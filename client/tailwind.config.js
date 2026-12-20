/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      /* Five roles, no more, now inverted to a dark ground: light text on near-black with
         one green as the only signal colour, so a citation and an error never compete for
         attention. The names keep their ROLE, not their old colour: `paper` is still the
         ground things sit on (and the text colour that sits on a filled button, which is
         why it is dark), `surface` is a card lifted off that ground, `rule` is the only
         hairline. `accent.deep` is the hover state, so on a dark ground it goes lighter —
         a darker green would recede into the page instead of reading as "pressed toward
         you". */
      colors: {
        paper: '#101215', // page ground and recessed panels (textarea, code, meta footers)
        surface: '#171B21', // cards, header and footer bands
        ink: '#E9E5DC', // primary text — warm off-white, not pure white, so long prose is restful
        muted: '#8B94A1', // secondary text, labels, disabled
        rule: '#2A303A', // every border and divider, one step above the card
        accent: { DEFAULT: '#34C795', soft: '#16291F', deep: '#4EDBAA' },
        danger: '#E2685C',
        'danger-soft': '#2B1715',
        code: '#0B0D10' // one step BELOW the page, so a cited snippet reads as inset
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
        /* On a dark ground a drop shadow is almost invisible, so a card is separated from
           the page by its border and one hairline of light along the top edge instead. */
        card: '0 1px 0 rgba(233, 229, 220, 0.04), 0 10px 30px -20px rgba(0, 0, 0, 0.8)'
      }
    }
  },
  plugins: []
};
