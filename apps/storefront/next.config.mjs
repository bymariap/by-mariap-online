/** @type {import('next').NextConfig} */
export default {
  reactStrictMode: true,
  images: { remotePatterns: [{ protocol: "https", hostname: "**" }] },
  async rewrites() {
    const apiBase = (
      process.env.API_INTERNAL_BASE_URL ?? "http://localhost:3001"
    ).replace(/\/$/, "");

    return [
      {
        source: "/api/:path*",
        destination: `${apiBase}/:path*`,
      },
    ];
  },
  webpack(config) {
    config.module.rules.push({
      test: /\.svg$/i,
      issuer: /\.[jt]sx?$/,
      resourceQuery: /react/, // solo *.svg?react
      use: [
        {
          loader: "@svgr/webpack",
          options: {
            icon: true,
            svgProps: {
              fill: "currentColor",
              "aria-hidden": "true",
              focusable: "false",
            },
            replaceAttrValues: { "#000": "currentColor", black: "currentColor" },
          },
        },
      ],
    });
    return config;
  },
};
