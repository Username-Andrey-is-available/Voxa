/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ["@voxa/shared"],
  eslint: {
    ignoreDuringBuilds: true
  }
};

export default nextConfig;
