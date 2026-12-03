import type { Config } from 'tailwindcss';

const config: Config = {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        evergreen: {
          primary: 'rgb(var(--color-primary-rgb) / <alpha-value>)',
          'primary-hover': 'rgb(var(--color-primary-hover-rgb) / <alpha-value>)',
          mint: 'rgb(var(--color-mint-rgb) / <alpha-value>)',
          'mint-light': 'rgb(var(--color-mint-light-rgb) / <alpha-value>)',
          bg: 'rgb(var(--color-bg-rgb) / <alpha-value>)',
          surface: 'rgb(var(--color-surface-rgb) / <alpha-value>)',
          card: 'rgb(var(--color-card-rgb) / <alpha-value>)',
          text: 'rgb(var(--color-text-rgb) / <alpha-value>)',
          'text-muted': 'rgb(var(--color-text-muted-rgb) / <alpha-value>)',
          border: 'rgb(var(--color-border-rgb) / <alpha-value>)',
          gold: 'rgb(var(--color-gold-rgb) / <alpha-value>)',
          danger: 'rgb(var(--color-danger-rgb) / <alpha-value>)',
          'danger-bg': 'rgb(var(--color-danger-bg-rgb) / <alpha-value>)',
          success: 'rgb(var(--color-success-rgb) / <alpha-value>)',
          'success-bg': 'rgb(var(--color-success-bg-rgb) / <alpha-value>)',
          urgent: {
            bg: 'rgb(var(--color-urgent-bg-rgb) / <alpha-value>)',
            text: 'rgb(var(--color-urgent-text-rgb) / <alpha-value>)',
            border: 'rgb(var(--color-urgent-border-rgb) / <alpha-value>)'
          }
        }
      },
      fontFamily: {
        sans: [
          '-apple-system',
          'BlinkMacSystemFont',
          '"Segoe UI"',
          'Roboto',
          'Inter',
          '"Noto Sans Malayalam"',
          'sans-serif'
        ]
      },
      borderRadius: {
        card: '12px',
        bubble: '16px',
        badge: '9999px'
      },
      boxShadow: {
        'mist-sm': 'var(--shadow-mist-sm)',
        'mist-md': 'var(--shadow-mist-md)'
      }
    }
  },
  plugins: []
};

export default config;
