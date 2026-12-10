// Web app manifest (/manifest.webmanifest): installable PWA. Static metadata only.
import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Chema Wallet',
    short_name: 'Chema',
    description: 'Funeral support, collected with dignity.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#FBF7F6',
    theme_color: '#6E1320',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
