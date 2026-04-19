import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        canvas: "#f4efe4",
        ink: "#11202d",
        panel: "#fbf8f1",
        panelStrong: "#e8e0d4",
        accent: "#1f7a72",
        accentSoft: "#d7f0ec",
        sidebar: "#132432",
        sidebarMuted: "#1d3446",
        warning: "#ab3d22"
      },
      boxShadow: {
        panel: "0 18px 50px rgba(17, 32, 45, 0.12)"
      }
    }
  },
  plugins: []
};

export default config;
