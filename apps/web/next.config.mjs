const mode = process.env.NEXT_PUBLIC_HOSTED_MODE ?? 'false';
if (!['true', 'false'].includes(mode)) throw new Error('Invalid NEXT_PUBLIC_HOSTED_MODE');
if (process.env.HOSTED_MODE === 'true' && mode !== 'true') {
  throw new Error('Hosted builds require NEXT_PUBLIC_HOSTED_MODE=true');
}
if (mode === 'true' && !process.env.NEXT_PUBLIC_API_URL) {
  throw new Error('Set NEXT_PUBLIC_API_URL to the portfolio API');
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ['@cinesphere/shared'],
};

export default nextConfig;
