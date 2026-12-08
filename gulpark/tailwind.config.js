/** @type {import('tailwindcss').Config} */ 
export default { 
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"], 
  theme: { 
    extend: {
      colors: {
        blue: {
          50: "#fbf2f3",
          100: "#f7e6e8",
          200: "#efcbd0",
          300: "#dfa1a9",
          400: "#c46d79",
          500: "#a53b4a",
          600: "#921f2b",
          700: "#761923",
          800: "#64151e",
          900: "#4f1118",
          950: "#2d090d",
        },
      },
      screens: {
        'sm': {'max': '640px'},
      },
    },
  }, 
  plugins: [] 
}