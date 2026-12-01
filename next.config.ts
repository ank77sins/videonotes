import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactCompiler: true,
  cacheComponents:false,
  images: {
    unoptimized: process.env.NODE_ENV === 'development',
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '**',
      },
      {
        protocol: 'http',
        hostname: '**',
      },
    ],
  },
  allowedDevOrigins: ['*'],
  serverExternalPackages: [
    'better-sqlite3',
    'tesseract.js',
    'ffmpeg-static',
    'fluent-ffmpeg',
    'youtube-dl-exec',
    'pdfkit',
    'sharp',
    '@huggingface/transformers',
    'node-llama-cpp',
    'youtube-transcript',
    'onnxruntime-node',
  ],
  typescript: {
    ignoreBuildErrors: true,
  },
  turbopack: {
    rules: {
      "*.{jsx,tsx}": {
        condition: { not: 'foreign' },
        loaders: [require.resolve('@ideavo/webpack-tagger')],
      },
    },
  },
} as NextConfig;

export default nextConfig;
