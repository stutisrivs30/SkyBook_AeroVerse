export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: { extend: {
    colors: { ink: '#0E1B2C', paper: '#F3F5F8', night: '#0A121F', panel: '#132035', teal: { DEFAULT: '#0F8B8D', dark: '#0B6B6D' }, amber: { DEFAULT: '#E8A33D' }, coral: '#D1495B' },
    fontFamily: { display: ['"Bricolage Grotesque"', 'system-ui', 'sans-serif'], body: ['Figtree', 'system-ui', 'sans-serif'] },
  } },
};
