/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./js/**/*.js"
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Be Vietnam Pro"', "sans-serif"]
      },
      spacing: {
        "0.2": "0.05rem",
        "4.5": "1.125rem"
      },
      boxShadow: {
        xs: "0 1px 2px 0 rgb(0 0 0 / 0.05)"
      }
    }
  },
  plugins: []
};
